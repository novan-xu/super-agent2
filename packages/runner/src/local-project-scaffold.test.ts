import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { LocalCheckFile, localProjectFile, localProjectFileFor, LocalProjectFile, localCheckFile } from "@super-agent2/protocol";
import { findSentenceLines } from "@super-agent2/sentence-lines";
import { checkText } from "@super-agent2/zero-comment";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectCheck } from "./local-project-check.js";
import { changeLocalProject, scaffoldLocalProject } from "./local-project-scaffold.js";

const project = { id: "local:rhino", name: "Rhino flows" };
const options = { platform: process.platform, environment: process.env };
let root: string;

function tree(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.name === ".git") return [relative(root, path).replaceAll("\\", "/") + "/"];
    return entry.isDirectory() ? [relative(root, path).replaceAll("\\", "/") + "/", ...tree(path)] : [relative(root, path).replaceAll("\\", "/")];
  }).sort();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "runner-scaffold-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("local project scaffold", () => {
  it("creates the standard structure in an empty folder without version control", async () => {
    const path = join(root, "rhino");
    mkdirSync(path);
    const result = await scaffoldLocalProject({ ...project, path }, options);
    expect(result).toMatchObject({ state: "created" });
    expect(tree(path).map((entry) => entry.slice("rhino/".length))).toEqual([
      ".superagent2/", ".superagent2/check.json", ".superagent2/check.mjs", ".superagent2/project.json",
      "AGENTS.md", "_archive/",
    ]);
    const declared = LocalProjectFile.parse(JSON.parse(readFileSync(join(path, localProjectFile), "utf8")));
    expect(declared).toEqual(localProjectFileFor(project));
    expect(LocalCheckFile.parse(JSON.parse(readFileSync(join(path, localCheckFile), "utf8")))).toEqual({ command: "node .superagent2/check.mjs" });
    expect(readFileSync(join(path, "AGENTS.md"), "utf8")).toContain("node .superagent2/check.mjs");
  });

  it("writes templates that follow the repository's document and code rules", async () => {
    const path = join(root, "rhino");
    await scaffoldLocalProject({ ...project, path, workstreams: [{ id: "eps", name: "EPS drawings", path: "01_EPS" }] }, options);
    expect(tree(path).some((name) => name.includes(".git"))).toBe(false);
    for (const document of ["AGENTS.md", "01_EPS/00_rules/status.md", "01_EPS/00_rules/method.md", "01_EPS/00_rules/log.md"]) {
      const text = readFileSync(join(path, document), "utf8");
      expect(findSentenceLines(text), document).toEqual([]);
      expect(text.includes("\r"), document).toBe(false);
    }
    expect(checkText("check.mjs", readFileSync(join(path, ".superagent2", "check.mjs"), "utf8"))).toEqual([]);
    expect(execFileSync(process.execPath, [".superagent2/check.mjs"], { cwd: path, encoding: "utf8" })).toContain("The project structure is complete.");
    mkdirSync(join(path, "01_EPS", "02_outputs", "runs", "20261129-0900_export"), { recursive: true });
    writeFileSync(join(path, "01_EPS", "00_rules", "config", "layers.json"), "{}");
    rmSync(join(path, "01_EPS", "01_inputs"), { recursive: true });
    let failure = "";
    try {
      execFileSync(process.execPath, [".superagent2/check.mjs"], { cwd: path, encoding: "utf8", stdio: "pipe" });
    } catch (error) {
      failure = String((error as { stderr?: string }).stderr);
    }
    expect(failure).toContain("no run.json");
    expect(failure).toContain("no schema at");
    expect(failure).toContain("01_EPS/01_inputs: missing");
  });

  it("scaffolds a project, then adds two workstreams, and the result passes the project check", async () => {
    const path = join(root, "met");
    const target = { id: "local:met", path };
    expect(await scaffoldLocalProject({ id: "local:met", name: "MET", path }, options)).toMatchObject({ state: "created" });
    const first = await changeLocalProject(target, { kind: "add-workstream", workstream: { id: "eps", name: "EPS drawings", path: "01_EPS drawings" } }, options);
    expect(first).toMatchObject({ state: "changed", declared: { workstreams: [{ id: "eps", name: "EPS drawings", path: "01_EPS drawings" }], sources: [] } });
    writeFileSync(join(path, "notes.txt"), "the owner's notes");
    const second = await changeLocalProject(target, { kind: "add-workstream", workstream: { id: "stn", name: "Stone surfaces", path: "02_STN surfaces" } }, options);
    expect(second).toMatchObject({ state: "changed", declared: { workstreams: [{ id: "eps" }, { id: "stn" }] } });
    rmSync(join(path, "notes.txt"));
    const results = await projectCheck(path, options);
    expect(results.filter((result) => !result.ok)).toEqual([]);
  });

  it("refuses a workstream whose folder already holds files or is already declared, and changes nothing", async () => {
    const path = join(root, "met");
    const target = { id: "local:met", path };
    await scaffoldLocalProject({ id: "local:met", name: "MET", path, workstreams: [{ id: "eps", name: "EPS", path: "EPS" }] }, options);
    mkdirSync(join(path, "Embeds"));
    writeFileSync(join(path, "Embeds", "takeoff.xlsx"), "sheet");
    const before = tree(path);
    expect(await changeLocalProject(target, { kind: "add-workstream", workstream: { id: "embeds", name: "Embeds", path: "Embeds" } }, options)).toMatchObject({ state: "refused", reason: expect.stringContaining("not an empty folder") });
    expect(await changeLocalProject(target, { kind: "add-workstream", workstream: { id: "eps", name: "Again", path: "Other" } }, options)).toMatchObject({ state: "refused" });
    expect(await changeLocalProject(target, { kind: "add-workstream", workstream: { id: "eps2", name: "Again", path: "eps" } }, options)).toMatchObject({ state: "refused" });
    expect(tree(path)).toEqual(before);
  });

  it("registers external sources outside the project folder", async () => {
    const path = join(root, "met");
    await scaffoldLocalProject({ id: "local:met", name: "MET", path }, options);
    const sources = [{ name: "wireframe", path: "../MET - Wireframe.3dm", kind: "file" as const }, { name: "shop-dwgs", path: "../../04-Shop-DWGs", kind: "folder" as const }];
    expect(await changeLocalProject({ id: "local:met", path }, { kind: "set-sources", sources }, options)).toMatchObject({ state: "changed", declared: { sources: [{ name: "wireframe", kind: "file" }, { name: "shop-dwgs", kind: "folder" }] } });
    expect(LocalProjectFile.parse(JSON.parse(readFileSync(join(path, localProjectFile), "utf8"))).sources).toEqual(sources);
    expect(await changeLocalProject({ id: "local:other", path }, { kind: "set-sources", sources: [] }, options)).toMatchObject({ state: "refused", reason: expect.stringContaining("local:met") });
  });

  it("creates a new folder inside an existing parent", async () => {
    const path = join(root, "new-project");
    expect(await scaffoldLocalProject({ ...project, path }, options)).toMatchObject({ state: "created" });
    expect(statSync(join(path, "_archive")).isDirectory()).toBe(true);
  });

  it("refuses a non-empty folder without a valid project file and changes nothing", async () => {
    const path = join(root, "busy");
    mkdirSync(join(path, "drawings"), { recursive: true });
    writeFileSync(join(path, "notes.txt"), "keep");
    const before = tree(path);
    expect(await scaffoldLocalProject({ ...project, path }, options)).toMatchObject({ state: "refused", reason: expect.stringContaining("not empty") });
    mkdirSync(join(path, ".superagent2"));
    writeFileSync(join(path, ".superagent2", "project.json"), "{\"schema\":1}");
    const invalid = tree(path);
    expect(await scaffoldLocalProject({ ...project, path }, options)).toMatchObject({ state: "refused", reason: expect.stringContaining("not a valid") });
    expect(tree(path)).toEqual(invalid);
    rmSync(join(path, ".superagent2"), { recursive: true });
    expect(tree(path)).toEqual(before);
    expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("keep");
  });

  it("accepts a folder that already declares the same project and refuses one that declares another", async () => {
    const path = join(root, "rhino");
    await scaffoldLocalProject({ ...project, path }, options);
    const before = tree(path);
    expect(await scaffoldLocalProject({ ...project, path }, options)).toEqual({ state: "existing" });
    expect(tree(path)).toEqual(before);
    expect(await scaffoldLocalProject({ id: "local:other", name: "Other", path }, options)).toMatchObject({ state: "refused", reason: expect.stringContaining("local:rhino") });
  });

  it("reports a path this machine cannot use and undoes a failed scaffold", async () => {
    expect(await scaffoldLocalProject({ ...project, path: "relative/rhino" }, options)).toMatchObject({ state: "unavailable" });
    expect(await scaffoldLocalProject({ ...project, path: join(root, "missing", "rhino") }, options)).toMatchObject({ state: "unavailable" });
    const empty = join(root, "empty");
    mkdirSync(empty);
    const invalid = { ...project, workstreams: [{ id: "invalid", path: "_archive", name: "Invalid" }] };
    expect(await scaffoldLocalProject({ ...invalid, path: empty }, options)).toMatchObject({ state: "failed" });
    expect(readdirSync(empty)).toEqual([]);
    await scaffoldLocalProject({ ...invalid, path: join(root, "fresh") }, options);
    expect(readdirSync(root).sort()).toEqual(["empty"]);
  });
});
