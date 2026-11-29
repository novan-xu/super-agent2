import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeArguments, claudeGuardSettings } from "./claude.js";
import {
  boundaryEnvironment,
  canonicalPath,
  type GuardContext,
  guardDecision,
  insideRoots,
  parseWriteRoots,
  projectRootVariable,
  resolveTarget,
  shellTargets,
  writeGuardScript,
  writeRootsVariable,
} from "./write-guard.js";

const windows: GuardContext = {
  roots: ["C:\\Projects\\Rhino", "C:\\Runner\\work\\t7", "C:\\Temp"],
  cwd: "C:\\Projects\\Rhino",
  platform: "win32",
  home: "C:\\Users\\owner",
  temp: "C:\\Temp",
};

const unix: GuardContext = {
  roots: ["/home/owner/Rhino", "/runner/work/t7", "/tmp"],
  cwd: "/home/owner/Rhino",
  platform: "linux",
  home: "/home/owner",
  temp: "/tmp",
};

function decide(context: GuardContext, tool: string, input: Record<string, unknown>) {
  return guardDecision({ tool_name: tool, tool_input: input, cwd: context.cwd }, context);
}

describe("the write roots", () => {
  it("are passed as paths separated by the platform's separator, with the project root", () => {
    expect(boundaryEnvironment({ projectRoot: "C:\\Projects\\Rhino", writeRoots: ["C:\\Projects\\Rhino", "C:\\Temp"] }, "win32")).toEqual({
      [writeRootsVariable]: "C:\\Projects\\Rhino;C:\\Temp",
      [projectRootVariable]: "C:\\Projects\\Rhino",
    });
    expect(boundaryEnvironment({ projectRoot: "/p", writeRoots: ["/p", "/tmp"] }, "darwin")[writeRootsVariable]).toBe("/p:/tmp");
  });

  it("read back only absolute paths and ignore empty entries", () => {
    expect(parseWriteRoots("C:\\Projects\\Rhino;; relative ;D:\\Out\\", "win32")).toEqual(["C:\\Projects\\Rhino", "D:\\Out"]);
    expect(parseWriteRoots("/p::/tmp/../var", "linux")).toEqual(["/p", "/var"]);
    expect(parseWriteRoots(undefined, "linux")).toEqual([]);
  });
});

