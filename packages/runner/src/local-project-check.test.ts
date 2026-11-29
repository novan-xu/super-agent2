import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LocalCheckResult, localProjectFile, LocalProjectFile } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Git } from "./git.js";
import { decisionProblems, matchesPattern, projectCheck, runCheck } from "./local-project-check.js";
import { projectCli } from "./local-project-cli.js";
import { type LocalRunState, openLocalRun, protectedEntries, readManifest, runChanges } from "./local-project-run.js";
import { scaffoldLocalProject } from "./local-project-scaffold.js";
import { projectGitProgram, withProjectGit } from "./project-git.js";

const options = { platform: process.platform, environment: process.env };
let root: string;
let path: string;

function projectGit<T>(body: (git: Git) => Promise<T>): Promise<T> {
  return withProjectGit(options, projectGitProgram(options) ?? "git", body);
}

function write(relative: string, content: string): void {
  const file = join(path, ...relative.split("/"));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
}

function declare(change: (file: LocalProjectFile) => LocalProjectFile): void {
  const file = LocalProjectFile.parse(JSON.parse(readFileSync(join(path, localProjectFile), "utf8")));
  write(localProjectFile, `${JSON.stringify(change(file), null, 2)}\n`);
}

async function open(): Promise<LocalRunState> {
  const result = await projectGit((git) => openLocalRun(git, { target: { id: "local:rhino", path }, ticket: 3, title: "Check the run", machine: null, now: new Date(2026, 10, 29, 10, 0) }));
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

function record(state: LocalRunState): void {
  write(`runs/${state.run}/run.json`, `${JSON.stringify({
    schema: 1, project: "local:rhino", run: state.run, ticket: 3, reference: null, title: "Check the run", startedAt: "2026-11-29T15:00:00.000Z", endedAt: "2026-11-29T15:30:00.000Z",
    outcome: "done", commits: { owner: state.ownerChanges, base: state.base }, tracked: { added: [], changed: [], deleted: [] }, untracked: { added: [], changed: [], deleted: [] },
  }, null, 2)}\n`);
}

async function checkRun(state: LocalRunState): Promise<LocalCheckResult[]> {
  return projectGit(async (git) => {
    const manifest = readManifest(path, state.run);
    const changes = await runChanges(git, path, manifest);
    const protectedNow = await protectedEntries(path, manifest.protected.map((entry) => entry.path), new Map(), manifest.hashLimit);
    return runCheck({ root: path, run: state.run, manifest, changes, protectedNow, options });
  });
}

function failures(results: readonly LocalCheckResult[]): Record<string, string[]> {
  return Object.fromEntries(results.filter((result) => !result.ok).map((result) => [result.name, result.problems]));
}

async function passingRun(): Promise<LocalRunState> {
  const state = await open();
  record(state);
  write("docs/status.md", "# Status\n\nThe run is done.\n");
  return state;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "runner-local-check-"));
  path = join(root, "rhino");
  expect((await scaffoldLocalProject({ id: "local:rhino", name: "Rhino flows", path }, options)).state).toBe("created");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the project check", () => {
  it("passes on a scaffolded project", async () => {
    const results = await projectCheck(path, options);
    expect(failures(results)).toEqual({});
    expect(results.map((result) => result.name)).toEqual(["structure", "sentences", "tool-comments", "config-schemas", "decisions", "project-command"]);
  });

  it("names the file and line of a wrapped sentence, a comment in tools and an invalid config file", async () => {
    write("docs/method.md", "# Method\n\nFirst sentence. Second sentence on the same line.\n");
    write("tools/export.mjs", "// exports the layers\nexport const layers = 1;\n");
    write("config/layers.json", "{\"count\": \"three\"}\n");
    write("config/layers.schema.json", "{\"type\": \"object\", \"properties\": {\"count\": {\"type\": \"integer\"}}}\n");
    write("config/orphan.json", "{}\n");
    const found = failures(await projectCheck(path, options));
    expect(found["sentences"]).toEqual([expect.stringMatching(/^docs\/method\.md:3: /)]);
    expect(found["tool-comments"]).toEqual([expect.stringMatching(/^tools\/export\.mjs:1: /)]);
    expect(found["config-schemas"]).toEqual(["config/layers.json: /count must be integer", "config/orphan.json: no schema at config/orphan.schema.json"]);
    expect(found["project-command"]?.[0]).toContain("node tools/check.mjs exited with 1");
  });

  it("reports a missing standard path and an invalid declaration", async () => {
    rmSync(join(path, "docs", "method.md"));
    write(".superagent2/check.json", "{\"command\": \"\"}\n");
    const found = failures(await projectCheck(path, options));
    expect(found["structure"]).toEqual(expect.arrayContaining(["docs/method.md: missing", expect.stringContaining(".superagent2/check.json: command")]));
  });

  it("checks that decision records have a date, a title, and what was chosen, why and the other options", () => {
    const good = "# Decisions\n\nIntro.\n\n## 2026-11-29 — Export format\n\n- **Chosen:** PDF.\n- **Why:** It prints.\n- **Other options:** DWG.\n";
    expect(decisionProblems(good)).toEqual([]);
    expect(decisionProblems("# Decisions\n\n## Export format\n\n- **Chosen:** PDF.\n- **Why:** It prints.\n- **Other options:** DWG.\n")).toEqual([
      "docs/decisions.md:3: a record heading needs a date and a title as \"## yyyy-mm-dd — title\"",
    ]);
    expect(decisionProblems("## 2026-02-30 — Bad date\n\n- **Chosen:** A.\n- **Why:** B.\n- **Other options:** C.\n")).toEqual([
      "docs/decisions.md:1: a record heading needs a date and a title as \"## yyyy-mm-dd — title\"",
    ]);
    expect(decisionProblems("## 2026-11-29 — Empty\n\nSome prose.\n")).toEqual(["docs/decisions.md:1: the record has no \"- **Chosen:**\" bullet"]);
    expect(decisionProblems("## 2026-11-29 — Partial\n\n- **Chosen:** A.\n- **Other options:** C.\n")).toEqual([
      "docs/decisions.md:4: expected \"- **Why:**\" here, found \"- **Other options:**\"",
    ]);
    expect(decisionProblems("## 2026-11-29 — Unfinished\n\n- **Chosen:** A.\n- **Why:**\n")).toEqual([
      "docs/decisions.md:4: \"- **Why:**\" says nothing",
      "docs/decisions.md:1: the record's last choice has no \"- **Other options:**\" bullet",
    ]);
  });
});

