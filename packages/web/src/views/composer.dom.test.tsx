import { readTray, replaceGroup, type ImageGroup, type PageGroup } from "../live/annotations.js";
import { text } from "@super-agent2/catalog";
import type { Conversation, StreamPreview } from "@super-agent2/protocol";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dailyScope } from "../live/topic-scope.js";
import { TopicComposer } from "./ConversationView.js";

const now = new Date("2026-11-18T12:00:00Z");
const first: Conversation = {
  id: "first", title: "First topic", repository: null, state: "idle", topicState: "active",
  provider: null, createdAt: now.getTime(), updatedAt: now.getTime(),
};
const second: Conversation = { ...first, id: "second", title: "Another topic" };
const archived: Conversation = { ...first, id: "archived", topicState: "archived" };
const merging: Conversation = { ...first, id: "merging", mergePending: true };
const system: Conversation = { ...first, id: "system", system: true };

const proposal = (topic: Conversation | null): StreamPreview => ({
  title: topic?.title ?? null,
  proposal: {
    candidates: 2, shadow: null, fallback: "model not configured",
    decided: { configuration: "bigram", rule: topic === null ? "d" : "b", topic: topic?.id ?? null, best: null, bestScore: null, runnerUpScore: null },
  },
});

type Props = ComponentProps<typeof TopicComposer>;
type Preview = NonNullable<Props["routing"]>["preview"];
const ignore = () => undefined;
const anyId = expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const field = () => host.querySelector("textarea")!;
const picker = () => host.querySelector("select")!;
const sendButton = () => host.querySelector<HTMLButtonElement>('[type="submit"]')!;

async function render(preview: Preview, send: Props["send"], props: Partial<Props> = {}) {
  await act(async () => root.render(<TopicComposer draftKey="scope:daily" working={false} canStop={false}
    stop={ignore} clearQuote={ignore} send={send} quote={undefined}
    routing={{ scope: dailyScope, status: "open", topics: [first, second, archived, merging, system], preview }} {...props} />));
}

