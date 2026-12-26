import { type ChildProcess, spawn } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProgramReport } from "@super-agent2/protocol";
import { createProgramUpdater, systemProgramUpdateSteps } from "./program-update.js";
import { selfUpdateFor } from "./program-update-self.js";
import { type Prober, systemProber } from "./programs.js";

const windows = process.platform === "win32";
const temporary: string[] = [];
const processes: ChildProcess[] = [];

async function stop(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((done) => child.once("close", done));
  child.kill();
  await closed;
}

afterEach(async () => {
  await Promise.all(processes.splice(0).map(stop));
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true, maxRetries: 5 })));
});

async function temp() {
  const path = await mkdtemp(join(tmpdir(), "program-restore-test-"));
  temporary.push(path);
  return path;
}

async function hold(command: string, cwd: string): Promise<ChildProcess> {
  const child = spawn(command, ["-e", "process.stdout.write('ready');setInterval(()=>{},1000)"], { cwd, stdio: ["ignore", "pipe", "ignore"] });
  processes.push(child);
  await new Promise((done, failed) => {
    child.stdout!.once("data", done);
    child.once("error", failed);
    child.once("exit", () => failed(new Error("The lock holder exited before becoming ready")));
  });
  return child;
}

async function installation() {
  const root = await temp();
  const modules = join(root, "node_modules");
  const folder = join(modules, "@openai", "codex");
  await mkdir(join(folder, "bin"), { recursive: true });
  await writeFile(join(folder, "package.json"), JSON.stringify({ version: "1.0.0" }));
  await writeFile(join(folder, "cli.js"), "old");
  const binary = join(root, "codex.cmd");
  const shims = [binary, join(root, "codex"), join(root, "codex.ps1")];
  await Promise.all(shims.map((shim) => writeFile(shim, "old %~dp0\\node_modules\\@openai\\codex\\cli.js")));
  const report: ProgramReport = { id: "codex", installed: true, path: binary, version: "1.0.0", models: [], source: "program", problem: null };
  return { root, modules, folder, binary, shims, report, stash: join(modules, "@openai", ".codex-sa2-previous") };
}

function updating(prober: Prober, home: string, report: ProgramReport) {
  const lines: string[] = [];
  const updater = createProgramUpdater({
    steps: systemProgramUpdateSteps(prober, home),
    busy: () => 0, report: () => [report], changed: () => undefined, lock: () => undefined, log: (line) => lines.push(line), reprobe: async () => undefined,
  });
  const check = async () => {
    updater.check();
    await updater.settled();
    return updater.report().entries[0];
  };
  return { check, lines };
}

