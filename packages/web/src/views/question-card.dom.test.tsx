import type { QuestionEntry, StreamEntry } from "@super-agent2/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hubApi } from "../hub/api.js";
import { initialTopicStream } from "../live/topic-stream.js";
import { TopicStream } from "./ConversationView.js";
import { QuestionCard } from "./QuestionCard.js";

const card: QuestionEntry = { id: "card", conversation: "topic", seq: 1, at: 1, kind: "question", turn: "turn", answer: null, questions: [
  { id: "first", prompt: "选择范围", required: true, multiple: false, options: [{ id: "a", label: "甲", recommended: true }, { id: "b", label: "乙" }] },
  { id: "second", prompt: "选择附加项", required: false, multiple: true, options: [{ id: "x", label: "一" }, { id: "y", label: "二", detail: "说明" }] },
] };

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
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

async function typeAnswer(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => host.querySelector<HTMLInputElement>('input[type="radio"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>(".question-prompt-footer button.ui-button-variant-default")!.click());
}

describe("question cards", () => {
  it("shows all questions, options and text fields together with one submit", () => {
    const html = renderToStaticMarkup(<QuestionCard entry={card} />);
    expect(html).toContain("选择范围");
    expect(html).toContain("选择附加项");
    expect(html).toContain("说明");
    expect(html).toContain("建议");
    expect(html.match(/补充说明或自定义回答…/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html.match(/>提交<\/button>/g)).toHaveLength(1);
  });

  it("uses OpenBot's question prompt with lettered options and marks the chosen one", async () => {
    await act(async () => root.render(<QuestionCard entry={card} />));
    const groups = [...host.querySelectorAll(".question-prompt-options")];
    expect(groups.map((group) => group.getAttribute("role"))).toEqual(["radiogroup", "group"]);
    const letters = (group: Element) => [...group.querySelectorAll(".question-prompt-letter")].map((letter) => letter.textContent);
    expect(letters(groups[0]!)).toEqual(["A", "B", "C"]);
    expect(letters(groups[1]!)).toEqual(["A", "B", "C"]);
    expect(groups[0]!.lastElementChild?.matches(".question-prompt-custom")).toBe(true);
    const first = groups[0]!.querySelector(".question-prompt-option")!;
    expect(first.hasAttribute("data-checked")).toBe(false);
    await act(async () => first.querySelector<HTMLInputElement>("input")!.click());
    expect(first.hasAttribute("data-checked")).toBe(true);
    expect(host.querySelector(".question-prompt-footer .question-prompt-pill")?.textContent).toBe("提交");
  });

  it("dismisses without answering and keeps the prompts visible", async () => {
    const dismiss = vi.spyOn(hubApi, "dismissQuestion").mockResolvedValue({ ok: true, value: { ...card, answer: { kind: "dismissed", at: 2 } } });
    await act(async () => root.render(<QuestionCard entry={card} />));
    await typeAnswer(host.querySelector(".question-prompt-custom-input")!, "Draft");
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="跳过这个问题"]')!.click());
    expect(localStorage.length).toBe(0);
    expect(dismiss).toHaveBeenCalledWith(card.conversation, card.id);
    expect(host.textContent).toContain("选择范围");
    expect(host.querySelector('[role="status"]')?.textContent).toBe("你已跳过这个问题");
    expect(host.querySelector("input, button")).toBeNull();
  });

  it("keeps notes and choices highlighted and submits both in either editing order", async () => {
    const answer = vi.spyOn(hubApi, "answerQuestions").mockResolvedValue({ ok: false, error: "network" });
    await act(async () => root.render(<QuestionCard entry={card} />));
    const radio = host.querySelector<HTMLInputElement>('input[type="radio"]')!;
    const fields = host.querySelectorAll<HTMLInputElement>(".question-prompt-custom-input");
    await act(async () => radio.click());
    await typeAnswer(fields[0]!, "只改首页");
    expect(radio.checked).toBe(true);
    expect(radio.disabled).toBe(false);
    await typeAnswer(fields[1]!, "分开提交");
    for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) await act(async () => box.click());
    expect(host.querySelectorAll(".question-prompt-option[data-checked]")).toHaveLength(5);
    await act(async () => host.querySelector<HTMLButtonElement>(".question-prompt-footer button.ui-button-variant-default")!.click());
    expect(answer).toHaveBeenCalledWith(card.conversation, card.id, [
      { question: "first", options: ["a"], text: "只改首页" },
      { question: "second", options: ["x", "y"], text: "分开提交" },
    ]);
  });

  it("can clear a radio selection and submit just the typed answer", async () => {
    const answer = vi.spyOn(hubApi, "answerQuestions").mockResolvedValue({ ok: false, error: "network" });
    await act(async () => root.render(<QuestionCard entry={card} />));
    const button = host.querySelector<HTMLButtonElement>(".question-prompt-footer button.ui-button-variant-default")!;
    expect(button.disabled).toBe(true);
    await act(async () => host.querySelector<HTMLInputElement>('input[type="radio"]')!.click());
    await typeAnswer(host.querySelector<HTMLInputElement>(".question-prompt-custom-input")!, "自己写");
    await act(async () => host.querySelector<HTMLButtonElement>("fieldset button")!.click());
    await act(async () => button.click());
    expect(answer).toHaveBeenCalledWith(card.conversation, card.id, [
      { question: "first", options: [], text: "自己写" }, { question: "second", options: [], text: "" },
    ]);
  });

  it("removes the question and its topic label as soon as the submit succeeds", async () => {
    const answer = vi.spyOn(hubApi, "answerQuestions").mockResolvedValue({ ok: true, value: { entry: {
      id: "answer", conversation: card.conversation, seq: 2, at: card.at, kind: "owner", text: "选择范围：甲", attachments: [], taken: false,
    } } });
    const item: StreamEntry = { position: 1, entry: card, topic: { id: card.conversation, title: "Topic", repository: "owner/repo" } };
    await act(async () => root.render(<TopicStream streamKey="code" state={null} stream={{ ...initialTopicStream, entries: [item] }} scope={{ kind: "code" }} list={[]} online now={card.at}
      following={{ current: true }} hrefOf={() => "#"} open={() => undefined} loadOlder={() => undefined} selectQuote={() => undefined} move={async () => false} openEdit={() => undefined} />));
    expect(host.querySelector("[data-entry=card] .topic-label")?.textContent).toContain("Topic");
    await submit();
    expect(answer).toHaveBeenCalledWith(card.conversation, card.id, [{ question: "first", options: ["a"], text: "" }, { question: "second", options: [], text: "" }]);
    expect(localStorage.length).toBe(0);
    expect(host.querySelector("[data-entry=card]")).toBeNull();
    expect(host.querySelector(".day")).toBeNull();
  });

  it("shows the error and keeps the selected answer available for retry", async () => {
    vi.spyOn(hubApi, "answerQuestions").mockResolvedValue({ ok: false, error: "network" });
    await act(async () => root.render(<QuestionCard entry={card} />));
    await submit();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("提交失败，请刷新后重试");
    expect(host.querySelector<HTMLInputElement>('input[type="radio"]')?.checked).toBe(true);
    expect(host.querySelector<HTMLButtonElement>(".question-prompt-footer button.ui-button-variant-default")?.disabled).toBe(false);
  });

  it("replaces a pending question in the stream with a read-only card and its withdrawal reason", async () => {
    const render = (entry: QuestionEntry) => {
      const item: StreamEntry = { position: 1, entry, topic: { id: entry.conversation, title: "Topic", repository: "owner/repo" } };
      return root.render(<TopicStream streamKey="code" state={null} stream={{ ...initialTopicStream, entries: [item] }} scope={{ kind: "code" }} list={[]} online now={entry.at}
        following={{ current: true }} hrefOf={() => "#"} open={() => undefined} loadOlder={() => undefined} selectQuote={() => undefined} move={async () => false} openEdit={() => undefined} />);
    };
    await act(async () => render(card));
    expect(host.querySelector("[data-entry=card] fieldset")).not.toBeNull();
    await act(async () => render({ ...card, answer: { kind: "dismissed", at: 2 } }));
    expect(host.querySelector("[data-entry=card] [role=status]")?.textContent).toBe("你已跳过这个问题");
    await act(async () => render({ ...card, answer: { kind: "withdrawn", reason: "范围已经确定", at: 2 } }));
    const withdrawn = host.querySelector("[data-entry=card] .question-card--withdrawn");
    expect(withdrawn?.textContent).toContain("选择范围");
    expect(withdrawn?.querySelector('[role="status"]')?.textContent).toBe("已撤回：范围已经确定");
    expect(withdrawn?.querySelector("input, button")).toBeNull();
  });
});

it("shares a draft between live cards and clears it on withdrawal", async () => {
  await act(async () => root.render(<><QuestionCard entry={card} /><QuestionCard entry={card} board /></>));
  await typeAnswer(host.querySelector(".question-prompt-custom-input")!, "  in progress  ");
  await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(host.querySelector<HTMLInputElement>(".wb-question .question-prompt-custom-input")?.value).toBe("  in progress  ");
  expect(host.querySelector<HTMLInputElement>('.wb-question input[type="checkbox"]')?.checked).toBe(true);
  expect(localStorage.length).toBe(1);
  await act(async () => root.render(<QuestionCard entry={{ ...card, answer: { kind: "withdrawn", reason: "Done", at: 2 } }} />));
  expect(localStorage.length).toBe(0);
});
