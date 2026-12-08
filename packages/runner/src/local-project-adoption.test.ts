import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type AdoptionInventory, AdoptionPlan, adoptionPlanProblems, type AdoptionTarget } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Git } from "./git.js";
import { commitAdoption, compareWithInventory, restoreAdoption, startExecution, takeInventory, verifyAdoption } from "./local-project-adoption.js";
import { projectCheck } from "./local-project-check.js";
import { projectGitProgram, withProjectGit } from "./project-git.js";

let scratch: string;
let root: string;
let logPath: string;

const gitOptions = { platform: process.platform, environment: process.env };
const projectGit = <T>(body: (git: Git) => Promise<T>): Promise<T> => withProjectGit(gitOptions, projectGitProgram(gitOptions) ?? "git", body);
const inventoryOptions = { platform: process.platform, git: (body: (git: Git) => Promise<unknown>) => projectGit(body), now: () => 1_000 };
const target = (): AdoptionTarget => ({ id: "local:met", name: "MET facade", path: root });

function write(path: string, content: string | Buffer): void {
  const file = join(root, ...path.split("/"));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function snapshot(folder: string): string[] {
  const entries: string[] = [];
  const visit = (relative: string) => {
    for (const name of readdirSync(relative === "" ? folder : join(folder, relative))) {
      const path = relative === "" ? name : `${relative}/${name}`;
      if (path === ".git") continue;
      const full = join(folder, ...path.split("/"));
      if (statSync(full).isDirectory()) {
        entries.push(`${path}/`);
        visit(path);
      } else entries.push(`${path} ${createHash("sha256").update(readFileSync(full)).digest("hex")}`);
    }
  };
  visit("");
  return entries.sort();
}

function git(...args: string[]): string {
  try {
    return execFileSync("git", ["-c", "safe.directory=*", "-c", "core.autocrlf=false", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (error) {
    const failed = error as { message: string; status?: number | null; signal?: string | null; stderr?: string };
    throw new Error(`${failed.message}
exit ${failed.status ?? "none"}, signal ${failed.signal ?? "none"}
stderr: ${failed.stderr ?? ""}`);
  }
}

const plan = AdoptionPlan.parse({
  summary: { en: "One stone workstream with its inputs, tools and archive.", zh: "一条石材工作线，含输入、工具和归档。" },
  workstreams: [{ id: "stone", name: "Stone surfaces", path: "02_Stone" }],
  moves: [
    { from: "inputs/2026-11-01 drawings/A.dwg", to: "02_Stone/inputs/2026-11-01_drawings/A.dwg" },
    { from: "model.3dm", to: "02_Stone/archive/model.3dm" },
    { from: "scripts/check.py", to: "02_Stone/tools/check.py" },
    { from: "params/levels.json", to: "02_Stone/config/levels.json" },
    { from: "out/2026-11-02/result.csv", to: "02_Stone/archive/out/2026-11-02/result.csv" },
  ],
  replaced: [
    { from: "Plan.md", into: ["docs/status.md", "02_Stone/docs/method.md"], reason: "The plan holds the status and the method." },
    { from: "worklog.txt", into: ["02_Stone/docs/log.md"], reason: "The old work log becomes the workstream's log." },
  ],
  deletions: [{ path: "model.3dmbak", reason: "A stray Rhino backup of model.3dm." }],
  documents: [{ path: "02_Stone/config/levels.schema.json", from: ["params/levels.json"], content: "The schema of the levels." }],
});

function writeDocuments(): void {
  write("docs/status.md", "# Status\n\nThe stone surfaces are being checked.\n");
  write("02_Stone/docs/method.md", "# Method\n\nThe surfaces are checked against the levels.\n");
  write("02_Stone/docs/log.md", "# Log\n\n## 2026-11-02 09:00 — check\n\nThe first check ran.\n");
  write("02_Stone/config/levels.schema.json", `${JSON.stringify({ type: "object" })}\n`);
}

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "runner-adoption-"));
  root = join(scratch, "MET agent");
  logPath = join(scratch, "state", "moves.json");
  write("Plan.md", "# Plan\nCheck the stone surfaces.\nKeep notes in C:\\Users\\owner\\MET.\n");
  write("worklog.txt", "2026-11-02 first check\n");
  write("model.3dm", Buffer.alloc(4096, 7));
  write("model.3dmbak", Buffer.alloc(4096, 7));
  write("inputs/2026-11-01 drawings/A.dwg", Buffer.alloc(2048, 3));
  write("scripts/check.py", "print('checked')\n");
  write("params/levels.json", `${JSON.stringify({ L1: 0, L2: 4.2 })}\n`);
  write("out/2026-11-02/result.csv", "panel,deviation\nP1,0.002\n");
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

async function inventoried(): Promise<AdoptionInventory> {
  const taken = await takeInventory(target(), inventoryOptions);
  if (!taken.ok) throw new Error(taken.reason);
  expect(adoptionPlanProblems(plan, taken.inventory)).toEqual([]);
  const compared = await compareWithInventory(root, taken.inventory);
  expect(compared.problems).toEqual([]);
  return compared.inventory;
}

describe("adopting a folder", () => {
  it("records every file without changing anything", async () => {
    const before = snapshot(root);
    const taken = await takeInventory(target(), inventoryOptions);
    expect(taken.ok).toBe(true);
    if (!taken.ok) return;
    expect(taken.inventory.files.map((file) => file.path).sort()).toEqual([
      "Plan.md", "inputs/2026-11-01 drawings/A.dwg", "model.3dm", "model.3dmbak", "out/2026-11-02/result.csv", "params/levels.json", "scripts/check.py", "worklog.txt",
    ]);
    expect(taken.inventory.files.every((file) => file.sha256?.length === 64)).toBe(true);
    expect(taken.inventory.git).toBeNull();
    expect(snapshot(root)).toEqual(before);
  });

  it("moves the files by the approved plan, deletes only the listed backup, passes the project check and makes one commit", async () => {
    const inventory = await inventoried();
    const started = startExecution({ root, target: target(), inventory, plan, logPath });
    expect(started).toMatchObject({ ok: true });
    expect(existsSync(join(root, "model.3dmbak"))).toBe(false);
    writeDocuments();
    expect(await verifyAdoption(root, inventory, plan)).toEqual([]);
    const checks = await projectCheck(root, { environment: process.env, platform: process.platform });
    expect(checks.filter((check) => !check.ok)).toEqual([]);
    const commit = await projectGit((runner) => commitAdoption(runner, root, target(), plan, inventory, logPath));
    expect(git("rev-list", "--count", "HEAD")).toBe("1");
    expect(git("rev-parse", "HEAD")).toBe(commit);
    const hashes = new Map(inventory.files.map((file) => [file.path, file.sha256]));
    for (const move of plan.moves) {
      expect(createHash("sha256").update(readFileSync(join(root, ...move.to.split("/")))).digest("hex")).toBe(hashes.get(move.from));
    }
    const tracked = git("ls-files").split("\n");
    expect(tracked).toContain(".superagent2/project.json");
    expect(tracked).toContain("02_Stone/tools/check.py");
    expect(tracked).not.toContain("02_Stone/archive/model.3dm");
    expect(tracked.some((path) => path.startsWith(".superagent2-adoption"))).toBe(false);
    const declared = JSON.parse(readFileSync(join(root, ".superagent2", "project.json"), "utf8"));
    expect(declared).toMatchObject({ schema: 2, id: "local:met", name: "MET facade", workstreams: [{ id: "stone", path: "02_Stone" }] });
  });

  it("fails verification when an unlisted file is lost and restores the folder byte for byte", async () => {
    const before = snapshot(root);
    const inventory = await inventoried();
    expect(startExecution({ root, target: target(), inventory, plan, logPath })).toMatchObject({ ok: true });
    writeDocuments();
    rmSync(join(root, "02_Stone", "archive", "model.3dm"));
    writeFileSync(join(root, "02_Stone", "tools", "check.py"), "print('changed')\n");
    const problems = await verifyAdoption(root, inventory, plan);
    expect(problems).toEqual([
      "model.3dm is missing: it should be at 02_Stone/archive/model.3dm.",
      "02_Stone/tools/check.py does not have the content of scripts/check.py any more.",
    ]);
    expect(await restoreAdoption(root, inventory, logPath)).toEqual([]);
    expect(snapshot(root)).toEqual(before);
    expect(existsSync(join(root, ".git"))).toBe(false);
    expect(existsSync(logPath)).toBe(false);
  });

  it("refuses to execute when the folder changed after the inventory", async () => {
    const inventory = await inventoried();
    write("late.txt", "added\n");
    const compared = await compareWithInventory(root, inventory);
    expect(compared.problems).toEqual(["late.txt was added after the inventory."]);
  });

  it("commits on top of an existing history and refuses a repository with uncommitted changes", async () => {
    git("init", "--quiet", "--initial-branch=main");
    git("-c", "user.name=Owner", "-c", "user.email=owner@example.invalid", "add", "Plan.md");
    git("-c", "user.name=Owner", "-c", "user.email=owner@example.invalid", "commit", "--quiet", "-m", "Start");
    write("Plan.md", "# Plan\nChanged.\n");
    const refused = await takeInventory(target(), inventoryOptions);
    expect(refused).toMatchObject({ ok: false, state: "refused" });
    expect(refused.ok ? "" : refused.reason).toContain("uncommitted changes");
    git("checkout", "--", "Plan.md");
    const inventory = await inventoried();
    expect(inventory.git?.head).toMatch(/^[0-9a-f]{40}$/);
    expect(startExecution({ root, target: target(), inventory, plan, logPath })).toMatchObject({ ok: true });
    writeDocuments();
    expect(await verifyAdoption(root, inventory, plan)).toEqual([]);
    await projectGit((runner) => commitAdoption(runner, root, target(), plan, inventory, logPath));
    expect(git("rev-list", "--count", "HEAD")).toBe("2");
    expect(git("log", "-1", "--format=%s")).toBe("Adopt the folder as the local project MET facade");
  });

  it("refuses an empty folder and one that is already a local project", async () => {
    const empty = join(scratch, "empty");
    mkdirSync(empty);
    expect(await takeInventory({ ...target(), path: empty }, inventoryOptions)).toMatchObject({ ok: false, state: "refused" });
    write(".superagent2/project.json", JSON.stringify({ schema: 2, id: "local:other", name: "Other", workstreams: [], sources: [], writable: [], readOnly: [], appendOnly: [], protected: [], binaryPatterns: [], largeFileBytes: 1 }));
    const refused = await takeInventory(target(), inventoryOptions);
    expect(refused.ok ? "" : refused.reason).toContain("already the local project local:other");
  });
});
