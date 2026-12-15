import { describe, expect, it } from "vitest";
import {
  boundHistory,
  type DistilEvidence,
  distilFlowDefinition,
  type DistilHistory,
  distilProblems,
  type DistilProposal,
  projectEditsOf,
  repeatedFailures,
} from "./distillation.js";
import { checkFlowDefinition } from "./flows.js";
import { failureKey, failuresOf, firstFailureLine, mergeFailures, normaliseFailureLine } from "./local-project-runs.js";

const flow = "00000000-0000-4000-8000-000000000001";

describe("failure keys", () => {
  it("normalise numbers, run names, hashes, slashes, case and spacing so the same failure gets the same key", () => {
    expect(normaliseFailureLine("  00_rules\\status.md:12:  Two   sentences ")).toBe("#_rules/status.md:#: two sentences");
    expect(failureKey("verify:units", "runs/20261102-0900_export/output/a.json: layer 4 is in Metres"))
      .toBe(failureKey("verify:units", "runs/20261110-1415_tidy/output/a.json: layer 17 is in metres"));
    expect(normaliseFailureLine("commit 3c32e13989248e82 differs from deadbeef")).toBe("commit <hash> differs from deadbeef");
    expect(failureKey("sentences", "a")).not.toBe(failureKey("decisions", "a"));
    expect(normaliseFailureLine("x".repeat(400))).toHaveLength(160);
  });

  it("take the first line of the first problem, or the note, of each failing check", () => {
    expect(firstFailureLine(["", "first line\nsecond line"])).toBe("first line");
    expect(firstFailureLine([], "Only a note.")).toBe("Only a note.");
    const failures = failuresOf({ passed: false, results: [
      { name: "sentences", ok: false, problems: ["00_rules/status.md:3: two sentences"] },
      { name: "structure", ok: true, problems: [] },
    ] });
    expect(failures).toEqual([{ check: "sentences", key: "sentences | #_rules/status.md:#: two sentences", line: "00_rules/status.md:3: two sentences" }]);
    expect(mergeFailures(failures, failures)).toEqual(failures);
  });
});

describe("the twice rule", () => {
  const failure = (line: string) => ({ check: "sentences", key: failureKey("sentences", line), line });

  it("keeps a failure class only when two or more runs share it, counting each run once", () => {
    const classes = repeatedFailures([
      { run: "a", failures: [failure("00_rules/status.md:3: two sentences"), failure("00_rules/status.md:9: two sentences")] },
      { run: "b", failures: [failure("00_rules/method.md:1: two sentences")] },
      { run: "c", failures: [failure("00_rules/status.md:5: two sentences")] },
    ]);
    expect(classes).toEqual([{ key: "sentences | #_rules/status.md:#: two sentences", check: "sentences", runs: [{ run: "a", line: "00_rules/status.md:3: two sentences" }, { run: "c", line: "00_rules/status.md:5: two sentences" }] }]);
    expect(repeatedFailures([{ run: "a", failures: [failure("x 1"), failure("x 2")] }])).toEqual([]);
  });

  it("requires one status proposal, a check for every repeated class and a check only for a repeated class", () => {
    const evidence: DistilEvidence = {
      workstream: null, since: null, statusLimit: 4000, verifyNames: ["units"], documents: { status: 10, method: 10 },
      runs: ["a", "b", "c"].map((run) => ({ run, title: run, outcome: "done" as const, endedAt: "2026-11-01T00:00:00.000Z", failures: [] })),
      repeated: [{ key: "sentences | x", check: "sentences", runs: [{ run: "a", line: "x" }, { run: "b", line: "x" }] }],
    };
    const status: DistilProposal = { kind: "status", title: "Status", content: "# Status", evidence: { runs: ["a"], excerpts: [] } };
    const check = (failure: string, runs: string[], name = "early"): DistilProposal => ({
      kind: "check", title: "Check", failure, name, command: "node 00_rules/checks/early.mjs", script: { path: "00_rules/checks/early.mjs", content: "process.exitCode = 0;" }, rule: "It is checked early.", evidence: { runs, excerpts: [] },
    });
    expect(distilProblems([status, check("sentences | x", ["a", "b"])], evidence, undefined)).toEqual([]);
    expect(distilProblems([status], evidence, undefined)).toEqual([expect.stringContaining("happened in 2 runs (a, b); propose a check for it")]);
    expect(distilProblems([check("sentences | x", ["a", "b"])], evidence, undefined)).toEqual(["Propose exactly one updated 00_rules/status.md, not 0."]);
    expect(distilProblems([status, check("sentences | x", ["a"]), check("other | y", ["c"], "units")], evidence, undefined)).toEqual([
      "Proposal 2 (check) must cite at least 2 of the runs where \"sentences | x\" failed.",
      "Proposal 3 (check) proposes a check for \"other | y\", which did not fail in 2 or more runs; a new check needs the same failure twice.",
      "Proposal 3 (check) writes 00_rules/checks/early.mjs, which another proposal writes too.",
    ]);
    const history: DistilHistory = { project: "local:rhino", since: null, flows: [], approvals: [{ flow, run: "AA-1", node: "review", title: "Review", decision: "rejected", comment: "Add the legend." }], failures: [] };
    const edit: DistilProposal = { kind: "flow-edit", title: "Legend", flow, patch: { removeNodes: ["review"] }, evidence: { runs: ["AA-1", "zz"], excerpts: [] } };
    expect(distilProblems([status, check("sentences | x", ["a", "b"]), edit], evidence, history)).toEqual([
      "Proposal 3 (flow-edit) cites zz, which is not a run in the evidence.",
      `Proposal 3 (flow-edit) edits the flow ${flow}, which is not a flow of this project.`,
    ]);
  });
});

