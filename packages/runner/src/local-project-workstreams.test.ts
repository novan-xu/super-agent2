import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReport, localCheckScript, localCheckScriptPath, LocalProjectFile, localProjectFile, LocalRunRecord } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectCheck } from "./local-project-check.js";
import { finishLocalRun, type LocalRunState, openLocalRun, readRunLock, releaseLocalRun, rememberWorkerWrites } from "./local-project-run.js";
import { scaffoldLocalProject } from "./local-project-scaffold.js";
import { systemDeclaredReader } from "./local-projects.js";
import { latestCopy } from "./local-project-sources.js";
import { applyWriteBack, planWriteBack } from "./source-write-back.js";

const options = { platform: process.platform, environment: process.env };
const eps = "01_EPS drawings";
const stn = "02_STN surfaces";
const previousCheckScript = readFileSync(new URL("../test/fixtures/local-check-before-active-runs.mjs", import.meta.url), "utf8");
let root: string;
let path: string;
let minute = 0;

function write(relative: string, content: string): void {
  const file = join(path, ...relative.split("/"));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
}

function append(relative: string, content: string): void {
  write(relative, `${readFileSync(join(path, ...relative.split("/")), "utf8")}${content}`);
}

const open = (ticket: number, workstream: string, title = `Task ${ticket}`) =>
  openLocalRun({ target: { id: "local:met", path }, ticket, title, machine: "studio", now: new Date(2026, 11, 3, 9, minute++), workstream, precheck: () => projectCheck(path, options) });