async function type(value: string) {
  await act(async () => {
    const textarea = field();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
    textarea.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
}

async function choose(value: string) {
  await act(async () => {
    picker().value = value;
    picker().dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function requestPreview() {
  await act(async () => vi.runOnlyPendingTimersAsync());
}

async function submit() {
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

function enter(options: KeyboardEventInit = {}) {
  return field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...options }));
}

function lineBreak(options: InputEventInit = {}) {
  return field().dispatchEvent(new InputEvent("beforeinput", { inputType: "insertLineBreak", bubbles: true, cancelable: true, ...options }));
}

describe("list continuation in the composer", () => {
  it.each([
    ["1. a", "1. a\n2. "],
    ["- a", "- a\n- "],
    ["  * a", "  * a\n  * "],
    ["\t09) a", "\t09) a\n\t10) "],
    ["1. a\n2. ", "1. a\n"],
  ])("edits the current item and saves the new draft for %j", async (draft, expected) => {
    const preview = vi.fn<Preview>();
    const send = vi.fn<Props["send"]>();
    await render(preview, send, { routing: undefined });
    await type(draft);
    await act(async () => {
      field().setSelectionRange(draft.length, draft.length);
      expect(enter({ shiftKey: true })).toBe(true);
      expect(lineBreak()).toBe(false);
    });
    expect(field().value).toBe(expected);
    expect(field().selectionStart).toBe(expected.length);
    expect(send).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(preview, send, { routing: undefined });
    expect(field().value).toBe(expected);
  });

  it("keeps text after the caret and leaves ordinary line breaks to the browser", async () => {
    await render(vi.fn(), vi.fn(), { routing: undefined, phone: true });
    await type("Notes\n+ abc\nEnd");
    await act(async () => {
      field().setSelectionRange(5, 5);
      expect(lineBreak()).toBe(true);
      field().setSelectionRange(9, 10);
      expect(lineBreak({ inputType: "insertParagraph" })).toBe(false);
    });
    expect(field().value).toBe("Notes\n+ a\n+ c\nEnd");
    expect(field().selectionStart).toBe("Notes\n+ a\n+ ".length);
  });

  it("ignores IME confirmation and keeps desktop Enter for sending", async () => {
    const send = vi.fn<Props["send"]>().mockResolvedValue(true);
    await render(vi.fn(), send, { routing: undefined });
    await type("1. a");
    await act(async () => {
      field().setSelectionRange(4, 4);
      expect(enter({ isComposing: true })).toBe(true);
      expect(lineBreak({ isComposing: true })).toBe(true);
    });
    expect(field().value).toBe("1. a");
    expect(send).not.toHaveBeenCalled();
    await act(async () => expect(enter()).toBe(false));
    expect(send).toHaveBeenCalledWith("1. a", [], undefined, undefined, anyId);
  });
});

describe("stream composer destinations", () => {
  it("shows a debounced suggestion in the same control without disturbing focus or using an older response", async () => {
    const firstEdit = Promise.withResolvers<StreamPreview>();
    const secondEdit = Promise.withResolvers<StreamPreview>();
    const preview = vi.fn<Preview>()
      .mockResolvedValueOnce(proposal(first))
      .mockReturnValueOnce(firstEdit.promise)
      .mockReturnValueOnce(secondEdit.promise);
    await render(preview, async () => true);
    const select = picker();
    expect(select.hidden).toBe(true);
    field().focus();
    await requestPreview();
    expect(preview).toHaveBeenNthCalledWith(1, { scope: dailyScope, text: "", attachmentNames: [] }, expect.any(AbortSignal));
    expect(select.hidden).toBe(false);
    expect(select.options[select.selectedIndex]?.textContent).toBe(first.title);
    expect([...select.options].map(({ value }) => value)).toEqual([":new", first.id, second.id]);
    expect(select.options[0]?.textContent).toBe(text("conversation.newTopic"));

    await type("De");
    await type("Details");
    expect(preview).toHaveBeenCalledTimes(1);
    await requestPreview();
    expect(preview).toHaveBeenNthCalledWith(2, { scope: dailyScope, text: "Details", attachmentNames: [] }, expect.any(AbortSignal));
    expect(select.value).toBe(first.id);
    await type("More details");
    await requestPreview();
    expect(preview).toHaveBeenNthCalledWith(3, { scope: dailyScope, text: "More details", attachmentNames: [] }, expect.any(AbortSignal));
    await act(async () => secondEdit.resolve(proposal(null)));
    await act(async () => firstEdit.resolve(proposal(second)));
    expect(picker()).toBe(select);
    expect(select.value).toBe(":new");
    expect(select.options[select.selectedIndex]?.textContent).toBe(text("conversation.newTopic"));
    expect(document.activeElement).toBe(field());
  });

  it.each([first, null])("sends the visible suggestion while a later request is pending", async (destination) => {
    const preview = vi.fn<Preview>().mockResolvedValueOnce(proposal(destination)).mockReturnValueOnce(Promise.withResolvers<StreamPreview>().promise);
    const send = vi.fn<Props["send"]>().mockResolvedValue(true);
    await render(preview, send);
    await requestPreview();
    await type("Updated draft");
    await requestPreview();
    await submit();
    expect(send).toHaveBeenCalledWith("Updated draft", [], undefined, {
      ...(destination === null ? { newTopic: true } : { topic: destination.id }), proposal: proposal(destination).proposal,
    }, anyId);
  });

  it.each([second.id, ":new"])("keeps the picked destination %s through typing and a reload", async (destination) => {
    const preview = vi.fn<Preview>().mockResolvedValue(proposal(first));
    const send = vi.fn<Props["send"]>().mockResolvedValue(true);
    await render(preview, send);
    await requestPreview();
    await choose(destination);
    await type("More to say");
    await requestPreview();
    expect(preview).toHaveBeenCalledTimes(1);
    expect(picker().value).toBe(destination);
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(preview, send);
    await requestPreview();
    expect(preview).toHaveBeenCalledTimes(1);
    expect(field().value).toBe("More to say");
    expect(picker().value).toBe(destination);
    await submit();
    expect(send).toHaveBeenCalledWith("More to say", [], undefined, {
      ...(destination === ":new" ? { newTopic: true } : { topic: destination }), proposal: proposal(first).proposal,
    }, anyId);
    expect(field().value).toBe("");
  });

  it("sends an unassigned message when the first preview has yet to arrive", async () => {
    const preview = vi.fn<Preview>().mockReturnValue(Promise.withResolvers<StreamPreview>().promise);
    const send = vi.fn<Props["send"]>().mockResolvedValue(true);
    await render(preview, send);
    await type("Send without waiting");
    await requestPreview();
    expect(picker().hidden).toBe(true);
    expect(sendButton().disabled).toBe(false);
    await submit();
    expect(send).toHaveBeenCalledWith("Send without waiting", [], undefined, undefined, anyId);
  });

  it("keeps the draft and asks for a fresh preview after a stale topic is refused, and can send before it arrives", async () => {
    const fresh = Promise.withResolvers<StreamPreview>();
    const preview = vi.fn<Preview>().mockResolvedValueOnce(proposal(first)).mockReturnValue(fresh.promise);
    const send = vi.fn<Props["send"]>().mockResolvedValueOnce("stale").mockResolvedValueOnce("stale").mockResolvedValue(true);
    await render(preview, send);
    await requestPreview();
    await choose(second.id);
    await type("Keep this draft");
    await submit();
    expect(field().value).toBe("Keep this draft");
    expect(sendButton().disabled).toBe(false);
    await requestPreview();
    expect(preview).toHaveBeenLastCalledWith({ scope: dailyScope, text: "Keep this draft", attachmentNames: [] }, expect.any(AbortSignal));
    await submit();
    expect(send).toHaveBeenLastCalledWith("Keep this draft", [], undefined, undefined, anyId);
    await requestPreview();
    await act(async () => fresh.resolve(proposal(null)));
    await submit();
    expect(send).toHaveBeenLastCalledWith("Keep this draft", [], undefined, { newTopic: true, proposal: proposal(null).proposal }, anyId);
  });

  it("keeps quoted replies and topic messages on the direct send path", async () => {
    const preview = vi.fn<Preview>();
    const send = vi.fn<Props["send"]>().mockResolvedValue(true);
    await render(preview, send, { quote: { id: "quoted", text: "Previous message" } });
    await type("A reply");
    await requestPreview();
    expect(preview).not.toHaveBeenCalled();
    expect(picker()).toBeNull();
    await submit();
    expect(send).toHaveBeenLastCalledWith("A reply", [], "quoted", undefined, anyId);
    await render(preview, send, { routing: undefined });
    await type("Inside the topic");
    await submit();
    expect(send).toHaveBeenLastCalledWith("Inside the topic", [], undefined, undefined, anyId);
  });

  it("aborts a preview when the draft changes, when sending and when the composer goes away", async () => {
    const signals: AbortSignal[] = [];
    const preview = vi.fn<Preview>((_request, signal) => {
      signals.push(signal!);
      return Promise.withResolvers<StreamPreview>().promise;
    });
    await render(preview, async () => true);
    await type("First");
    await requestPreview();
    expect(signals.map(({ aborted }) => aborted)).toEqual([false]);
    await type("First and more");
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    await requestPreview();
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, false]);
    await submit();
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, true]);
    await requestPreview();
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, true, false]);
    await act(async () => root.unmount());
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, true, true]);
    root = createRoot(host);
  });

  it("keeps the draft and its id after a send that gets no answer, sends the same id again after a reload, and a new one for a changed draft", async () => {
    const preview = vi.fn<Preview>().mockReturnValue(Promise.withResolvers<StreamPreview>().promise);
    const send = vi.fn<Props["send"]>().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
    await render(preview, send);
    await type("Did this arrive?");
    await submit();
    expect(field().value).toBe("Did this arrive?");
    expect(sendButton().disabled).toBe(false);
    expect(sendButton().classList.contains("is-busy")).toBe(false);
    const first = send.mock.lastCall?.[4];
    expect(first).toEqual(anyId);
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(preview, send);
    expect(field().value).toBe("Did this arrive?");
    await submit();
    expect(send.mock.lastCall?.[4]).toBe(first);
    await type("Did this arrive at all?");
    await submit();
    const changed = send.mock.lastCall?.[4];
    expect(changed).toEqual(anyId);
    expect(changed).not.toBe(first);
    expect(field().value).toBe("");
    await type("Did this arrive at all?");
    await submit();
    expect(send.mock.lastCall?.[4]).not.toBe(changed);
  });
});