describe("the consolidation flow and its proposals", () => {
  it("is a valid runnable flow", () => {
    expect(checkFlowDefinition(distilFlowDefinition(), { runnable: true })).toMatchObject({ ok: true, problems: [] });
  });

  it("turns document proposals into project edits and leaves flow edits to the flow's revisions", () => {
    const evidence = { runs: ["a"], excerpts: [] };
    expect(projectEditsOf({ kind: "status", title: "S", content: "# Status\n\nDone.", evidence })).toEqual([{ mode: "replace", path: "00_rules/status.md", text: "# Status\n\nDone.\n" }]);
    expect(projectEditsOf({ kind: "decision", title: "D", record: "Use millimetres.", evidence })).toEqual([{ mode: "append", path: "00_rules/method.md", text: "- Use millimetres.\n" }]);
    expect(projectEditsOf({ kind: "decision", title: "D", record: "Use millimetres.", evidence }, "01_EPS drawings")).toEqual([{ mode: "append", path: "01_EPS drawings/00_rules/method.md", text: "- Use millimetres.\n" }]);
    expect(projectEditsOf({ kind: "check", title: "C", failure: "k", name: "early", command: "node 00_rules/checks/early.mjs", script: { path: "00_rules/checks/early.mjs", content: "x" }, rule: "R.", evidence })).toEqual([
      { mode: "replace", path: "00_rules/checks/early.mjs", text: "x\n" },
      { mode: "append", path: "00_rules/method.md", text: "- early: R.\n" },
      { mode: "verify", name: "early", command: "node 00_rules/checks/early.mjs" },
    ]);
    expect(projectEditsOf({ kind: "flow-edit", title: "F", flow, patch: {}, evidence })).toBeUndefined();
  });

  it("bounds the history by dropping the oldest approvals and failures first", () => {
    const approval = (index: number) => ({ flow, run: `AA-${index}`, node: "review", title: "Review", decision: "rejected" as const, comment: "x".repeat(200) });
    const history: DistilHistory = { project: "local:rhino", since: null, flows: [], approvals: Array.from({ length: 50 }, (_, index) => approval(index)), failures: [] };
    const bounded = boundHistory(history, 2000);
    expect(JSON.stringify(bounded).length).toBeLessThanOrEqual(2000);
    expect(bounded.approvals.at(-1)?.run).toBe("AA-49");
    expect(bounded.approvals.length).toBeLessThan(50);
  });
});
