import { EventEmitter, once } from "node:events";
import { connect as connectSession, createServer as createSessionServer, type ServerHttp2Stream } from "node:http2";
import { Socket } from "node:net";
import { Duplex } from "node:stream";
import { describe, expect, it } from "vitest";
import { nativeSocket, type PeerSocket, type PeerWatchTimer, watchPeer } from "./peer-wire.js";

function duplexPair(): [Duplex, Duplex] {
  const sides: Duplex[] = [];
  const side = (other: () => Duplex | undefined) => new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      other()?.push(chunk);
      callback();
    },
    final(callback) {
      other()?.push(null);
      callback();
    },
    destroy(error, callback) {
      other()?.destroy();
      callback(error);
    },
  });
  sides.push(side(() => sides[1]), side(() => sides[0]));
  const [first, second] = sides;
  if (first === undefined || second === undefined) throw new Error("The pair was not created");
  return [first, second];
}

function closeOf(socket: Socket): Promise<void> {
  return new Promise((resolve) => socket.once("close", () => resolve()));
}

describe("nativeSocket", () => {
  it("joins a native loopback socket to the stream in both directions", async () => {
    const [remote, far] = duplexPair();
    const native = await nativeSocket(remote);
    expect(native).toBeInstanceOf(Socket);
    native.write("to peer");
    const [outbound] = await once(far, "data") as [Buffer];
    expect(outbound.toString()).toBe("to peer");
    far.write("from peer");
    const [inbound] = await once(native, "data") as [Buffer];
    expect(inbound.toString()).toBe("from peer");
    const closed = closeOf(native);
    remote.destroy();
    await closed;
  });

  it("rejects and closes the stream when the stream is gone before the socket is ready", async () => {
    const [remote] = duplexPair();
    remote.destroy();
    await expect(nativeSocket(remote)).rejects.toThrow("closed before");
  });

  it("carries HTTP/2 on native sockets at both ends and closes with the stream", async () => {
    const [client, server] = duplexPair();
    const serving = createSessionServer();
    const streams: ServerHttp2Stream[] = [];
    serving.on("stream", (stream) => {
      streams.push(stream);
      stream.on("error", () => undefined);
      stream.respond({ ":status": 200 });
      stream.write(Buffer.alloc(256 * 1024));
    });
    serving.on("sessionError", () => undefined);
    serving.emit("connection", await nativeSocket(server));
    const native = await nativeSocket(client);
    const session = connectSession("http://peer", { createConnection: () => native });
    session.on("error", () => undefined);
    const request = session.request({ ":path": "/" });
    request.on("error", () => undefined);
    await once(request, "response");
    expect(session.socket.constructor.name).toBe("bound Socket");
    const closed = closeOf(native);
    session.close();
    for (const stream of streams) stream.end(Buffer.alloc(64 * 1024));
    client.destroy();
    await closed;
    expect(session.closed).toBe(true);
  });
});

class FakeSocket extends EventEmitter {
  readonly OPEN = 1 as const;
  readonly CLOSING = 2 as const;
  readyState: 0 | 1 | 2 | 3 = 1;
  pings = 0;
  terminated = 0;
  ping(): void {
    this.pings += 1;
  }
  terminate(): void {
    this.terminated += 1;
    this.readyState = 2;
  }
}

function manualTimer() {
  const ticks = new Set<() => void>();
  let cancelled = 0;
  const every: PeerWatchTimer = (tick) => {
    ticks.add(tick);
    return () => {
      cancelled += 1;
      ticks.delete(tick);
    };
  };
  return {
    every,
    fire: () => { for (const tick of [...ticks]) tick(); },
    active: () => ticks.size,
    cancelled: () => cancelled,
  };
}

function watched(check: () => boolean) {
  const socket = new FakeSocket();
  const timer = manualTimer();
  let checks = 0;
  const stop = watchPeer(socket as unknown as PeerSocket, () => { checks += 1; return check(); }, timer.every);
  return { socket, timer, stop, checks: () => checks };
}

describe("peer watch", () => {
  it("pings while the peer answers and terminates a silent or refused peer", () => {
    let allowed = true;
    const { socket, timer, checks } = watched(() => allowed);
    timer.fire();
    expect(socket.pings).toBe(1);
    socket.emit("pong");
    timer.fire();
    expect(socket.pings).toBe(2);
    allowed = false;
    socket.emit("pong");
    timer.fire();
    expect(socket.terminated).toBe(1);
    expect(checks()).toBe(3);
    expect(timer.active()).toBe(0);
  });

  it("does nothing after the socket closes", () => {
    const { socket, timer, checks } = watched(() => true);
    socket.emit("close");
    timer.fire();
    expect(timer.active()).toBe(0);
    expect(timer.cancelled()).toBe(1);
    expect(checks()).toBe(0);
    expect(socket.pings).toBe(0);
  });

  it("stops without checking once the socket is closing, before its close event", () => {
    const { socket, timer, checks } = watched(() => true);
    socket.readyState = 2;
    timer.fire();
    expect(checks()).toBe(0);
    expect(socket.terminated).toBe(0);
    expect(timer.active()).toBe(0);
    socket.emit("close");
    expect(timer.cancelled()).toBe(1);
  });

  it("can be stopped by its owner when the relay closes", () => {
    const { socket, timer, stop, checks } = watched(() => true);
    stop();
    stop();
    timer.fire();
    expect(timer.cancelled()).toBe(1);
    expect(checks()).toBe(0);
    expect(socket.pings).toBe(0);
  });
});