it("retries an annotated message with the same originals, PNGs and send id, clearing only after success", async () => {
  const send = vi.fn<Props["send"]>().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const draftKey = "topic:annotated";
  const first: ImageGroup = { kind: "image", source: "one", name: "one.png", mime: "image/png", width: 100, height: 50,
    original: "a".repeat(32), png: "b".repeat(32), marks: [{ tool: "rect", points: [{ x: 0, y: 5 }, { x: 15, y: 20 }], number: 1, note: "Move" }] };
  const second: ImageGroup = { ...first, name: "two.png", source: "two", original: "c".repeat(32), png: "d".repeat(32), marks: [{ ...first.marks[0]!, number: 2 }] };
  replaceGroup(draftKey, first);
  replaceGroup(draftKey, second);
  const page: PageGroup = { kind: "page", source: "page:/plan", name: "plan.html", url: "/plan", marks: [
    { kind: "element", tag: "h1", selector: "#title", label: "Plan", number: 3, note: "Enlarge", box: { x: 0, y: 140, w: 80, h: 24 } },
    { kind: "region", number: 4, note: "Tighten", box: { x: 4, y: 190, w: 56, h: 30 } },
  ] };
  replaceGroup(draftKey, page);
  const preview = vi.fn<Preview>();
  await render(preview, send, { routing: undefined, draftKey });
  expect(sendButton().disabled).toBe(false);
  await type("Review");
  await submit();
  expect(send).toHaveBeenCalledTimes(1);
  expect(readTray(draftKey)).toEqual([first, second, page]);
  const args = send.mock.calls[0]!;
  expect(args[0]).toBe("Review\n\n图片 one.png（100×50）\n1. 框 x=0,y=5,w=15,h=15 — Move\n\n图片 two.png（100×50）\n2. 框 x=0,y=5,w=15,h=15 — Move\n\n页面 plan.html（/plan）\n3. 元素 h1「Plan」 选择器 #title · x=0,y=140,w=80,h=24 — Enlarge\n4. 区域 x=4,y=190,w=56,h=30 — Tighten");
  expect(args[1]).toEqual([first.original, first.png, second.original, second.png]);
  expect(args[4]).toEqual(anyId);
  await submit();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(args);
  expect(readTray(draftKey)).toEqual([]);
  expect(host.querySelector(".ann-pill")).toBeNull();
});

