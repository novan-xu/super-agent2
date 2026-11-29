import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProcessRunner } from "./git.js";
import { boundaryNote, cachedSandboxProbe, localWriteRoots, probeCachePath, writeEnforcement } from "./write-boundary.js";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "write-boundary-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("the write roots of a local project ticket", () => {
  it("are the project folder, the runner's task folder, the artifacts folder and the temporary folder, once each", () => {
    const project = resolve("/projects/rhino");
    const folder = resolve("/runner/work/t7");
    const artifacts = resolve("/share/artifacts/t7");
    const temp = resolve("/temp");
    expect(localWriteRoots({ clone: "", worktree: project, folder, handback: join(folder, "handback.json"), scratch: join(project, "runs", "r"), artifacts: { path: artifacts, unavailable: null } }, temp)).toEqual([project, folder, artifacts, temp]);
    expect(localWriteRoots({ clone: "", worktree: project, folder, handback: "" }, project)).toEqual([project, folder]);
  });
});

describe("the enforcement level", () => {
  it("is the sandbox for Codex when it passed the probe, the hook for Claude Code, and the run check otherwise", () => {
    expect(writeEnforcement("codex", true)).toBe("sandbox");
    expect(writeEnforcement("codex", false)).toBe("check");
    expect(writeEnforcement("claude", false)).toBe("hook");
    expect(writeEnforcement("dsh", true)).toBe("check");
    expect(writeEnforcement("antigravity", true)).toBe("check");
  });

  it("is described for the ticket's timeline with the allowed folders", () => {
    const roots = ["/p", "/w"];
    expect(boundaryNote("codex", { projectRoot: "/p", writeRoots: roots, enforcement: "sandbox" })).toBe("Write boundary: sandbox; Codex runs in its workspace-write sandbox, writable only in /p, /w");
    expect(boundaryNote("claude", { projectRoot: "/p", writeRoots: roots, enforcement: "hook" })).toContain("Write boundary: hook;");
    expect(boundaryNote("dsh", { projectRoot: "/p", writeRoots: roots, enforcement: "check" })).toBe("Write boundary: check only; dsh has no write restriction the runner can set, so the run check after the hand-back is the only enforcement (allowed: /p, /w)");
  });
});

describe("the cached sandbox probe", () => {
  it("probes once per program version and again after an update", async () => {
    let version = "codex-cli 0.172.0";
    const versions: string[][] = [];
    const run: ProcessRunner = async (command, args) => {
      versions.push([command, ...args]);
      return { code: 0, stdout: `${version}\n`, stderr: "" };
    };
    const probed: string[] = [];
    const probe = cachedSandboxProbe(home, run, async (program, _environment, projectRoot) => {
      probed.push(`${program} ${projectRoot}`);
      return probed.length === 1;
    });
    const project = resolve("/projects/rhino");
    expect(await probe("/bin/codex", {}, project)).toBe(true);
    expect(await probe("/bin/codex", {}, join(project, "..", "other"))).toBe(true);
    expect(probed).toEqual([`/bin/codex ${project}`]);
    expect(versions).toEqual([["/bin/codex", "--version"], ["/bin/codex", "--version"]]);
    expect(JSON.parse(readFileSync(probeCachePath(home), "utf8"))).toEqual({ [`/bin/codex on ${parse(project).root}`]: { version: "codex-cli 0.172.0", sandbox: true } });
    version = "codex-cli 0.173.0";
    expect(await probe("/bin/codex", {}, project)).toBe(false);
    expect(probed).toEqual([`/bin/codex ${project}`, `/bin/codex ${project}`]);
  });

  it.skipIf(process.platform !== "win32")("probes again for a project on another volume", async () => {
    const probed: string[] = [];
    const probe = cachedSandboxProbe(home, async () => ({ code: 0, stdout: "codex-cli 0.172.0", stderr: "" }), async (_program, _environment, projectRoot) => {
      probed.push(projectRoot);
      return !projectRoot.startsWith("\\\\");
    });
    expect(await probe("codex", {}, "C:\\Projects\\rhino")).toBe(true);
    expect(await probe("codex", {}, "\\\\nas\\share\\rhino")).toBe(false);
    expect(await probe("codex", {}, "\\\\nas\\share\\tower")).toBe(false);
    expect(probed).toEqual(["C:\\Projects\\rhino", "\\\\nas\\share\\rhino"]);
  });

  it("counts a program that does not report its version as unsandboxed without probing", async () => {
    const probe = cachedSandboxProbe(home, async () => ({ code: 1, stdout: "", stderr: "not found" }), async () => {
      throw new Error("not probed");
    });
    expect(await probe("/bin/codex", {}, home)).toBe(false);
    expect(existsSync(probeCachePath(home))).toBe(false);
  });
});
