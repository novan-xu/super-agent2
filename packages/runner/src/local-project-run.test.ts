import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReport, LocalRunRecord, type LocalRunSummary, localRunText } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Git } from "./git.js";
import { compareManifests, finishLocalRun, lockPathOf, localRunName, type LocalRunState, manifestOf, openLocalRun, readManifest, readRunLock, releaseLocalRun } from "./local-project-run.js";
import { projectCheck } from "./local-project-check.js";
import { scaffoldLocalProject } from "./local-project-scaffold.js";
import { projectGitProgram, withProjectGit } from "./project-git.js";

const options = { platform: process.platform, environment: process.env };
const at = new Date(2026, 10, 29, 9, 5);
let root: string;
let path: string;

function git(...args: string[]): string {
  return execFileSync("git", ["-c", "safe.directory=*", ...args], { cwd: path, encoding: "utf8" }).trim();
}

function projectGit<T>(body: (git: Git) => Promise<T>): Promise<T> {
  return withProjectGit(options, projectGitProgram(options) ?? "git", body);
}

const open = (ticket: number, title = "Export the layers") =>
  projectGit((given) => openLocalRun(given, { target: { id: "local:rhino", path }, ticket, title, machine: "studio", now: at }));

async function opened(ticket: number, title?: string): Promise<LocalRunState> {
  const result = await open(ticket, title);
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

const finished = (state: LocalRunState, outcome: "done" | "failed" = "done") =>
  projectGit((given) => finishLocalRun(given, { state, reference: "AE-2026-11-29", title: "Export the layers", outcome, now: new Date(2026, 10, 29, 9, 40), checks: options }));

function appendLog(): void {
  const log = join(path, "W", "docs", "log.md");
  writeFileSync(log, `${readFileSync(log, "utf8")}\n## 2026-11-29 09:05 — export\n\nThe layers were exported.\n`);
}

async function finish(state: LocalRunState, outcome: "done" | "failed" = "done"): Promise<LocalRunSummary> {
  appendLog();
  const result = await finished(state, outcome);
  if (!result.ok) throw new Error(checkReport(result.checks));
  return result.summary;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "runner-local-run-"));
  path = join(root, "rhino");
  const result = await scaffoldLocalProject({ id: "local:rhino", name: "Rhino flows", path, workstreams: [{ id: "work", name: "Work", path: "W" }] }, options);
  expect(result).toMatchObject({ state: "created" });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("local project runs", () => {
  it("names a run by its local start time and its title", () => {
    expect(localRunName(at, "Export the layers!")).toBe("20261129-0905_export-the-layers");
    expect(localRunName(at, "导出")).toBe("20261129-0905_run");
  });

  it("takes the lock, records the manifest and starts from the current commit on a clean tree", async () => {
    const head = git("rev-parse", "HEAD");
    const state = await opened(7);
    expect(state).toMatchObject({ project: "local:rhino", root: path, run: "20261129-0905_export-the-layers", ticket: 7, base: head, ownerChanges: null });
    expect(git("rev-list", "--count", "HEAD")).toBe("1");
    expect(readRunLock(path, "work")).toMatchObject({ ticket: 7, run: state.run, base: head, machine: "studio" });
    expect(readManifest(path, state.run)).toMatchObject({ run: state.run, base: head, files: [] });
  });

  it("commits the owner's uncommitted changes before the run and leaves large files out of Git", async () => {
    writeFileSync(join(path, "W", "docs", "status.md"), "# Status\n\nThe owner wrote this.\n");
    writeFileSync(join(path, "inputs", "notes.txt"), "new material\n");
    writeFileSync(join(path, "inputs", "big.txt"), "x".repeat(6 * 1024 * 1024));
    const state = await opened(7);
    expect(state.ownerChanges).toBe(git("rev-parse", "HEAD"));
    expect(state.base).toBe(state.ownerChanges);
    expect(git("log", "-1", "--format=%s")).toBe(`Owner changes before ${state.run}`);
    expect(git("show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual(["W/docs/status.md", "inputs/notes.txt"]);
    expect(readManifest(path, state.run).files.map((entry) => entry.path)).toEqual(["inputs/big.txt"]);
  });

  it("lets only one ticket hold a project and continues the same run for the holder", async () => {
    const first = await opened(7);
    const second = await open(8, "Another task");
    expect(second.ok).toBe(false);
    expect(second.ok ? "" : second.reason).toContain("Only one task runs in a workstream at a time");
    writeFileSync(join(path, "W", "tools", "half.mjs"), "export {};\n");
    const again = await open(7);
    expect(again).toMatchObject({ ok: true, resumed: true, state: { run: first.run, base: first.base, ownerChanges: null } });
    expect(git("rev-list", "--count", "HEAD")).toBe("1");
    expect(releaseLocalRun(path, 8)).toBe(false);
    expect(releaseLocalRun(path, 7)).toBe(true);
    expect(existsSync(lockPathOf(path, "work"))).toBe(false);
  });

  it("commits the run once after its checks pass, writes run.json, lists the changes and releases the lock", async () => {
    mkdirSync(join(path, "W", "deliverables", "drawings"));
    writeFileSync(join(path, "W", "deliverables", "drawings", "model.3dm"), "model v1");
    writeFileSync(join(path, "W", "deliverables", "old.pdf"), "old drawing");
    writeFileSync(join(path, "inputs", "same.png"), "unchanged");
    writeFileSync(join(path, "W", "tools", "extra.mjs"), "export {};\n");
    const state = await opened(7);
    const runFolder = join(path, "W", "runs", state.run);
    const backup = join(path, ".superagent2", "backup", state.run);
    mkdirSync(join(runFolder, "output"), { recursive: true });
    mkdirSync(join(backup, "W", "deliverables", "drawings"), { recursive: true });
    writeFileSync(join(runFolder, "output", "result.md"), "Done.\n");
    writeFileSync(join(path, "W", "docs", "status.md"), "# Status\n\nThe export ran.\n");
    rmSync(join(path, "W", "tools", "extra.mjs"));
    copyFileSync(join(path, "W", "deliverables", "drawings", "model.3dm"), join(backup, "W", "deliverables", "drawings", "model.3dm"));
    writeFileSync(join(path, "W", "deliverables", "drawings", "model.3dm"), "model v2 with more");
    copyFileSync(join(path, "W", "deliverables", "old.pdf"), join(backup, "W", "deliverables", "old.pdf"));
    rmSync(join(path, "W", "deliverables", "old.pdf"));
    writeFileSync(join(runFolder, "output", "plan.pdf"), "new drawing");
    utimesSync(join(path, "inputs", "same.png"), new Date(2027, 0, 1), new Date(2027, 0, 1));
    const summary = await finish(state);
    expect(git("rev-list", "--count", "HEAD")).toBe("3");
    expect(git("log", "-1", "--format=%s")).toBe(`Run ${state.run}: Export the layers`);
    expect(git("status", "--porcelain")).toBe("");
    expect(summary).toMatchObject({ project: "local:rhino", workstream: "work", folder: `W/runs/${state.run}`, run: state.run, owner: state.ownerChanges, base: state.base, commit: git("rev-parse", "HEAD"), omitted: 0, checks: { passed: true } });
    expect(summary.tracked).toEqual({
      added: [`W/runs/${state.run}/output/result.md`],
      changed: ["W/docs/log.md", "W/docs/status.md"],
      deleted: ["W/tools/extra.mjs"],
    });
    expect(summary.untracked).toEqual({
      added: [`.superagent2/backup/${state.run}/W/deliverables/drawings/model.3dm`, `.superagent2/backup/${state.run}/W/deliverables/old.pdf`, `W/runs/${state.run}/output/plan.pdf`],
      changed: ["W/deliverables/drawings/model.3dm"],
      deleted: ["W/deliverables/old.pdf"],
    });
    const record = LocalRunRecord.parse(JSON.parse(readFileSync(join(runFolder, "run.json"), "utf8")));
    expect(record).toMatchObject({ workstream: "work", ticket: 7, reference: "AE-2026-11-29", title: "Export the layers", outcome: "done", commits: { owner: state.ownerChanges, base: state.base }, untracked: summary.untracked, checks: { passed: true } });
    expect(record.checks?.results.map((result) => result.name)).toEqual([
      "writable-paths", "binary-backups", "run-record", "status-updated", "log-updated", "expected-outputs",
      "structure", "sentences", "tool-comments", "config-schemas", "decisions", "project-command",
    ]);
    expect(git("show", "--name-only", "--format=", "HEAD")).toContain(`W/runs/${state.run}/run.json`);
    expect(git("show", "--name-only", "--format=", "HEAD")).toContain(`.superagent2/manifests/${state.run}.json`);
    expect(readRunLock(path, "work")).toBeUndefined();
    expect(localRunText(summary)).toBe(`Workstream: work\nRun folder: W/runs/${state.run}\nChecks: all 12 passed`);
  });

  it("makes no commit and keeps the lock when the run check fails", async () => {
    const state = await opened(7);
    writeFileSync(join(path, "AGENTS.md"), "# Changed\n");
    const result = await finished(state);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : checkReport(result.checks)).toContain("AGENTS.md: changed, but it is read-only (AGENTS.md)");
    expect(result.ok ? "" : checkReport(result.checks)).toContain("docs/status.md: not updated in the run");
    expect(git("rev-list", "--count", "HEAD")).toBe("1");
    expect(readRunLock(path, "work")).toMatchObject({ ticket: 7 });
    expect(LocalRunRecord.parse(JSON.parse(readFileSync(join(path, "W", "runs", state.run, "run.json"), "utf8"))).checks?.passed).toBe(false);
    writeFileSync(join(path, "AGENTS.md"), git("show", "HEAD:AGENTS.md") + "\n");
    writeFileSync(join(path, "W", "docs", "status.md"), "# Status\n\nFixed.\n");
    const again = await opened(7);
    expect(again).toMatchObject({ run: state.run, base: state.base });
    expect((await finish(again)).checks?.passed).toBe(true);
    expect(git("rev-list", "--count", "HEAD")).toBe("2");
  });

  it("keeps the run folder when a ticket runs again after handing back", async () => {
    const first = await opened(7);
    writeFileSync(join(path, "W", "docs", "status.md"), "# Status\n\nIt failed.\n");
    await finish(first, "failed");
    const second = await opened(7, "A different title");
    expect(second.run).toBe(first.run);
    expect(second.base).toBe(git("rev-parse", "HEAD"));
  });

  it("refuses to start when the project check fails before the run", async () => {
    writeFileSync(join(path, "W", "docs", "status.md"), "# Status\n\nOne sentence. Two sentences.\n");
    const refused = await projectGit((given) => openLocalRun(given, {
      target: { id: "local:rhino", path }, ticket: 7, title: "t", machine: null, now: at, precheck: () => projectCheck(path, options),
    }));
    expect(refused.ok ? "" : refused.reason).toContain("docs/status.md:3:");
    expect(readRunLock(path, "work")).toBeUndefined();
    expect(git("rev-list", "--count", "HEAD")).toBe("1");
  });

  it("refuses a folder that is not a Git repository or belongs to another project", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    const notGit = await projectGit((given) => openLocalRun(given, { target: { id: "local:plain", path: plain }, ticket: 1, title: "t", machine: null, now: at }));
    expect(notGit.ok ? "" : notGit.reason).toContain("is not a Git repository");
    expect(existsSync(join(plain, ".superagent2"))).toBe(false);
    const other = await projectGit((given) => openLocalRun(given, { target: { id: "local:other", path }, ticket: 1, title: "t", machine: null, now: at }));
    expect(other.ok ? "" : other.reason).toContain("belongs to the local project local:rhino");
    expect(readRunLock(path, "work")).toBeUndefined();
  });

  it("works in the only workstream, and needs a named one when the project has several or none", async () => {
    expect((await opened(7)).workstream).toEqual({ id: "work", path: "W" });
    releaseLocalRun(path, 7);
    const declaration = join(path, ".superagent2", "project.json");
    const file = JSON.parse(readFileSync(declaration, "utf8"));
    writeFileSync(declaration, JSON.stringify({ ...file, workstreams: [...file.workstreams, { id: "other", name: "Other", path: "Other" }] }));
    const unnamed = await open(8);
    expect(unnamed.ok ? "" : unnamed.reason).toContain("has the workstreams work (W), other (Other); name the workstream");
    const named = (workstream: string) => projectGit((given) => openLocalRun(given, { target: { id: "local:rhino", path }, ticket: 8, title: "t", machine: null, now: at, workstream }));
    const unknown = await named("nope");
    expect(unknown.ok ? "" : unknown.reason).toContain("has no workstream nope");
    const legacy = await named("project");
    expect(legacy.ok ? "" : legacy.reason).toContain("The project level no longer runs tasks, and every run works in one workstream. The local project local:rhino has the workstreams work (W), other (Other)");
    writeFileSync(declaration, JSON.stringify({ ...file, workstreams: [] }));
    rmSync(join(path, "W"), { recursive: true, force: true });
    const none = await open(8);
    expect(none.ok ? "" : none.reason).toContain("has no workstream yet");
    expect(readRunLock(path, "work")).toBeUndefined();
  });

  it("compares manifests by content when the hash is known and by time otherwise", async () => {
    writeFileSync(join(path, "a.bin"), "same");
    const before = await manifestOf(path, ["a.bin"]);
    const touched = [{ ...before[0]!, modified: before[0]!.modified + 1000 }];
    expect(compareManifests(before, touched)).toEqual({ added: [], changed: [], deleted: [] });
    const unhashed = [{ ...before[0]!, hash: null }];
    expect(compareManifests(unhashed, [{ ...unhashed[0]!, modified: before[0]!.modified + 1000 }])).toEqual({ added: [], changed: ["a.bin"], deleted: [] });
    const large = await manifestOf(path, ["a.bin"], new Map(), 2);
    expect(large[0]!.hash).toBeNull();
  });
});