async function opened(ticket: number, workstream: string, title?: string): Promise<LocalRunState> {
  const result = await open(ticket, workstream, title);
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

const finished = (state: LocalRunState) =>
  finishLocalRun({ state, reference: null, title: `Task ${state.ticket}`, outcome: "done", now: new Date(2026, 11, 3, 10, 0), checks: options });

function workIn(folder: string, text: string): void {
  write(`${folder}/00_rules/status.md`, `# Status\n\n${text}\n`);
  append(`${folder}/00_rules/log.md`, `\n## 2026-12-03 09:00 — run\n\n${text}\n`);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "runner-workstreams-"));
  path = join(root, "met");
  writeFileSync(join(root, "MET - Wireframe.3dm"), "wireframe v1");
  mkdirSync(join(root, "Shop DWGs"));
  writeFileSync(join(root, "Shop DWGs", "A-101.dwg"), "sheet 101");
  writeFileSync(join(root, "Shop DWGs", "notes.txt"), "not a drawing");
  const workstreams = [{ id: "eps", name: "EPS drawings", path: eps }, { id: "stn", name: "Stone surfaces", path: stn }];
  expect(await scaffoldLocalProject({ id: "local:met", name: "MET", path, workstreams }, options)).toMatchObject({ state: "created" });
  const file = LocalProjectFile.parse(JSON.parse(readFileSync(join(path, localProjectFile), "utf8")));
  write(localProjectFile, `${JSON.stringify({ ...file, sources: [
    { name: "wireframe", path: "../MET - Wireframe.3dm", kind: "file" },
    { name: "shop-dwgs", path: "../Shop DWGs", kind: "folder", include: "*.dwg" },
  ] }, null, 2)}\n`);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("runs in workstreams", () => {
  it("runs two workstreams at the same time and records each run with only its own changes", async () => {
    const first = await opened(1, "eps");
    write(`${eps}/02_outputs/runs/${first.run}/output/elevation.md`, "Elevation.\n");
    const second = await opened(2, "stn");
    expect(readRunLock(path, "eps")).toMatchObject({ ticket: 1, workstream: "eps" });
    expect(readRunLock(path, "stn")).toMatchObject({ ticket: 2, workstream: "stn" });
    workIn(eps, "The elevations are drawn.");
    write(`${eps}/01_inputs/2026-12-03_eps-survey/points.csv`, "x,y\n");
    workIn(stn, "The surfaces are checked.");
    write(`${stn}/02_outputs/runs/${second.run}/output/surfaces.md`, "Surfaces.\n");
    write(`${stn}/00_rules/tools/check-surfaces.mjs`, "process.exitCode = 0;\n");
    const one = await finished(first);
    expect(one.ok ? "" : checkReport(one.checks)).toBe("");
    const firstFiles = one.ok ? Object.values(one.summary.changes!).flat() : [];
    expect(firstFiles.every((file) => !file.startsWith(stn))).toBe(true);
    expect(firstFiles).toEqual(expect.arrayContaining([`${eps}/00_rules/status.md`, `${eps}/02_outputs/runs/${first.run}/output/elevation.md`, `${eps}/01_inputs/2026-12-03_eps-survey/points.csv`]));
    const two = await finished(second);
    expect(two.ok ? "" : checkReport(two.checks)).toBe("");
    const secondFiles = two.ok ? Object.values(two.summary.changes!).flat() : [];
    expect(secondFiles.every((file) => file.startsWith(stn))).toBe(true);
    expect(secondFiles).toContain(`${stn}/00_rules/tools/check-surfaces.mjs`);
  });

  it("records its own work while an outside tool and the owner change an unlocked neighbour", async () => {
    const existing = `${stn}/01_inputs/existing.dwg`;
    write(existing, "original");
    const state = await opened(1, "eps");
    expect(readFileSync(join(path, localCheckScriptPath), "utf8")).toBe(localCheckScript);
    workIn(eps, "The elevations are drawn.");
    const method = `${stn}/00_rules/method.md`;
    const drawing = `${stn}/01_inputs/raw/plan.dwg`;
    const output = `${stn}/02_outputs/runs/20261203-0915_outside/output.txt`;
    const config = `${stn}/00_rules/config/draft.json`;
    write(method, "First sentence. Second sentence.\n");
    write(existing, "modified drawing");
    write(drawing, "new drawing");
    write(output, "in progress");
    write(config, "{");
    const unfinished = join(eps, "02_outputs", "runs", "20261203-0916_unfinished");
    mkdirSync(join(path, unfinished));
    const refused = await finished(state);
    expect(refused.ok ? "" : checkReport(refused.checks)).toContain(`${unfinished}: no run.json`);
    rmSync(join(path, unfinished), { recursive: true });
    const result = await finished(state);
    if (!result.ok) throw new Error(checkReport(result.checks));
    const record = LocalRunRecord.parse(JSON.parse(readFileSync(join(path, eps, "02_outputs", "runs", state.run, "run.json"), "utf8")));
    expect(record.excludedPaths).toEqual([method, existing, drawing, output, config].sort());
    expect(JSON.stringify(result.summary)).not.toContain(stn);
    expect(readFileSync(join(path, output), "utf8")).toBe("in progress");
    const full = await projectCheck(path, options);
    expect(full.find((check) => check.name === "project-command")?.problems.join("\n")).toContain("no run.json");
  });

  it("reports unrecorded runs without their own lock and validates existing records", async () => {
    const first = await opened(1, "eps");
    const active = `${eps}/02_outputs/runs/${first.run}`;
    const stale = join(eps, "02_outputs", "runs", "20261203-0800_leftover");
    write(`${active}/output/elevation.md`, "Elevation.\n");
    mkdirSync(join(path, stale));
    const refused = await open(2, "stn");
    expect(refused.ok ? "" : refused.reason).toContain(`${stale}: no run.json`);
    expect(refused.ok ? "" : refused.reason).not.toContain(`${join(eps, "02_outputs", "runs", first.run)}: no run.json`);
    expect(readRunLock(path, "stn")).toBeUndefined();
    rmSync(join(path, stale), { recursive: true });
    write(`${active}/run.json`, "invalid JSON");
    const malformed = await open(2, "stn");
    expect(malformed.ok ? "" : malformed.reason).toContain(`${join(eps, "02_outputs", "runs", first.run, "run.json")}: not valid JSON`);
    rmSync(join(path, active, "run.json"));
    expect(releaseLocalRun(path, 1)).toBe(true);
    const abandoned = await open(2, "stn");
    expect(abandoned.ok ? "" : abandoned.reason).toContain(`${join(eps, "02_outputs", "runs", first.run)}: no run.json`);
  });

  it("upgrades the MET declaration and check without moving files or touching .git", async () => {
    const current = JSON.parse(readFileSync(join(path, localProjectFile), "utf8"));
    const old = { ...current, schema: 2, protected: ["../protected"], writable: ["old/**"], binaryPatterns: ["*.pdf"], largeFileBytes: 10 };
    write(localProjectFile, JSON.stringify(old));
    write(localCheckScriptPath, previousCheckScript);
    write(".git/HEAD", "unchanged");
    write("04_door location/owner.pdf", "existing");
    expect((await systemDeclaredReader()(path))?.implicit?.map((item) => item.id)).toEqual(["door-location"]);
    expect(JSON.parse(readFileSync(join(path, localProjectFile), "utf8"))).toEqual({ ...current, protected: old.protected });
    expect(readFileSync(join(path, localCheckScriptPath), "utf8")).toBe(localCheckScript);
    expect((await projectCheck(path, options)).filter((item) => !item.ok)).toEqual([]);
    const first = await opened(1, "eps");
    await opened(2, "door-location");
    expect(readFileSync(join(path, "04_door location/owner.pdf"), "utf8")).toBe("existing");
    expect(readFileSync(join(path, ".git/HEAD"), "utf8")).toBe("unchanged");
    workIn(eps, "Ready.");
    expect((await finished(first)).ok).toBe(true);
  });

  it("requires adoption when a declared workstream lacks 00_rules", async () => {
    const old = { ...JSON.parse(readFileSync(join(path, localProjectFile), "utf8")), schema: 2 };
    write(localProjectFile, JSON.stringify(old));
    rmSync(join(path, stn, "00_rules"), { recursive: true });
    expect(await open(1, "eps")).toMatchObject({ ok: false, reason: expect.stringContaining("needs adoption") });
    expect(JSON.parse(readFileSync(join(path, localProjectFile), "utf8"))).toEqual(old);
  });

  it("preserves a customised project check", async () => {
    const customised = `${localCheckScript}console.log("Custom project check.");\n`;
    write(localCheckScriptPath, customised);
    await opened(1, "eps");
    expect(readFileSync(join(path, localCheckScriptPath), "utf8")).toBe(customised);
  });

  it("refuses a second task in the same workstream while other workstreams run beside it, and has no project-level run", async () => {
    const first = await opened(1, "eps");
    const same = await open(2, "eps");
    expect(same.ok ? "" : same.reason).toContain("Another run holds the workstream eps");
    const project = await open(3, "project");
    expect(project.ok ? "" : project.reason).toContain("The project level no longer runs tasks, and every run works in one workstream.");
    expect(readRunLock(path)).toBeUndefined();
    expect((await open(4, "stn")).ok).toBe(true);
    workIn(eps, "Done.");
    expect((await finished(first)).ok).toBe(true);
    expect((await open(2, "eps")).ok).toBe(true);
  });

  it("records a run whose neighbour finished first and left files in its own folder", async () => {
    const first = await opened(1, "eps");
    const second = await opened(2, "stn");
    workIn(stn, "The surfaces are checked.");
    write(`${stn}/02_outputs/runs/${second.run}/output/surfaces.pdf`, "surfaces");
    expect((await finished(second)).ok).toBe(true);
    const third = await opened(3, "stn");
    workIn(stn, "The surfaces are checked again.");
    write(`${stn}/02_outputs/runs/${third.run}/output/again.pdf`, "surfaces again");
    expect((await finished(third)).ok).toBe(true);
    workIn(eps, "The elevations are drawn.");
    const one = await finished(first);
    expect(one.ok ? "" : checkReport(one.checks)).toBe("");
  });

  it("reports first-level folders as workstreams without registration, leaving out reserved names", async () => {
    write("04_test folder/owner.md", "Owner material.\n");
    mkdirSync(join(path, ".vscode"));
    mkdirSync(join(path, "node_modules"));
    mkdirSync(join(path, "02 STN surfaces"));
    const declared = await systemDeclaredReader()(path);
    expect(declared?.workstreams.map((item) => item.id)).toEqual(["eps", "stn"]);
    expect(declared?.implicit).toEqual([
      { id: "stn-surfaces", name: "02 STN surfaces", path: "02 STN surfaces" },
      { id: "test-folder", name: "04_test folder", path: "04_test folder" },
    ]);
  });

  it("declares a folder on its first run, keeps the owner's files and lets the run save results in the folder's root", async () => {
    const folder = "04_test folder";
    write(`${folder}/owner.md`, "Owner material.\n");
    write(`${folder}/00_rules/notes.md`, "The owner's notes.\n");
    write(`${folder}/02_outputs/runs/old.txt`, "An earlier result.\n");
    write(`${folder}/model.pdf`, "vendor model");
    const state = await opened(1, "test-folder");
    expect(state.workstream).toEqual({ id: "test-folder", path: folder });
    const file = LocalProjectFile.parse(JSON.parse(readFileSync(join(path, localProjectFile), "utf8")));
    expect(file.workstreams.at(-1)).toEqual({ id: "test-folder", name: folder, path: folder });
    expect(readFileSync(join(path, folder, "owner.md"), "utf8")).toBe("Owner material.\n");
    expect(readFileSync(join(path, folder, "00_rules", "notes.md"), "utf8")).toBe("The owner's notes.\n");
    expect(existsSync(join(path, folder, "02_outputs", "runs", ".gitkeep"))).toBe(false);
    expect(existsSync(join(path, folder, "02_outputs", ".gitkeep"))).toBe(false);
    expect(existsSync(join(path, folder, "00_rules", "method.md"))).toBe(true);
    workIn(folder, "The doors are placed.");
    write(`${folder}/MET - Doors from vendor.pdf`, "placed doors");
    write(`${folder}/owner.md`, "Changed by the run.\n");
    const refused = await finished(state);
    expect(refused.ok ? "" : checkReport(refused.checks)).toContain(`${folder}/owner.md: changed outside the writable paths`);
    write(`${folder}/owner.md`, "Owner material.\n");
    const done = await finished(state);
    expect(done.ok ? "" : checkReport(done.checks)).toBe("");
    expect(readFileSync(join(path, folder, "MET - Doors from vendor.pdf"), "utf8")).toBe("placed doors");
    expect(execFileSync(process.execPath, [".superagent2/check.mjs"], { cwd: path, encoding: "utf8" })).toContain("The project structure is complete.");
    const other = await opened(2, "eps");
    workIn(eps, "Done.");
    write(`${folder}/stray.md`, "Not mine.\n");
    rememberWorkerWrites(other, [`${folder}/stray.md`]);
    const blocked = await finished(other);
    expect(blocked.ok ? "" : checkReport(blocked.checks)).toContain(`${folder}/stray.md: added, but it belongs to the workstream test-folder`);
  });

  it("refuses a folder whose structure path is taken by a file and changes nothing", async () => {
    write("04_test folder/00_rules", "a file named docs");
    const before = readFileSync(join(path, localProjectFile), "utf8");
    const result = await open(1, "test-folder");
    expect(result.ok ? "" : result.reason).toContain("04_test folder/00_rules is a file where the structure needs a folder");
    expect(readFileSync(join(path, localProjectFile), "utf8")).toBe(before);
    expect(readRunLock(path, "test-folder")).toBeUndefined();
  });

  it("fails a workstream run that writes into another workstream or the archive", async () => {
    const state = await opened(1, "eps");
    workIn(eps, "Done.");
    write(`${stn}/00_rules/notes.md`, "Not mine.\n");
    rememberWorkerWrites(state, [`${stn}/00_rules/notes.md`]);
    write("_archive/grid.csv", "A,1\n");
    const result = await finished(state);
    const report = result.ok ? "" : checkReport(result.checks);
    expect(report).toContain(`${stn}/00_rules/notes.md: added, but it belongs to the workstream stn`);
    expect(report).toContain("_archive/grid.csv: added, but it is read-only (_archive/**); the project level is shared material that only the owner changes");
  });

  it("records a run when registered sources are saved and records the versions it observed", async () => {
    const state = await opened(1, "eps");
    workIn(eps, "Done.");
    const model = join(root, "MET - Wireframe.3dm");
    const drawing = join(root, "Shop DWGs", "A-101.dwg");
    writeFileSync(model, "wireframe saved by the owner");
    writeFileSync(drawing, "sheet 101 saved by the owner");
    const result = await finished(state);
    expect(result.ok ? "" : checkReport(result.checks)).toBe("");
    const record = LocalRunRecord.parse(JSON.parse(readFileSync(join(path, eps, "02_outputs", "runs", state.run, "run.json"), "utf8")));
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    expect(record.protectedChanges).toMatchObject([
      { path: model, before: { hash: hash("wireframe v1") }, after: { hash: hash("wireframe saved by the owner") } },
      { path: drawing, before: { hash: hash("sheet 101") }, after: { hash: hash("sheet 101 saved by the owner") } },
    ]);
  });

  it.each([
    { target: `${eps}/01_inputs/registered/model.txt`, inScope: true },
    { target: `${stn}/01_inputs/registered/model.txt`, inScope: false },
  ])("preserves attribution after an owner save to $target", async ({ target, inScope }) => {
    write(target, "original");
    const declaration = LocalProjectFile.parse(JSON.parse(readFileSync(join(path, localProjectFile), "utf8")));
    write(localProjectFile, JSON.stringify({ ...declaration, sources: [...declaration.sources, { name: "local-model", kind: "file", path: target }] }));
    const state = await opened(1, "eps");
    const context = { ...state, receipts: join(root, "runner") };
    const replacement = `${eps}/02_outputs/runs/${state.run}/output/model.txt`;
    write(replacement, "approved");
    const writes = await applyWriteBack(context, await planWriteBack(context, "local-model", join(path, replacement), "file", "review"));
    workIn(eps, "Model updated.");
    const finish = () => finishLocalRun({ state, writeBacks: writes, reference: null, title: "Update model", outcome: "done", now: new Date(), checks: options });
    expect(readFileSync(join(path, target), "utf8")).toBe("approved");
    write(target, "saved after write-back");
    expect(writes[0]).not.toHaveProperty("backup");
    const result = await finish();
    expect(result.ok ? "" : checkReport(result.checks)).toBe("");
    expect(readFileSync(join(path, target), "utf8")).toBe("saved after write-back");
    const record = LocalRunRecord.parse(JSON.parse(readFileSync(join(path, eps, "02_outputs", "runs", state.run, "run.json"), "utf8")));
    expect(record.writeBacks).toEqual(writes);
    expect(record.excludedPaths ?? []).toEqual(inScope ? [] : [target]);
    expect(record.protectedChanges).toMatchObject([
      { path: join(path, target), before: { hash: writes[0]!.before }, after: { hash: createHash("sha256").update("saved after write-back").digest("hex") } },
    ]);
  });

  it("copies a source only when it changed and records the copy it used in run.json", async () => {
    const first = await opened(1, "eps");
    const wireframe = first.sources.find((source) => source.name === "wireframe");
    expect(wireframe).toMatchObject({ kind: "file", path: "../MET - Wireframe.3dm", copy: `${eps}/01_inputs/2026-12-03_wireframe`, size: 12 });
    expect(readFileSync(join(path, ...wireframe!.copy.split("/"), "MET - Wireframe.3dm"), "utf8")).toBe("wireframe v1");
    const drawings = first.sources.find((source) => source.name === "shop-dwgs");
    expect(drawings?.files).toBe(1);
    expect(readdirSync(join(path, ...drawings!.copy.split("/"))).sort()).toEqual(["A-101.dwg", "source.json"]);
    workIn(eps, "First.");
    const one = await finished(first);
    expect(one.ok ? "" : checkReport(one.checks)).toBe("");
    const record = LocalRunRecord.parse(JSON.parse(readFileSync(join(path, eps, "02_outputs", "runs", first.run, "run.json"), "utf8")));
    expect(record.sources?.map((source) => source.copy)).toEqual([wireframe!.copy, drawings!.copy]);

    utimesSync(join(root, "MET - Wireframe.3dm"), new Date(2027, 0, 1), new Date(2027, 0, 1));
    const second = await opened(2, "stn");
    expect(second.sources[0]?.copy).toBe(`${stn}/01_inputs/2026-12-03_wireframe`);
    expect(readdirSync(join(path, eps, "01_inputs")).filter((name) => name.includes("wireframe"))).toHaveLength(1);
    workIn(stn, "Second.");
    expect((await finished(second)).ok).toBe(true);

    writeFileSync(join(root, "MET - Wireframe.3dm"), "wireframe v2 with changes");
    const third = await opened(3, "eps");
    const changed = third.sources.find((source) => source.name === "wireframe");
    expect(changed?.copy).not.toBe(wireframe!.copy);
    expect(readdirSync(join(path, eps, "01_inputs")).filter((name) => name.includes("wireframe"))).toHaveLength(2);
    expect(latestCopy(path, eps, "wireframe")?.copy).toBe(changed?.copy);
    expect(third.sources.find((source) => source.name === "shop-dwgs")?.copy).toBe(drawings!.copy);
    workIn(eps, "Third.");
    const three = await finished(third);
    expect(three.ok ? "" : checkReport(three.checks)).toBe("");
    const latest = LocalRunRecord.parse(JSON.parse(readFileSync(join(path, eps, "02_outputs", "runs", third.run, "run.json"), "utf8")));
    expect(latest.sources?.find((source) => source.name === "wireframe")).toMatchObject({ copy: changed?.copy, size: 25 });
    expect(existsSync(join(path, ...wireframe!.copy.split("/"), "MET - Wireframe.3dm"))).toBe(true);
  });

  it("notes a source it cannot reach without refusing the run", async () => {
    rmSync(join(root, "Shop DWGs"), { recursive: true });
    const state = await opened(1, "eps");
    expect(state.sources.map((source) => source.name)).toEqual(["wireframe"]);
    expect(state.notes).toEqual(["the source shop-dwgs at ../Shop DWGs cannot be found on this machine"]);
  });
});