describe("whether a path is inside the roots", () => {
  it("accepts a root and what is below it, and refuses a sibling that shares a prefix", () => {
    expect(insideRoots("C:\\Projects\\Rhino", windows.roots, "win32")).toBe(true);
    expect(insideRoots("C:\\Projects\\Rhino\\runs\\a\\out.3dm", windows.roots, "win32")).toBe(true);
    expect(insideRoots("C:\\Projects\\Rhino-old\\a.3dm", windows.roots, "win32")).toBe(false);
    expect(insideRoots("/home/owner/Rhino2/a", unix.roots, "linux")).toBe(false);
  });

  it("resolves .. before deciding", () => {
    expect(insideRoots("C:\\Projects\\Rhino\\..\\Other\\a.txt", windows.roots, "win32")).toBe(false);
    expect(insideRoots("/home/owner/Rhino/runs/../docs/status.md", unix.roots, "linux")).toBe(true);
    expect(insideRoots("/home/owner/Rhino/../../etc/passwd", unix.roots, "linux")).toBe(false);
  });

  it("ignores case and slash direction on Windows but not on Linux", () => {
    expect(insideRoots("c:/projects/RHINO/docs/status.md", windows.roots, "win32")).toBe(true);
    expect(insideRoots("/home/owner/rhino/a", unix.roots, "linux")).toBe(false);
  });

  it("follows a link to where it points", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "write-guard-")));
    try {
      const root = join(base, "project");
      const outside = join(base, "outside");
      mkdirSync(root);
      mkdirSync(outside);
      symlinkSync(outside, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
      const roots = [canonicalPath(root)];
      expect(insideRoots(canonicalPath(join(root, "escape", "new", "file.txt")), roots)).toBe(false);
      expect(insideRoots(canonicalPath(join(root, "new", "file.txt")), roots)).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("the targets a shell command writes", () => {
  it("finds redirections, including appended and numbered ones, but not stream copies or the null device", () => {
    expect(shellTargets("echo hi > out.txt")).toEqual(["out.txt"]);
    expect(shellTargets("make 2>>err.log 1>out.log")).toEqual(["err.log", "out.log"]);
    expect(shellTargets("run >\"C:\\Other Place\\x.txt\" 2>&1")).toEqual(["C:\\Other Place\\x.txt"]);
    expect(shellTargets("run > /dev/null 2>&1; dir *> $null")).toEqual(["/dev/null", "$null"]);
    expect(shellTargets("a &>all.log")).toEqual(["all.log"]);
  });

  it("finds what copy, move and delete commands change in both shells", () => {
    expect(shellTargets("cp -r inputs/a.3dm /elsewhere/b.3dm")).toEqual(["/elsewhere/b.3dm"]);
    expect(shellTargets("cp -t /elsewhere a b")).toEqual(["/elsewhere"]);
    expect(shellTargets("mv a.txt ../b.txt")).toEqual(["a.txt", "../b.txt"]);
    expect(shellTargets("rm -rf build /var/cache")).toEqual(["build", "/var/cache"]);
    expect(shellTargets("Copy-Item -Path D:\\Models\\a.3dm -Destination .\\inputs\\a.3dm")).toEqual([".\\inputs\\a.3dm"]);
    expect(shellTargets("Copy-Item D:\\Models\\a.3dm D:\\Models\\b.3dm")).toEqual(["D:\\Models\\b.3dm"]);
    expect(shellTargets("Move-Item -LiteralPath a.txt -Destination:D:\\b.txt")).toEqual(["D:\\b.txt", "a.txt"]);
    expect(shellTargets("Set-Content -Path D:\\x.txt -Value 'C:\\Windows\\y'")).toEqual(["D:\\x.txt"]);
    expect(shellTargets("Get-Content a | Out-File -FilePath D:\\b.txt -Encoding utf8")).toEqual(["D:\\b.txt"]);
    expect(shellTargets("del /Q D:\\old.txt && copy a.txt D:\\new.txt")).toEqual(["D:\\old.txt", "D:\\new.txt"]);
    expect(shellTargets("Remove-Item -Recurse -Force D:\\Models")).toEqual(["D:\\Models"]);
  });

  it("looks inside nested shells and past wrappers, and ignores commands it does not know", () => {
    expect(shellTargets("cmd /c \"echo x > D:\\a.txt\"")).toEqual(["D:\\a.txt"]);
    expect(shellTargets("powershell -NoProfile -Command \"Remove-Item D:\\a.txt\"")).toEqual(["D:\\a.txt"]);
    expect(shellTargets("bash -lc 'rm /etc/x'")).toEqual(["/etc/x"]);
    expect(shellTargets("FOO=1 sudo rm /etc/x")).toEqual(["/etc/x"]);
    expect(shellTargets("& \"C:\\Tools\\cp.exe\" a D:\\b")).toEqual(["D:\\b"]);
    expect(shellTargets("git status && node tools/check.mjs | grep ok")).toEqual([]);
  });
});

describe("resolving a target", () => {
  it("resolves relative paths from the working folder and maps Git Bash drive paths", () => {
    expect(resolveTarget("runs\\a.txt", windows)).toBe("C:\\Projects\\Rhino\\runs\\a.txt");
    expect(resolveTarget("/d/Models/a.3dm", windows)).toBe("D:\\Models\\a.3dm");
    expect(resolveTarget("/tmp/x", windows)).toBe("C:\\Temp\\x");
    expect(resolveTarget("~/notes.txt", unix)).toBe("/home/owner/notes.txt");
  });

  it("checks the folder of a pattern and leaves variables and devices alone", () => {
    expect(resolveTarget("D:\\Models\\*.bak", windows)).toBe("D:\\Models");
    expect(resolveTarget("*.log", unix)).toBe("/home/owner/Rhino");
    expect(resolveTarget("$env:USERPROFILE\\x", windows)).toBeUndefined();
    expect(resolveTarget("%APPDATA%\\x", windows)).toBeUndefined();
    expect(resolveTarget("NUL", windows)).toBeUndefined();
    expect(resolveTarget("/dev/stderr", unix)).toBeUndefined();
  });
});

describe("the guard's decision", () => {
  it("allows file tools inside the roots and refuses them outside, naming the roots", () => {
    expect(decide(windows, "Write", { file_path: "C:\\Projects\\Rhino\\runs\\r\\output\\a.md", content: "x" })).toEqual({ allow: true });
    expect(decide(windows, "Edit", { file_path: "c:\\projects\\rhino\\docs\\status.md" })).toEqual({ allow: true });
    expect(decide(windows, "Write", { file_path: "C:\\Runner\\work\\t7\\handback.json" })).toEqual({ allow: true });
    const refused = decide(windows, "Edit", { file_path: "D:\\Models\\tower.txt" });
    expect(refused.allow).toBe(false);
    expect(refused.allow ? "" : refused.reason).toContain("D:\\Models\\tower.txt is outside");
    expect(refused.allow ? "" : refused.reason).toContain("C:\\Projects\\Rhino, C:\\Runner\\work\\t7, C:\\Temp");
    expect(decide(windows, "NotebookEdit", { notebook_path: "C:\\Projects\\Rhino\\..\\x.ipynb" }).allow).toBe(false);
    expect(decide(unix, "MultiEdit", { file_path: "/home/owner/Rhino/../Other/a" }).allow).toBe(false);
  });

  it("refuses a shell command when any obvious write target is outside", () => {
    expect(decide(windows, "PowerShell", { command: "Copy-Item D:\\Models\\a.3dm .\\inputs\\a.3dm" })).toEqual({ allow: true });
    expect(decide(windows, "PowerShell", { command: "Copy-Item .\\a.3dm D:\\Models\\a.3dm" }).allow).toBe(false);
    expect(decide(unix, "Bash", { command: "cat /etc/hosts > notes.txt && cp notes.txt /tmp/n" })).toEqual({ allow: true });
    expect(decide(unix, "Bash", { command: "echo x >> ~/.bashrc" }).allow).toBe(false);
    expect(decide(unix, "Bash", { command: "mv /home/owner/Other/a.txt ." }).allow).toBe(false);
  });

  it("lets read-only tools through and refuses writes when no root is set or the call cannot be read", () => {
    expect(decide(windows, "Read", { file_path: "D:\\Models\\tower.3dm" })).toEqual({ allow: true });
    expect(decide({ ...windows, roots: [] }, "Read", { file_path: "D:\\x" })).toEqual({ allow: true });
    expect(decide({ ...windows, roots: [] }, "Write", { file_path: "C:\\Projects\\Rhino\\a" }).allow).toBe(false);
    expect(guardDecision({ tool_input: {} }, windows).allow).toBe(false);
  });
});

describe("the hook script", () => {
  let base: string;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "write-guard-hook-")));
    mkdirSync(join(base, "project"));
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  const run = (input: unknown, roots: string | undefined) =>
    spawnSync(process.execPath, [writeGuardScript], {
      input: typeof input === "string" ? input : JSON.stringify(input),
      encoding: "utf8",
      cwd: join(base, "project"),
      env: { ...process.env, [writeRootsVariable]: roots },
    });

  it("exits with 2 and the reason on standard error when it refuses, and with 0 otherwise", () => {
    const project = join(base, "project");
    const inside = run({ tool_name: "Write", tool_input: { file_path: join(project, "a.txt") }, cwd: project }, project);
    expect(inside.status).toBe(0);
    expect(inside.stderr).toBe("");
    const outside = run({ tool_name: "Write", tool_input: { file_path: join(base, "a.txt") }, cwd: project }, project);
    expect(outside.status).toBe(2);
    expect(outside.stderr).toContain("is outside the folders this local project task may change");
    expect(run("not json", project).status).toBe(2);
    expect(run({ tool_name: "Write", tool_input: { file_path: join(project, "a.txt") } }, undefined).status).toBe(2);
  });

  it("is what Claude Code runs before its file and shell tools, without a shell, blocking when it fails", () => {
    expect(JSON.parse(claudeGuardSettings())).toEqual({
      hooks: {
        PreToolUse: [{
          matcher: "Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell",
          hooks: [{ type: "command", command: process.execPath, args: [writeGuardScript], onFailure: "block" }],
        }],
      },
    });
    const settings = { program: "claude", model: "opus", effort: "high", environment: {}, clock: { now: () => 0 } };
    const session = { id: "s", resume: false };
    const guarded = claudeArguments(settings, { session: null, tools: null, workspace: base, boundary: { projectRoot: base, writeRoots: [base], enforcement: "hook" } }, session);
    expect(guarded[guarded.indexOf("--settings") + 1]).toBe(claudeGuardSettings());
    expect(guarded).toContain("--dangerously-skip-permissions");
    expect(claudeArguments(settings, { session: null, tools: null, workspace: base }, session)).not.toContain("--settings");
    expect(claudeArguments(settings, { session: null, tools: null, workspace: base, boundary: { projectRoot: base, writeRoots: [base], enforcement: "check" } }, session)).not.toContain("--settings");
  });
});
