import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReport, type LocalCheckResult, localProjectFile, LocalProjectFile, LocalRunRecord } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { matchesPattern, projectCheck, runCheck } from "./local-project-check.js";
import { projectCli } from "./local-project-cli.js";
import { finishLocalRun, type LocalRunState, openLocalRun, readManifest, rememberWorkerWrites, runChanges } from "./local-project-run.js";
import { scaffoldLocalProject } from "./local-project-scaffold.js";

const options = { platform: process.platform, environment: process.env };
const eps = "01_EPS drawings";
const stn = "02_STN surfaces";
let root: string;
let path: string;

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
  const result = await openLocalRun({ target: { id: "local:met", path }, ticket: 3, title: "Check the run", machine: null, now: new Date(2026, 10, 29, 10, 0), workstream });
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

function runFolder(state: LocalRunState): string {
  return `${state.workstream?.path ?? ".superagent2"}/02_outputs/runs/${state.run}`;
}

function record(state: LocalRunState): void {
  write(`${runFolder(state)}/run.json`, `${JSON.stringify({
    schema: 3, project: "local:met", workstream: state.workstream?.id ?? null, run: state.run, ticket: 3, reference: null, title: "Check the run", startedAt: "2026-11-29T15:00:00.000Z", endedAt: "2026-11-29T15:30:00.000Z",
    outcome: "done", changes: [],
  }, null, 2)}\n`);
}

async function checkRun(state: LocalRunState): Promise<LocalCheckResult[]> {
  const manifest = readManifest(path, state.run);
  const { changes } = await runChanges(path, manifest);
  return runCheck({ root: path, run: state.run, manifest, changes, options });
}

function failures(results: readonly LocalCheckResult[]): Record<string, string[]> {
  return Object.fromEntries(results.filter((result) => !result.ok).map((result) => [result.name, result.problems]));
}

function appendLog(): void {
  const file = join(path, eps, "00_rules", "log.md");
  writeFileSync(file, `${readFileSync(file, "utf8")}\n## 2026-11-29 10:00 — run\n\nThe run is done.\n`);
}

