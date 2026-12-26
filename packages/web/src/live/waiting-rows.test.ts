import type { BoardBatch, Conversation, QuestionEntry } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { approvalCard, holdCard, startCard, stuckCard, ticket, verification } from "./fixtures.js";
import { initialWaiting } from "./waiting.js";
import { waitingFlows, waitingRows } from "./waiting-rows.js";

const question = (id: string, at: number): QuestionEntry => ({
  id, conversation: "topic", seq: 1, at, kind: "question", turn: "turn", answer: null,
  questions: [{ id: "choice", prompt: "选择记录", required: true, multiple: false, options: [{ id: "archive", label: "归档记录" }] }],
});
const topic: Conversation = { id: "topic", title: "巡检", state: "idle", topicState: "active", repository: null, provider: null, createdAt: 1, updatedAt: 1, pendingQuestions: [question("old", 10), question("new", 3_000)] };
const batch: BoardBatch = {
  code: "a001", number: 1, repository: "org/one", title: "整理", urgent: false, stage: "running", blocked: true, finished: false, closer: null, deployment: null, deploymentState: null,
  commit: null, merged: 0, total: 1, lanes: [{ id: 30, title: "巡检", late: false, state: "stuck", waits: [], issues: [], machine: null, engine: null, update: null }],
};

describe("waitingRows", () => {
  it("puts a held command first, then questions and approvals, stuck work and starts", () => {
    const waiting = { ...initialWaiting, known: true, cards: [startCard(1), startCard(2), startCard(3), stuckCard(4), approvalCard(5), holdCard("a1")] };
    expect(waitingRows({ waiting, tickets: [], topics: [topic] }).map((row) => row.key)).toEqual([
      "hold:a1", "question:new", approvalCard(5).key, "question:old", "stuck:4-40000", "start:1", "start:2", "start:3",
    ]);
  });

  it("counts one row for a batch, leaves out work that cannot start, and adds failed checks and blocked batches", () => {
    const lane = { batch: "b001", late: false };
    const waiting = { ...initialWaiting, known: true, cards: [startCard(1, { ticket: { lane } }), startCard(2, { ticket: { lane } }), startCard(3, { startable: false })] };
    const failed = ticket(9, { state: "verifying", verification: verification({ state: "failed" }) });
    expect(waitingRows({ waiting, tickets: [failed], batches: [batch] }).map((row) => row.key)).toEqual(["check:9", "batch:a001", "start:1"]);
  });

  it("leaves out answered questions and names the flows that wait", () => {
    const waiting = { ...initialWaiting, known: true, cards: [approvalCard(5)] };
    expect(waitingRows({ waiting, tickets: [], topics: [topic], submitted: new Set(["old", "new"]) }).map((row) => row.kind)).toEqual(["approval"]);
    expect([...waitingFlows(waiting)]).toEqual(["00000000-0000-4000-8000-00000000f10e"]);
  });
});
