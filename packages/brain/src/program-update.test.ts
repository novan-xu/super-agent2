import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrain } from "./brain.js";
import { FakeProgram } from "./testing/fake.js";
import { prepareProgramDirectory, startProgramUpdates, systemProgramUpdateSteps, updatePrograms, type ProgramUpdateSteps } from "./program-update.js";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function gate<T>() {
  let open: (value: T) => void = () => undefined;
  const passed = new Promise<T>((resolve) => { open = resolve; });
  return { passed, open };
}

function runningBrain() {
  const program = new FakeProgram("gpt");
  const brain = createBrain({
    adapters: new Map([["gpt", program]]), order: ["gpt"],
    transport: { send: () => undefined, prepare: async () => ({ type: "prepared", request: "r", session: null, history: [], memory: null }) },
    clock: { now: () => 0 }, tools: { url: "http://localhost", token: "t" }, workspace: ".",
  });
  cleanups.push(() => brain.close());
  const say = (conversation: string) => brain.receive({ type: "input", conversation, input: { id: conversation, source: "owner", text: conversation, attachments: [] } });
  return { brain, program, say };
}

describe("brain program updates", () => {
  it("installs only newer latest versions and keeps going after a failure", async () => {
    const report = vi.fn();
    const install = vi.fn(async (name: string) => { if (name === "codex") throw new Error("offline"); });
    await updatePrograms({
      current: async (name) => name === "dsh" ? "0.2.1-rc.2" : "1.0.0",
      latest: async (name) => name.includes("dsh") ? "0.2.0" : "1.1.0",
      install,
    }, report);
    expect(install.mock.calls.map((call) => call[0])).toEqual(["codex", "claude"]);
    expect(report.mock.calls.flat().join(" ")).toContain("offline");
    expect(report.mock.calls.flat().join(" ")).toContain("latest is older");
  });

  it("starts turns while a version check and a download are in progress", async () => {
    const { program, say } = runningBrain();
    say("a");
    const first = await program.next();
    const check = gate<string>();
    const download = gate<void>();
    const install = vi.fn(() => download.passed);
    const refresh = vi.fn();
    cleanups.push(startProgramUpdates({
      current: async () => "1.0.0",
      latest: (name) => name === "@openai/codex" ? check.passed : Promise.resolve("1.0.0"),
      install,
    }, () => undefined, refresh));
    say("b");
    await program.next();
    check.open("1.1.0");
    await vi.waitFor(() => expect(install).toHaveBeenCalledOnce());
    say("c");
    await program.next();
    expect(refresh).not.toHaveBeenCalled();
    expect(first.handle).toMatchObject({ running: true, closed: false });
    download.open();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(first.handle).toMatchObject({ running: true, closed: false });
  });

  it("does not pause or close a program when there is no new version", async () => {
    const { program, say } = runningBrain();
    say("a");
    const first = await program.next();
    first.handle.finish();
    const steps: ProgramUpdateSteps = { current: async () => "1.0.0", latest: async () => "1.0.0", install: vi.fn(async () => undefined) };
    const refresh = vi.fn();
    cleanups.push(startProgramUpdates(steps, () => undefined, refresh));
    say("b");
    await program.next();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(steps.install).not.toHaveBeenCalled();
    expect(first.handle.closed).toBe(false);
  });
});

async function installation() {
  const home = await mkdtemp(join(tmpdir(), "brain-programs-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const root = join(home, "programs");
  const image = join(home, "image");
  const imageAt = async (version: string) => {
    for (const name of ["@openai/codex", "@anthropic-ai/claude-code", "@deepseek-ai/dsh"]) {
      await mkdir(join(image, name), { recursive: true });
      await writeFile(join(image, name, "package.json"), JSON.stringify({ version }));
    }
  };
  await imageAt("1.0.0");
  const npm = join(home, "npm");
  await writeFile(npm, `#!${process.execPath}
const { mkdirSync, symlinkSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const stage = process.argv[4];
const wanted = process.argv.at(-1);
const version = wanted.slice(wanted.lastIndexOf("@") + 1);
const folder = join(stage, "node_modules", "@openai", "codex");
mkdirSync(folder, { recursive: true });
mkdirSync(join(stage, "node_modules", ".bin"));
writeFileSync(join(folder, "package.json"), JSON.stringify({ version }));
writeFileSync(join(folder, "version.js"), "module.exports = " + JSON.stringify(version));
writeFileSync(join(folder, "cli.js"), ${JSON.stringify(`#!${process.execPath}\nconsole.log("ready");\nprocess.stdin.on("data", () => console.log(require("./version.js")));\n`)}, { mode: 0o755 });
symlinkSync("../@openai/codex/cli.js", join(stage, "node_modules", ".bin", "codex"));
`);
  await chmod(npm, 0o755);
  const steps = systemProgramUpdateSteps(root, { image, npm });
  const start = async () => {
    const child = spawn(join(root, "bin", "codex"), { stdio: ["pipe", "pipe", "inherit"] });
    cleanups.push(() => child.kill());
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    expect((await lines.next()).value).toBe("ready");
    return async () => {
      child.stdin.write("version\n");
      return (await lines.next()).value as string;
    };
  };
  const installs = async () => (await readdir(root)).filter((entry) => entry !== "bin").sort();
  return { root, image, imageAt, steps, start, installs };
}

describe.skipIf(process.platform === "win32")("installed brain programs", () => {
  it("keeps a program started before the switch working", async () => {
    const { steps, start, installs } = await installation();
    await steps.install("codex", "@openai/codex", "1.1.0");
    const before = await start();
    await steps.install("codex", "@openai/codex", "1.2.0");
    const after = await start();
    expect(await before()).toBe("1.1.0");
    expect(await after()).toBe("1.2.0");
    expect(await installs()).toHaveLength(2);
  });

  it("removes the installs no link uses when the brain starts", async () => {
    const { root, image, steps, installs } = await installation();
    const report = vi.fn();
    await prepareProgramDirectory(root, report, image);
    await steps.install("codex", "@openai/codex", "1.1.0");
    await steps.install("codex", "@openai/codex", "1.2.0");
    await mkdir(join(root, "claude-2.0.0-1"));
    await mkdir(join(root, "notes"));
    await prepareProgramDirectory(root, report, image);
    expect(await installs()).toEqual([expect.stringMatching(/^codex-1\.2\.0-/), "notes"]);
    expect(await steps.current("codex", "@openai/codex")).toBe("1.2.0");
    expect(report).not.toHaveBeenCalled();
  });

  it("returns to a newer image version before any program starts", async () => {
    const { root, image, imageAt, steps, installs } = await installation();
    await steps.install("codex", "@openai/codex", "1.1.0");
    await imageAt("1.3.0");
    const prepared = prepareProgramDirectory(root, () => undefined, image);
    expect(await readdir(join(root, "bin"))).toEqual([]);
    await prepared;
    expect(await installs()).toEqual([]);
  });
});
