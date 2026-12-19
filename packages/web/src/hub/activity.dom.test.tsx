import type { ClientMessage } from "@super-agent2/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { trackActivity } from "./socket.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("reports visibility and owner actions, preserves idle time on reconnect and stops listening on close", () => {
  vi.useFakeTimers();
  const messages: ClientMessage[] = [];
  const send = (message: ClientMessage) => messages.push(message);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const stop = trackActivity(send);
  expect(messages.at(-1)).toMatchObject({ type: "page.activity", visible: false });
  vi.advanceTimersByTime(60_000);
  document.dispatchEvent(new Event("input"));
  expect(messages).toHaveLength(1);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(messages.at(-1)).toMatchObject({ visible: true, idleMilliseconds: 0 });
  for (const event of ["wheel", "input", "click"]) {
    vi.advanceTimersByTime(60_000);
    document.dispatchEvent(new Event(event));
    expect(messages.at(-1)).toMatchObject({ visible: true, idleMilliseconds: 0 });
  }
  expect(messages).toHaveLength(5);
  stop();
  vi.advanceTimersByTime(1_800_000);
  window.dispatchEvent(new Event("focus"));
  expect(messages).toHaveLength(5);
  const close = trackActivity(send);
  expect(messages.at(-1)).toMatchObject({ visible: true, idleMilliseconds: 1_800_000 });
  window.dispatchEvent(new Event("focus"));
  expect(messages.at(-1)).toMatchObject({ visible: true, idleMilliseconds: 0 });
  window.dispatchEvent(new Event("pagehide"));
  expect(messages.at(-1)).toMatchObject({ visible: false });
  close();
});
