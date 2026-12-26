import type { Conversation, QuestionEntry } from "@super-agent2/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hubApi } from "../hub/api.js";
import { adoptionCard, approvalCard, startCard, ticket, workStatus } from "../live/fixtures.js";
import { FilePreviewProvider } from "../parts/FilePreview.js";
import { initialWaiting } from "../live/waiting.js";
import { TestBoard, type BoardProps } from "./canvas-workbench.fixture.js";

const noop = () => undefined;
const first = ticket(1, { repository: "org/one", state: "working", work: workStatus() });
const second = ticket(2, { repository: "org/one", waits: [{ ticket: 1, deployment: false, waived: false }], waitsFor: [1] });
const props: BoardProps = {
  now: Date.UTC(2026, 11, 25),
  tickets: [first, second], waiting: { ...initialWaiting, known: true },
  actions: { stop: async () => true, answer: noop, start: noop, choose: noop, answerStuck: noop, answerApproval: noop }, repository: undefined,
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
  it("opens a delivered local ticket from history alongside its file link", async () => {
    const openTicket = vi.fn();
    const delivered = ticket(8, { form: "task", kind: "operation", repository: null, project: "local:garden", workstream: "beds", state: "delivered" });
    const board = { type: "board" as const, batches: [], deliveries: [delivered], work: [{ id: 8, update: null, files: ["plan.pdf"] }] };
    await act(async () => root.render(<TestBoard {...props} board={board} openTicket={openTicket} />));
    const history = host.querySelector<HTMLDetailsElement>(".board-history")!;
    expect(history.open).toBe(false);
    history.open = true;
    expect(history.querySelector('a[download="plan.pdf"]')).not.toBeNull();
    await act(async () => history.querySelector<HTMLButtonElement>(".wb-card")!.click());
    expect(openTicket).toHaveBeenCalledWith(delivered, true);
  });

  it("starts only complete cards in the selected scope and disables while sending", async () => {
    const start = vi.fn();
    const cards = [startCard(1, { ticket: { repository: "org/one" } }), startCard(2, { ticket: { repository: "org/two" } }), startCard(3, { ticket: { repository: null } }), startCard(4, { ticket: { repository: "org/one" }, choice: { missing: ["defaults"] } }), startCard(5, { startable: false })];
    const waiting = { ...initialWaiting, known: true, cards };
    const actions = { ...props.actions, start };
    const button = () => host.querySelector<HTMLButtonElement>(".wb-toolbar-actions > button.wb-start-all");
    await act(async () => root.render(<TestBoard {...props} waiting={{ ...waiting, cards: [] }} actions={actions} />));
    expect(button()).toBeNull();
    await act(async () => root.render(<TestBoard {...props} waiting={waiting} actions={actions} />));
    expect(button()?.textContent).toContain("3");
    await act(async () => button()!.click());
    expect(start).toHaveBeenLastCalledWith(["start:1", "start:2", "start:3"], { "start:1": cards[0]!.fingerprint, "start:2": cards[1]!.fingerprint, "start:3": cards[2]!.fingerprint });
    await act(async () => root.render(<TestBoard {...props} waiting={waiting} actions={actions} repository="ORG/ONE" />));
    expect(button()?.textContent).toContain("1");
    await act(async () => button()!.click());
    expect(start).toHaveBeenLastCalledWith(["start:1"], { "start:1": cards[0]!.fingerprint });
    await act(async () => root.render(<TestBoard {...props} waiting={waiting} actions={actions} repository={null} />));
    await act(async () => button()!.click());
    expect(start).toHaveBeenLastCalledWith(["start:3"], { "start:3": cards[2]!.fingerprint });
    await act(async () => root.render(<TestBoard {...props} waiting={{ ...waiting, use: { "start:1": { step: "sending", verdict: null, failure: null } } }} actions={actions} />));
    expect(button()?.disabled).toBe(true);
  });

  it("keeps the repository dropdown and the board actions in separate groups without a phase legend", async () => {
    const cards = [startCard(3, { ticket: { repository: "org/one" } })];
    await act(async () => root.render(<TestBoard {...props} waiting={{ ...initialWaiting, known: true, cards }} selectRepository={noop} projects={[]} />));
    const groups = [...host.querySelectorAll(".wb-toolbar > .canvas-hud")];
    expect(groups.map((group) => group.classList.contains("wb-toolbar-project") ? "project" : group.classList.contains("wb-toolbar-actions") ? "actions" : "other")).toEqual(["project", "actions"]);
    expect(groups[0]!.querySelector(".project-select")).not.toBeNull();
    expect([...groups[1]!.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["历史", "编排", "全部开始 1", ""]);
    expect(host.querySelector(".wb-toolbar")?.textContent).not.toMatch(/等待|执行|验证|合并|通知/);
    expect(host.querySelector('.wb-toolbar [role="switch"]')).toBeNull();
    expect([...host.querySelectorAll(".wb-phases")].map((phases) => phases.getAttribute("aria-label"))).toContain("执行");
  });

  it("starts rearrangement from the board", async () => {
    const rearrange = vi.fn().mockResolvedValue(true);
    await act(async () => root.render(<TestBoard {...props} rearrange={rearrange} />));
    const button = [...host.querySelectorAll("button")].find((entry) => entry.textContent === "编排")!;
    await act(async () => button.click());
    expect(rearrange).toHaveBeenCalledOnce();
  });

  it("opens the ticket when a start-card link outlives its card", async () => {
    const focused = vi.fn();
    await act(async () => root.render(<TestBoard {...props} focus="start:1" focused={focused} />));
    expect(focused).toHaveBeenCalledWith("org/one", 1);
  });

  it("keeps the current filter if a linked ticket is no longer on the board", async () => {
    const focused = vi.fn();
    await act(async () => root.render(<TestBoard {...props} repository={null} focus="start:10" focused={focused} />));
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
  const render = (conversation: Conversation) => act(async () => root.render(<TestBoard {...props} tickets={[]} topics={[conversation]} />));
  const choose = () => act(async () => host.querySelector<HTMLInputElement>('.wb-question input[type="radio"]')!.click());
  const submit = () => act(async () => host.querySelector<HTMLButtonElement>(".wb-question .question-prompt-footer button.ui-button-variant-default")!.click());

  it("removes a dismissed card from the waiting list", async () => {
    vi.spyOn(hubApi, "dismissQuestion").mockResolvedValue({ ok: true, value: { ...question, answer: { kind: "dismissed", at: 2 } } });
    await render(topic);
    await act(async () => host.querySelector<HTMLButtonElement>(".board-need")!.click());
    await act(async () => host.querySelector<HTMLButtonElement>(".wb-question .question-dismiss")!.click());
    expect(host.querySelector(".wb-owner")).toBeNull();
  });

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
    expect(host.querySelector<HTMLButtonElement>(".wb-question .question-prompt-footer button.ui-button-variant-default")?.disabled).toBe(false);
    await render({ ...topic, pendingQuestions: [] });
    expect(host.querySelector(".wb-owner")).toBeNull();
  });
});

