import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkReport,
  type DistilEvidence,
  distilFlowDefinition,
  type DistilHistory,
  type DistilProposal,
  DistilProposals,
  failureKey,
  FlowRunPlan,
  DeliveryChecks,
  LocalRunRecord,
  type LocalRunFailure,
  projectEditsOf,
} from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyProjectEdits, archiveRuns, collectEvidence, proposalFileProblems, withFlowBuiltins } from "./distillation.js";
import { advanceFlow, type FlowPlace, type FlowRunState, handbackPath, initialFlowState, nodeFolder } from "./flow-engine.js";
import type { CommandRunner } from "./local-project-check.js";
import { finishLocalRun, type LocalRunState, openLocalRun } from "./local-project-run.js";
import { scaffoldLocalProject } from "./local-project-scaffold.js";

const options = { platform: process.platform, environment: process.env };
const at = new Date(2026, 10, 29, 9, 5);
let root: string;
let path: string;

async function opened(ticket: number, edits?: Parameters<typeof openLocalRun>[0]["edits"]): Promise<LocalRunState> {
  const result = await openLocalRun({ target: { id: "local:rhino", path }, ticket, title: "Distil the runs", machine: "studio", now: at, ...(edits === undefined ? {} : { edits }) });
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

const finished = (state: LocalRunState) =>
  finishLocalRun({ state, reference: "AE-2026-11-29", title: "Distil the runs", outcome: "done", now: new Date(2026, 10, 29, 9, 40), checks: options });

function appendLog(): void {
  const log = join(path, "W", "00_rules", "log.md");
  writeFileSync(log, `${readFileSync(log, "utf8")}\n## 2026-11-29 09:05 — distil\n\nDone.\n`);
}

function failure(check: string, line: string): LocalRunFailure {
  return { check, key: failureKey(check, line), line };
}

function seedRun(run: string, endedAt: string, failures: readonly LocalRunFailure[] = []): void {
  mkdirSync(join(path, "W", "02_outputs", "runs", run, "output"), { recursive: true });
  writeFileSync(join(path, "W", "02_outputs", "runs", run, "run.json"), `${JSON.stringify({ run, title: `Run ${run.slice(14)}`, outcome: "done", endedAt, failures }, null, 2)}\n`);
  writeFileSync(join(path, "W", "02_outputs", "runs", run, "output", "notes.md"), `Notes of ${run}.\n`);
}

const sentences = (line: number) => failure("sentences", `00_rules/status.md:${line}: more than one sentence on a line`);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "runner-distil-"));
  path = join(root, "rhino");
  const result = await scaffoldLocalProject({ id: "local:rhino", name: "Rhino flows", path, workstreams: [{ id: "work", name: "Work", path: "W" }] }, options);
  expect(result).toMatchObject({ state: "created" });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("failure keys in run records", () => {
  it("records each failing check of a run attempt and keeps it after a later attempt passes", async () => {
    const state = await opened(7);
    const original = readFileSync(join(path, "AGENTS.md"), "utf8");
    writeFileSync(join(path, "AGENTS.md"), "# Changed\n");
    const failed = await finished(state);
    expect(failed.ok).toBe(false);
    writeFileSync(join(path, "AGENTS.md"), original);
    writeFileSync(join(path, "W", "00_rules", "status.md"), "# Status\n\nFixed.\n");
    appendLog();
    const again = await opened(7);
    const passed = await finished(again);
    expect(passed.ok ? "" : checkReport(passed.checks)).toBe("");
    const record = LocalRunRecord.parse(JSON.parse(readFileSync(join(path, "W", "02_outputs", "runs", state.run, "run.json"), "utf8")));
    expect(record.checks?.passed).toBe(true);
    expect(record.failures?.map((item) => item.key)).toEqual([
      expect.stringMatching(/^writable-paths | agents.md: changed, but it is read-only (agents.md); the project level changes only in a project-level task/),
      "status-updated | w/#_rules/status.md: not updated in the run",
      "log-updated | w/#_rules/log.md: no entry was appended in the run",
    ]);
  });
});

