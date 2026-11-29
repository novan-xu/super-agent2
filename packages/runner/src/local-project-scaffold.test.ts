import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { LocalCheckFile, localProjectFile, localProjectFileFor, LocalProjectFile, localCheckFile } from "@super-agent2/protocol";
import { findSentenceLines } from "@super-agent2/sentence-lines";
import { checkText } from "@super-agent2/zero-comment";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scaffoldLocalProject } from "./local-project-scaffold.js";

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

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "safe.directory=*", ...args], { cwd, encoding: "utf8" }).trim();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "runner-scaffold-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("local project scaffold", () => {
  it("creates the standard structure in an empty folder as a Git repository with one commit", async () => {
    const path = join(root, "rhino");
    mkdirSync(path);
    const result = await scaffoldLocalProject({ ...project, path }, options);
    expect(result).toMatchObject({ state: "created", commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect(tree(path).map((entry) => entry.slice("rhino/".length))).toEqual([
      ".git/", ".gitattributes", ".gitignore", ".superagent2/", ".superagent2/check.json", ".superagent2/project.json",
      "AGENTS.md", "config/", "config/.gitkeep", "deliverables/", "deliverables/.gitkeep", "docs/", "docs/decisions.md", "docs/method.md", "docs/status.md",
      "inputs/", "inputs/.gitkeep", "runs/", "runs/.gitkeep", "tools/", "tools/check.mjs",
    ]);
    expect(git(path, "rev-list", "--count", "HEAD")).toBe("1");
    expect(git(path, "rev-parse", "HEAD")).toBe(result.state === "created" ? result.commit : "");
    expect(git(path, "symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(git(path, "status", "--porcelain")).toBe("");
    expect(git(path, "log", "-1", "--format=%an <%ae>")).toBe("Super Agent <superagent2@local.invalid>");
    const declared = LocalProjectFile.parse(JSON.parse(readFileSync(join(path, localProjectFile), "utf8")));
    expect(declared).toEqual(localProjectFileFor(project));
    expect(LocalCheckFile.parse(JSON.parse(readFileSync(join(path, localCheckFile), "utf8")))).toEqual({ command: "node tools/check.mjs" });
    expect(readFileSync(join(path, ".gitattributes"), "utf8").split("\n")).toEqual(expect.arrayContaining(["* text=auto eol=lf", "*.3dm binary", "*.pdf binary"]));
    expect(readFileSync(join(path, ".gitignore"), "utf8")).toBe(`${declared.binaryPatterns.join("\n")}\n`);
    expect(readFileSync(join(path, "AGENTS.md"), "utf8")).toContain("node tools/check.mjs");
  });

  it("writes templates that follow the repository's document and code rules", async () => {
    const path = join(root, "rhino");
    await scaffoldLocalProject({ ...project, path }, options);
    for (const document of ["AGENTS.md", "docs/status.md", "docs/decisions.md", "docs/method.md"]) {
      const text = readFileSync(join(path, document), "utf8");
      expect(findSentenceLines(text), document).toEqual([]);
      expect(text.includes("\r"), document).toBe(false);
    }
    expect(checkText("tools/check.mjs", readFileSync(join(path, "tools", "check.mjs"), "utf8"))).toEqual([]);
    expect(execFileSync(process.execPath, ["tools/check.mjs"], { cwd: path, encoding: "utf8" })).toContain("The project structure is complete.");
    mkdirSync(join(path, "runs", "20261129-0900_export"));
    writeFileSync(join(path, "config", "layers.json"), "{}");
    let failure = "";
    try {
      execFileSync(process.execPath, ["tools/check.mjs"], { cwd: path, encoding: "utf8", stdio: "pipe" });
    } catch (error) {
      failure = String((error as { stderr?: string }).stderr);
    }
    expect(failure).toContain("no run.json");
    expect(failure).toContain("no schema at");
  });

  it("creates a new folder inside an existing parent", async () => {
    const path = join(root, "new-project");
    expect(await scaffoldLocalProject({ ...project, path }, options)).toMatchObject({ state: "created" });
    expect(statSync(join(path, ".git")).isDirectory()).toBe(true);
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
    expect(await scaffoldLocalProject({ ...project, path }, options)).toMatchObject({ state: "refused", reason: expect.stringContaining("not valid") });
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
    expect(git(path, "rev-list", "--count", "HEAD")).toBe("1");
    expect(await scaffoldLocalProject({ id: "local:other", name: "Other", path }, options)).toMatchObject({ state: "refused", reason: expect.stringContaining("local:rhino") });
  });

  it("reports a path this machine cannot use and undoes a failed Git step", async () => {
    expect(await scaffoldLocalProject({ ...project, path: "relative/rhino" }, options)).toMatchObject({ state: "unavailable" });
    expect(await scaffoldLocalProject({ ...project, path: join(root, "missing", "rhino") }, options)).toMatchObject({ state: "unavailable" });
    const empty = join(root, "empty");
    mkdirSync(empty);
    const failed = await scaffoldLocalProject({ ...project, path: empty }, { ...options, run: async () => ({ code: 1, stdout: "", stderr: "git broke" }), gitProgram: "git" });
    expect(failed).toMatchObject({ state: "failed", reason: expect.stringContaining("git broke") });
    expect(readdirSync(empty)).toEqual([]);
    const fresh = join(root, "fresh");
    await scaffoldLocalProject({ ...project, path: fresh }, { ...options, run: async () => ({ code: 1, stdout: "", stderr: "git broke" }), gitProgram: "git" });
    expect(readdirSync(root).sort()).toEqual(["empty"]);
  });
});