describe("composer layout", () => {
  const form = () => host.querySelector("form.composer")!;

  it("is OpenBot's single-row pill inside a topic and a card with a toolbar row when routing or quoting", async () => {
    const send = vi.fn<Props["send"]>().mockResolvedValue(true);
    await render(vi.fn<Preview>(), send, { routing: undefined, draftKey: "topic:first" });
    expect(form().getAttribute("data-compact")).toBe("true");
    expect(field().closest(".composer-input-label")?.parentElement).toBe(form());
    expect(field().classList.contains("composer-editor-surface")).toBe(true);
    expect(form().querySelector(".composer-toolbar > .composer-button")).not.toBeNull();
    expect(form().querySelector(".composer-toolbar > .composer-primary-actions > .composer-send")).not.toBeNull();
    await render(vi.fn<Preview>(), send, { routing: undefined, draftKey: "topic:first", quote: { id: "quoted", text: "Previous message" } });
    expect(form().hasAttribute("data-compact")).toBe(false);
    await render(vi.fn<Preview>(), send);
    expect(form().hasAttribute("data-compact")).toBe(false);
  });

  it("turns its one primary control into 停止 only while the brain works on an empty draft", async () => {
    const stop = vi.fn();
    await render(vi.fn<Preview>(), vi.fn<Props["send"]>().mockResolvedValue(true), { routing: undefined, draftKey: "topic:first", working: true, canStop: true, stop });
    const halt = host.querySelector<HTMLButtonElement>(".composer-primary-actions > .composer-stop")!;
    expect(halt.getAttribute("aria-label")).toBe(text("composer.stop"));
    expect(host.querySelector(".composer-send")).toBeNull();
    await act(async () => halt.click());
    expect(stop).toHaveBeenCalledTimes(1);
    await type("One more thing");
    expect(host.querySelector(".composer-stop")).toBeNull();
    expect(sendButton().disabled).toBe(false);
  });

  it("gives a wrapped draft its own row on a narrow composer until the draft is emptied", async () => {
    let composerWidth = 360;
    const sizes = [
      [HTMLFormElement.prototype, "offsetWidth", () => composerWidth],
      [HTMLTextAreaElement.prototype, "clientWidth", () => 120],
      [HTMLTextAreaElement.prototype, "clientHeight", () => 28],
      [HTMLTextAreaElement.prototype, "scrollHeight", function (this: HTMLTextAreaElement) { return this.value.includes("\n") ? 48 : 28; }],
    ] as const;
    for (const [target, name, get] of sizes) Object.defineProperty(target, name, { configurable: true, get });
    try {
      const send = vi.fn<Props["send"]>().mockResolvedValue(true);
      const stacked = () => form().hasAttribute("data-stacked");
      await render(vi.fn<Preview>(), send, { routing: undefined, draftKey: "topic:first", phone: true });
      await type("One line");
      expect(stacked()).toBe(false);
      await type("First line\nSecond line");
      expect(stacked()).toBe(true);
      await type("First line");
      expect(stacked()).toBe(true);
      await type("");
      expect(stacked()).toBe(false);
      await type("First line\nSecond line");
      await submit();
      expect(field().value).toBe("");
      expect(stacked()).toBe(false);
      composerWidth = 700;
      await type("First line\nSecond line");
      expect(stacked()).toBe(false);
    } finally {
      for (const [target, name] of sizes) Reflect.deleteProperty(target, name);
    }
  });

  it("keeps the phone composer compact and saves the header's destination with the draft", async () => {
    const destinationSlot = document.createElement("header");
    const preview = vi.fn<Preview>().mockResolvedValue(proposal(first));
    const send = vi.fn<Props["send"]>().mockResolvedValue(true);
    const props = { phone: true, destinationSlot };
    await render(preview, send, props);
    host.prepend(destinationSlot);
    await requestPreview();
    expect(form().getAttribute("data-compact")).toBe("true");
    expect(form().querySelector("select")).toBeNull();
    const trigger = () => destinationSlot.querySelector<HTMLButtonElement>(".phone-destination")!;
    expect(trigger().textContent).toBe(first.title);
    await act(async () => trigger().click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) => item.textContent === second.title)!;
    await act(async () => option.click());
    expect(trigger().textContent).toBe(second.title);
    await type("First line\nSecond line\nThird line");
    await act(async () => root.render(null));
    await render(preview, send, props);
    expect(field().value).toBe("First line\nSecond line\nThird line");
    expect(trigger().textContent).toBe(second.title);
    await submit();
    expect(send).toHaveBeenCalledExactlyOnceWith("First line\nSecond line\nThird line", [], undefined, { topic: second.id, proposal: proposal(first).proposal }, anyId);
    expect(field().value).toBe("");
    expect(form().getAttribute("data-compact")).toBe("true");
  });
});