describe("collecting the evidence", () => {
  it("counts a failure class once per run and keeps only the classes of two or more runs since the last consolidation", () => {
    seedRun("20260901-0900_old", "2026-09-01T09:30:00.000Z", [sentences(1)]);
    seedRun("20261001-0900_survey", "2026-10-01T09:30:00.000Z", [sentences(3), sentences(9)]);
    seedRun("20261102-0900_export", "2026-11-02T09:30:00.000Z", [sentences(7), failure("decisions", "00_rules/decisions.md:4: a record heading needs a date")]);
    seedRun("20261110-0900_tidy", "2026-11-10T09:30:00.000Z");
    const history: DistilHistory = { project: "local:rhino", since: Date.parse("2026-09-15T00:00:00.000Z"), flows: [], approvals: [], failures: [] };
    const evidence = collectEvidence(path, history, "W");
    expect(evidence.runs.map((run) => run.run)).toEqual(["20261001-0900_survey", "20261102-0900_export", "20261110-0900_tidy"]);
    expect(evidence.repeated).toEqual([{
      key: "sentences | #_rules/status.md:#: more than one sentence on a line", check: "sentences",
      runs: [{ run: "20261001-0900_survey", line: "00_rules/status.md:3: more than one sentence on a line" }, { run: "20261102-0900_export", line: "00_rules/status.md:7: more than one sentence on a line" }],
    }]);
    expect(evidence.documents.status).toBeGreaterThan(0);
    expect(evidence.verifyNames).toEqual([]);
    expect(evidence.workstream).toBe("W");
    expect(collectEvidence(path, { ...history, since: null }, "W").repeated[0]?.runs).toHaveLength(3);
    expect(collectEvidence(path, history).runs).toEqual([]);
  });

  it("checks the proposals against the twice rule and the project's formats", () => {
    seedRun("20261001-0900_survey", "2026-10-01T09:30:00.000Z", [sentences(3)]);
    seedRun("20261102-0900_export", "2026-11-02T09:30:00.000Z", [sentences(7), failure("decisions", "00_rules/decisions.md:4: bad heading")]);
    const evidence: DistilEvidence = collectEvidence(path, undefined, "W");
    const runs = ["20261001-0900_survey", "20261102-0900_export"];
    const proposals: DistilProposal[] = [
      { kind: "status", title: "Status", content: "# Status\n\nThe survey and the export are done. Resume with the plans.\n", evidence: { runs, excerpts: [] } },
      { kind: "decision", title: "Units", record: "Use millimetres.", evidence: { runs, excerpts: [] } },
      {
        kind: "check", title: "Decisions heading", failure: evidence.repeated.find((item) => item.check === "decisions")?.key ?? "decisions | 00_rules/decisions.md:#: bad heading",
        name: "headings", command: "node 00_rules/checks/headings.mjs", script: { path: "00_rules/checks/headings.mjs", content: "// checks the headings\nprocess.exitCode = 0;\n" },
        rule: "Decision headings are checked.", evidence: { runs: ["20261102-0900_export"], excerpts: [] },
      },
    ];
    const problems = proposalFileProblems({ proposals }, evidence, undefined);
    expect(problems).toEqual(expect.arrayContaining([
      expect.stringContaining("more than one sentence"),
      expect.stringContaining("which did not fail in 2 or more runs"),
      expect.stringContaining("00_rules/checks/headings.mjs:1"),
      expect.stringContaining("propose a check for it"),
    ]));
    expect(proposalFileProblems({ proposals: [{ kind: "status" }] }, evidence, undefined)[0]).toContain("proposals.proposals.0");
  });
});

