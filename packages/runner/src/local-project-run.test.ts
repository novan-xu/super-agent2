import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReport, LocalRunRecord, type LocalRunSummary, localRunText } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compareManifests, finishLocalRun, lockPathOf, localRunName, type LocalRunState, manifestOf, openLocalRun, readManifest, readRunLock, releaseLocalRun } from "./local-project-run.js";
import { projectCheck } from "./local-project-check.js";
import { scaffoldLocalProject } from "./local-project-scaffold.js";

const options = { platform: process.platform, environment: process.env };
const at = new Date(2026, 10, 29, 9, 5);
let root: string;
let path: string;

const open = (ticket: number, title = "Export the layers") =>
  openLocalRun({ target: { id: "local:rhino", path }, ticket, title, machine: "studio", now: at });

async function opened(ticket: number, title?: string): Promise<LocalRunState> {
  const result = await open(ticket, title);
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

const finished = (state: LocalRunState, outcome: "done" | "failed" = "done") =>
  finishLocalRun({ state, reference: "AE-2026-11-29", title: "Export the layers", outcome, now: new Date(2026, 10, 29, 9, 40), checks: options });

function appendLog(): void {
  const log = join(path, "W", "00_rules", "log.md");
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

it.skipIf(process.platform === "win32")("records a link itself without following its target", async () => {
  const target = join(root, "outside");
  writeFileSync(target, "initial");
  symlinkSync(target, join(path, "link"));
  const state = await opened(83);
  const entry = readManifest(path, state.run).files.find((item) => item.path === "link");
  expect(entry?.hash).toBe(createHash("sha256").update("link\0").update(target).digest("hex"));
});

describe("local project runs", () => {
  it("names a run by its local start time and its title", () => {
    expect(localRunName(at, "Export the layers!")).toBe("20261129-0905_export-the-layers");
    expect(localRunName(at, "导出")).toBe("20261129-0905_run");
  });

  it("takes the lock and snapshots existing files before starting without Git", async () => {
    writeFileSync(join(path, "W", "01_inputs", "big.txt"), "x".repeat(6 * 1024 * 1024));
    const state = await opened(7);
    expect(state).toMatchObject({ project: "local:rhino", root: path, run: "20261129-0905_export-the-layers", ticket: 7 });
    expect(readRunLock(path, "work")).toMatchObject({ ticket: 7, run: state.run, ready: true, machine: "studio" });
    expect(readManifest(path, state.run).files).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "W/01_inputs/big.txt", hash: expect.stringMatching(/^[a-f0-9]{64}$/) }),
      expect.objectContaining({ path: "AGENTS.md" }),
    ]));
    for (const name of ["input", "output"]) expect(existsSync(join(path, "W/02_outputs/runs", state.run, name))).toBe(true);
    expect(existsSync(join(path, ".git"))).toBe(false);
  });

  it("lets only one ticket hold a project and continues the same run for the holder", async () => {
    const first = await opened(7);
    const second = await open(8, "Another task");
    expect(second.ok).toBe(false);
    expect(second.ok ? "" : second.reason).toContain("Only one task runs in a workstream at a time");
    writeFileSync(join(path, "W", "00_rules", "tools", "half.mjs"), "export {};\n");
    const again = await open(7);
    expect(again).toMatchObject({ ok: true, resumed: true, state: { run: first.run } });
    expect(releaseLocalRun(path, 8)).toBe(false);
    expect(releaseLocalRun(path, 7)).toBe(true);
    expect(existsSync(lockPathOf(path, "work"))).toBe(false);
  });

  it("writes run.json, lists the changes and releases the lock", async () => {
    mkdirSync(join(path, "W", "02_outputs", "drawings"));
    writeFileSync(join(path, "W", "02_outputs", "drawings", "model.3dm"), "model v1");
    writeFileSync(join(path, "W", "02_outputs", "old.pdf"), "old drawing");
    writeFileSync(join(path, "W", "01_inputs", "same.png"), "unchanged");
    writeFileSync(join(path, "W", "00_rules", "tools", "extra.mjs"), "export {};\n");
    const state = await opened(7);
    const runFolder = join(path, "W", "02_outputs", "runs", state.run);
    const backup = join(path, ".superagent2", "backup", state.run);
    mkdirSync(join(runFolder, "output"), { recursive: true });
    writeFileSync(join(runFolder, "output", "result.md"), "Done.\n");
    writeFileSync(join(path, "W", "00_rules", "status.md"), "# Status\n\nThe export ran.\n");
    rmSync(join(path, "W", "00_rules", "tools", "extra.mjs"));
    writeFileSync(join(path, "W", "02_outputs", "drawings", "model.3dm"), "model v2 with more");
    rmSync(join(path, "W", "02_outputs", "old.pdf"));
    writeFileSync(join(runFolder, "output", "plan.pdf"), "new drawing");
    utimesSync(join(path, "W", "01_inputs", "same.png"), new Date(2027, 0, 1), new Date(2027, 0, 1));
    const summary = await finish(state);
    expect(summary.changes).toEqual({
      added: [`W/02_outputs/runs/${state.run}/output/plan.pdf`, `W/02_outputs/runs/${state.run}/output/result.md`],
      changed: ["W/00_rules/log.md", "W/00_rules/status.md", "W/02_outputs/drawings/model.3dm"],
      deleted: ["W/00_rules/tools/extra.mjs", "W/02_outputs/old.pdf"],
    });
    const record = JSON.parse(readFileSync(join(runFolder, "run.json"), "utf8"));
    expect(record).not.toHaveProperty("commits");
    expect(existsSync(backup)).toBe(false);
    const snapshot = (value: string) => ({ size: Buffer.byteLength(value), hash: createHash("sha256").update(value).digest("hex") });
    const parsed = LocalRunRecord.parse(record);
    expect(parsed.changes).toHaveLength(7);
    expect(parsed.changes.find((entry) => entry.path.endsWith("model.3dm"))).toMatchObject({ before: snapshot("model v1"), after: snapshot("model v2 with more") });
    expect(parsed.changes.find((entry) => entry.path.endsWith("plan.pdf"))).toMatchObject({ before: null, after: snapshot("new drawing") });
    expect(parsed.changes.find((entry) => entry.path.endsWith("old.pdf"))).toMatchObject({ before: snapshot("old drawing"), after: null });
    expect(parsed.checks?.results.map((result) => result.name)).toEqual([
      "writable-paths", "run-record", "status-updated", "log-updated", "expected-outputs",
      "structure", "sentences", "tool-comments", "config-schemas", "project-command",
    ]);
    expect(readRunLock(path, "work")).toBeUndefined();
    expect(localRunText(summary)).toBe(`Workstream: work\nRun folder: W/02_outputs/runs/${state.run}\nChecks: all 10 passed`);
  });

  it("keeps the lock when the run check fails", async () => {
    const state = await opened(7);
    const original = readFileSync(join(path, "AGENTS.md"), "utf8");
    writeFileSync(join(path, "AGENTS.md"), "# Changed\n");
    const result = await finished(state);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : checkReport(result.checks)).toContain("AGENTS.md: changed, but it is read-only (AGENTS.md)");
    expect(result.ok ? "" : checkReport(result.checks)).toContain("00_rules/status.md: not updated in the run");
    expect(readRunLock(path, "work")).toMatchObject({ ticket: 7 });
    expect(LocalRunRecord.parse(JSON.parse(readFileSync(join(path, "W", "02_outputs", "runs", state.run, "run.json"), "utf8"))).checks?.passed).toBe(false);
    writeFileSync(join(path, "AGENTS.md"), original);
    writeFileSync(join(path, "W", "00_rules", "status.md"), "# Status\n\nFixed.\n");
    const again = await opened(7);
    expect(again).toMatchObject({ run: state.run });
    expect((await finish(again)).checks?.passed).toBe(true);
  });

  it("keeps the run folder when a ticket runs again after handing back", async () => {
    const first = await opened(7);
    writeFileSync(join(path, "W", "00_rules", "status.md"), "# Status\n\nIt failed.\n");
    await finish(first, "failed");
    const second = await opened(7, "A different title");
    expect(second.run).toBe(first.run);
  });

  it("refuses to start when the project check fails before the run", async () => {
    writeFileSync(join(path, "W", "00_rules", "status.md"), "# Status\n\nOne sentence. Two sentences.\n");
    const refused = await openLocalRun({
      target: { id: "local:rhino", path }, ticket: 7, title: "t", machine: null, now: at, precheck: () => projectCheck(path, options),
    });
    expect(refused.ok ? "" : refused.reason).toContain("00_rules/status.md:3:");
    expect(readRunLock(path, "work")).toBeUndefined();
  });

  it("refuses a folder without a declaration or belongs to another project", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    const undeclared = await openLocalRun({ target: { id: "local:plain", path: plain }, ticket: 1, title: "t", machine: null, now: at });
    expect(undeclared.ok ? "" : undeclared.reason).toContain("has no .superagent2/project.json");
    expect(existsSync(join(plain, ".superagent2"))).toBe(false);
    const other = await openLocalRun({ target: { id: "local:other", path }, ticket: 1, title: "t", machine: null, now: at });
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
    const named = (workstream: string) => openLocalRun({ target: { id: "local:rhino", path }, ticket: 8, title: "t", machine: null, now: at, workstream });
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