describe("workbench approvals", () => {
  const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>(".wb-holds > div:not([hidden]) button")].find((entry) => entry.textContent === label)!;

  it("decides a flow approval in the list and opens its images in the viewer", async () => {
    const card = approvalCard(4, { images: 2 });
    const answerApproval = vi.fn(), openFlow = vi.fn(), preview = vi.fn();
    await act(async () => root.render(<FilePreviewProvider open={preview}><TestBoard {...props} tickets={[card.ticket]} waiting={{ ...initialWaiting, known: true, cards: [card] }}
      openFlow={openFlow} actions={{ ...props.actions, answerApproval }} /></FilePreviewProvider>));
    expect(host.querySelector(".wb-card-meta")?.textContent).toContain("等你审批");
    await act(async () => host.querySelector<HTMLButtonElement>('.board-need[data-kind="approval"]')!.click());
    await act(async () => host.querySelectorAll<HTMLAnchorElement>(".flows-approval-images a")[1]!.click());
    expect(preview).toHaveBeenCalledWith([1, 2].map((index) => ({ name: `chart-${index}.png`, size: 10, mime: "image/png", url: `/api/tickets/4/approvals/${card.request.id}/images/${index - 1}` })), 1);
    await act(async () => host.querySelector<HTMLAnchorElement>(".approval-content")!.click());
    expect(openFlow).toHaveBeenCalledWith("00000000-0000-4000-8000-00000000f10e");
    await act(async () => button("批准").click());
    expect(answerApproval).toHaveBeenLastCalledWith(card.key, true, "");
  });

  it("decides an adoption approval in the list and links to the full plan", async () => {
    const card = adoptionCard(5);
    const answerApproval = vi.fn(), openTicket = vi.fn();
    await act(async () => root.render(<TestBoard {...props} tickets={[]} waiting={{ ...initialWaiting, known: true, cards: [card] }}
      openTicket={openTicket} actions={{ ...props.actions, answerApproval }} />));
    await act(async () => host.querySelector<HTMLButtonElement>(".board-need")!.click());
    expect(host.querySelector(".adoption-counts")?.textContent).toContain("删除 1 个");
    await act(async () => host.querySelector<HTMLAnchorElement>(".approval-content")!.click());
    expect(openTicket).toHaveBeenCalledWith(card.ticket, true);
    await act(async () => button("退回").click());
    expect(answerApproval).toHaveBeenLastCalledWith(card.key, false, "");
  });
});