describe("the consolidation flow", () => {
  const now = new Date("2026-11-29T14:05:00.000Z");
  const unknown: CommandRunner = async (command) => ({ code: 127, output: `unknown command ${command}` });
  let ids = 0;

  it("proposes a check for the failure two runs share and a status update, then archives the old runs and passes the run check", async () => {
    seedRun("20261001-0900_survey", "2026-10-01T09:30:00.000Z", [sentences(3)]);
    writeFileSync(join(path, "W", "02_outputs", "runs", "20261001-0900_survey", "output", "plan.pdf"), "a drawing");
    seedRun("20261102-0900_export", "2026-11-02T09:30:00.000Z", [sentences(7)]);
    seedRun("20261110-0900_tidy", "2026-11-10T09:30:00.000Z", [failure("verify:units", "Unit mismatch in layer 4")]);
    const state = await opened(9);
    const history: DistilHistory = { project: "local:rhino", since: null, flows: [], approvals: [], failures: [] };
    const plan = FlowRunPlan.parse({ flow: "00000000-0000-4000-8000-000000000001", revision: 1, project: "local:rhino", definition: distilFlowDefinition(), inputs: { history: JSON.stringify(history) } });
    const place: FlowPlace = { root: path, artifacts: join(path, "W", "02_outputs", "runs", state.run, "flow"), output: join(path, "W", "02_outputs", "runs", state.run, "output"), local: true };
    const environment = { SUPERAGENT2_WORKSTREAM: "work", SUPERAGENT2_WORKSTREAM_ROOT: join(path, "W") };
    const advance = (given: FlowRunState) => advanceFlow(plan, given, place, withFlowBuiltins(unknown, () => now), environment, () => `00000000-0000-4000-8000-00000000000${++ids}`);
    const handBack = (proposals: readonly DistilProposal[]) => {
      writeFileSync(join(nodeFolder(place, "draft"), "proposals.json"), JSON.stringify({ proposals }));
      writeFileSync(handbackPath(place, "draft"), JSON.stringify({ outcome: "done", report: "Drafted." }));
    };

    let step = await advance(initialFlowState(plan, place));
    expect(step.step).toMatchObject({ kind: "agent", node: "draft" });
    const evidence = JSON.parse(readFileSync(join(nodeFolder(place, "collect"), "evidence.json"), "utf8")) as DistilEvidence;
    expect(evidence.runs).toHaveLength(3);
    expect(evidence.repeated.map((item) => item.key)).toEqual(["sentences | #_rules/status.md:#: more than one sentence on a line"]);
    step = await advance(step.state);
    expect(step.step).toMatchObject({ kind: "agent", node: "draft" });

    const runs = ["20261001-0900_survey", "20261102-0900_export"];
    const status: DistilProposal = { kind: "status", title: "Shorter status", content: "# Status\n\nThe survey and the export are done.\nResume with the plans.\n", evidence: { runs, excerpts: [] } };
    handBack([status]);
    step = await advance({ ...step.state, current: "draft" });
    expect(step.step).toMatchObject({ kind: "agent", node: "draft" });
    expect(step.step.kind === "agent" ? step.step.prompt : "").toContain("propose a check for it");
    expect(existsSync(join(path, "W", "02_outputs", "runs", "20261001-0900_survey"))).toBe(true);

    const check: DistilProposal = {
      kind: "check", title: "Check sentences before the end", failure: evidence.repeated[0]!.key, name: "status-sentences", command: "node 00_rules/checks/status-sentences.mjs",
      script: { path: "00_rules/checks/status-sentences.mjs", content: "process.exitCode = 0;\n" }, rule: "The status document is checked for one sentence per line before a run ends.",
      evidence: { runs, excerpts: evidence.repeated[0]!.runs.map((item) => item.line) },
    };
    handBack([status, check]);
    step = await advance({ ...step.state, current: "draft" });
    expect(step.step).toMatchObject({ kind: "finished", proposals: DistilProposals.parse({ proposals: [status, check] }).proposals });

    expect(existsSync(join(path, "W", "02_outputs", "runs", "20261001-0900_survey"))).toBe(false);
    expect(readFileSync(join(path, "_archive", "W", "runs", "2026-10", "20261001-0900_survey", "output", "plan.pdf"), "utf8")).toBe("a drawing");
    expect(readFileSync(join(path, "_archive", "W", "runs", "2026-10", "summary.md"), "utf8")).toContain("- `20261001-0900_survey` finished: Run survey. Failed checks: `sentences | #_rules/status.md:#: more than one sentence on a line`.");
    expect(existsSync(join(path, "W", "02_outputs", "runs", "20261102-0900_export"))).toBe(true);

    writeFileSync(join(path, "W", "00_rules", "status.md"), "# Status\n\nThe consolidation ran.\n");
    appendLog();
    const result = await finished(state);
    expect(result.ok ? "" : checkReport(result.checks)).toBe("");
  });

  it("archives only runs older than the threshold and never the run in progress", () => {
    seedRun("20261001-0900_survey", "2026-10-01T09:30:00.000Z");
    seedRun("20261105-0900_export", "2026-11-05T09:30:00.000Z");
    writeFileSync(join(path, ".superagent2", "run.lock"), JSON.stringify({ run: "20261001-0900_survey" }));
    expect(archiveRuns(path, now, 30, "W").archived).toEqual([]);
    rmSync(join(path, ".superagent2", "run.lock"));
    expect(archiveRuns(path, now, 30, "W").archived).toEqual([{ run: "20261001-0900_survey", to: "_archive/W/runs/2026-10/20261001-0900_survey" }]);
    expect(archiveRuns(path, now, 30, "W").archived).toEqual([]);
    expect(archiveRuns(path, now, 7, "W").archived.map((item) => item.run)).toEqual(["20261105-0900_export"]);
    expect(readFileSync(join(path, "_archive", "W", "runs", "2026-11", "summary.md"), "utf8")).toContain("- `20261105-0900_export` finished: Run export.");
  });
});