async function passingRun(): Promise<LocalRunState> {
  const state = await open();
  record(state);
  write(`${eps}/00_rules/status.md`, "# Status\n\nThe run is done.\n");
  appendLog();
  return state;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "runner-local-check-"));
  path = join(realpathSync(root), "met");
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
    expect(results.map((result) => result.name)).toEqual(["structure", "sentences", "tool-comments", "config-schemas", "project-command"]);
  });

  it("names the file and line of each problem within its workstream", async () => {
    write(`${eps}/00_rules/method.md`, "# Method\n\nFirst sentence. Second sentence on the same line.\n");
    write(`${stn}/00_rules/tools/export.mjs`, "// exports the layers\nexport const layers = 1;\n");
    write(`${eps}/00_rules/config/layers.json`, "{\"count\": \"three\"}\n");
    write(`${eps}/00_rules/config/layers.schema.json`, "{\"type\": \"object\", \"properties\": {\"count\": {\"type\": \"integer\"}}}\n");
    write("01_EPS drawings/00_rules/config/grid.json", "{}\n");
    write("AGENTS.md", "# Status\n\nOne. Two.\n");
    const found = failures(await projectCheck(path, options));
    expect(found["sentences"]).toEqual([expect.stringMatching(/^AGENTS\.md:3: /), expect.stringMatching(/^01_EPS drawings\/00_rules\/method\.md:3: /)]);
    expect(found["tool-comments"]).toEqual([expect.stringMatching(/^02_STN surfaces\/00_rules\/tools\/export\.mjs:1: /)]);
    expect(found["config-schemas"]).toEqual(["01_EPS drawings/00_rules/config/grid.json: no schema at 01_EPS drawings/00_rules/config/grid.schema.json", "01_EPS drawings/00_rules/config/layers.json: /count must be integer"]);
    expect(found["project-command"]?.[0]).toContain("node .superagent2/check.mjs exited with 1");
  });

  it("reports a missing standard path of a workstream and an invalid declaration", async () => {
    rmSync(join(path, stn, "00_rules", "log.md"));
    rmSync(join(path, eps), { recursive: true });
    write(".superagent2/check.json", "{\"command\": \"\"}\n");
    const found = failures(await projectCheck(path, options));
    expect(found["structure"]).toEqual(expect.arrayContaining([
      "01_EPS drawings: missing, but .superagent2/project.json declares it as the folder of the workstream eps",
      "02_STN surfaces/00_rules/log.md: missing in the workstream stn",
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

  it("validates delivery declarations, script paths and comments before starting", async () => {
    const file = `${eps}/00_rules/checks/checks.json`;
    const script = { name: "layers", command: 'python "00_rules/checks/check layers.py"' };
    for (const content of ["", "[]"]) {
      write(file, content);
      expect(failures(await projectCheck(path, options))).toEqual({});
    }
    for (const content of ["{", "{}", JSON.stringify([script, script]), JSON.stringify(Array.from({ length: 21 }, (_, n) => ({ ...script, name: `check-${n}` })))]) {
      write(file, content);
      expect(failures(await projectCheck(path, options))["structure"]?.[0]).toContain(file);
    }
    write(file, JSON.stringify([script]));
    expect(failures(await projectCheck(path, options))["structure"]?.[0]).toContain("check layers.py");
    write(`${eps}/00_rules/checks/check layers.py`, "# comment");
    expect(failures(await projectCheck(path, options))["tool-comments"]?.[0]).toContain("check layers.py");
  });
});

describe("the run check", () => {
  it("passes a run that changes only its workstream, adds inputs, updates the status and appends to the log", async () => {
    const state = await passingRun();
    expect(runFolder(state)).toBe(`${eps}/02_outputs/runs/${state.run}`);
    write("01_EPS drawings/01_inputs/2026-11-29_survey/points.csv", "x,y\n");
    write(`${eps}/01_inputs/2026-11-29_brief/brief.md`, "Brief.\n");
    write(`${runFolder(state)}/output/result.md`, "Done.\n");
    expect(failures(await checkRun(state))).toEqual({});
  });

  it("fails a run that writes outside its workstream, into the project level or into a read-only path", async () => {
    const state = await passingRun();
    write("AGENTS.md", "# Changed\n");
    write("_archive/levels.csv", "L1\n");
    write("notes.txt", "stray\n");
    write(`${eps}/00_rules/method.md`, "Updated.\n");
    write(`${stn}/02_outputs/note.md`, "Other workstream.\n");
    rememberWorkerWrites(state, [`${stn}/02_outputs/note.md`]);
    const errors = failures(await checkRun(state))["writable-paths"];
    expect(errors).toHaveLength(5);
    expect(errors).toEqual(expect.arrayContaining([
      expect.stringContaining("AGENTS.md: changed, but it is read-only"),
      expect.stringContaining("00_rules/method.md: changed, but it is read-only"),
      expect.stringContaining("note.md: added, but it belongs to the workstream stn"),
      expect.stringContaining("notes.txt: added outside the writable paths"),
      expect.stringContaining("_archive/levels.csv: added, but it is read-only"),
    ]));
  });

  it("rejects changes to project checks while accepting new inputs", async () => {
    const state = await passingRun();
    write(".superagent2/check.json", "{\"command\": \"node .superagent2/check.mjs\"}\n");
    write(`${eps}/01_inputs/2026-12-08_drawings/A-101.pdf`, "drawing");
    expect(failures(await checkRun(state))["writable-paths"]).toEqual([expect.stringContaining(".superagent2/check.json: changed, but it is read-only")]);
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
    write("01_EPS drawings/01_inputs/2026-11-28_brief/brief.md", "The brief.\n");
    write(`${eps}/01_inputs/2026-11-28_brief/site.pdf`, "drawing");
    const state = await passingRun();
    write("01_EPS drawings/01_inputs/2026-11-28_brief/brief.md", "The changed brief.\n");
    rmSync(join(path, eps, "01_inputs", "2026-11-28_brief", "site.pdf"));
    expect(failures(await checkRun(state))["writable-paths"]).toEqual([
      "01_EPS drawings/01_inputs/2026-11-28_brief/brief.md: changed, but 01_EPS drawings/01_inputs/** is append-only: a run may add new files there and never changes or deletes one that was there before",
      "01_EPS drawings/01_inputs/2026-11-28_brief/site.pdf: deleted, but 01_EPS drawings/01_inputs/** is append-only: a run may add new files there and never changes or deletes one that was there before",
    ]);
  });

  it("records changes to protected files inside and outside the project", async () => {
    const outside = join(root, "shared-standard.txt");
    const missing = join(root, "new-standard.txt");
    const removed = join(root, "old-standard.txt");
    const changedKind = join(root, "previous-file.txt");
    const inside = `${eps}/00_rules/tools/reference.json`;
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
    const finished = await finishLocalRun({ state, reference: null, title: "Check the run", outcome: "done", now: new Date(), checks: options });
    expect(finished.ok ? "" : checkReport(finished.checks)).toBe("");
    const saved = readFileSync(join(path, runFolder(state), "run.json"), "utf8");
    const snapshot = (value: string) => ({
      state: "file", size: Buffer.byteLength(value), modified: expect.any(Number), hash: createHash("sha256").update(value).digest("hex"),
    });
    const absent = { state: "missing", size: null, modified: null, hash: null };
    expect(LocalRunRecord.parse(JSON.parse(saved)).protectedChanges).toEqual([
      { path: outside, before: snapshot("standard v1"), after: snapshot("new standard v2") },
      { path: inside, before: snapshot("{}\n"), after: snapshot("{\"changed\": true}\n") },
      { path: missing, before: absent, after: snapshot("added") },
      { path: removed, before: snapshot("to be removed"), after: absent },
      { path: changedKind, before: snapshot("to become a folder"), after: { ...absent, state: "other" } },
    ]);
  });

  it("runs only the current workstream's checks with its environment, skips other platforms and records retries", async () => {
    write(`${eps}/00_rules/checks/checks.json`, JSON.stringify([
      { name: "env", command: "node 00_rules/checks/env.mjs" },
      { name: "plan", command: "node 00_rules/checks/plan.mjs" },
      { name: "platform", command: "exit 5", platform: process.platform === "win32" ? "macos" : "windows" },
    ]));
    write(`${eps}/00_rules/checks/env.mjs`, [
      'import assert from "node:assert/strict";',
      'import { realpathSync } from "node:fs";',
      'import { isAbsolute, join, relative } from "node:path";',
      'const env = process.env;',
      'assert.equal(env.SUPERAGENT2_WORKSTREAM, "eps", "SUPERAGENT2_WORKSTREAM must be eps");',
      'function directory(name, expected, child = "") {',
      '  const value = env[name];',
      '  assert.ok(value && isAbsolute(value), `${name} must be absolute, got ${value}`);',
      '  const actual = join(value, child);',
      '  assert.equal(relative(realpathSync.native(actual), realpathSync.native(expected)), "", `${name} resolves to the wrong directory: ${actual} vs ${expected}`);',
      '}',
      'directory("SUPERAGENT2_WORKSTREAM_ROOT", process.cwd());',
      'directory("SUPERAGENT2_PROJECT_ROOT", process.cwd(), "01_EPS drawings");',
      'directory("SUPERAGENT2_RUN_FOLDER", join(process.cwd(), "02_outputs", "runs", env.SUPERAGENT2_RUN));',
    ].join("\n"));
    write(`${eps}/00_rules/checks/plan.mjs`, 'import { existsSync } from "node:fs"; process.exitCode = existsSync("02_outputs/plan.pdf") ? 0 : 4;');
    write(`${stn}/00_rules/checks/checks.json`, JSON.stringify([{ name: "other", command: "exit 2" }]));
    const state = await passingRun();
    const finish = () => finishLocalRun({ state, reference: null, title: "Check", outcome: "done", now: new Date(), checks: options });
    const failed = await finish();
    expect(failed).toMatchObject({ ok: false });
    if (!failed.ok) expect(failures(failed.checks.results)).toEqual({ "deliver:plan": [expect.stringContaining("exited with 4")] });
    write(`${eps}/02_outputs/plan.pdf`, "ready");
    expect(await finish()).toMatchObject({ ok: true });
    const saved = LocalRunRecord.parse(JSON.parse(readFileSync(join(path, runFolder(state), "run.json"), "utf8")));
    expect(saved.checks?.results.filter((check) => check.name.startsWith("deliver:"))).toMatchObject([
      { name: "deliver:env", ok: true }, { name: "deliver:plan", ok: true }, { name: "deliver:platform", ok: true, note: expect.stringContaining("Skipped") },
    ]);
    expect(saved.failures).toMatchObject([{ check: "deliver:plan" }]);
  });

  it("rejects edits and additions in checks without running the changed scripts", async () => {
    write(`${eps}/00_rules/checks/checks.json`, JSON.stringify([{ name: "plan", command: "node 00_rules/checks/plan.mjs" }]));
    write(`${eps}/00_rules/checks/plan.mjs`, "process.exit(1);");
    const state = await passingRun();
    write(`${eps}/00_rules/checks/plan.mjs`, "process.exit(0);");
    write(`${eps}/00_rules/checks/new.py`, "pass");
    mkdirSync(join(path, eps, "00_rules/checks/empty"));
    const results = await checkRun(state);
    expect(failures(results)["writable-paths"]).toHaveLength(3);
    expect(results.some((check) => check.name === "deliver:plan")).toBe(false);
  });

  it("fails a run without a complete run.json, a status update or a log entry, and one that rewrites the log", async () => {
    const state = await open();
    expect(failures(await checkRun(state))).toMatchObject({
      "run-record": [`${runFolder(state)}/run.json: missing`],
      "status-updated": [`${eps}/00_rules/status.md: not updated in the run`],
      "log-updated": [`${eps}/00_rules/log.md: no entry was appended in the run`],
    });
    write(`${runFolder(state)}/run.json`, "{\"schema\": 3}\n");
    expect(failures(await checkRun(state))["run-record"]?.[0]).toContain(`${runFolder(state)}/run.json: project:`);
    write(`${eps}/00_rules/log.md`, "# Log\n\nRewritten.\n");
    expect(failures(await checkRun(state))["log-updated"]).toEqual([`${eps}/00_rules/log.md: an earlier entry was changed or removed. Append new entries at the end only.`]);
  });

  it("checks the expected outputs a run declares against their schemas", async () => {
    const state = await passingRun();
    const folder = runFolder(state);
    write(`${folder}/expected.json`, JSON.stringify({ outputs: [{ path: "output/members.json", schema: `${eps}/00_rules/tools/members.schema.json` }, { path: "output/report.pdf" }] }));
    write(`${eps}/00_rules/tools/members.schema.json`, "{\"type\": \"array\", \"items\": {\"type\": \"number\"}}\n");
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
    write(`${eps}/00_rules/tools/verify.mjs`, "const env = process.env;\nprocess.exitCode = env.SUPERAGENT2_WORKSTREAM !== \"eps\" || !env.SUPERAGENT2_RUN_FOLDER.endsWith(env.SUPERAGENT2_RUN) || !env.SUPERAGENT2_RUN_FOLDER.startsWith(env.SUPERAGENT2_WORKSTREAM_ROOT) ? 3 : Number(process.argv[2]);\n");
    write(".superagent2/check.json", `${JSON.stringify({ command: "node .superagent2/check.mjs", verify: [{ name: "members", command: `node "${eps}/00_rules/tools/verify.mjs" 0` }, { name: "tolerance", command: `node "${eps}/00_rules/tools/verify.mjs" 4` }] }, null, 2)}\n`);
    const state = await passingRun();
    const results = await checkRun(state);
    expect(results.find((result) => result.name === "verify:members")?.ok).toBe(true);
    expect(failures(results)["verify:tolerance"]?.[0]).toBe(`node "${eps}/00_rules/tools/verify.mjs" 4 exited with 4`);
  });

  it("matches path patterns like the declaration describes", () => {
    expect(matchesPattern("tools/a/b.mjs", "tools/**")).toBe(true);
    expect(matchesPattern("tools", "tools/**")).toBe(false);
    expect(matchesPattern("00_rules/status.md", "00_rules/status.md")).toBe(true);
    expect(matchesPattern("00_rules/statusXmd", "00_rules/status.md")).toBe(false);
    expect(matchesPattern("a/b/c.pdf", "**/*.pdf")).toBe(true);
    expect(matchesPattern("c.pdf", "**/*.pdf")).toBe(true);
    expect(matchesPattern("a/c.pdf", "*.pdf")).toBe(false);
    expect(matchesPattern("02_STN (v2)/02_outputs/runs/a.md", "02_STN (v2)/02_outputs/runs/**")).toBe(true);
  });
});

describe("the project commands", () => {
  it("exit non-zero and name the file when a check fails", async () => {
    const lines: string[] = [];
    const say = (line: string) => void lines.push(line);
    expect(await projectCli(["check", path], { ...options, say })).toBe(0);
    expect(lines.at(-1)).toBe("All 5 checks passed.");
    write(`${eps}/00_rules/status.md`, "# Status\n\nOne. Two.\n");
    lines.length = 0;
    expect(await projectCli(["check", path], { ...options, say })).toBe(1);
    expect(lines).toContain("FAIL sentences");
    expect(lines.some((line) => line.includes(`${eps}/00_rules/status.md:3:`))).toBe(true);
    write(`${eps}/00_rules/status.md`, "# Status\n\nFixed.\n");
    const state = await open();
    lines.length = 0;
    expect(await projectCli(["run-check", path, state.run], { ...options, say })).toBe(1);
    expect(lines).toContain(`     ${runFolder(state)}/run.json: missing`);
    record(state);
    write(`${eps}/00_rules/status.md`, "# Status\n\nThe run is done.\n");
    appendLog();
    lines.length = 0;
    expect(await projectCli(["run-check", path, state.run], { ...options, say })).toBe(0);
    expect(await projectCli(["run-check", path, "not-a-run"], { ...options, say })).toBe(2);
    expect(await projectCli(["unknown"], { ...options, say })).toBe(2);
  });
});