async function fakeNpm(root: string, modules: string) {
  const script = join(root, "fake-npm.cjs");
  await writeFile(script, [
    "const [command] = process.argv.slice(2);",
    `if (command === "root") console.log(${JSON.stringify(modules)});`,
    "else if (command === \"view\") console.log(\"2.0.0\");",
    "else {",
    "  console.error(\"npm error code EPERM\");",
    "  console.error(\"npm error syscall unlink\");",
    "  console.error(\"npm error errno -4048\");",
    "  process.exitCode = 1;",
    "}",
  ].join("\n"));
  const npm = join(root, windows ? "npm.cmd" : "npm");
  await writeFile(npm, windows ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  await chmod(npm, 0o755);
  return npm;
}

describe("a failed program update", () => {
  it("leaves a package with a running program intact and logs npm's own error", async () => {
    const { root, modules, folder, shims, report, stash } = await installation();
    const running = join(folder, "bin", windows ? "tool.exe" : "tool");
    await copyFile(process.execPath, running);
    await chmod(running, 0o755);
    if (windows) await hold(running, root);
    const npm = await fakeNpm(root, modules);
    const prober = systemProber({ environment: process.env, cwd: join(root, "probe") });
    const { check, lines } = updating({ ...prober, find: () => npm }, root, report);
    const entry = await check();
    expect(entry).toMatchObject({ state: "failed", version: "1.0.0", reason: expect.stringMatching(/^npm failed with EPERM: .*; the previous version was kept$/) });
    expect(lines.join("\n")).toContain("npm error syscall unlink");
    expect(await readFile(join(folder, "cli.js"), "utf8")).toBe("old");
    expect(await readdir(join(folder, "bin"))).toHaveLength(1);
    expect(await Promise.all(shims.map((shim) => readFile(shim, "utf8")))).toEqual(shims.map(() => expect.stringContaining("old")));
    await expect(readdir(stash)).rejects.toThrow("ENOENT");
  });

  it.runIf(windows)("keeps the copy and says so when it cannot be restored, then repairs on the next pass", async () => {
    const { root, modules, folder, report, stash } = await installation();
    let holder: ChildProcess | undefined;
    let fails = true;
    const prober: Prober = { find: () => "npm", capture: async (_path, args) => {
      if (args[0] === "root") return modules;
      if (args[0] === "view") return fails ? "2.0.0" : "1.0.0";
      if (args[0] !== "install") return "codex-cli 1.0.0";
      await mkdir(folder, { recursive: true });
      holder = await hold(process.execPath, folder);
      throw new Error("npm error code EPERM");
    } };
    const { check, lines } = updating(prober, root, report);
    expect(await check()).toMatchObject({ state: "failed", reason: `npm error code EPERM; the previous version could not be restored and is kept at ${stash}` });
    expect(await readFile(join(stash, "package", "cli.js"), "utf8")).toBe("old");
    expect(lines.join("\n")).toMatch(/npm error code EPERM; restoring the previous version failed/);
    expect(await check()).toMatchObject({ state: "failed", reason: expect.stringContaining(`could not be restored and is kept at ${stash}`) });
    expect(await readFile(join(stash, "package", "cli.js"), "utf8")).toBe("old");
    await stop(holder!);
    fails = false;
    expect(await check()).toMatchObject({ state: "current" });
    expect(lines).toContain("Restored the previous version of @openai/codex after an update that did not finish");
    expect(await readFile(join(folder, "cli.js"), "utf8")).toBe("old");
    await expect(readdir(stash)).rejects.toThrow("ENOENT");
  });

  it("restores a package and its shims left aside by an interrupted update, and removes npm's leftovers", async () => {
    const { root, modules, folder, binary, shims, report, stash } = await installation();
    await mkdir(stash, { recursive: true });
    await writeFile(join(stash, "executable-0"), "old %~dp0\\node_modules\\@openai\\codex\\cli.js");
    await writeFile(join(stash, "manifest.json"), JSON.stringify({ shims: [{ path: binary, present: true }], done: false }));
    await rename(folder, join(stash, "package"));
    await rm(shims[0]!);
    const leftover = join(modules, "@openai", ".codex-iJksdDYu");
    await mkdir(join(leftover, "node_modules"), { recursive: true });
    const steps = systemProgramUpdateSteps({ find: () => "npm", capture: async (_path, args) => args[0] === "root" ? modules : "codex-cli 1.0.0" }, root);
    const first = await steps.repair!([report]);
    expect(first.changed).toBe(true);
    expect(await readFile(join(folder, "cli.js"), "utf8")).toBe("old");
    expect(await readFile(binary, "utf8")).toContain("old");
    expect((await steps.repair!([report])).changed).toBe(false);
    expect(await readdir(join(modules, "@openai"))).toEqual(["codex"]);
  });

  it("repairs an interrupted update whose launcher is not spelled as npm spells its prefix", async () => {
    const { root, modules, folder, report, stash } = await installation();
    const launcher = join(root, "linked-bin", windows ? "Codex.CMD" : "codex");
    await mkdir(join(root, "linked-bin"));
    await mkdir(stash, { recursive: true });
    await writeFile(join(stash, "executable-0"), "old launcher");
    await writeFile(join(stash, "manifest.json"), JSON.stringify({ shims: [{ path: launcher, present: true }], done: false }));
    await rename(folder, join(stash, "package"));
    const steps = systemProgramUpdateSteps({ find: () => "npm", capture: async (_path, args) => args[0] === "root" ? modules : "codex-cli 1.0.0" }, root);
    expect((await steps.repair!([report])).changed).toBe(true);
    expect(await readFile(join(folder, "cli.js"), "utf8")).toBe("old");
    expect(await readFile(launcher, "utf8")).toBe("old launcher");
  });

  it.runIf(windows)("removes a backup that is still in use later, without losing track of it", async () => {
    const { modules, folder, binary, report, stash, root } = await installation();
    const kept = join(stash, "package");
    await mkdir(join(kept, "bin"), { recursive: true });
    await writeFile(join(kept, "package.json"), JSON.stringify({ version: "0.9.0" }));
    await writeFile(join(stash, "executable-0"), "older launcher");
    await writeFile(join(stash, "manifest.json"), JSON.stringify({ shims: [{ path: binary, present: true }], done: false }));
    const holder = await hold(process.execPath, join(kept, "bin"));
    const steps = systemProgramUpdateSteps({ find: () => "npm", capture: async (_path, args) => args[0] === "root" ? modules : "codex-cli 1.0.0" }, root);
    expect(await steps.repair!([report])).toEqual({ lines: [], changed: false });
    expect(await readdir(stash)).toContain("manifest.json");
    await stop(holder);
    expect(await steps.repair!([report])).toEqual({ lines: [], changed: false });
    expect(await readFile(join(folder, "cli.js"), "utf8")).toBe("old");
    await expect(readdir(stash)).rejects.toThrow("ENOENT");
  });

  it.each(["Missing optional dependency", "The updated program did not report a version"])("restores the old package on verification failure: %s", async (reason) => {
    const { root, modules, folder, report } = await installation();
    const prober: Prober = { find: () => "npm", capture: async (_path, args) => {
      if (args[0] === "root") return modules;
      if (args[0] === "view") return "2.0.0";
      if (args[0] === "--version" && reason === "Missing optional dependency") throw new Error(reason);
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "cli.js"), "broken");
      return "";
    } };
    expect(await updating(prober, root, report).check()).toMatchObject({ state: "failed", reason: reason + "; the previous version was kept" });
    expect(await readFile(join(folder, "cli.js"), "utf8")).toBe("old");
  });

  it("leaves the installation alone when a probe has not exited", async () => {
    const { root, modules, report, folder } = await installation();
    const prober: Prober = {
      find: () => "npm",
      settled: async () => { throw new Error("Probe still running"); },
      capture: async (_path, args) => args[0] === "root" ? modules : "2.0.0",
    };
    expect(await updating(prober, root, report).check()).toMatchObject({ state: "failed", reason: "Probe still running; the previous version was kept" });
    expect(await readFile(join(folder, "cli.js"), "utf8")).toBe("old");
  });

  it("waits for the program's own processes before it moves the package", async () => {
    const { root, modules, binary, report } = await installation();
    const events: string[] = [];
    let exit!: () => void;
    const exited = new Promise<void>((done) => { exit = done; });
    const prober: Prober = {
      find: () => "npm",
      settled: async (path) => {
        if (path !== binary) return;
        events.push("waiting");
        await exited;
      },
      capture: async (_path, args) => {
        if (args[0] === "root") return modules;
        if (args[0] === "view") return "2.0.0";
        events.push(args[0]!);
        return args[0] === "--version" ? "codex-cli 2.0.0" : "";
      },
    };
    const update = await systemProgramUpdateSteps(prober, root).check(report);
    const installing = update!.install();
    expect(events).toEqual(["waiting"]);
    exit();
    await installing;
    expect(events).toEqual(["waiting", "install", "--version"]);
  });

  it.runIf(windows)("restores a vendor launcher that is still running", async () => {
    const home = await temp();
    const bin = join(home, "AppData", "Local", "agy", "bin");
    await mkdir(bin, { recursive: true });
    const executable = join(bin, "agy.exe");
    await writeFile(executable, "old");
    const prober: Prober = { find: () => undefined, capture: async () => {
      await rm(executable);
      await copyFile(process.execPath, executable);
      await hold(executable, home);
      throw new Error("update failed");
    } };
    const update = await selfUpdateFor({ id: "antigravity", installed: true, path: executable, version: "1.0.0", models: [], source: "program", problem: null }, prober, home);
    await expect(update?.install()).rejects.toThrow("update failed");
    expect(await readFile(executable, "utf8")).toBe("old");
  });
});
