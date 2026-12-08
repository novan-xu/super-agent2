import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { checkReport, FlowRunPlan, LocalProjectFile, localProjectFile, LocalRunRecord, neverDeleted, projectEditsOf } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { archiveRuns, deletionCandidates, deletionProposal, runFlowBuiltin } from "./distillation.js";
import { advanceFlow, type FlowPlace, initialFlowState } from "./flow-engine.js";
import type { Git } from "./git.js";
import type { CommandRunner } from "./local-project-check.js";
import { finishLocalRun, type LocalRunState, openLocalRun } from "./local-project-run.js";
import { scaffoldLocalProject } from "./local-project-scaffold.js";
import { projectGitProgram, withProjectGit } from "./project-git.js";

const options = { platform: process.platform, environment: process.env };
const eps = "01_EPS drawings";
let root: string;
let path: string;
let minute = 0;

function git(...args: string[]): string {
  return execFileSync("git", ["-c", "safe.directory=*", ...args], { cwd: path, encoding: "utf8" }).trim();
}

function projectGit<T>(body: (given: Git) => Promise<T>): Promise<T> {
  return withProjectGit(options, projectGitProgram(options) ?? "git", body);
}

function write(relative: string, content: string): void {
  const file = join(path, ...relative.split("/"));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
}

function old(relative: string, days: number, now: Date): void {
  const at = new Date(now.getTime() - days * 86_400_000);
  utimesSync(join(path, ...relative.split("/")), at, at);
}

async function opened(ticket: number, extra: Partial<Parameters<typeof openLocalRun>[1]> = {}): Promise<LocalRunState> {
  const result = await projectGit((given) => openLocalRun(given, { target: { id: "local:met", path }, ticket, title: `Task ${ticket}`, machine: null, now: new Date(2026, 11, 3, 9, minute++), workstream: "eps", ...extra }));
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

const finished = (state: LocalRunState) =>
  projectGit((given) => finishLocalRun(given, { state, reference: null, title: `Task ${state.ticket}`, outcome: "done", now: new Date(2026, 11, 3, 10, 0), checks: options }));

function workIn(text: string): void {
  write(`${eps}/docs/status.md`, `# Status\n\n${text}\n`);
  write(`${eps}/docs/log.md`, `${readFileSync(join(path, eps, "docs", "log.md"), "utf8")}\n## 2026-12-03 09:00 — run\n\n${text}\n`);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "runner-local-flows-"));
  path = join(root, "met");
  writeFileSync(join(root, "MET - Wireframe.3dm"), "wireframe v1");
  const workstreams = [{ id: "eps", name: "EPS drawings", path: eps }, { id: "stn", name: "Stone surfaces", path: "02_STN surfaces" }];
  expect(await scaffoldLocalProject({ id: "local:met", name: "MET", path, workstreams }, options)).toMatchObject({ state: "created" });
  const file = LocalProjectFile.parse(JSON.parse(readFileSync(join(path, localProjectFile), "utf8")));
  write(localProjectFile, `${JSON.stringify({ ...file, sources: [{ name: "wireframe", path: "../MET - Wireframe.3dm", kind: "file" }] }, null, 2)}\n`);
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "Register the wireframe");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("flows bound to a workstream", () => {
  it("run in the workstream, read a registered source from its copy and write outputs inside the workstream", async () => {
    const state = await opened(1, { sources: ["wireframe"] });
    const copy = state.sources[0]!;
    const plan = FlowRunPlan.parse({
      flow: "00000000-0000-4000-8000-000000000009", revision: 1, project: "local:met", inputs: {},
      definition: {
        title: "Check the wireframe", workstream: "eps",
        graph: {
          nodes: [
            { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } },
            { id: "model", kind: "input", title: "Wireframe", source: { type: "project-source", name: "wireframe" }, outputs: [{ name: "model", kind: "file" }] },
            { id: "grid", kind: "input", title: "Grid", source: { type: "project-path", path: "/shared/.gitkeep" }, outputs: [{ name: "grid", kind: "file" }] },
            { id: "check", kind: "script", title: "Check", command: "check-model", inputs: [{ name: "model", kind: "file" }, { name: "grid", kind: "file" }], outputs: [{ name: "report", kind: "file" }] },
            { id: "save", kind: "output", title: "Save", destination: { type: "project-path", path: "deliverables/wireframe-check.txt" }, inputs: [{ name: "report", kind: "file" }] },
          ],
          edges: [
            { from: { node: "model", port: "model" }, to: { node: "check", port: "model" } },
            { from: { node: "grid", port: "grid" }, to: { node: "check", port: "grid" } },
            { from: { node: "check", port: "report" }, to: { node: "save", port: "report" } },
          ],
        },
      },
    });
    const runFolder = join(path, eps, "runs", state.run);
    const place: FlowPlace = {
      root: path, artifacts: join(runFolder, "flow"), output: join(runFolder, "output"), local: true,
      workstreamRoot: join(path, eps), sources: { wireframe: join(path, ...copy.copy.split("/"), basename(copy.path)) },
    };
    const seen: string[] = [];
    const run: CommandRunner = async (_command, _cwd, env) => {
      seen.push(env["FLOW_INPUT_MODEL"]!, env["FLOW_INPUT_GRID"]!);
      writeFileSync(env["FLOW_OUTPUT_REPORT"]!, `checked: ${readFileSync(env["FLOW_INPUT_MODEL"]!, "utf8")}`);
      return { code: 0, output: "" };
    };
    const step = await advanceFlow(plan, initialFlowState(plan, place), place, run, {}, () => "00000000-0000-4000-8000-00000000000a");
    expect(step.step).toMatchObject({ kind: "finished" });
    expect(seen).toEqual([join(path, ...copy.copy.split("/"), "MET - Wireframe.3dm"), join(path, "shared", ".gitkeep")]);
    expect(readFileSync(join(path, eps, "deliverables", "wireframe-check.txt"), "utf8")).toBe("checked: wireframe v1");
    workIn("The wireframe was checked.");
    const done = await finished(state);
    expect(done.ok ? "" : checkReport(done.checks)).toBe("");
    expect(git("show", "--name-only", "--format=", "HEAD").split("\n")).toContain(`${eps}/deliverables/wireframe-check.txt`);
  });

  it("copies only the sources a flow references and records saves to other registered originals", async () => {
    const file = LocalProjectFile.parse(JSON.parse(readFileSync(join(path, localProjectFile), "utf8")));
    mkdirSync(join(root, "Models"));
    writeFileSync(join(root, "Models", "a.3dm"), "a");
    write(localProjectFile, `${JSON.stringify({ ...file, sources: [...file.sources, { name: "models", path: "../Models", kind: "folder" }] }, null, 2)}\n`);
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "Register the models");
    const state = await opened(2, { sources: ["models"] });
    expect(state.sources.map((source) => source.name)).toEqual(["models"]);
    expect(existsSync(join(path, "inputs", "_sources", "wireframe"))).toBe(false);
    const original = join(root, "MET - Wireframe.3dm");
    writeFileSync(original, "wireframe saved during the flow");
    workIn("The models were checked.");
    const done = await finished(state);
    expect(done.ok ? "" : checkReport(done.checks)).toBe("");
    const record = LocalRunRecord.parse(JSON.parse(git("show", `HEAD:${eps}/runs/${state.run}/run.json`)));
    expect(record.protectedChanges).toMatchObject([
      { path: original, before: { size: 12 }, after: { size: 31 } },
    ]);
  });
});