describe("the run check", () => {
  it("passes a run that changes only writable paths, adds inputs and updates the status", async () => {
    const state = await open();
    record(state);
    write("docs/status.md", "# Status\n\nNew material arrived.\n");
    write("inputs/2026-11-29_survey/points.csv", "x,y\n");
    write(`runs/${state.run}/output/result.md`, "Done.\n");
    expect(failures(await checkRun(state))).toEqual({});
  });

  it("fails a run that writes outside the writable paths or into a read-only path", async () => {
    const state = await passingRun();
    write("AGENTS.md", "# Changed\n");
    write("notes.txt", "stray\n");
    write("config/extra.json", "{}\n");
    write("config/extra.schema.json", "{}\n");
    expect(failures(await checkRun(state))["writable-paths"]).toEqual([
      "AGENTS.md: changed, but it is read-only (AGENTS.md)",
      "config/extra.json: added, but it is read-only (config/**)",
      "config/extra.schema.json: added, but it is read-only (config/**)",
      "notes.txt: added outside the writable paths",
    ]);
  });

  it("fails a run that changes or deletes an input that was there before", async () => {
    write("inputs/2026-11-28_brief/brief.md", "The brief.\n");
    write("inputs/2026-11-28_brief/site.pdf", "drawing");
    const state = await passingRun();
    write("inputs/2026-11-28_brief/brief.md", "The changed brief.\n");
    rmSync(join(path, "inputs", "2026-11-28_brief", "site.pdf"));
    expect(failures(await checkRun(state))["writable-paths"]).toEqual([
      "inputs/2026-11-28_brief/brief.md: changed, but inputs/** is append-only: a run may add new files there and never changes or deletes one that was there before",
      "inputs/2026-11-28_brief/site.pdf: deleted, but inputs/** is append-only: a run may add new files there and never changes or deletes one that was there before",
    ]);
  });

  it("fails a run that changes a protected file inside or outside the folder", async () => {
    const outside = join(root, "shared-standard.txt");
    writeFileSync(outside, "standard v1");
    write("tools/reference.json", "{}\n");
    declare((file) => ({ ...file, protected: [outside, "tools/reference.json"] }));
    const state = await passingRun();
    writeFileSync(outside, "standard v2");
    write("tools/reference.json", "{\"changed\": true}\n");
    expect(failures(await checkRun(state))["protected"]).toEqual([
      `${outside}: protected, and its content changed during the run`,
      "tools/reference.json: protected, and its content changed during the run",
    ]);
  });

  it("fails a run that overwrites a binary outside Git without a backup, and passes it with one", async () => {
    write("deliverables/model.3dm", "model v1");
    write("deliverables/plan.pdf", "plan v1");
    const state = await passingRun();
    const backup = join(path, ".superagent2", "backup", state.run, "deliverables");
    mkdirSync(backup, { recursive: true });
    copyFileSync(join(path, "deliverables", "plan.pdf"), join(backup, "plan.pdf"));
    write("deliverables/model.3dm", "model v2");
    write("deliverables/plan.pdf", "plan v2");
    expect(failures(await checkRun(state))["binary-backups"]).toEqual([`deliverables/model.3dm: changed or deleted without a backup at .superagent2/backup/${state.run}/deliverables/model.3dm`]);
    writeFileSync(join(backup, "model.3dm"), "not the original");
    expect(failures(await checkRun(state))["binary-backups"]).toEqual([`.superagent2/backup/${state.run}/deliverables/model.3dm: not a copy of deliverables/model.3dm as it was before the run`]);
    writeFileSync(join(backup, "model.3dm"), "model v1");
    expect(failures(await checkRun(state))["binary-backups"]).toBeUndefined();
  });

  it("fails a run without a complete run.json or without a status update", async () => {
    const state = await open();
    expect(failures(await checkRun(state))).toMatchObject({
      "run-record": [`runs/${state.run}/run.json: missing`],
      "status-updated": ["docs/status.md: not updated in the run"],
    });
    write(`runs/${state.run}/run.json`, "{\"schema\": 1}\n");
    expect(failures(await checkRun(state))["run-record"]?.[0]).toContain(`runs/${state.run}/run.json: project:`);
  });

  it("checks the expected outputs a run declares against their schemas", async () => {
    const state = await passingRun();
    write(`runs/${state.run}/expected.json`, JSON.stringify({ outputs: [{ path: "output/members.json", schema: "tools/members.schema.json" }, { path: "output/report.pdf" }] }));
    write("tools/members.schema.json", "{\"type\": \"array\", \"items\": {\"type\": \"number\"}}\n");
    write(`runs/${state.run}/output/members.json`, "[1, \"two\"]\n");
    expect(failures(await checkRun(state))["expected-outputs"]).toEqual([
      `runs/${state.run}/output/members.json: /1 must be number`,
      `runs/${state.run}/output/report.pdf: expected output is missing`,
    ]);
    write(`runs/${state.run}/output/members.json`, "[1, 2]\n");
    write(`runs/${state.run}/output/report.pdf`, "report");
    expect(failures(await checkRun(state))["expected-outputs"]).toBeUndefined();
  });

  it("runs the project's verification scripts with the run in their environment", async () => {
    write("tools/verify.mjs", "process.exitCode = process.env.SUPERAGENT2_RUN === undefined || !process.env.SUPERAGENT2_RUN_FOLDER.endsWith(process.env.SUPERAGENT2_RUN) ? 3 : Number(process.argv[2]);\n");
    write(".superagent2/check.json", `${JSON.stringify({ command: "node tools/check.mjs", verify: [{ name: "members", command: "node tools/verify.mjs 0" }, { name: "tolerance", command: "node tools/verify.mjs 4" }] }, null, 2)}\n`);
    const state = await passingRun();
    const results = await checkRun(state);
    expect(results.find((result) => result.name === "verify:members")?.ok).toBe(true);
    expect(failures(results)["verify:tolerance"]?.[0]).toBe("node tools/verify.mjs 4 exited with 4");
  });

  it("matches path patterns like the declaration describes", () => {
    expect(matchesPattern("tools/a/b.mjs", "tools/**")).toBe(true);
    expect(matchesPattern("tools", "tools/**")).toBe(false);
    expect(matchesPattern("docs/status.md", "docs/status.md")).toBe(true);
    expect(matchesPattern("docs/statusXmd", "docs/status.md")).toBe(false);
    expect(matchesPattern("a/b/c.pdf", "**/*.pdf")).toBe(true);
    expect(matchesPattern("c.pdf", "**/*.pdf")).toBe(true);
    expect(matchesPattern("a/c.pdf", "*.pdf")).toBe(false);
  });
});

