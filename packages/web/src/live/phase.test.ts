import { fetchingArticleReason } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { ticket, verification, workStatus } from "./fixtures.js";
import { panelOffers, phaseLooks, ticketGroups, ticketPhase, ticketProblem, whereOf } from "./phase.js";

const none = new Map();

describe("what a ticket's row and panel say", () => {
  it("names the state of the worker, not only the ticket's", () => {
    expect(ticketPhase(ticket(1, { state: "working" }))).toBe("starting");
    expect(ticketPhase(ticket(1, { state: "working", work: workStatus(), approval: { kind: "adoption", id: "00000000-0000-4000-8000-000000000001" } }))).toBe("approval");
    expect(ticketPhase(ticket(1, { state: "delivered", form: "code" }))).toBe("awaitingReview");
    expect(ticketPhase(ticket(1, { state: "delivered", form: "task" }))).toBe("delivered");
    expect(ticketPhase(ticket(1, { state: "working", beginFailure: "boom" }))).toBe("beginFailed");
    expect(ticketPhase(ticket(1, { state: "working", work: workStatus({ state: "queued" }) }))).toBe("queued");
    expect(ticketPhase(ticket(1, { state: "working", work: workStatus({ state: "preparing" }) }))).toBe("preparing");
    expect(ticketPhase(ticket(1, { state: "working", work: workStatus() }))).toBe("running");
    expect(ticketPhase(ticket(1, { state: "working", work: workStatus({ unreachableSince: 5 }) }))).toBe("unreachable");
    expect(ticketPhase(ticket(1, { state: "working", work: workStatus({ state: "failed" }) }))).toBe("failed");
    expect(ticketPhase(ticket(1, { state: "working", work: workStatus({ state: "stopped" }) }))).toBe("halted");
    expect(ticketPhase(ticket(1, { state: "waiting" }))).toBe("waiting");
    expect(ticketPhase(ticket(1, { state: "verifying", work: workStatus({ state: "finished" }) }))).toBe("verifying");
  });

  it("says the hub is fetching the file, with no worker left to reply to", () => {
    const fetching = ticket(1, { state: "working", work: workStatus({ reason: fetchingArticleReason, unreachableSince: 5 }) });
    expect(ticketPhase(fetching)).toBe("fetching");
    expect(panelOffers(ticket(1, { state: "working", work: workStatus({ reason: fetchingArticleReason }) }))).toEqual({ stop: true, reassign: true, reply: false });
  });

  it("says a ticket waits for a provider when its program was unavailable and nothing could take over", () => {
    const waiting = ticket(1, { state: "working", work: workStatus({ state: "unavailable", reason: "You've hit your limit" }) });
    expect(ticketPhase(waiting)).toBe("providerWaiting");
    expect(phaseLooks.providerWaiting).toEqual({ tone: "warn", live: false });
    expect(ticketProblem(waiting, none)).toEqual({ kind: "providerWaiting", reason: "You've hit your limit" });
    expect(panelOffers(waiting)).toEqual({ stop: true, reassign: true, reply: true });
  });

  it("shows motion only for a worker that is running and reachable", () => {
    const moving = Object.entries(phaseLooks)
      .filter(([, look]) => look.live)
      .map(([phase]) => phase);
    expect(moving).toEqual(["preparing", "running", "fetching"]);
    expect(phaseLooks.failed.tone).toBe("bad");
    expect(phaseLooks.beginFailed.tone).toBe("bad");
    expect(phaseLooks.unreachable.tone).toBe("warn");
  });

  it("shows the deployment queue reason even when the merged prerequisite is outside the visible list", () => {
    const waiting = ticket(1, { state: "waiting", waits: [{ ticket: 2, deployment: false, waived: false }],
      startBlock: { deployment: true, en: "Waiting for another deployment", zh: "等待同一仓库的部署结束" } });
    expect(ticketProblem(waiting, none)).toEqual({ kind: "deploymentWaiting", reason: "等待同一仓库的部署结束" });
  });

  it("distinguishes a last seen time from a machine that never connected", () => {
    const problem = (reason: string) => ticketProblem(ticket(1, { state: "working", work: workStatus({ state: "queued", machine: "pc", reason }) }), none);
    expect(problem("Waiting for pc, offline since 2026-12-25T00:00:00.000Z.")).toEqual({ kind: "queued", machine: "pc", offlineSince: Date.UTC(2026, 11, 25) });
    expect(problem("Waiting for pc, which has never connected.")).toMatchObject({ offlineSince: null });
  });

  it("shows the Chinese reason when a waiting ticket cannot begin", () => {
    const waiting = ticket(1, { state: "waiting", startBlock: { en: "missing engine", zh: "\u7f3a\u5c11\u5f15\u64ce" } });
    expect(ticketProblem(waiting, none)).toEqual({ kind: "beginFailed", reason: "\u7f3a\u5c11\u5f15\u64ce" });
  });

  it.each([
    ["No machine reports the phone attached over USB", "还没有机器通过数据线连接手机"],
    ["The phone is not attached to mini", "手机未通过数据线连接到 mini"],
    ["The phone is in use by ticket AA-2026-12-14", "工单 AA-2026-12-14 正在使用手机"],
  ])("translates the USB queue reason %s", (reason, translated) => {
    const work = workStatus({ state: "queued", machine: "mini", reason });
    expect(ticketProblem(ticket(1, { state: "working", phone: true, work }), none)).toMatchObject({ kind: "queued", reason: translated });
  });

  it("explains a phone waiting for power in the queue", () => {
    const work = workStatus({ state: "queued", machine: "phone", reason: "phone is offline on battery." });
    expect(ticketProblem(ticket(1, { state: "working", platform: "android", work }), none)).toMatchObject({ kind: "queued", reason: expect.stringContaining("接通电源") });
  });

  it("gives what the hub recorded for a problem", () => {
    expect(ticketProblem(ticket(1, { state: "working", beginFailure: "no task" }), none)).toEqual({ kind: "beginFailed", reason: "no task" });
    expect(ticketProblem(ticket(1, { state: "working", work: workStatus({ state: "failed", failure: "lost", reason: "gone" }) }), none)).toEqual({
      kind: "failed",
      failure: "lost",
      reason: "gone",
    });
    expect(ticketProblem(ticket(1, { state: "working", work: workStatus({ unreachableSince: 7, machine: "mini" }) }), none)).toEqual({ kind: "unreachable", machine: "mini", since: 7 });
    expect(ticketProblem(ticket(1, { state: "working", work: workStatus({ state: "queued", machine: "pc" }) }), none)).toEqual({ kind: "queued", machine: "pc" });
    expect(ticketProblem(ticket(1, { state: "stopped", stopReason: { en: "x", zh: "你停止了它" } }), none)).toEqual({ kind: "stopped", reason: "你停止了它" });
    expect(ticketProblem(ticket(1, { state: "working", work: workStatus() }), none)).toBeNull();
  });

  it("says what verification waits for, what failed, and a conflict", () => {
    const waiting = ticket(1, { state: "verifying", verification: verification({ reason: "Woodpecker has no pipeline for the head abcdef1 yet" }) });
    expect(ticketPhase(waiting)).toBe("verifying");
    expect(ticketProblem(waiting, none)).toEqual({ kind: "verifyWaiting", wait: "pipeline", commit: "abcdef1", reason: "Woodpecker has no pipeline for the head abcdef1 yet" });
    const failed = ticket(1, { state: "verifying", verification: verification({ state: "failed", waiting: null, failures: [{ workflow: "check-windows", step: "check", exitCode: 1 }] }) });
    expect(ticketPhase(failed)).toBe("verifyFailed");
    expect(phaseLooks.verifyFailed.tone).toBe("bad");
    expect(ticketProblem(failed, none)).toEqual({ kind: "verifyFailed", failures: [{ workflow: "check-windows", step: "check", exitCode: 1 }], reason: null });
    const conflicted = ticket(1, { state: "verifying", verification: verification({ state: "conflict", waiting: null, reason: "still conflicts" }) });
    expect(ticketPhase(conflicted)).toBe("conflicted");
    expect(ticketProblem(conflicted, none)).toEqual({ kind: "conflicted", reason: "still conflicts" });
    expect(ticketProblem(ticket(1, { state: "verifying", verification: verification({ state: "checking", waiting: null }) }), none)).toBeNull();
  });

  it("names the batch even after the integrated lane leaves the open ticket list", () => {
    const wait = { ticket: 1, deployment: false, waived: false, integrated: { batch: "abc123", batchMerged: false } };
    const waiting = ticket(2, { state: "waiting", lane: { batch: "next", late: false }, waits: [wait] });
    expect(ticketProblem(waiting, none)).toMatchObject({ kind: "waits", before: [{ title: "等批次 abc123 合并到默认分支" }] });
    expect(ticketProblem({ ...waiting, lane: { batch: "abc123", late: false } }, none)).toEqual({ kind: "waits", before: [] });
  });

  it("lists what a waiting ticket still waits for, by title when it is known", () => {
    const first = ticket(1, { state: "working", title: { en: "A", zh: "甲" } });
    const waiting = ticket(3, {
      state: "waiting",
      waits: [
        { ticket: 1, deployment: false, waived: false },
        { ticket: 2, reference: "ab-2026-11-18", deployment: false, waived: false },
        { ticket: 4, deployment: false, waived: true },
      ],
    });
    expect(ticketProblem(waiting, new Map([[1, first]]))).toEqual({
      kind: "waits",
      before: [
        { id: 1, code: "aa", title: "甲", state: "working" },
        { id: 2, code: "ab", title: null, state: null },
      ],
    });
  });

  it("offers 停止 and 改派 on an open ticket, and the reply box only while a reachable worker runs", () => {
    expect(panelOffers(ticket(1, { state: "working", work: workStatus() }))).toEqual({ stop: true, reassign: true, reply: true });
    expect(panelOffers(ticket(1, { state: "working", work: workStatus({ unreachableSince: 3 }) }))).toEqual({ stop: true, reassign: true, reply: false });
    expect(panelOffers(ticket(1, { state: "working", work: workStatus({ state: "failed" }) }))).toEqual({ stop: true, reassign: true, reply: false });
    expect(panelOffers(ticket(1, { state: "waiting" }))).toEqual({ stop: true, reassign: true, reply: false });
    expect(panelOffers(ticket(1, { state: "pending" }))).toEqual({ stop: true, reassign: false, reply: false });
    for (const state of ["merged", "delivered", "stopped"] as const) {
      expect(panelOffers(ticket(1, { state, work: workStatus() }))).toEqual({ stop: false, reassign: false, reply: false });
    }
  });

  it("groups open tickets by repository in name order, writing last, and leaves pending ones to their cards", () => {
    const groups = ticketGroups([
      ticket(1, { state: "working", repository: "novan-xu/b" }),
      ticket(2, { state: "working", kind: "writing", repository: null, issues: [] }),
      ticket(3, { state: "working", repository: "novan-xu/a" }),
      ticket(4, { state: "pending", repository: "novan-xu/c" }),
      ticket(5, { state: "waiting", repository: "novan-xu/b" }),
    ]);
    expect(groups.map((group) => [group.repository, group.tickets.map((entry) => entry.id)])).toEqual([
      ["novan-xu/a", [3]],
      ["novan-xu/b", [1, 5]],
      [null, [2]],
    ]);
  });

  it("says where the work runs, from the worker when there is one", () => {
    expect(whereOf(ticket(1, { state: "working", machine: "pc", engine: "codex", work: workStatus({ machine: "mini", engine: "claude" }) }))).toEqual({ machine: "mini", engine: "claude" });
    expect(whereOf(ticket(1, { state: "waiting", machine: "pc", engine: "codex" }))).toEqual({ machine: "pc", engine: "codex" });
    expect(whereOf(ticket(1, { state: "waiting" }))).toBeNull();
  });
});
