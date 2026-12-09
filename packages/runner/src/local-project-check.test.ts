import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReport, type LocalCheckResult, localProjectFile, LocalProjectFile, LocalRunRecord } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Git } from "./git.js";
import { decisionProblems, matchesPattern, projectCheck, runCheck } from "./local-project-check.js";
import { projectCli } from "./local-project-cli.js";
import { finishLocalRun, type LocalRunState, logTexts, openLocalRun, readManifest, rememberWorkerWrites, runChanges } from "./local-project-run.js";
import { scaffoldLocalProject } from "./local-project-scaffold.js";
import { projectGitProgram, withProjectGit } from "./project-git.js";

const options = { platform: process.platform, environment: process.env };
const eps = "01_EPS drawings";
const stn = "02_STN surfaces";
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

async function open(workstream = "eps"): Promise<LocalRunState> {
  const result = await projectGit((git) => openLocalRun(git, { target: { id: "local:met", path }, ticket: 3, title: "Check the run", machine: null, now: new Date(2026, 10, 29, 10, 0), workstream }));
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

function runFolder(state: LocalRunState): string {
  return `${state.workstream?.path ?? ".superagent2"}/runs/${state.run}`;
}

function record(state: LocalRunState): void {
  write(`${runFolder(state)}/run.json`, `${JSON.stringify({
    schema: 2, project: "local:met", workstream: state.workstream?.id ?? null, run: state.run, ticket: 3, reference: null, title: "Check the run", startedAt: "2026-11-29T15:00:00.000Z", endedAt: "2026-11-29T15:30:00.000Z",
    outcome: "done", commits: { owner: state.ownerChanges, base: state.base }, tracked: { added: [], changed: [], deleted: [] }, untracked: { added: [], changed: [], deleted: [] },
  }, null, 2)}\n`);
}

async function checkRun(state: LocalRunState): Promise<LocalCheckResult[]> {
  return projectGit(async (git) => {
    const manifest = readManifest(path, state.run);
    const changes = await runChanges(git, path, manifest);
    const log = await logTexts(git, path, manifest.base, manifest.workstream);
    return runCheck({ root: path, run: state.run, manifest, changes, options, log });
  });
}

function failures(results: readonly LocalCheckResult[]): Record<string, string[]> {
  return Object.fromEntries(results.filter((result) => !result.ok).map((result) => [result.name, result.problems]));
}

function appendLog(): void {
  const file = join(path, eps, "docs", "log.md");
  writeFileSync(file, `${readFileSync(file, "utf8")}\n## 2026-11-29 10:00 — run\n\nThe run is done.\n`);
}

async function passingRun(): Promise<LocalRunState> {
  const state = await open();
  record(state);
  write(`${eps}/docs/status.md`, "# Status\n\nThe run is done.\n");
  appendLog();
  return state;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "runner-local-check-"));
  path = join(root, "met");
  const workstreams = [{ id: "eps", name: "EPS drawings", path: eps }, { id: "stn", name: "Stone surfaces", path: stn }];
  expect(await scaffoldLocalProject({ id: "local:met", name: "MET", path, workstreams }, options)).toMatchObject({ state: "created" });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the project check", () => {
  it("passes on a scaffolded project with workstreams", async () => {
    const results = await projectCheck(path, options);
    expect(failures(results)).toEqual({});
    expect(results.map((result) => result.name)).toEqual(["structure", "sentences", "tool-comments", "config-schemas", "decisions", "project-command"]);
  });

  it("names the file and line of each problem within its workstream", async () => {
    write(`${eps}/docs/method.md`, "# Method\n\nFirst sentence. Second sentence on the same line.\n");
    write(`${stn}/tools/export.mjs`, "// exports the layers\nexport const layers = 1;\n");
    write(`${eps}/config/layers.json`, "{\"count\": \"three\"}\n");
    write(`${eps}/config/layers.schema.json`, "{\"type\": \"object\", \"properties\": {\"count\": {\"type\": \"integer\"}}}\n");
    write("shared/grid.json", "{}\n");
    write("docs/status.md", "# Status\n\nOne. Two.\n");
    write(`${stn}/docs/decisions.md`, "# Decisions\n\n## Undated\n\n- **Chosen:** A.\n- **Why:** B.\n- **Other options:** C.\n");
    const found = failures(await projectCheck(path, options));
    expect(found["sentences"]).toEqual([expect.stringMatching(/^docs\/status\.md:3: /), expect.stringMatching(/^01_EPS drawings\/docs\/method\.md:3: /)]);
    expect(found["tool-comments"]).toEqual([expect.stringMatching(/^02_STN surfaces\/tools\/export\.mjs:1: /)]);
    expect(found["config-schemas"]).toEqual(["shared/grid.json: no schema at shared/grid.schema.json", "01_EPS drawings/config/layers.json: /count must be integer"]);
    expect(found["decisions"]).toEqual(["02_STN surfaces/docs/decisions.md:3: a record heading needs a date and a title as \"## yyyy-mm-dd — title\""]);
    expect(found["project-command"]?.[0]).toContain("node .superagent2/check.mjs exited with 1");
  });

  it("reports a missing standard path of a workstream and an invalid declaration", async () => {
    rmSync(join(path, stn, "docs", "log.md"));
    rmSync(join(path, eps), { recursive: true });
    write(".superagent2/check.json", "{\"command\": \"\"}\n");
    const found = failures(await projectCheck(path, options));
    expect(found["structure"]).toEqual(expect.arrayContaining([
      "01_EPS drawings: missing, but .superagent2/project.json declares it as the folder of the workstream eps",
      "02_STN surfaces/docs/log.md: missing in the workstream stn",
      expect.stringContaining(".superagent2/check.json: command"),
    ]));
  });

  it("checks registered sources outside the folder, warning when one cannot be found", async () => {
    writeFileSync(join(root, "MET - Wireframe.3dm"), "model");
    mkdirSync(join(root, "04-Shop-DWGs"));
    declare((file) => ({ ...file, sources: [
      { name: "wireframe", path: "../MET - Wireframe.3dm", kind: "file" },
      { name: "shop-dwgs", path: "../04-Shop-DWGs", kind: "folder" },
    ] }));
    let results = await projectCheck(path, options);
    expect(failures(results)["structure"]).toBeUndefined();
    expect(results[0]?.note).toBeUndefined();
    declare((file) => ({ ...file, sources: [
      { name: "wireframe", path: "../MET - Wireframe.3dm", kind: "folder" },
      { name: "models", path: "../../Unreachable/models", kind: "folder" },
    ] }));
    results = await projectCheck(path, options);
    expect(failures(results)["structure"]).toEqual([".superagent2/project.json: the source wireframe at ../MET - Wireframe.3dm is declared as a folder but is a file"]);
    expect(results[0]?.note).toBe("Warning: the source models at ../../Unreachable/models cannot be found on this machine.");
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
  it("passes a run that changes only its workstream, adds inputs, updates the status and appends to the log", async () => {
    const state = await passingRun();
    expect(runFolder(state)).toBe(`${eps}/runs/${state.run}`);
    write("inputs/2026-11-29_survey/points.csv", "x,y\n");
    write(`${eps}/inputs/2026-11-29_brief/brief.md`, "Brief.\n");
    write(`${runFolder(state)}/output/result.md`, "Done.\n");
    expect(failures(await checkRun(state))).toEqual({});
  });

  it("fails a run that writes outside its workstream, into the project level or into a read-only path", async () => {
    const state = await passingRun();
    write("AGENTS.md", "# Changed\n");
    write("shared/levels.csv", "L1\n");
    write("notes.txt", "stray\n");
    write(`${eps}/config/extra.json`, "{}\n");
    write(`${stn}/runs/note.md`, "Other workstream.\n");
    rememberWorkerWrites(state, [`${stn}/runs/note.md`]);
    expect(failures(await checkRun(state))["writable-paths"]).toEqual([
      "AGENTS.md: changed, but it is read-only (AGENTS.md); the project level is shared material that only the owner changes, so restore it and describe the change it needs in the report",
      "01_EPS drawings/config/extra.json: added, but it is read-only (01_EPS drawings/config/**)",
      "02_STN surfaces/runs/note.md: added, but it belongs to the workstream stn, and a run changes only its own workstream",
      "notes.txt: added outside the writable paths",
      "shared/levels.csv: added, but it is read-only (shared/**); the project level is shared material that only the owner changes, so restore it and describe the change it needs in the report",
    ]);
  });

  it("refuses every change to the project level and to project docs, and passes new material under inputs", async () => {
    const state = await passingRun();
    write("docs/status.md", "# Status\n\nChanged by a run.\n");
    write(".superagent2/check.json", "{\"command\": \"node .superagent2/check.mjs\"}\n");
    write("inputs/2026-12-08_drawings/A-101.pdf", "drawing");
    write("inputs/2026-12-08_drawings/notes.md", "Notes.\n");
    expect(failures(await checkRun(state))["writable-paths"]).toEqual([
      ".superagent2/check.json: changed, but it is read-only (.superagent2/**); the project level is shared material that only the owner changes, so restore it and describe the change it needs in the report",
      "docs/status.md: changed, but it is read-only (docs/**); the project level is shared material that only the owner changes, so restore it and describe the change it needs in the report",
    ]);
  });

  it("passes new result files anywhere in the workstream folder and refuses changes to the owner's files there", async () => {
    write(`${eps}/vendor.rvt`, "vendor model");
    write(`${eps}/markup.md`, "Owner markup.\n");
    const state = await passingRun();
    write(`${eps}/MET - Doors from vendor.rvt`, "placed doors");
    write(`${eps}/door schedule/doors.csv`, "id\n");
    expect(failures(await checkRun(state))).toEqual({});
    write(`${eps}/vendor.rvt`, "changed by the run");
    write(`${eps}/markup.md`, "Changed by the run.\n");
    expect(failures(await checkRun(state))["writable-paths"]).toEqual([
      `${eps}/markup.md: changed outside the writable paths; a run may add new files in its workstream, but it changes or deletes a file that was there before only under the writable paths`,
      `${eps}/vendor.rvt: changed outside the writable paths; a run may add new files in its workstream, but it changes or deletes a file that was there before only under the writable paths`,
    ]);
  });

  it("names a folder that is not declared yet as a workstream the run may not change", async () => {
    write("04_door location/owner.md", "Owner material.\n");
    const state = await passingRun();
    write("04_door location/result.md", "Not mine.\n");
    rememberWorkerWrites(state, ["04_door location/result.md"]);
    expect(failures(await checkRun(state))["writable-paths"]).toEqual([
      "04_door location/result.md: added, but it belongs to the workstream door-location, and a run changes only its own workstream",
    ]);
  });

  it("ignores a first-level folder the owner creates while the run works", async () => {
    const state = await passingRun();
    write("05_new work/brief.md", "Owner material.\n");
    write("05_new work/model.pdf", "drawing");
    expect(failures(await checkRun(state))).toEqual({});
  });

  it("fails a run that changes or deletes an input that was there before", async () => {
    write("inputs/2026-11-28_brief/brief.md", "The brief.\n");
    write(`${eps}/inputs/2026-11-28_brief/site.pdf`, "drawing");
    const state = await passingRun();
    write("inputs/2026-11-28_brief/brief.md", "The changed brief.\n");
    rmSync(join(path, eps, "inputs", "2026-11-28_brief", "site.pdf"));
    expect(failures(await checkRun(state))["writable-paths"]).toEqual([
      "inputs/2026-11-28_brief/brief.md: changed, but inputs/** is append-only: a run may add new files there and never changes or deletes one that was there before",
      "01_EPS drawings/inputs/2026-11-28_brief/site.pdf: deleted, but 01_EPS drawings/inputs/** is append-only: a run may add new files there and never changes or deletes one that was there before",
    ]);
  });

  it("commits a passing run and records changes to protected files inside and outside the project", async () => {
    const outside = join(root, "shared-standard.txt");
    const missing = join(root, "new-standard.txt");
    const removed = join(root, "old-standard.txt");
    const changedKind = join(root, "previous-file.txt");
    const inside = `${eps}/tools/reference.json`;
    writeFileSync(outside, "standard v1");
    writeFileSync(removed, "to be removed");
    writeFileSync(changedKind, "to become a folder");
    write(inside, "{}\n");
    declare((file) => ({ ...file, protected: [outside, inside, missing, removed, changedKind] }));
    const state = await passingRun();
    writeFileSync(outside, "new standard v2");
    write(inside, "{\"changed\": true}\n");
    writeFileSync(missing, "added");
    rmSync(removed);
    rmSync(changedKind);
    mkdirSync(changedKind);
    const finished = await projectGit((git) => finishLocalRun(git, { state, reference: null, title: "Check the run", outcome: "done", now: new Date(), checks: options }));
    expect(finished.ok ? "" : checkReport(finished.checks)).toBe("");
    const committed = execFileSync("git", ["show", `HEAD:${runFolder(state)}/run.json`], { cwd: path, encoding: "utf8" });
    const snapshot = (value: string) => ({
      state: "file", size: Buffer.byteLength(value), modified: expect.any(Number), hash: createHash("sha256").update(value).digest("hex"),
    });
    const absent = { state: "missing", size: null, modified: null, hash: null };
    expect(LocalRunRecord.parse(JSON.parse(committed)).protectedChanges).toEqual([
      { path: outside, before: snapshot("standard v1"), after: snapshot("new standard v2") },
      { path: inside, before: snapshot("{}\n"), after: snapshot("{\"changed\": true}\n") },
      { path: missing, before: absent, after: snapshot("added") },
      { path: removed, before: snapshot("to be removed"), after: absent },
      { path: changedKind, before: snapshot("to become a folder"), after: { ...absent, state: "other" } },
    ]);
  });

  it("fails a run that overwrites a binary outside Git without a backup, and passes it with one", async () => {
    write(`${eps}/deliverables/model.3dm`, "model v1");
    write(`${eps}/deliverables/plan.pdf`, "plan v1");
    const state = await passingRun();
    const backup = join(path, ".superagent2", "backup", state.run, eps, "deliverables");
    mkdirSync(backup, { recursive: true });
    copyFileSync(join(path, eps, "deliverables", "plan.pdf"), join(backup, "plan.pdf"));
    write(`${eps}/deliverables/model.3dm`, "model v2");
    write(`${eps}/deliverables/plan.pdf`, "plan v2");
    expect(failures(await checkRun(state))["binary-backups"]).toEqual([`${eps}/deliverables/model.3dm: changed or deleted without a backup at .superagent2/backup/${state.run}/${eps}/deliverables/model.3dm`]);
    writeFileSync(join(backup, "model.3dm"), "not the original");
    expect(failures(await checkRun(state))["binary-backups"]).toEqual([`.superagent2/backup/${state.run}/${eps}/deliverables/model.3dm: not a copy of ${eps}/deliverables/model.3dm as it was before the run`]);
    writeFileSync(join(backup, "model.3dm"), "model v1");
    expect(failures(await checkRun(state))["binary-backups"]).toBeUndefined();
  });

  it("fails a run without a complete run.json, a status update or a log entry, and one that rewrites the log", async () => {
    const state = await open();
    expect(failures(await checkRun(state))).toMatchObject({
      "run-record": [`${runFolder(state)}/run.json: missing`],
      "status-updated": [`${eps}/docs/status.md: not updated in the run`],
      "log-updated": [`${eps}/docs/log.md: no entry was appended in the run`],
    });
    write(`${runFolder(state)}/run.json`, "{\"schema\": 2}\n");
    expect(failures(await checkRun(state))["run-record"]?.[0]).toContain(`${runFolder(state)}/run.json: project:`);
    write(`${eps}/docs/log.md`, "# Log\n\nRewritten.\n");
    expect(failures(await checkRun(state))["log-updated"]).toEqual([`${eps}/docs/log.md: an earlier entry was changed or removed; append new entries at the end only`]);
  });

  it("checks the expected outputs a run declares against their schemas", async () => {
    const state = await passingRun();
    const folder = runFolder(state);
    write(`${folder}/expected.json`, JSON.stringify({ outputs: [{ path: "output/members.json", schema: `${eps}/tools/members.schema.json` }, { path: "output/report.pdf" }] }));
    write(`${eps}/tools/members.schema.json`, "{\"type\": \"array\", \"items\": {\"type\": \"number\"}}\n");
    write(`${folder}/output/members.json`, "[1, \"two\"]\n");
    expect(failures(await checkRun(state))["expected-outputs"]).toEqual([
      `${folder}/output/members.json: /1 must be number`,
      `${folder}/output/report.pdf: expected output is missing`,
    ]);
    write(`${folder}/output/members.json`, "[1, 2]\n");
    write(`${folder}/output/report.pdf`, "report");
    expect(failures(await checkRun(state))["expected-outputs"]).toBeUndefined();
  });

  it("runs the project's verification scripts with the run and its workstream in their environment", async () => {
    write(`${eps}/tools/verify.mjs`, "const env = process.env;\nprocess.exitCode = env.SUPERAGENT2_WORKSTREAM !== \"eps\" || !env.SUPERAGENT2_RUN_FOLDER.endsWith(env.SUPERAGENT2_RUN) || !env.SUPERAGENT2_RUN_FOLDER.startsWith(env.SUPERAGENT2_WORKSTREAM_ROOT) ? 3 : Number(process.argv[2]);\n");
    write(".superagent2/check.json", `${JSON.stringify({ command: "node .superagent2/check.mjs", verify: [{ name: "members", command: `node "${eps}/tools/verify.mjs" 0` }, { name: "tolerance", command: `node "${eps}/tools/verify.mjs" 4` }] }, null, 2)}\n`);
    const state = await passingRun();
    const results = await checkRun(state);
    expect(results.find((result) => result.name === "verify:members")?.ok).toBe(true);
    expect(failures(results)["verify:tolerance"]?.[0]).toBe(`node "${eps}/tools/verify.mjs" 4 exited with 4`);
  });

  it("matches path patterns like the declaration describes", () => {
    expect(matchesPattern("tools/a/b.mjs", "tools/**")).toBe(true);
    expect(matchesPattern("tools", "tools/**")).toBe(false);
    expect(matchesPattern("docs/status.md", "docs/status.md")).toBe(true);
    expect(matchesPattern("docs/statusXmd", "docs/status.md")).toBe(false);
    expect(matchesPattern("a/b/c.pdf", "**/*.pdf")).toBe(true);
    expect(matchesPattern("c.pdf", "**/*.pdf")).toBe(true);
    expect(matchesPattern("a/c.pdf", "*.pdf")).toBe(false);
    expect(matchesPattern("02_STN (v2)/runs/a.md", "02_STN (v2)/runs/**")).toBe(true);
  });
});