describe("archive and cleanup per workstream", () => {
  const now = new Date("2026-12-03T12:00:00.000Z");

  it("archives old runs, then proposes deleting only old archived files and unused source copies, never logs or records", async () => {
    const run = (name: string, endedAt: string) => {
      write(`${eps}/runs/${name}/run.json`, JSON.stringify({ run: name, title: name, outcome: "done", endedAt, failures: [] }));
      write(`${eps}/runs/${name}/output/model.3dm`, "big model");
    };
    run("20260601-0900_old", "2026-06-01T09:30:00.000Z");
    run("20261201-0900_new", "2026-12-01T09:30:00.000Z");
    const archived = archiveRuns(path, new Date("2026-07-15T00:00:00.000Z"), 30, eps);
    expect(archived.archived.map((item) => item.to)).toEqual([`${eps}/archive/runs/2026-06/20260601-0900_old`]);
    expect(JSON.parse(readFileSync(join(path, eps, "archive", "archived.json"), "utf8")).entries).toEqual([{ path: `${eps}/archive/runs/2026-06/20260601-0900_old`, archivedAt: "2026-07-15T00:00:00.000Z" }]);
    write(`${eps}/archive/adopted/old-notes.md`, "# Notes\n");
    write(`${eps}/archive/adopted/backup.dwg`, "backup");
    old(`${eps}/archive/adopted/backup.dwg`, 200, now);
    write(`${eps}/archive/adopted/recent.dwg`, "recent");
    for (const [copy, copiedAt] of [["2026-05-01_aaaaaaaa", "2026-05-01T00:00:00.000Z"], ["2026-06-01_bbbbbbbb", "2026-06-01T00:00:00.000Z"], ["2026-11-01_cccccccc", "2026-11-01T00:00:00.000Z"]] as const) {
      write(`inputs/_sources/wireframe/${copy}/MET - Wireframe.3dm`, copy);
      write(`inputs/_sources/wireframe/${copy}/source.json`, JSON.stringify({ copiedAt }));
    }
    write(`${eps}/runs/20261201-0900_new/run.json`, JSON.stringify({ run: "20261201-0900_new", title: "new", outcome: "done", endedAt: "2026-12-01T09:30:00.000Z", failures: [], sources: [{ copy: "inputs/_sources/wireframe/2026-06-01_bbbbbbbb" }] }));
    const files = deletionCandidates(path, eps, now, 90).map((file) => file.path);
    expect(files.sort()).toEqual([
      `${eps}/archive/adopted/backup.dwg`,
      `${eps}/archive/runs/2026-06/20260601-0900_old/output/model.3dm`,
      "inputs/_sources/wireframe/2026-05-01_aaaaaaaa/MET - Wireframe.3dm",
      "inputs/_sources/wireframe/2026-05-01_aaaaaaaa/source.json",
    ]);
    expect(files.some((file) => neverDeleted(file) !== undefined)).toBe(false);
    const proposal = deletionProposal(path, eps, now, 90);
    expect(proposal).toMatchObject({ kind: "deletion", olderThanDays: 90, groups: expect.arrayContaining([{ folder: "inputs/_sources/wireframe/2026-05-01_aaaaaaaa", files: 2, bytes: 58 }]) });
    expect(deletionCandidates(path, eps, now, 400)).toEqual([]);
  });

  it("adds the deletion proposal to the verified proposals in the archive step", () => {
    write(`${eps}/archive/adopted/backup.dwg`, "backup");
    old(`${eps}/archive/adopted/backup.dwg`, 200, now);
    const folder = mkdtempSync(join(tmpdir(), "runner-archive-step-"));
    try {
      writeFileSync(join(folder, "in.json"), JSON.stringify({ proposals: [] }));
      const env = { SUPERAGENT2_WORKSTREAM_ROOT: join(path, eps), FLOW_INPUT_PROPOSALS: join(folder, "in.json"), FLOW_OUTPUT_PROPOSALS: join(folder, "out.json"), FLOW_PARAM_DAYS: "30", FLOW_PARAM_DELETEDAYS: "90" };
      expect(runFlowBuiltin("superagent2:archive-runs", path, env, now)?.code).toBe(0);
      const written = JSON.parse(readFileSync(join(folder, "out.json"), "utf8")) as { proposals: { kind: string; files: { path: string }[] }[] };
      expect(written.proposals.map((item) => item.kind)).toEqual(["deletion"]);
      expect(written.proposals[0]!.files.map((file) => file.path)).toEqual([`${eps}/archive/adopted/backup.dwg`]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("deletes exactly the listed files when the owner accepts, commits the removal, and refuses to delete a log", async () => {
    write(`${eps}/archive/adopted/backup.dwg`, "backup");
    write(`${eps}/archive/adopted/plan.txt`, "old plan");
    write(`${eps}/archive/adopted/keep.txt`, "keep");
    git("-c", "user.name=t", "-c", "user.email=t@t", "add", "--all");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "Adopted leftovers");
    const proposal = { kind: "deletion" as const, title: "Delete", olderThanDays: 90, groups: [], files: [
      { path: `${eps}/archive/adopted/backup.dwg`, size: 6, reason: "old" },
      { path: `${eps}/archive/adopted/plan.txt`, size: 8, reason: "old" },
    ] };
    const edits = projectEditsOf(proposal, eps) ?? [];
    expect(edits).toEqual([{ mode: "delete", path: `${eps}/archive/adopted/backup.dwg` }, { mode: "delete", path: `${eps}/archive/adopted/plan.txt` }]);
    const state = await opened(3, { edits });
    expect(existsSync(join(path, eps, "archive", "adopted", "backup.dwg"))).toBe(false);
    expect(existsSync(join(path, eps, "archive", "adopted", "plan.txt"))).toBe(false);
    expect(readFileSync(join(path, eps, "archive", "adopted", "keep.txt"), "utf8")).toBe("keep");
    expect(git("show", "--name-status", "--format=", state.ownerChanges!)).toBe(`D\t${eps}/archive/adopted/plan.txt`);
    workIn("The old leftovers were deleted.");
    const done = await finished(state);
    expect(done.ok ? "" : checkReport(done.checks)).toBe("");
    const refused = await projectGit((given) => openLocalRun(given, { target: { id: "local:met", path }, ticket: 4, title: "t", machine: null, now, workstream: "eps", edits: [{ mode: "delete", path: `${eps}/docs/log.md` }] }));
    expect(refused.ok ? "" : refused.reason).toContain("is the work log, which is never deleted");
    expect(existsSync(join(path, eps, "docs", "log.md"))).toBe(true);
  });
});
