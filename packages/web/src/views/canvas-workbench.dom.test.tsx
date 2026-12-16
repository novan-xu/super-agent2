import type { Conversation, QuestionEntry } from "@super-agent2/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hubApi } from "../hub/api.js";
import { startCard, ticket, workStatus } from "../live/fixtures.js";
import { initialWaiting } from "../live/waiting.js";
import { CanvasWorkbench, type CanvasWorkbenchProps } from "./CanvasWorkbench.js";

const noop = () => undefined;
const first = ticket(1, { repository: "org/one", state: "working", work: workStatus() });
const second = ticket(2, { repository: "org/one", waits: [{ ticket: 1, deployment: false, waived: false }], waitsFor: [1] });
const props: CanvasWorkbenchProps = {
  tickets: [first, second], waiting: { ...initialWaiting, known: true },
  actions: { stop: async () => true, answer: noop, start: noop, choose: noop, answerStuck: noop }, repository: undefined,
  openTicket: noop, ticketHref: (id) => `/tickets/${id}`,
  focus: null, focused: noop, rearrange: async () => true, rearranging: false,
};
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("chain canvas actions", () => {
  it("starts only complete cards in the selected scope and disables while sending", async () => {
    const start = vi.fn();
    const cards = [startCard(1, { ticket: { repository: "org/one" } }), startCard(2, { ticket: { repository: "org/two" } }), startCard(3, { ticket: { repository: null } }), startCard(4, { ticket: { repository: "org/one" }, choice: { missing: ["defaults"] } }), startCard(5, { startable: false })];
    const waiting = { ...initialWaiting, known: true, cards };
    const actions = { ...props.actions, start };
    const button = () => document.querySelector<HTMLElement>('[role="menu"] .wb-start-all');
    const menu = () => act(async () => host.querySelector<HTMLButtonElement>('.wb-toolbar-actions [aria-haspopup="menu"]')!.click());
    await act(async () => root.render(<CanvasWorkbench {...props} waiting={{ ...waiting, cards: [] }} actions={actions} />));
    expect(button()).toBeNull();
    await act(async () => root.render(<CanvasWorkbench {...props} waiting={waiting} actions={actions} />));
    await menu();
    expect(button()?.textContent).toContain("3");
    await act(async () => button()!.click());
    expect(start).toHaveBeenLastCalledWith(["start:1", "start:2", "start:3"], { "start:1": cards[0]!.fingerprint, "start:2": cards[1]!.fingerprint, "start:3": cards[2]!.fingerprint });
    await act(async () => root.render(<CanvasWorkbench {...props} waiting={waiting} actions={actions} repository="ORG/ONE" />));
    await menu();
    expect(button()?.textContent).toContain("1");
    await act(async () => button()!.click());
    expect(start).toHaveBeenLastCalledWith(["start:1"], { "start:1": cards[0]!.fingerprint });
    await act(async () => root.render(<CanvasWorkbench {...props} waiting={waiting} actions={actions} repository={null} />));
    await menu();
    await act(async () => button()!.click());
    expect(start).toHaveBeenLastCalledWith(["start:3"], { "start:3": cards[2]!.fingerprint });
    await act(async () => root.render(<CanvasWorkbench {...props} waiting={{ ...waiting, use: { "start:1": { step: "sending", verdict: null, failure: null } } }} actions={actions} />));
    await menu();
    expect(button()?.getAttribute("aria-disabled")).toBe("true");
  });

  it("keeps the repository dropdown and the board actions in separate groups without a phase legend", async () => {
    const cards = [startCard(3, { ticket: { repository: "org/one" } })];
    await act(async () => root.render(<CanvasWorkbench {...props} waiting={{ ...initialWaiting, known: true, cards }} selectRepository={noop} projects={[]} />));
    const groups = [...host.querySelectorAll(".wb-toolbar > .canvas-hud")];
    expect(groups.map((group) => group.classList.contains("wb-toolbar-project") ? "project" : group.classList.contains("wb-toolbar-actions") ? "actions" : "other")).toEqual(["project", "actions"]);
    expect(groups[0]!.querySelector(".project-select")).not.toBeNull();
    expect([...groups[1]!.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["历史", "编排", ""]);
    expect(host.querySelector(".wb-toolbar")?.textContent).not.toMatch(/等待|执行|验证|合并|通知/);
    expect(host.querySelector('.wb-toolbar [role="switch"]')).toBeNull();
    expect([...host.querySelectorAll(".wb-phases")].map((phases) => phases.getAttribute("aria-label"))).toContain("执行");
  });

  it("starts rearrangement from the board", async () => {
    const rearrange = vi.fn().mockResolvedValue(true);
    await act(async () => root.render(<CanvasWorkbench {...props} rearrange={rearrange} />));
    const button = [...host.querySelectorAll("button")].find((entry) => entry.textContent === "编排")!;
    await act(async () => button.click());
    expect(rearrange).toHaveBeenCalledOnce();
  });

  it("opens the ticket when a start-card link outlives its card", async () => {
    const focused = vi.fn();
    await act(async () => root.render(<CanvasWorkbench {...props} focus="start:1" focused={focused} />));
    expect(focused).toHaveBeenCalledWith("org/one", 1);
  });

  it("keeps the current filter if a linked ticket is no longer on the board", async () => {
    const focused = vi.fn();
    await act(async () => root.render(<CanvasWorkbench {...props} repository={null} focus="start:10" focused={focused} />));
    expect(focused).toHaveBeenCalledWith(null, 10);
  });
});

describe("workbench questions", () => {
  const question: QuestionEntry = {
    id: "question", conversation: "topic", seq: 1, at: 1, kind: "question", turn: "turn", answer: null,
    questions: [{ id: "choice", prompt: "选择记录", required: true, multiple: false, options: [{ id: "archive", label: "归档记录" }] }],
  };
  const topic: Conversation = {
    id: question.conversation, title: "巡检记录", state: "idle", topicState: "active", repository: null,
    provider: null, createdAt: 1, updatedAt: 1, pendingQuestions: [question],
  };
  const render = (conversation: Conversation) => act(async () => root.render(<CanvasWorkbench {...props} tickets={[]} topics={[conversation]} />));
  const choose = () => act(async () => host.querySelector<HTMLInputElement>('.wb-question input[type="radio"]')!.click());
  const submit = () => act(async () => host.querySelector<HTMLButtonElement>(".wb-question button")!.click());

  it("removes the last waiting card on success before the pending list updates", async () => {
    vi.spyOn(hubApi, "answerQuestions").mockResolvedValue({ ok: true, value: { entry: {
      id: "answer", conversation: topic.id, seq: 2, at: 2, kind: "owner", text: "选择记录：归档记录", attachments: [], taken: false,
    } } });
    await render(topic);
    expect(host.querySelector(".wb-owner h2")?.textContent).toBe("等你");
    await act(async () => host.querySelector<HTMLButtonElement>(".board-need")!.click());
    await choose();
    await submit();
    expect(host.querySelector(".wb-owner")).toBeNull();
  });

  it("keeps a failed answer available for retry until the hub clears it", async () => {
    vi.spyOn(hubApi, "answerQuestions").mockResolvedValue({ ok: false, error: "network" });
    await render(topic);
    await act(async () => host.querySelector<HTMLButtonElement>(".board-need")!.click());
    await choose();
    await submit();
    expect(host.querySelector('.wb-question [role="alert"]')?.textContent).toBe("提交失败，请刷新后重试");
    expect(host.querySelector<HTMLButtonElement>(".wb-question button")?.disabled).toBe(false);
    await render({ ...topic, pendingQuestions: [] });
    expect(host.querySelector(".wb-owner")).toBeNull();
  });
});