it("uses the topic's model until the draft selects another model, effort or Default", async () => {
  const send = vi.fn<Props["send"]>().mockResolvedValue(false);
  const initial = { provider: "gpt" as const, model: "gpt-6.3-astra", effort: "high" };
  await render(async () => undefined, send, {
    routing: undefined, topicChoice: initial,
    brain: { linked: true, order: ["gpt"], providers: [{
      ...initial, available: true, until: null,
      models: [{ id: initial.model, efforts: ["medium", "high", "ultra"] }, { id: "automatic", efforts: [] }],
    }] },
  });
  const click = async (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
  const level = () => host.querySelector<HTMLInputElement>(".brain-slider input");
  expect(host.querySelector(".brain-pill")?.textContent).toContain("GPT-6.3 Astra");
  expect(level()?.value).toBe("1");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(level(), "2");
    level()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await type("Try the next level");
  await submit();
  expect(send.mock.lastCall?.[5]).toEqual({ ...initial, effort: "ultra" });
  await click(".brain-levels button");
  await submit();
  expect(send.mock.lastCall?.[5]).toBeNull();
  await click(".brain-model-name");
  expect(host.querySelector(".brain-model-options [aria-pressed=true]")?.textContent).toContain(text("composer.default"));
  await click(".brain-model-options [role=group] button:last-child");
  expect(level()).toBeNull();
  await submit();
  expect(send.mock.lastCall?.[5]).toEqual({ provider: "gpt", model: "automatic", effort: "" });
});

it("offers only the levels the owner has for each provider and keeps a hidden saved level as the current value", async () => {
  const send = vi.fn<Props["send"]>().mockResolvedValue(false);
  const astra = { id: "gpt-6.3-astra", efforts: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"] };
  const opus = { id: "claude-opus-5-6", efforts: ["low", "medium", "high", "xhigh", "max"] };
  const brain = { linked: true, order: ["gpt" as const, "claude" as const], providers: [
    { provider: "gpt" as const, model: astra.id, effort: "high", available: true, until: null, models: [astra] },
    { provider: "claude" as const, model: opus.id, effort: "high", available: true, until: null, models: [opus] },
  ] };
  await render(async () => undefined, send, { routing: undefined, brain });
  const stops = () => host.querySelectorAll(".brain-stops i").length;
  const slider = () => host.querySelector<HTMLInputElement>(".brain-slider input");
  expect(stops()).toBe(5);
  expect(slider()?.max).toBe("4");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), "3");
    slider()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.querySelector(".brain-pill")?.textContent).toContain("Extra High");
  await act(async () => host.querySelector<HTMLButtonElement>(".brain-model-name")!.click());
  await act(async () => host.querySelector<HTMLButtonElement>(".brain-model-options [role=group]:last-child button")!.click());
  expect(stops()).toBe(5);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), "3");
    slider()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.querySelector(".brain-pill")?.textContent).toContain("Extra");
  expect(host.querySelector(".brain-pill")?.textContent).not.toContain("Extra High");
});

