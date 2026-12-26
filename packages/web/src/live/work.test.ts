import { adoptionDecisionText, type AdoptionPlan, type StoredWorkEvent } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { workEvent } from "./fixtures.js";
import { emptyLog, lastEventId, receiveWork } from "./work.js";

describe("a worker's log", () => {
  it("joins the text of one block as it is written", () => {
    const log = receiveWork(emptyLog(1), [
      workEvent(1, { kind: "text", block: "a", delta: "Reading " }),
      workEvent(2, { kind: "text", block: "a", delta: "the issue" }),
    ]);
    expect(log.attempts).toHaveLength(1);
    expect(log.attempts[0]?.items).toEqual([{ kind: "text", key: "1:text:a", at: 10_001, text: "Reading the issue" }]);
  });

  it("follows a command from its start to its end", () => {
    const started = receiveWork(emptyLog(1), [
      workEvent(1, { kind: "tool.started", call: "c1", name: "shell", input: '{"command":"pnpm test"}' }),
      workEvent(2, { kind: "tool.output", call: "c1", delta: "ok 1\n" }),
    ]);
    const item = { kind: "tool", key: "1:tool:c1", at: 10_001, name: "shell", input: '{"command":"pnpm test"}' };
    expect(started.attempts[0]?.items).toEqual([{ ...item, state: "running" }]);
    const done = receiveWork(started, [workEvent(3, { kind: "tool.finished", call: "c1", output: "ok 1\nok 2\n", ok: true })]);
    expect(done.attempts[0]?.items).toEqual([{ ...item, state: "done" }]);
    const failed = receiveWork(started, [workEvent(3, { kind: "tool.finished", call: "c1", output: null, ok: false })]);
    expect(failed.attempts[0]?.items).toEqual([{ ...item, state: "failed" }]);
  });

  it("gives the same log from pages read backwards as from the first event on, with nothing missing or doubled", () => {
    const id = "00000000-0000-4000-8000-0000000000a1";
    const plan: AdoptionPlan = { summary: { en: "One.", zh: "一。" }, workstreams: [{ id: "stone", name: "Stone", path: "02_Stone" }], moves: [], replaced: [], deletions: [], documents: [], sources: [], absolutePaths: [] };
    const counts = { files: 1, bytes: 3, moved: 1, unchanged: 0, replaced: 0, deleted: 0, deletedBytes: 0, documents: 0 };
    const events = [
      workEvent(1, { kind: "text", block: "a", delta: "First" }),
      workEvent(2, { kind: "tool.started", call: "c1", name: "shell", input: "pnpm test" }),
      workEvent(3, { kind: "failed", failure: "program", reason: "exit 1" }),
      workEvent(4, { kind: "tool.started", call: "c1", name: "shell", input: "pnpm check" }, { attempt: 2, seq: 1 }),
      workEvent(5, { kind: "tool.started", call: "c2", name: "read", input: "a.ts" }, { attempt: 2, seq: 2 }),
      workEvent(6, { kind: "adoption.plan", id, project: "local:met", counts, plan }, { attempt: 2, seq: 3 }),
      workEvent(7, { kind: "text", block: "b", delta: "Half " }, { attempt: 2, seq: 4 }),
      workEvent(8, { kind: "text", block: "b", delta: "done" }, { attempt: 2, seq: 5 }),
      workEvent(9, { kind: "message", id: "m1", from: "owner", text: adoptionDecisionText(id, { approved: true }), delivery: "steered" }, { attempt: 2, seq: 6 }),
      workEvent(10, { kind: "tool.finished", call: "c1", output: null, ok: true }, { attempt: 2, seq: 7 }),
      workEvent(11, { kind: "text", block: "c", delta: "Latest" }, { attempt: 2, seq: 8 }),
    ];
    const whole = receiveWork(emptyLog(1), events);
    for (let size = 1; size <= events.length; size += 1) {
      let log = emptyLog(1);
      for (let end = events.length; end > 0; end -= size) log = receiveWork(log, events.slice(Math.max(0, end - size), end));
      expect(log).toEqual(whole);
    }
    expect(whole.attempts[1]?.items.filter((item) => item.kind === "tool").map((item) => [item.input, item.state])).toEqual([["pnpm check", "done"], ["a.ts", "running"]]);
  });

  it("keeps the items it already has when an older page arrives", () => {
    const latest = receiveWork(emptyLog(1), [
      workEvent(5, { kind: "message", id: "m1", from: "owner", text: "Hi", delivery: "steered" }),
      workEvent(6, { kind: "delivered", text: "Hello", files: [{ name: "a.txt", size: 3, mediaType: "text/plain" }], report: { en: "Sent", zh: "交了" } }),
      workEvent(7, { kind: "text", block: "a", delta: "x" }, { attempt: 2, seq: 1 }),
    ]);
    const filled = receiveWork(latest, [workEvent(4, { kind: "text", block: "z", delta: "Earlier" })]);
    expect(filled.attempts[0]?.items).toHaveLength(3);
    expect(filled.attempts[0]?.items[1]).toBe(latest.attempts[0]?.items[0]);
    expect(filled.attempts[0]?.items[2]).toBe(latest.attempts[0]?.items[1]);
    expect(filled.attempts[1]).toBe(latest.attempts[1]);
  });

  it("keeps messages, the ending and each attempt apart", () => {
    const log = receiveWork(emptyLog(1), [
      workEvent(1, { kind: "message", id: "m1", from: "owner", text: "Use tabs", delivery: "steered" }),
      workEvent(2, { kind: "failed", failure: "program", reason: "exit 1" }),
      workEvent(3, { kind: "text", block: "a", delta: "Again" }, { attempt: 2, seq: 1 }),
      workEvent(4, { kind: "finished", pullRequest: 9, url: "https://github.com/o/r/pull/9", report: { en: "Done", zh: "做完了" } }, { attempt: 2, seq: 2 }),
    ]);
    expect(log.attempts.map((attempt) => [attempt.attempt, attempt.ended, attempt.items.map((item) => item.kind)])).toEqual([
      [1, true, ["message", "failed"]],
      [2, true, ["text", "finished"]],
    ]);
  });

  it("marks a message as waiting until the worker has it, in the same attempt or a later one", () => {
    const waiting = receiveWork(emptyLog(1), [workEvent(1, { kind: "message", id: "m1", from: "owner", text: "Use tabs", delivery: "queued", waiting: true })]);
    expect(waiting.attempts[0]?.items).toMatchObject([{ kind: "message", text: "Use tabs", waiting: true }]);
    const given = receiveWork(waiting, [workEvent(2, { kind: "message", id: "m1", from: "owner", text: "Use tabs", delivery: "steered" })]);
    expect(given.attempts[0]?.items).toMatchObject([{ kind: "message", text: "Use tabs", waiting: false }]);
    const moved = receiveWork(waiting, [
      workEvent(2, { kind: "failed", failure: "program", reason: "exit 1" }),
      workEvent(3, { kind: "message", id: "m1", from: "owner", text: "Use tabs", delivery: "steered" }, { attempt: 2, seq: 1 }),
    ]);
    const newest = receiveWork(emptyLog(1), moved.events.slice(2));
    expect(receiveWork(newest, moved.events.slice(0, 2))).toEqual(moved);
    expect(moved.attempts.map((attempt) => attempt.items.map((item) => item.kind === "message" ? item.waiting : item.kind))).toEqual([["failed"], [false]]);
  });

  it("shows an adoption plan as a card and folds the owner's decision into it instead of a message", () => {
    const plan: AdoptionPlan = {
      summary: { en: "One workstream.", zh: "一条工作线。" }, workstreams: [{ id: "stone", name: "Stone", path: "02_Stone" }],
      moves: [{ from: "a.3dm", to: "02_Stone/archive/a.3dm" }], replaced: [], deletions: [], documents: [], sources: [], absolutePaths: [],
    };
    const id = "00000000-0000-4000-8000-0000000000a1";
    const counts = { files: 1, bytes: 3, moved: 1, unchanged: 0, replaced: 0, deleted: 0, deletedBytes: 0, documents: 0 };
    const shown = receiveWork(emptyLog(1), [workEvent(1, { kind: "adoption.plan", id, project: "local:met", counts, plan })]);
    expect(shown.attempts[0]?.items).toEqual([{ kind: "adoption", key: `1:adoption:${id}`, at: 10_001, id, counts, plan, decision: null, comment: "" }]);
    const decided = receiveWork(shown, [workEvent(2, { kind: "message", id: "m1", from: "owner", text: adoptionDecisionText(id, { approved: false, comment: "Keep the backup." }), delivery: "steered" })]);
    expect(decided.attempts[0]?.items).toEqual([expect.objectContaining({ kind: "adoption", decision: "rejected", comment: "Keep the backup." })]);
  });

  it("keeps one line for a folder that could not be deleted and settles it in place", () => {
    const failed = (id: number, reason: string) => workEvent(id, { kind: "cleanup", state: "failed", path: "/work/t1", reason });
    const log = receiveWork(emptyLog(1), [workEvent(1, { kind: "stopped", saved: false, detail: "Stopped" }), failed(2, "busy"), failed(3, "not empty")]);
    expect(log.attempts[0]?.items.slice(1)).toEqual([{ kind: "cleanup", key: "1:cleanup", at: 10_003, state: "failed", path: "/work/t1", reason: "not empty" }]);
    const removed = receiveWork(log, [workEvent(4, { kind: "phase", phase: "removed", detail: "Removed" })]);
    expect(removed.attempts[0]?.items.slice(1)).toEqual([expect.objectContaining({ state: "removed", path: "/work/t1" })]);
    const reused = receiveWork(log, [workEvent(4, { kind: "cleanup", state: "reused", path: "/work/t1", reason: "" })]);
    expect(reused.attempts[0]?.items.slice(1)).toEqual([expect.objectContaining({ state: "reused" })]);
    expect(receiveWork(emptyLog(1), [workEvent(1, { kind: "phase", phase: "removed", detail: "Removed" })]).attempts[0]?.items).toEqual([]);
  });

  it("shows a delivery's files without their bytes", () => {
    const log = receiveWork(emptyLog(1), [
      workEvent(1, { kind: "delivered", text: "Hello", files: [{ name: "a.txt", size: 3, mediaType: "text/plain" }], report: { en: "Sent", zh: "交了" } }),
    ]);
    expect(log.attempts[0]?.items[0]).toEqual({ kind: "delivered", key: "1:end:1", at: 10_001, failed: false, text: "Hello", files: [{ name: "a.txt", size: 3 }], report: { en: "Sent", zh: "交了" } });
  });

  it("takes each event once, whether it comes by the socket or by a page of the history", () => {
    const first = receiveWork(emptyLog(1), [workEvent(1, { kind: "text", block: "a", delta: "x" })]);
    const again = receiveWork(first, [workEvent(1, { kind: "text", block: "a", delta: "x" })]);
    expect(again).toBe(first);
    const twice = receiveWork(emptyLog(1), [workEvent(1, { kind: "text", block: "a", delta: "x" }), workEvent(1, { kind: "text", block: "a", delta: "x" })]);
    expect(twice.attempts[0]?.items[0]).toMatchObject({ text: "x" });
  });

  it("puts an older event that arrives late in its place", () => {
    const late = receiveWork(emptyLog(1), [workEvent(3, { kind: "text", block: "a", delta: "c" })]);
    const filled = receiveWork(late, [workEvent(2, { kind: "text", block: "a", delta: "b" }), workEvent(1, { kind: "text", block: "a", delta: "a" })]);
    expect(filled.attempts[0]?.items[0]).toMatchObject({ text: "abc" });
    expect(filled.events.map((event) => event.id)).toEqual([1, 2, 3]);
    expect(lastEventId(filled)).toBe(3);
  });

  it("ignores another ticket's events, and changes nothing for an event it does not show", () => {
    const log = emptyLog(1);
    expect(receiveWork(log, [workEvent(1, { kind: "text", block: "a", delta: "x" }, { ticket: 2 })])).toBe(log);
    const phase = receiveWork(log, [workEvent(1, { kind: "phase", phase: "started", detail: "Started" })]);
    expect(phase.attempts[0]?.items).toEqual([]);
    expect(lastEventId(phase)).toBe(1);
  });

  it("leaves earlier items unchanged when text streams into the last one", () => {
    const log = receiveWork(emptyLog(1), [
      workEvent(1, { kind: "tool.started", call: "c1", name: "shell", input: "ls" }),
      workEvent(2, { kind: "text", block: "b", delta: "a" }),
    ]);
    const next = receiveWork(log, [workEvent(3, { kind: "text", block: "b", delta: "b" })]);
    expect(next.attempts[0]?.items[0]).toBe(log.attempts[0]?.items[0]);
  });
});

describe("text the hub has merged", () => {
  it("replaces the pieces a page already holds", () => {
    const piece = (id: number, delta: string, from?: number): StoredWorkEvent => ({ id, ticket: 1, attempt: 1, seq: id, at: id, ...(from === undefined ? {} : { from }), event: { kind: "text", block: "a", delta } });
    const partial = receiveWork(emptyLog(1), [piece(1, "one "), piece(2, "two ")]);
    const merged = receiveWork(partial, [piece(4, "one two three four", 1)]);
    expect(merged.events.map((event) => event.id)).toEqual([4]);
    expect(merged.attempts[0]?.items).toEqual([{ kind: "text", key: "1:text:a", at: 4, text: "one two three four" }]);
    expect(receiveWork(merged, [piece(3, "three"), piece(4, " four")])).toBe(merged);
    const live = receiveWork(partial, [piece(4, "four")]);
    expect(receiveWork(live, merged.events)).toEqual(merged);
    expect(receiveWork(partial, [piece(3, "three")]).events.map((event) => event.id)).toEqual([1, 2, 3]);
  });
});
