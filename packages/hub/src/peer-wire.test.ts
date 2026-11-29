import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { type PeerSocket, type PeerWatchTimer, watchPeer } from "./peer-wire.js";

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