it("keeps a topic's saved level that the owner hides as its current value", async () => {
  const send = vi.fn<Props["send"]>().mockResolvedValue(false);
  const astra = { id: "gpt-6.3-astra", efforts: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"] };
  const brain = { linked: true, order: ["gpt" as const], providers: [
    { provider: "gpt" as const, model: astra.id, effort: "high", available: true, until: null, models: [astra] },
  ] };
  await render(async () => undefined, send, { routing: undefined, topicChoice: { provider: "gpt", model: astra.id, effort: "persistent" }, brain });
  expect(host.querySelectorAll(".brain-stops i")).toHaveLength(6);
  expect(host.querySelector(".brain-pill")?.textContent).toContain("Persistent");
  await type("Carry on");
  await submit();
  expect(send.mock.lastCall?.[5]).toBeUndefined();
});

it("shows as the default the model the next turn will use", async () => {
  const state = (provider: "gpt" | "claude", model: string, until: number | null, failed?: true) =>
    ({ provider, model, effort: "high", available: until === null, until, ...(failed ? { failed } : {}) });
  const brain = (gpt: number | null, claude: number | null, failed?: true) => ({ linked: true, order: ["gpt" as const, "claude" as const], providers: [
    state("gpt", "gpt-6.3-astra", gpt, failed), state("claude", "claude-opus-5-6", claude),
  ] });
  const pill = () => host.querySelector(".brain-pill")?.textContent;
  const send = vi.fn<Props["send"]>().mockResolvedValue(false);
  const later = Date.now() + 3_600_000;
  await render(async () => undefined, send, { routing: undefined, brain: brain(null, null, true) });
  expect(pill()).toContain("GPT-6.3 Astra");
  await render(async () => undefined, send, { routing: undefined, brain: brain(later, null) });
  expect(pill()).toContain("Claude Opus 5.6");
  await render(async () => undefined, send, { routing: undefined, brain: brain(later + 1, later) });
  expect(pill()).toContain("Claude Opus 5.6");
});

describe("edits during delivery", () => {
  it.each([
    ["First then more", " then more"],
    ["Replacement", "Replacement"],
    ["Edited First", "Edited First"],
  ])("keeps %s across a remount while awaiting the response", async (edited, expected) => {
    const result = Promise.withResolvers<boolean>();
    const send = vi.fn<Props["send"]>().mockReturnValue(result.promise);
    const preview = vi.fn<Preview>();
    await render(preview, send, { routing: undefined });
    await type("First");
    await submit();
    await act(async () => root.render(null));
    await render(preview, send, { routing: undefined });
    expect(sendButton().disabled).toBe(true);
    await type(edited);
    await act(async () => result.resolve(true));
    expect(field().value).toBe(expected);
    await act(async () => root.render(null));
    await render(preview, send, { routing: undefined });
    expect(field().value).toBe(expected);
  });
});