describe("applying an accepted proposal", () => {
  it("replaces a named check, its script and its method rule without changing project verification", () => {
    const project = join(path, ".superagent2/check.json");
    const before = readFileSync(project, "utf8");
    const script = "00_rules/checks/units.mjs";
    const apply = (unit: string) => {
      const edits = projectEditsOf({
        kind: "check", title: "Units", failure: "verify:units | unit mismatch", name: "units", command: `node ${script} ${unit}`,
        script: { path: script, content: `console.log("${unit}");\n` }, rule: `Use ${unit}.`, evidence: { runs: ["20261001-0900_survey", "20261102-0900_export"], excerpts: [] },
      }, "W");
      applyProjectEdits(path, edits!, "owner", "W");
    };
    apply("centimetres");
    apply("millimetres");
    const method = readFileSync(join(path, "W/00_rules/method.md"), "utf8");
    expect(method).not.toContain("centimetres");
    expect(method).toContain("- units: Use millimetres.");
    expect(readFileSync(join(path, "W", script), "utf8")).toBe('console.log("millimetres");\n');
    expect(JSON.parse(readFileSync(join(path, "W/00_rules/checks/checks.json"), "utf8"))).toEqual([{ name: "units", command: `node ${script} millimetres` }]);
    expect(readFileSync(project, "utf8")).toBe(before);
  });

  it("applies the read-only edits as the owner's changes, makes the writable ones in the run, and the run's checks pass", async () => {
    const runs = ["20261001-0900_survey", "20261102-0900_export"];
    const proposals: DistilProposal[] = [
      { kind: "status", title: "Status", content: "# Status\n\nThe survey is done.\n", evidence: { runs, excerpts: [] } },
      { kind: "decision", title: "Units", record: "Use millimetres.", evidence: { runs, excerpts: [] } },
      {
        kind: "check", title: "Units", failure: "verify:units | unit mismatch", name: "units", command: "node 00_rules/checks/units.mjs",
        script: { path: "00_rules/checks/units.mjs", content: "process.exitCode = 0;\n" }, rule: "Every layer uses millimetres.", evidence: { runs, excerpts: [] },
      },
    ];
    const edits = proposals.flatMap((proposal) => projectEditsOf(proposal, "W") ?? []);
    const state = await opened(11, edits);
    const method = readFileSync(join(path, "W/00_rules/method.md"), "utf8");
    expect(method).toContain("- Use millimetres.");
    expect(method).toContain("- units: Every layer uses millimetres.");
    expect(DeliveryChecks.parse(JSON.parse(readFileSync(join(path, "W/00_rules/checks/checks.json"), "utf8")))).toEqual([{ name: "units", command: "node 00_rules/checks/units.mjs" }]);
    appendLog();
    const again = await opened(11, edits);
    expect(again.run).toBe(state.run);
    const result = await finished(again);
    expect(result.ok ? "" : checkReport(result.checks)).toBe("");
    expect(result.ok ? result.summary.checks?.results.map((item) => item.name) : []).toContain("deliver:units");
  });
});
