import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { startCard, ticket } from "../live/fixtures.js";
import { initialWaiting, waitingReducer } from "../live/waiting.js";
import { ConversationChains } from "./ConversationChains.js";

it("starts the live arrangement individually and with Start all", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const start = vi.fn();
  const card = startCard(1);
  if (card.kind !== "start") throw new Error("missing start card");
  const other = startCard(3);
  const entry = { kind: "chains" as const, id: "e", conversation: "c", seq: 1, at: 1, turn: "t", chains: [card, other].map(({ ticket, fingerprint }) => ({ ticket: ticket.id, fingerprint })) };
  const follower = startCard(2, { before: [{ id: 1, zh: "工作 1" }], startable: false, ticket: { waits: [{ ticket: 1, deployment: false, waived: false }] } });
  await act(async () => root.render(<ConversationChains entry={entry} tickets={[ticket(3, { state: "working" })]} waiting={{ ...initialWaiting, known: true, cards: [card] }} start={start} />));
  expect(host.textContent).not.toContain("排列已更新");
  await act(async () => host.querySelector("button")!.click());
  expect(start).toHaveBeenCalledWith(["start:1"], { "start:1": card.fingerprint });
  const updated = startCard(1, { fingerprint: "f".repeat(64), choice: { machine: "mini" } });
  const waiting = waitingReducer(initialWaiting, { type: "snapshot", cards: [updated, follower, other] });
  const refused = waitingReducer(waiting, { type: "failed", key: updated.key, failure: "conflict" });
  await act(async () => root.render(<ConversationChains entry={entry} tickets={[]} waiting={refused} start={start} />));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("未能开始");
  expect(host.textContent).toContain("排列已更新");
  expect(host.textContent).toContain("mini");
  expect(host.querySelector(".conversation-chain-follower")?.getAttribute("aria-label")).toContain("工作 2");
  expect(host.textContent).not.toContain("#2");
  expect(host.querySelectorAll(".conversation-chain-identity a")).toHaveLength(3);
  expect(host.querySelector(".conversation-chain-title")?.getAttribute("title")).toBe("工作 1");
  expect(host.querySelectorAll("button")).toHaveLength(3);
  const button = host.querySelector("button")!;
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(start).toHaveBeenLastCalledWith(["start:1"], { "start:1": updated.fingerprint });
  await act(async () => host.querySelectorAll("button")[2]!.click());
  expect(start).toHaveBeenLastCalledWith(["start:1", "start:3"], { "start:1": updated.fingerprint, "start:3": other.fingerprint });
  await act(async () => root.render(<ConversationChains entry={entry} tickets={[ticket(1, { state: "working" }), ticket(3, { state: "working" })]} waiting={{ ...initialWaiting, known: true }} start={start} />));
  expect(host.textContent).toContain("已开始");
  expect(host.querySelector("button")).toBeNull();
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});


it("confirms abandoning the pending conversation card", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const card = startCard(1);
  if (card.kind !== "start") throw new Error("missing start card");
  const stop = vi.fn().mockResolvedValue(true);
  const entry = { kind: "chains" as const, id: "e", conversation: "c", seq: 1, at: 1, turn: "t", chains: [{ ticket: 1, fingerprint: card.fingerprint }] };
  await act(async () => root.render(<ConversationChains entry={entry} tickets={[]} waiting={{ ...initialWaiting, known: true, cards: [card] }} start={() => undefined} stop={stop} />));
  const abandon = () => [...host.querySelectorAll("button")].find((button) => button.textContent === "放弃")!;
  const row = host.querySelector(".conversation-chain-row")!;
  expect(row.contains(abandon())).toBe(true);
  expect(row.textContent).toContain("开始");
  await act(async () => abandon().click());
  expect(stop).not.toHaveBeenCalled();
  expect(row.textContent).toContain("取消");
  expect(row.textContent).not.toContain("开始");
  await act(async () => [...row.querySelectorAll("button")].find((button) => button.textContent === "取消")!.click());
  expect(row.textContent).toContain("开始");
  await act(async () => abandon().click());
  await act(async () => abandon().click());
  expect(stop).toHaveBeenCalledWith(1);
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("shows all pending lanes of a batch with one start action", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const cards = [1, 2, 3].map((id) => startCard(id, { ticket: { lane: { batch: "abc123", number: 2, late: false } } }));
  const entry = { kind: "chains" as const, id: "e", conversation: "c", seq: 1, at: 1, turn: "t",
    chains: cards.slice(0, 2).map(({ ticket, fingerprint }) => ({ ticket: ticket.id, fingerprint })) };
  await act(async () => root.render(<ConversationChains entry={entry} tickets={[]} waiting={{ ...initialWaiting, known: true, cards }} start={() => undefined} />));
  expect(host.textContent).toContain("第 2 批");
  expect(host.querySelectorAll(".conversation-chain-title")).toHaveLength(3);
  expect(host.querySelectorAll("button")).toHaveLength(1);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("names the engine and the batch as the workbench does", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const card = startCard(1, { choice: { engine: "claude" }, ticket: { lane: { batch: "f3f8a4230916", number: 3, late: false } } });
  if (card.kind !== "start") throw new Error("missing start card");
  const entry = { kind: "chains" as const, id: "e", conversation: "c", seq: 1, at: 1, turn: "t", chains: [{ ticket: 1, fingerprint: card.fingerprint }] };
  await act(async () => root.render(<ConversationChains entry={entry} tickets={[]} waiting={{ ...initialWaiting, known: true, cards: [card] }} start={() => undefined} />));
  expect(host.querySelector(".chain-block > strong")?.textContent).toBe("第 3 批");
  expect(host.querySelector(".conversation-chain-engine")?.textContent).toBe("Claude Code");
  expect(host.textContent).not.toContain("f3f8a4230916");
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