it("opens a pending batch once across project filters and keeps its sibling lanes in the start plan", async () => {
  const start = vi.fn();
  const cards = [1, 2].map((id) => startCard(id, { ticket: { lane: { batch: "a001", late: false } } }));
  await act(async () => root.render(<TestBoard {...props} tickets={[]} repository={null} waiting={{ ...initialWaiting, known: true, cards }}
    actions={{ ...props.actions, start }} />));
  const prompts = host.querySelectorAll<HTMLButtonElement>('.board-need[data-kind="start"]');
  expect(prompts).toHaveLength(1);
  await act(async () => prompts[0]!.click());
  expect(host.querySelector(".wb-start-plan")?.textContent).toContain("工作 2");
  await act(async () => host.querySelector<HTMLButtonElement>(".wb-dialog .ui-button-variant-default")!.click());
  expect(start).toHaveBeenCalledWith(["start:1"], { "start:1": cards[0]!.fingerprint });
});

it("expands lanes, keeps the batch identity on moves and shows the integration result in history", async () => {
  const move = vi.spyOn(hubApi, "moveLane").mockResolvedValue({ ok: false, error: "conflict" });
  const batch = {
    code: "a001", number: 2, repository: "org/one", title: "整理记录", urgent: true,
    stage: "running" as const, blocked: false, finished: false, closer: null, deployment: null, deploymentState: null,
    commit: null, merged: 0, total: 1, lanes: [{ id: 1, title: "巡检", late: true, state: "working" as const, waits: [],
      issues: [{ number: 4, title: "核对", merged: false }], machine: "mini", engine: "codex" as const, update: "正在核对" }],
  };
  const board = { type: "board" as const, batches: [batch], work: [], deliveries: [] };
  await act(async () => root.render(<TestBoard {...props} board={board} />));
  await act(async () => host.querySelector<HTMLButtonElement>(".batch-row")!.click());
  expect(host.querySelector(".batch-detail")?.textContent).toContain("正在核对");
  await act(async () => root.render(<TestBoard {...props} board={{ ...board, batches: [{ ...batch,
    lanes: [{ ...batch.lanes[0]!, state: "waiting", waitingBatches: ["abc123"] }] }] }} />));
  expect(host.querySelector(".batch-lane")?.textContent).toContain("等批次 abc123 合并到默认分支");
  await act(async () => host.querySelector<HTMLButtonElement>(".batch-move")!.click());
  expect(move).toHaveBeenCalledWith(1, "a001");
  expect(host.querySelector(".batch-lane [role=alert]")?.textContent).toContain("移动失败");
  await act(async () => root.render(<TestBoard {...props} board={{ ...board, batches: [{ ...batch, finished: true,
    commit: "aabbccdd0011", stage: "deployed", merged: 1, lanes: [{ ...batch.lanes[0]!, state: "merged" }] }] }} />));
  expect(host.querySelector(".batch-row")).toBeNull();
  expect(host.querySelector<HTMLDetailsElement>(".board-history")?.open).toBe(false);
  expect(host.querySelector(".past-batch")?.textContent).toMatch(/aabbccdd.*已上线.*#4 核对/);
});