describe("the project commands", () => {
  it("exit non-zero and name the file when a check fails", async () => {
    const lines: string[] = [];
    const say = (line: string) => void lines.push(line);
    expect(await projectCli(["check", path], { ...options, say })).toBe(0);
    expect(lines.at(-1)).toBe("All 6 checks passed.");
    write("docs/status.md", "# Status\n\nOne. Two.\n");
    lines.length = 0;
    expect(await projectCli(["check", path], { ...options, say })).toBe(1);
    expect(lines).toContain("FAIL sentences");
    expect(lines.some((line) => line.includes("docs/status.md:3:"))).toBe(true);
    execFileSync("git", ["-c", "safe.directory=*", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "Owner"], { cwd: path });
    write("docs/status.md", "# Status\n\nFixed.\n");
    const state = await open();
    lines.length = 0;
    expect(await projectCli(["run-check", path, state.run], { ...options, say })).toBe(1);
    expect(lines).toContain(`     runs/${state.run}/run.json: missing`);
    record(state);
    write("docs/status.md", "# Status\n\nThe run is done.\n");
    lines.length = 0;
    expect(await projectCli(["run-check", path, state.run], { ...options, say })).toBe(0);
    expect(await projectCli(["run-check", path, "not-a-run"], { ...options, say })).toBe(2);
    expect(await projectCli(["unknown"], { ...options, say })).toBe(2);
  });
});
