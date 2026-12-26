import type { Conversation, ConversationEntry, OwnerEntry, QuestionEntry, ServerMessage, ToolEntry, Turn } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { type ConversationState, emptyConversation, isWorking, openWindow, receive, receiveOwn, shownEntries } from "./conversation.js";

const id = "c1";

function conversation(fields: Partial<Conversation> = {}): Conversation {
  return { id, title: "t", state: "idle", topicState: "active", repository: null, provider: null, createdAt: 1, updatedAt: 1, ...fields };
}

function turn(fields: Partial<Turn> = {}): Turn {
  return { id: "t1", conversation: id, provider: "claude", model: "m", state: "running", reason: null, startedAt: 10, endedAt: null, ...fields };
}

function owner(seq: number, fields: Partial<OwnerEntry> = {}): OwnerEntry {
  return { id: `o${seq}`, conversation: id, seq, at: seq, kind: "owner", text: "hi", attachments: [], taken: true, ...fields };
}

function textEntry(seq: number, text: string, turnId = "t1"): ConversationEntry {
  return { id: `x${seq}`, conversation: id, seq, at: seq, kind: "text", turn: turnId, text };
}

function tool(seq: number, fields: Partial<ToolEntry> = {}): ConversationEntry {
  return { id: `k${seq}`, conversation: id, seq, at: seq, kind: "tool", turn: "t1", name: "run_command", input: "ls", output: "", state: "running", ...fields };
}

function apply(state: ConversationState, ...messages: ServerMessage[]): ConversationState {
  return messages.reduce(receive, state);
}

const entry = (value: ConversationEntry): ServerMessage => ({ type: "entry", entry: value });
const delta = (entryId: string, text: string, field: "text" | "output" = "text"): ServerMessage => ({ type: "delta", conversation: id, entry: entryId, field, text });

function texts(state: ConversationState): string[] {
  return state.entries.map((value) => (value.kind === "tool" ? `${value.id}:${value.output}` : value.kind === "question" || value.kind === "chains" ? value.id : `${value.id}:${value.text}`));
}

describe("receive", () => {
  it("grows a text entry delta by delta", () => {
    const state = apply(emptyConversation(id), entry(textEntry(2, "我")), delta("x2", "来"), delta("x2", "查"));
    expect(texts(state)).toEqual(["x2:我来查"]);
  });

  it("takes a whole entry as it is, so a snapshot after deltas neither loses nor repeats text", () => {
    const state = apply(emptyConversation(id), entry(textEntry(2, "ab")), delta("x2", "c"), entry(textEntry(2, "abc")), delta("x2", "d"));
    expect(texts(state)).toEqual(["x2:abcd"]);
  });

  it("ignores a delta for an entry it has not seen", () => {
    const state = apply(emptyConversation(id), delta("x9", "lost"));
    expect(state.entries).toEqual([]);
  });

  it("keeps entries in the hub's order whatever order they arrive in", () => {
    const state = apply(emptyConversation(id), entry(textEntry(3, "c")), entry(owner(1)), entry(tool(2)));
    expect(state.entries.map((value) => value.seq)).toEqual([1, 2, 3]);
  });

  it("ignores what belongs to another conversation", () => {
    const other = { ...textEntry(1, "x"), conversation: "c2" };
    const start = emptyConversation(id);
    const state = apply(
      start,
      entry(other),
      { type: "delta", conversation: "c2", entry: "x1", field: "text", text: "y" },
      { type: "turn", turn: turn({ conversation: "c2" }) },
      { type: "conversation", conversation: conversation({ id: "c2" }) },
      { type: "brain", brain: { linked: true, model: null } },
    );
    expect(state).toBe(start);
  });

  it("keeps a finished turn finished when a late running copy arrives", () => {
    const done = turn({ state: "completed", endedAt: 20 });
    const state = apply(emptyConversation(id), { type: "turn", turn: done }, { type: "turn", turn: turn() });
    expect(state.turns).toEqual([done]);
  });

  it("takes the newest conversation", () => {
    const state = apply(
      emptyConversation(id),
      { type: "conversation", conversation: conversation({ state: "working", updatedAt: 5 }) },
      { type: "conversation", conversation: conversation({ state: "idle", updatedAt: 4 }) },
    );
    expect(state.conversation?.state).toBe("working");
  });
});

describe("a loaded window", () => {
  const question = (seq: number, fields: Partial<QuestionEntry> = {}): QuestionEntry => ({
    id: `q${seq}`, conversation: id, seq, at: seq, kind: "question", turn: "t0", answer: null,
    questions: [{ id: "scope", prompt: "Which scope?", required: true, multiple: false, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }], ...fields,
  });
  const opened = openWindow({ conversation: conversation(), turns: [turn()], entries: [owner(10), textEntry(11, "a")], pending: [question(3)], before: 10 });
  const seqs = (state: ConversationState) => shownEntries(state).map((value) => value.seq);

  it("shows pending cards from before the window above it, and follows their changes", () => {
    expect(seqs(opened)).toEqual([3, 10, 11]);
    const answered = apply(opened, entry(question(3, { answer: { kind: "dismissed", at: 20 } })));
    expect(shownEntries(answered)[0]).toMatchObject({ id: "q3", answer: { kind: "dismissed" } });
    expect(answered.entries).toBe(opened.entries);
  });

  it("ignores changes to other entries before the window", () => {
    expect(apply(opened, entry(owner(4)))).toBe(opened);
  });

  it("puts an older page first and shows a pending card once it is loaded in its place", () => {
    const page: ServerMessage = {
      type: "topic.page", conversation: id, through: 10, turns: [turn({ id: "t0", state: "completed", startedAt: 1, endedAt: 2 })],
      entries: [owner(2), question(3), owner(4)], before: 2,
    };
    const state = apply({ ...opened, loading: true }, page);
    expect(seqs(state)).toEqual([2, 3, 4, 10, 11]);
    expect(state).toMatchObject({ before: 2, loading: false, turns: [{ id: "t0" }, { id: "t1" }] });
    expect(apply(state, page)).toBe(state);
  });
});

describe("receiveOwn", () => {
  it("adds the owner's message once, whichever of the answer and the socket comes first", () => {
    const sent = owner(4, { taken: false });
    const first = receiveOwn(apply(emptyConversation(id), entry(sent)), sent);
    expect(first.entries).toHaveLength(1);
    const taken = apply(emptyConversation(id), entry({ ...sent, taken: true }));
    const late = receiveOwn(taken, sent);
    expect(late.entries).toEqual([{ ...sent, taken: true }]);
    const early = apply(receiveOwn(emptyConversation(id), sent), entry({ ...sent, taken: true }));
    expect(early.entries).toEqual([{ ...sent, taken: true }]);
  });
});
