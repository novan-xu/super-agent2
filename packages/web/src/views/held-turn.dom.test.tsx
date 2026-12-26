import { text } from "@super-agent2/catalog";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { momentOf } from "./TicketParts.js";
import { HeldTurn } from "./HeldTurn.js";

const host = document.createElement("div");
let root: ReturnType<typeof createRoot> | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

it("says when the message continues and offers to cancel it or resend it with another model", async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const now = new Date(2026, 11, 25, 9).getTime();
  const until = new Date(2026, 11, 25, 14, 30).getTime();
  const actions = { cancel: vi.fn(), retry: vi.fn() };
  const brain = { linked: true, order: ["claude" as const], providers: [
    { provider: "claude" as const, model: "claude-opus-5-6", effort: "high", available: false, until, models: [{ id: "claude-opus-5-6", efforts: ["high"] }] },
  ] };
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<HeldTurn conversation="c1" until={until} now={now} brain={brain} actions={actions} />));
  const button = (label: string) => [...document.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find((item) => item.textContent === label)!;
  expect(host.querySelector("[role=status]")?.textContent).toBe(text("brain.resumeAt", { time: momentOf(until, now) }));
  await act(async () => button(text("brain.resumeCancel")).click());
  expect(actions.cancel).toHaveBeenCalledExactlyOnceWith("c1");
  await act(async () => button(text("brain.resumeRetry")).click());
  await act(async () => button("Claude Opus 5.6").click());
  expect(actions.retry).toHaveBeenCalledExactlyOnceWith("c1", { provider: "claude", model: "claude-opus-5-6", effort: "high" });
});
