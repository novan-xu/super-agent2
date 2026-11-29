import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalRunRecord, localRunLockFile, localRunText } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Git } from "./git.js";
import { compareManifests, finishLocalRun, localRunName, type LocalRunState, manifestOf, openLocalRun, readManifest, readRunLock, releaseLocalRun } from "./local-project-run.js";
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

const finish = (state: LocalRunState, outcome: "done" | "failed" = "done") =>
  projectGit((given) => finishLocalRun(given, { state, reference: "AE-2026-11-29", title: "Export the layers", outcome, now: new Date(2026, 10, 29, 9, 40) }));

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "runner-local-run-"));
  path = join(root, "rhino");
  const result = await scaffoldLocalProject({ id: "local:rhino", name: "Rhino flows", path }, options);
  expect(result.state).toBe("created");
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
    expect(readRunLock(path)).toMatchObject({ ticket: 7, run: state.run, base: head, machine: "studio" });
    expect(readManifest(path, state.run)).toMatchObject({ run: state.run, base: head, files: [] });
  });

  it("commits the owner's uncommitted changes before the run and leaves large files out of Git", async () => {
    writeFileSync(join(path, "docs", "status.md"), "# Status\n\nThe owner wrote this.\n");
    writeFileSync(join(path, "inputs", "notes.txt"), "new material\n");
    writeFileSync(join(path, "inputs", "big.txt"), "x".repeat(6 * 1024 * 1024));
    const state = await opened(7);
    expect(state.ownerChanges).toBe(git("rev-parse", "HEAD"));
    expect(state.base).toBe(state.ownerChanges);
    expect(git("log", "-1", "--format=%s")).toBe(`Owner changes before ${state.run}`);
    expect(git("show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual(["docs/status.md", "inputs/notes.txt"]);
    expect(readManifest(path, state.run).files.map((entry) => entry.path)).toEqual(["inputs/big.txt"]);
  });

  it("lets only one ticket hold a project and continues the same run for the holder", async () => {
    const first = await opened(7);
    const second = await open(8, "Another task");
    expect(second.ok).toBe(false);
    expect(second.ok ? "" : second.reason).toContain(localRunLockFile);
    writeFileSync(join(path, "tools", "half.mjs"), "export {};\n");
    const again = await open(7);
    expect(again).toMatchObject({ ok: true, resumed: true, state: { run: first.run, base: first.base, ownerChanges: null } });
    expect(git("rev-list", "--count", "HEAD")).toBe("1");
    expect(releaseLocalRun(path, 8)).toBe(false);
    expect(releaseLocalRun(path, 7)).toBe(true);
    expect(existsSync(join(path, localRunLockFile))).toBe(false);
  });

  it("commits the run once, writes run.json, lists the changes and releases the lock", async () => {
    writeFileSync(join(path, "inputs", "model.3dm"), "model v1");
    writeFileSync(join(path, "inputs", "old.pdf"), "old drawing");
    writeFileSync(join(path, "inputs", "same.png"), "unchanged");
    const state = await opened(7);
    const runFolder = join(path, "runs", state.run);
    mkdirSync(join(runFolder, "output"), { recursive: true });
    writeFileSync(join(runFolder, "output", "result.md"), "Done.\n");
    writeFileSync(join(path, "docs", "status.md"), "# Status\n\nThe export ran.\n");
    rmSync(join(path, "tools", "check.mjs"));
    writeFileSync(join(path, "inputs", "model.3dm"), "model v2 with more");
    rmSync(join(path, "inputs", "old.pdf"));
    writeFileSync(join(runFolder, "output", "plan.pdf"), "new drawing");
    utimesSync(join(path, "inputs", "same.png"), new Date(2027, 0, 1), new Date(2027, 0, 1));
    const summary = await finish(state);
    expect(git("rev-list", "--count", "HEAD")).toBe("2");
    expect(git("log", "-1", "--format=%s")).toBe(`Run ${state.run}: Export the layers`);
    expect(git("status", "--porcelain")).toBe("");
    expect(summary).toMatchObject({ project: "local:rhino", run: state.run, owner: state.ownerChanges, base: state.base, commit: git("rev-parse", "HEAD"), omitted: 0 });
    expect(summary.tracked).toEqual({
      added: [`.superagent2/manifests/${state.run}.json`, `runs/${state.run}/output/result.md`],
      changed: ["docs/status.md"],
      deleted: ["tools/check.mjs"],
    });
    expect(summary.untracked).toEqual({ added: [`runs/${state.run}/output/plan.pdf`], changed: ["inputs/model.3dm"], deleted: ["inputs/old.pdf"] });
    const record = LocalRunRecord.parse(JSON.parse(readFileSync(join(runFolder, "run.json"), "utf8")));
    expect(record).toMatchObject({ ticket: 7, reference: "AE-2026-11-29", title: "Export the layers", outcome: "done", commits: { owner: state.ownerChanges, base: state.base }, untracked: summary.untracked });
    expect(git("show", "--name-only", "--format=", "HEAD")).toContain(`runs/${state.run}/run.json`);
    expect(readRunLock(path)).toBeUndefined();
    expect(localRunText(summary)).toContain(`Commits: ${state.base.slice(0, 12)}..${summary.commit.slice(0, 12)}`);
  });

  it("keeps the run folder when a ticket runs again after handing back", async () => {
    const first = await opened(7);
    await finish(first, "failed");
    const second = await opened(7, "A different title");
    expect(second.run).toBe(first.run);
    expect(second.base).toBe(git("rev-parse", "HEAD"));
  });

  it("refuses a folder that is not a Git repository or belongs to another project", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    const notGit = await projectGit((given) => openLocalRun(given, { target: { id: "local:plain", path: plain }, ticket: 1, title: "t", machine: null, now: at }));
    expect(notGit.ok ? "" : notGit.reason).toContain("is not a Git repository");
    expect(existsSync(join(plain, ".superagent2"))).toBe(false);
    const other = await projectGit((given) => openLocalRun(given, { target: { id: "local:other", path }, ticket: 1, title: "t", machine: null, now: at }));
    expect(other.ok ? "" : other.reason).toContain("belongs to the local project local:rhino");
    expect(readRunLock(path)).toBeUndefined();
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