describe("the project commands", () => {
  it("exit non-zero and name the file when a check fails", async () => {
    const lines: string[] = [];
    const say = (line: string) => void lines.push(line);
    expect(await projectCli(["check", path], { ...options, say })).toBe(0);
    expect(lines.at(-1)).toBe("All 6 checks passed.");
    write(`${eps}/docs/status.md`, "# Status\n\nOne. Two.\n");
    lines.length = 0;
    expect(await projectCli(["check", path], { ...options, say })).toBe(1);
    expect(lines).toContain("FAIL sentences");
    expect(lines.some((line) => line.includes(`${eps}/docs/status.md:3:`))).toBe(true);
    execFileSync("git", ["-c", "safe.directory=*", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "Owner"], { cwd: path });
    write(`${eps}/docs/status.md`, "# Status\n\nFixed.\n");
    const state = await open();
    lines.length = 0;
    expect(await projectCli(["run-check", path, state.run], { ...options, say })).toBe(1);
    expect(lines).toContain(`     ${runFolder(state)}/run.json: missing`);
    record(state);
    write(`${eps}/docs/status.md`, "# Status\n\nThe run is done.\n");
    appendLog();
    lines.length = 0;
    expect(await projectCli(["run-check", path, state.run], { ...options, say })).toBe(0);
    expect(await projectCli(["run-check", path, "not-a-run"], { ...options, say })).toBe(2);
    expect(await projectCli(["unknown"], { ...options, say })).toBe(2);
  });
});
