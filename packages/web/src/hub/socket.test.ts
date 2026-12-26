import { protocolVersion, type ServerMessage } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { HubSocket, type SocketEvents, type SocketLike, type SocketStatus } from "./socket.js";

class FakeSocket implements SocketLike {
  private state: "connecting" | "open" | "closed" = "connecting";
  readonly sent: unknown[] = [];
  closed = false;

  constructor(private readonly events: SocketEvents) {}

  isOpen(): boolean {
    return this.state === "open";
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {
    this.closed = true;
  }

  open(): void {
    this.state = "open";
    this.events.open();
  }

  lose(): void {
    this.state = "closed";
    this.events.close();
  }

  deliver(data: unknown): void {
    this.events.message(data);
  }
}

function harness(topicFrom: (conversation: string) => string | undefined = () => undefined) {
  const sockets: FakeSocket[] = [];
  const timers: { readonly run: () => void; readonly delay: number; cancelled: boolean }[] = [];
  const guards: typeof timers = [];
  const statuses: SocketStatus[] = [];
  const messages: ServerMessage[] = [];
  let opens = 0;
  const socket = new HubSocket({
    url: "ws://hub/ws",
    create: (_url, events) => {
      const created = new FakeSocket(events);
      sockets.push(created);
      return created;
    },
    schedule: (run, delay) => {
      const timer = { run, delay, cancelled: false };
      (delay <= 2000 ? timers : guards).push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    topicFrom,
    onMessage: (message) => messages.push(message),
    onStatus: (status) => statuses.push(status),
    onOpen: () => {
      opens += 1;
    },
  });
  const pass = (delay: number) => {
    const due = guards.filter((guard) => !guard.cancelled);
    expect(due.map((guard) => guard.delay)).toEqual([delay]);
    due[0]!.cancelled = true;
    due[0]!.run();
  };
  return { socket, sockets, timers, guards, statuses, messages, pass, opens: () => opens };
}

const hello = JSON.stringify({ type: "hello", protocol: protocolVersion, identity: { kind: "person", email: "owner@example.com", subject: "owner" }, answersPing: true });
const pong = JSON.stringify({ type: "pong" });
const pings = (socket: FakeSocket | undefined) => socket?.sent.filter((message) => (message as { type: string }).type === "ping").length;

describe("HubSocket", () => {
  it("watches the open conversation back to the oldest loaded entry, again after every reconnection", () => {
    let from: string | undefined;
    const { socket, sockets, timers, opens } = harness(() => from);
    socket.start();
    socket.watch("c1");
    sockets[0]?.open();
    expect(sockets[0]?.sent).toEqual([{ type: "watch", conversation: "c1", snapshot: true }]);
    from = "oldest";
    sockets[0]?.lose();
    expect(timers.map((timer) => timer.delay)).toEqual([500]);
    timers[0]?.run();
    sockets[1]?.open();
    expect(sockets[1]?.sent).toEqual([{ type: "watch", conversation: "c1", snapshot: true, from: "oldest" }]);
    expect(opens()).toBe(2);
  });

  it("waits longer after each failed attempt and starts over once connected", () => {
    const { socket, sockets, timers } = harness();
    socket.start();
    sockets[0]?.lose();
    timers[0]?.run();
    sockets[1]?.lose();
    timers[1]?.run();
    sockets[2]?.open();
    sockets[2]?.lose();
    expect(timers.map((timer) => timer.delay)).toEqual([500, 1000, 500]);
  });

  it("switches what it watches", () => {
    const { socket, sockets } = harness();
    socket.start();
    sockets[0]?.open();
    socket.watch("c1");
    socket.watch("c2");
    socket.watch(null);
    expect(sockets[0]?.sent).toEqual([
      { type: "watch", conversation: "c1", snapshot: true },
      { type: "unwatch", conversation: "c1" },
      { type: "watch", conversation: "c2", snapshot: true },
      { type: "unwatch", conversation: "c2" },
    ]);
  });

  it("drops older stream pages after switching scopes, even when returning to the same scope", () => {
    const { socket, sockets, messages } = harness();
    socket.start();
    const link = sockets[0]!;
    link.open();
    socket.watchStream(true, { kind: "daily" });
    socket.watchStream(true, { kind: "code" });
    socket.watchStream(true, { kind: "daily" });
    expect(link.sent).toEqual([
      { type: "watch.stream", scope: { kind: "daily" }, subscription: 1 },
      { type: "watch.stream", scope: { kind: "code" }, subscription: 2 },
      { type: "watch.stream", scope: { kind: "daily" }, subscription: 3 },
    ]);
    const page = { type: "stream.page", before: null, entries: [], turns: [] };
    link.deliver(JSON.stringify({ ...page, subscription: 1 }));
    link.deliver(JSON.stringify({ ...page, subscription: 2 }));
    link.deliver(JSON.stringify({ ...page, subscription: 3 }));
    expect(messages).toEqual([{ ...page, subscription: 3 }]);
  });

  it("passes on only messages of the protocol", () => {
    const { socket, sockets, messages } = harness();
    socket.start();
    sockets[0]?.open();
    sockets[0]?.deliver("not json");
    sockets[0]?.deliver(JSON.stringify({ type: "nonsense" }));
    sockets[0]?.deliver(JSON.stringify({ type: "brain", brain: { linked: true } }));
    expect(messages).toEqual([{ type: "brain", brain: { linked: true, model: null } }]);
  });

  it("replaces an open socket that does not answer when the page is shown again", () => {
    const { socket, sockets, statuses, pass } = harness();
    socket.start();
    socket.watch("c1");
    sockets[0]?.open();
    sockets[0]?.deliver(hello);
    socket.wake();
    socket.wake();
    expect(pings(sockets[0])).toBe(1);
    pass(4000);
    expect(sockets[0]?.closed).toBe(true);
    expect(statuses).toEqual(["connecting", "open", "connecting"]);
    sockets[1]?.open();
    expect(sockets[1]?.sent).toEqual([{ type: "watch", conversation: "c1", snapshot: true }]);
  });

  it("keeps a socket that answers and asks again after a quiet interval", () => {
    const { socket, sockets, pass, messages } = harness();
    socket.start();
    sockets[0]?.open();
    sockets[0]?.deliver(hello);
    pass(25_000);
    expect(pings(sockets[0])).toBe(1);
    sockets[0]?.deliver(pong);
    pass(25_000);
    expect(pings(sockets[0])).toBe(2);
    pass(4000);
    expect(sockets).toHaveLength(2);
    expect(messages.map(({ type }) => type)).toEqual(["hello"]);
  });

  it("does not let messages queued before sleep postpone the deadline for an answer", () => {
    const { socket, sockets, pass, guards } = harness();
    socket.start();
    sockets[0]?.open();
    sockets[0]?.deliver(hello);
    socket.wake();
    const deadline = guards.at(-1)!;
    sockets[0]?.deliver(JSON.stringify({ type: "transfer.changed" }));
    expect(deadline.cancelled).toBe(false);
    pass(4000);
    expect(sockets).toHaveLength(2);
  });

  it("never asks a hub that does not announce an answer", () => {
    const { socket, sockets } = harness();
    socket.start();
    sockets[0]?.open();
    sockets[0]?.deliver(JSON.stringify({ ...JSON.parse(hello) as object, answersPing: undefined }));
    socket.wake();
    expect(sockets).toHaveLength(1);
    expect(pings(sockets[0])).toBe(0);
  });

  it("gives up on a connection that never opens or never speaks", () => {
    const { socket, sockets, timers, statuses, pass } = harness();
    socket.start();
    pass(15_000);
    expect(sockets[0]?.closed).toBe(true);
    timers[0]?.run();
    sockets[1]?.open();
    pass(15_000);
    expect(sockets[1]?.closed).toBe(true);
    expect(statuses).toEqual(["connecting", "closed", "connecting", "open", "closed"]);
    timers[1]?.run();
    socket.wake();
    pass(4000);
    expect(sockets).toHaveLength(4);
  });

  it("reconnects at once when asked, dropping a socket that may be dead", () => {
    const { socket, sockets, timers, statuses } = harness();
    socket.start();
    sockets[0]?.open();
    socket.reconnect();
    expect(sockets[0]?.closed).toBe(true);
    expect(sockets).toHaveLength(2);
    sockets[0]?.lose();
    expect(timers).toHaveLength(0);
    sockets[1]?.lose();
    socket.wake();
    expect(timers[0]?.cancelled).toBe(true);
    expect(sockets).toHaveLength(3);
    expect(statuses).toEqual(["connecting", "open", "connecting", "closed", "connecting"]);
  });

  it("stops for good", () => {
    const { socket, sockets, timers } = harness();
    socket.start();
    sockets[0]?.lose();
    socket.stop();
    expect(timers[0]?.cancelled).toBe(true);
    timers[0]?.run();
    expect(sockets).toHaveLength(1);
  });
});
