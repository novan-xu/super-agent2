import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultProgramAutoUpdate, machineChoices, type MachineStatus, type ProgramAutoUpdate, type ProgramReport } from "@super-agent2/protocol";
import { createProgramUpdater, newer, newerVersion, npmPackageFor, systemProgramUpdateSteps } from "./program-update.js";
import { AppReopened, type DesktopApp, type DesktopApps, unnamedRelease } from "./desktop-apps.js";
import type { Attendance } from "./attendance.js";
import { type ProgramHistory, programHistoryFile } from "./program-history.js";
import type { Prober } from "./programs.js";
import { explain } from "./update-reason.js";

const report: ProgramReport = { id: "codex", installed: true, path: "/bin/codex", version: "1.0.0", models: [], source: "program", problem: null };
const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });
async function temp() { const path = await mkdtemp(join(tmpdir(), "program-update-test-")); temporary.push(path); return path; }
const layouts = process.platform === "win32" ? ["windows"] as const : ["windows", "unix"] as const;

async function installation(root: string, layout: "windows" | "unix") {
  const modules = join(root, "node_modules");
  const folder = join(modules, "@openai", "codex");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "cli.js"), "old");
  const binary = join(root, layout === "windows" ? "codex.cmd" : "codex");
  const shims = layout === "windows" ? [binary, join(root, "codex"), join(root, "codex.ps1")] : [binary];
  if (layout === "windows") {
    await Promise.all(shims.map((shim, index) => writeFile(shim, `shim ${index} %~dp0\\node_modules\\@openai\\codex\\cli.js`)));
  } else {
    await symlink(join(folder, "cli.js"), binary);
  }
  return { modules, folder, binary, shims };
}

describe("program updates", () => {
  it("compares full semver ordering, including release candidates, without downgrading", () => {
    expect(newer("1.9.0", "1.10.0")).toBe(true);
    expect(newer("2.0.0", "1.10.0")).toBe(false);
    expect(newer("1.0.0-rc.1", "1.0.0")).toBe(true);
    expect(newer("1.0.0", "2.0.0-beta.1")).toBe(true);
    expect(newer("0.2.1-rc.2", "0.3.0-rc.4")).toBe(true);
    expect(newer("0.3.0-rc.1", "0.3.0-rc.4")).toBe(true);
    expect(newer("0.3.0-rc.4", "0.3.0-rc.1")).toBe(false);
    expect(newer("0.3.0", "0.3.0-rc.4")).toBe(false);
    expect(newer("1.0.0", "1.0.0")).toBe(false);
    expect(newer("unknown", "2.0.0")).toBe(false);
  });

  it("installs the version npm's latest tag points to, even a release candidate, and never another tag", async () => {
    const root = await temp();
    const { modules, binary } = await installation(root, process.platform === "win32" ? "windows" : "unix");
    const calls: string[][] = [];
    const prober: Prober = { find: () => "npm", capture: async (_path, args) => {
      calls.push([...args]);
      if (args[0] === "root") return modules;
      if (args[0] === "view") return args[1]?.endsWith("@latest") ? "0.3.0-rc.4\n" : "0.3.0-alpha.1";
      return "";
    } };
    const update = await systemProgramUpdateSteps(prober).check({ ...report, path: binary, version: "0.2.1-rc.2" });
    expect(update?.latest).toBe("0.3.0-rc.4");
    expect(calls.filter((args) => args[0] === "view")).toEqual([["view", "@openai/codex@latest", "version"]]);
  });

  it.each(layouts)("recognises only the npm package behind the %s executable", async (layout) => {
    const root = await temp();
    const { modules, folder, binary } = await installation(root, layout);
    expect(await npmPackageFor(binary, modules, "@openai/codex")).toBe(folder);
    expect(await npmPackageFor(binary, modules, "@anthropic-ai/claude-code")).toBeUndefined();
  });

  it.each(layouts)("restores the package and all %s shims if npm fails after removing them", async (layout) => {
    const root = await temp();
    const { modules, folder, binary, shims } = await installation(root, layout);
    const contents = await Promise.all(shims.map((shim) => readFile(shim, "utf8")));
    const prober: Prober = { find: () => "npm", capture: async (_path, args) => {
      if (args[0] === "root") return modules;
      if (args[0] === "view") return "2.0.0";
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "cli.js"), "partial");
      await Promise.all(shims.map((shim) => rm(shim)));
      throw new Error("install failed");
    } };
    const update = await systemProgramUpdateSteps(prober).check({ ...report, path: binary });
    await expect(update?.install()).rejects.toThrow("install failed");
    expect(await readFile(join(folder, "cli.js"), "utf8")).toBe("old");
    expect(await Promise.all(shims.map((shim) => readFile(shim, "utf8")))).toEqual(contents);
  });

  it("reports an unrecognised channel as not updatable and keeps its models available", async () => {
    let reports: ProgramReport[] = [{ ...report, id: "dsh", models: [{ id: "deepseek-flash", efforts: ["high"] }] }];
    let recognised = false;
    const updater = createProgramUpdater({
      busy: () => 0, report: () => reports, changed: () => undefined,
      lock: () => undefined, log: () => undefined, reprobe: async () => undefined,
      steps: { check: async () => recognised ? { latest: "1.0.0", install: async () => undefined } : undefined },
    });
    updater.check();
    await updater.settled();
    expect(updater.report().entries[0]).toMatchObject({ kind: "cli", program: "dsh", state: "unsupported", reason: expect.stringContaining("Unrecognised") });
    const status: MachineStatus = { name: "mini", online: true, createdAt: 1, lastSeenAt: 1, report: {
      hostname: "mini", platform: "darwin", release: "1", arch: "arm64", user: "owner", slots: { total: 1, free: 1 }, programs: reports, allowances: [],
    } };
    expect(machineChoices([status])[0]?.engines[0]?.models).toEqual(reports[0]?.models);
    recognised = true;
    updater.check();
    await updater.settled();
    expect(updater.report().entries[0]).toMatchObject({ state: "current", route: "npm", available: "1.0.0", reason: null });
    reports = [];
    expect(updater.report().entries).toEqual([]);
  });

  it("updates a signed-out installation and skips one that is not installed", async () => {
    let reports: ProgramReport[] = [
      { ...report, id: "claude", signedIn: false, version: "1.0.0" },
      { ...report, id: "dsh", installed: false, path: null, version: null },
    ];
    const checked: string[] = [];
    const updater = createProgramUpdater({
      busy: () => 0, report: () => reports, changed: () => undefined,
      lock: () => undefined, log: () => undefined,
      reprobe: async () => { reports = reports.map((entry) => entry.id === "claude" ? { ...entry, version: "2.0.0" } : entry); },
      steps: { check: async (program) => { checked.push(program.id); return { latest: "2.0.0", install: async () => undefined }; } },
    });
    updater.check();
    await updater.settled();
    expect(checked).toEqual(["claude"]);
    expect(reports[0]).toMatchObject({ version: "2.0.0", signedIn: false });
    expect(updater.report().entries).toMatchObject([{ program: "claude", state: "updated", version: "2.0.0", route: "npm" }]);
  });

  it("does not install when the vendor's latest is not newer than the installed version", async () => {
    const installs: string[] = [];
    const updater = createProgramUpdater({
      busy: () => 0, report: () => [{ ...report, version: "0.3.0" }], changed: () => undefined,
      lock: () => undefined, log: () => undefined, reprobe: async () => undefined,
      steps: { check: async () => ({ latest: "0.3.0-rc.4", install: async () => { installs.push("x"); } }) },
    });
    updater.check();
    await updater.settled();
    expect(installs).toEqual([]);
    expect(updater.report().entries).toMatchObject([{ state: "current", available: "0.3.0-rc.4" }]);
  });

  it("queues a request while busy, locks out new work, and publishes a fresh probe after installation", async () => {
    let busy = 1;
    let reports = [report];
    const events: string[] = [];
    const updater = createProgramUpdater({
      busy: () => busy, report: () => reports, changed: () => undefined,
      lock: (active) => events.push(`lock ${active}`), log: () => undefined,
      reprobe: async () => { reports = [{ ...report, version: "2.0.0", models: [{ id: "new", efforts: [] }] }]; events.push("probe"); },
      steps: { check: async () => ({ latest: "2.0.0", install: async () => { events.push("install"); } }) },
    });
    const id = "00000000-0000-4000-8000-000000000001";
    updater.request(id);
    expect(events).toEqual([]);
    expect(updater.report()).toMatchObject({ state: "queued", requested: id, finished: null, entries: [{ program: "codex", state: "queued" }] });
    busy = 0;
    updater.changed();
    await updater.settled();
    expect(events).toEqual(["lock true", "install", "probe", "lock false"]);
    expect(reports[0]?.models[0]?.id).toBe("new");
    expect(updater.report()).toMatchObject({ state: "idle", finished: id, entries: [{ state: "updated", version: "2.0.0", available: "2.0.0" }] });
  });

  it("lets one program's failure leave the others updated", async () => {
    let reports: ProgramReport[] = [report, { ...report, id: "claude", path: "/bin/claude", signedIn: false }];
    const installed: string[] = [];
    const updater = createProgramUpdater({
      busy: () => 0, report: () => reports, changed: () => undefined, lock: () => undefined, log: () => undefined,
      reprobe: async () => { reports = reports.map((entry) => installed.includes(entry.id) ? { ...entry, version: "2.0.0" } : entry); },
      steps: { check: async (program) => ({ latest: "2.0.0", install: async () => {
        if (program.id === "codex") throw new Error("npm ERR! network\nmore detail");
        installed.push(program.id);
      } }) },
    });
    updater.request("00000000-0000-4000-8000-000000000002");
    await updater.settled();
    expect(installed).toEqual(["claude"]);
    expect(updater.report().entries).toMatchObject([
      { program: "codex", state: "failed", version: "1.0.0", reason: "npm ERR! network; the previous version was kept", reasonParts: [{ code: "previousKept" }, { raw: "npm ERR! network" }] },
      { program: "claude", state: "updated", version: "2.0.0" },
    ]);
  });

  it("updates closed apps, waits for open ones and quits an open app only when asked", async () => {
    const app = (program: DesktopApp["program"], open: boolean, extra: Partial<DesktopApp> = {}): DesktopApp => ({
      program, name: program, version: "1.0", open, route: "fixture", location: `/apps/${program}`, executable: `/apps/${program}`, identity: program, source: { kind: "feed", url: "x" }, ...extra,
    });
    let apps = [app("antigravity", false), app("claude", true), app("dsh", true), app("codex", false, { unsupported: explain("storeUnconfirmed") })];
    const events: string[] = [];
    let refuses = true;
    const desktop: DesktopApps = {
      detect: async () => apps,
      route: (target) => ({ latest: async () => "1.1", install: async () => {
        events.push(`install ${target.program}`);
        apps = apps.map((entry) => entry.program === target.program ? { ...entry, version: "1.1" } : entry);
      } }),
      quit: async (target) => {
        events.push(`quit ${target.program}`);
        if (refuses && target.program === "dsh") return false;
        apps = apps.map((entry) => entry.program === target.program ? { ...entry, open: false } : entry);
        return true;
      },
      start: async (target) => { events.push(`start ${target.program}`); },
    };
    let probes = 0;
    const updater = createProgramUpdater({
      busy: () => 0, report: () => [], changed: () => undefined, lock: () => undefined, log: () => undefined,
      reprobe: async () => { probes += 1; }, apps: desktop, steps: { check: async () => undefined }, waitingMilliseconds: 60_000,
      settings: { ...defaultProgramAutoUpdate, apps: false },
    });
    updater.check();
    await updater.settled();
    expect(events).toEqual([]);
    updater.request("00000000-0000-4000-8000-000000000003");
    await updater.settled();
    expect(events).toEqual(["install antigravity"]);
    expect(probes).toBe(1);
    const state = () => Object.fromEntries(updater.report().entries.map((entry) => [entry.program, [entry.state, entry.version, entry.reason]]));
    expect(state()).toEqual({
      antigravity: ["updated", "1.1", null], claude: ["waiting", "1.0", null], dsh: ["waiting", "1.0", null], codex: ["unsupported", "1.0", expect.stringContaining("No confirmed Microsoft Store product")],
    });
    updater.request("00000000-0000-4000-8000-000000000004", ["claude", "dsh"]);
    await updater.settled();
    expect(events.slice(1)).toEqual(["quit claude", "install claude", "start claude", "quit dsh"]);
    expect(state()["claude"]).toEqual(["updated", "1.1", null]);
    expect(state()["dsh"]).toEqual(["waiting", "1.0", "dsh did not quit and was left running"]);
    refuses = false;
    apps = apps.map((entry) => entry.program === "dsh" ? { ...entry, open: false } : entry);
    await updater.detect();
    await updater.settled();
    expect(events.at(-1)).toBe("install dsh");
    expect(state()["dsh"]).toEqual(["updated", "1.1", null]);
    await updater.close();
  });

  it.each([true, false])("tracks bundled dsh and reprobes it after desktop updates (automatic %s)", async (automatic) => {
    const home = await temp();
    const location = join(home, "DeepSeek Harness.app");
    const bin = join(location, "Contents", "Resources", "runtime", "cli", "bin");
    await mkdir(bin, { recursive: true });
    const target = join(bin, "dsh");
    await writeFile(target, "old");
    const path = process.platform === "win32" ? target : join(home, "dsh");
    if (path !== target) await symlink(target, path);
    let program: ProgramReport = { ...report, id: "dsh", path, version: "0.3.0-rc.1", signedIn: false };
    let app: DesktopApp = {
      program: "dsh", name: "DeepSeek Harness", version: program.version, open: true, route: "DeepSeek stable",
      location, executable: location, identity: "com.deepseek.dsh", source: { kind: "mac" },
    };
    const events: string[] = [];
    const updater = createProgramUpdater({
      busy: () => 0, report: () => [program], changed: () => undefined, lock: () => undefined, log: () => undefined,
      steps: { check: async () => { events.push("cli"); return undefined; } },
      apps: {
        detect: async () => [app], quit: async () => false, start: async () => undefined,
        route: () => ({ latest: async () => "0.3.0-rc.4", install: async () => {
          events.push("install");
          app = { ...app, version: "0.3.0-rc.4" };
        } }),
      },
      reprobe: async () => { events.push("probe"); program = { ...program, version: app.version }; },
    });
    if (automatic) updater.check();
    else updater.request("00000000-0000-4000-8000-000000000006");
    await updater.settled();
    expect(events).toEqual([]);
    const cli = () => updater.report().entries.find((entry) => entry.kind === "cli");
    expect(cli()).toMatchObject({ state: "waiting", route: "DeepSeek Harness Desktop", available: "0.3.0-rc.4" });
    app = { ...app, open: false };
    await updater.detect();
    await updater.settled();
    expect(events).toEqual(["install", "probe"]);
    expect(cli()).toMatchObject({ state: "updated", version: "0.3.0-rc.4", reason: null });
    expect(updater.report().entries.find((entry) => entry.kind === "app")?.updated).toMatchObject({ automatic });
    program = { ...program, path: join(home, "standalone") };
    await updater.detect();
    expect(cli()).toMatchObject({ state: "unchecked", route: null });
    await updater.close();
  });

  it("waits for and installs an update whose version the source does not name", async () => {
    let app: DesktopApp = {
      program: "codex", name: "ChatGPT", version: "26.1", open: true, route: "Microsoft Store", location: "/apps/chatgpt", executable: "/apps/chatgpt", identity: "chatgpt", source: { kind: "store", productId: "x" },
    };
    const updater = createProgramUpdater({
      busy: () => 0, report: () => [], changed: () => undefined, lock: () => undefined, log: () => undefined,
      reprobe: async () => undefined, steps: { check: async () => undefined }, waitingMilliseconds: 60_000,
      apps: {
        detect: async () => [app],
        route: () => ({ latest: async () => unnamedRelease, install: async () => { app = { ...app, version: "26.2" }; } }),
        quit: async () => true,
        start: async () => undefined,
      },
    });
    updater.request("00000000-0000-4000-8000-000000000005");
    await updater.settled();
    expect(updater.report().entries[0]).toMatchObject({ state: "waiting", version: "26.1", available: null });
    app = { ...app, open: false };
    await updater.detect();
    await updater.settled();
    expect(updater.report().entries[0]).toMatchObject({ state: "updated", version: "26.2", available: "26.2", reason: null });
    await updater.close();
  });

  describe("automatic desktop app updates", () => {
    const minute = 60_000;
    function machine(options: { open: boolean; attendance?: Partial<Attendance>; settings?: ProgramAutoUpdate | null; automatic?: boolean; history?: ProgramHistory }) {
      const state = {
        clock: 1_000_000, busy: 0, refuses: false, reopened: false, latest: "1.1", history: options.history,
        attendance: { idleMilliseconds: 0, battery: false, ...options.attendance } as Attendance,
        app: { program: "claude", name: "Claude", version: "1.0", open: options.open, route: "fixture", location: "/apps/claude", executable: "/apps/claude", identity: "claude", source: { kind: "feed", url: "x" } } as DesktopApp,
      };
      const events: string[] = [];
      const updater = createProgramUpdater({
        busy: () => state.busy, report: () => [report], changed: () => undefined, lock: () => undefined, log: () => undefined, reprobe: async () => undefined,
        steps: { check: async () => { events.push("check codex"); return { latest: "1.0.0", install: async () => undefined }; } },
        attendance: async () => state.attendance, now: () => state.clock, waitingMilliseconds: 2 ** 31 - 1,
        history: { read: () => state.history, write: (history) => { state.history = history; } },
        ...(options.settings === undefined ? {} : { settings: options.settings }),
        ...(options.automatic === undefined ? {} : { automatic: options.automatic }),
        apps: {
          detect: async () => [state.app],
          route: () => ({ latest: async () => state.latest, install: async () => {
            if (state.reopened) throw new AppReopened("Claude was opened again before the update started");
            events.push("install");
            state.app = { ...state.app, version: state.latest };
          } }),
          quit: async () => {
            events.push("quit");
            if (!state.refuses) state.app = { ...state.app, open: false };
            return !state.refuses;
          },
          start: async () => { events.push("start"); state.app = { ...state.app, open: true }; },
        },
      });
      const app = () => updater.report().entries.find((entry) => entry.kind === "app");
      const check = async () => { updater.check(); await updater.settled(); };
      const recheck = async () => { await updater.detect(); await updater.settled(); };
      const desktop = () => events.filter((event) => event !== "check codex");
      return { state, events, updater, app, check, recheck, desktop };
    }

    it("updates a closed app without a request and records that it was automatic", async () => {
      const { state, updater, app, check, desktop } = machine({ open: false });
      await check();
      expect(desktop()).toEqual(["install"]);
      expect(app()).toMatchObject({ state: "updated", version: "1.1", updated: { from: "1.0", to: "1.1", at: 1_000_000, automatic: true } });
      expect(updater.report()).toMatchObject({ finished: null, at: null, automatic: { disabled: false, battery: false, at: 1_000_000, changes: [{ kind: "app", program: "claude", name: "Claude", from: "1.0", to: "1.1" }] } });
      state.clock += 1;
      await check();
      expect(app()).toMatchObject({ state: "current", updated: { automatic: true, at: 1_000_000 } });
      expect(updater.report().automatic).toMatchObject({ at: 1_000_001, changes: [] });
      const restarted = machine({ open: false, history: state.history! });
      await restarted.recheck();
      expect(restarted.app()).toMatchObject({ updated: { from: "1.0", to: "1.1", automatic: true } });
      expect(restarted.updater.report().automatic?.at).toBe(1_000_001);
      await updater.close();
    });

    it("marks an update the owner asked for as requested", async () => {
      const { app, updater } = machine({ open: false });
      updater.request("00000000-0000-4000-8000-000000000006");
      await updater.settled();
      expect(app()?.updated).toMatchObject({ automatic: false });
      expect(updater.report().automatic).toMatchObject({ at: null, changes: [] });
    });

    it("quits, updates and reopens an open app only when nobody uses the machine and no worker runs", async () => {
      const { state, app, check, recheck, desktop, updater } = machine({ open: true, attendance: { idleMilliseconds: 30 * minute - 1 } });
      await check();
      expect(desktop()).toEqual([]);
      expect(app()).toMatchObject({ state: "waiting", available: "1.1", open: true });
      state.attendance = { idleMilliseconds: null, battery: false };
      await recheck();
      state.attendance = { idleMilliseconds: 30 * minute, battery: false };
      state.busy = 1;
      await recheck();
      expect(desktop()).toEqual([]);
      state.busy = 0;
      await recheck();
      expect(desktop()).toEqual(["quit", "install", "start"]);
      expect(app()).toMatchObject({ state: "updated", version: "1.1", updated: { automatic: true } });
      await updater.close();
    });

    it("leaves an app that refuses to quit running and does not ask again for six hours", async () => {
      const { state, app, check, recheck, desktop, updater } = machine({ open: true, attendance: { idleMilliseconds: 60 * minute } });
      state.refuses = true;
      await check();
      await recheck();
      await check();
      expect(desktop()).toEqual(["quit"]);
      expect(app()).toMatchObject({ state: "waiting", reason: "Claude did not quit and was left running" });
      state.clock += 6 * 60 * minute;
      state.refuses = false;
      await recheck();
      expect(desktop()).toEqual(["quit", "quit", "install", "start"]);
      await updater.close();
    });

    it("waits for the app to close when the owner chose that, and updates it afterwards", async () => {
      const { state, app, check, recheck, desktop, updater } = machine({ open: true, attendance: { idleMilliseconds: 600 * minute }, settings: { ...defaultProgramAutoUpdate, openApps: "wait" } });
      await check();
      await recheck();
      expect(desktop()).toEqual([]);
      state.app = { ...state.app, open: false };
      await recheck();
      expect(desktop()).toEqual(["install"]);
      expect(app()).toMatchObject({ state: "updated", updated: { automatic: true } });
      await updater.close();
    });

    it("keeps waiting when the app is opened again just before its update", async () => {
      const { state, app, check, updater } = machine({ open: false });
      state.reopened = true;
      await check();
      expect(app()).toMatchObject({ state: "waiting", reason: null });
      await updater.close();
    });

    it("holds automatic updates on battery but serves a request", async () => {
      const { state, events, updater, check, recheck } = machine({ open: false, attendance: { battery: true } });
      await check();
      expect(events).toEqual([]);
      expect(updater.report().automatic).toMatchObject({ battery: true, at: null });
      updater.request("00000000-0000-4000-8000-000000000007");
      await updater.settled();
      expect(events).toEqual(["check codex", "install"]);
      state.attendance = { ...state.attendance, battery: false };
      await recheck();
      expect(events).toEqual(["check codex", "install", "check codex"]);
      expect(updater.report().automatic).toMatchObject({ battery: false, at: 1_000_000 });
      await updater.close();
    });

    it("waits for the hub's settings, follows each switch and still serves requests", async () => {
      const { state, events, updater, app, check, recheck, desktop } = machine({ open: true, settings: null });
      await check();
      expect(events).toEqual([]);
      updater.configure({ ...defaultProgramAutoUpdate, apps: false });
      await updater.settled();
      expect(events).toEqual(["check codex"]);
      updater.configure({ ...defaultProgramAutoUpdate, cli: false });
      await updater.settled();
      expect(events).toEqual(["check codex"]);
      expect(app()).toMatchObject({ state: "waiting" });
      updater.configure({ ...defaultProgramAutoUpdate, cli: false, apps: false });
      expect(app()).toMatchObject({ state: "unchecked", available: "1.1" });
      state.app = { ...state.app, open: false };
      await recheck();
      await check();
      expect(desktop()).toEqual([]);
      state.app = { ...state.app, open: true };
      updater.request("00000000-0000-4000-8000-000000000008");
      await updater.settled();
      expect(app()).toMatchObject({ state: "waiting" });
      state.app = { ...state.app, open: false };
      await recheck();
      expect(desktop()).toEqual(["install"]);
      expect(app()?.updated).toMatchObject({ automatic: false });
      await updater.close();
    });

    it("reports the environment override and ignores the switches", async () => {
      const { events, updater, check } = machine({ open: false, automatic: false });
      updater.configure({ ...defaultProgramAutoUpdate });
      await check();
      expect(events).toEqual([]);
      expect(updater.report().automatic).toMatchObject({ disabled: true });
    });

    it("keeps the history in a file and ignores one it cannot read", async () => {
      const path = join(await temp(), "history.json");
      const store = programHistoryFile(path, () => undefined);
      expect(store.read()).toBeUndefined();
      const history: ProgramHistory = { at: 5, changes: [], updated: [{ kind: "cli", program: "codex", from: "1", to: "2", at: 4, automatic: true }] };
      store.write(history);
      expect(store.read()).toEqual(history);
      await writeFile(path, "{");
      expect(store.read()).toBeUndefined();
    });
  });

  it("answers requests on Android with every program marked not updatable", async () => {
    const updater = createProgramUpdater({
      busy: () => 1, report: () => [report], changed: () => undefined, lock: () => { throw new Error("no lock"); }, log: () => undefined,
      reprobe: async () => undefined, automatic: false, unsupported: explain("android"),
      steps: { check: async () => { throw new Error("not called"); } },
    });
    updater.check();
    updater.request("00000000-0000-4000-8000-000000000005");
    expect(updater.report()).toMatchObject({ state: "idle", finished: "00000000-0000-4000-8000-000000000005", entries: [{ state: "unsupported", reason: "Android runners do not update programs; update them in Termux", reasonParts: [{ code: "android" }] }] });
  });

  it("compares dotted app versions of any length", () => {
    expect(newerVersion("2026.12.16.2", "2026.12.19.0")).toBe(true);
    expect(newerVersion("2.41.1", "2.41.1.0")).toBe(false);
    expect(newerVersion("26.1218.5643.0", "26.1215.2850.0")).toBe(false);
    expect(newerVersion("1.0", "beta")).toBe(false);
    expect(newerVersion("0.2.2-rc.1", "0.3.0-rc.4")).toBe(true);
    expect(newerVersion("0.3.0-rc.4", "0.3.0-rc.10")).toBe(true);
    expect(newerVersion("0.3.0", "0.3.0-rc.4")).toBe(false);
    expect(newerVersion("19.9903.1", "19.56994.1")).toBe(true);
  });
});

import { selfUpdateFor } from "./program-update-self.js";

describe("vendor self-updates", () => {
  it("recognises Claude's native layout and restores its launcher on failure", async () => {
    const home = await temp();
    const bin = join(home, ".local", "bin");
    const versions = join(home, ".local", "share", "claude", "versions");
    await mkdir(bin, { recursive: true });
    await mkdir(versions, { recursive: true });
    const executable = join(bin, "claude.exe");
    await writeFile(executable, "old");
    const calls: string[][] = [];
    const prober: Prober = { find: () => undefined, capture: async (_path, args) => {
      calls.push([...args]);
      await writeFile(executable, "broken");
      throw new Error("failed");
    } };
    const update = await selfUpdateFor({ ...report, id: "claude", path: executable }, prober, home);
    expect(update?.channel).toBe("Claude Code native");
    await expect(update?.install()).rejects.toThrow("failed");
    expect(await readFile(executable, "utf8")).toBe("old");
    expect(calls).toEqual([["install", "latest"]]);
    await rm(versions, { recursive: true });
    expect(await selfUpdateFor({ ...report, id: "claude", path: executable }, prober, home)).toBeUndefined();
  });

  it("runs Antigravity's updater and rejects a downgrade", async () => {
    const home = await temp();
    const bin = join(home, ".local", "bin");
    await mkdir(bin, { recursive: true });
    const executable = join(bin, "agy");
    await writeFile(executable, "old");
    let version = "2.0.0";
    const prober: Prober = { find: () => undefined, capture: async (_path, args) => {
      if (args[0] === "update") { await writeFile(executable, "new"); return ""; }
      return version;
    } };
    const update = await selfUpdateFor({ ...report, id: "antigravity", path: executable, version: "2.0.0" }, prober, home);
    expect(update?.channel).toBe("Antigravity CLI");
    await update?.install();
    expect(await readFile(executable, "utf8")).toBe("new");
    await writeFile(executable, "old");
    version = "2.1.0-rc.1";
    await update?.install();
    expect(await readFile(executable, "utf8")).toBe("new");
    await writeFile(executable, "old");
    version = "1.9.0";
    await expect(update?.install()).rejects.toThrow("older");
    expect(await readFile(executable, "utf8")).toBe("old");
    expect(await selfUpdateFor({ ...report, id: "antigravity", path: join(home, "other") }, prober, home)).toBeUndefined();
  });

  describe("Codex standalone installation", () => {
    async function standalone(home: string) {
      const bin = join(home, ".local", "bin");
      await mkdir(bin, { recursive: true });
      await mkdir(join(home, ".codex"), { recursive: true });
      const executable = join(bin, "codex");
      await writeFile(executable, "old");
      return executable;
    }
    const doctor = (managed: boolean) => JSON.stringify({ checks: { installation: { details: {
      "managed by npm": String(managed), "managed by bun": "false", "managed by pnpm": "false", "managed by Vite+": "false",
    } } } });

    it("runs codex update and restores the launcher if the result is older", async () => {
      const home = await temp();
      const executable = await standalone(home);
      let version = "0.181.0";
      const calls: string[][] = [];
      const prober: Prober = { find: () => undefined, capture: async (_path, args) => {
        calls.push([...args]);
        if (args[0] === "doctor") return `\n${doctor(false)}`;
        if (args[0] === "update") { await writeFile(executable, "new"); return ""; }
        return `codex-cli ${version}`;
      } };
      const update = await selfUpdateFor({ ...report, path: executable, version: "0.177.3" }, prober, home);
      expect(update?.channel).toBe("Codex standalone");
      await update?.install();
      expect(await readFile(executable, "utf8")).toBe("new");
      expect(calls.some((args) => args[0] === "update")).toBe(true);
      await writeFile(executable, "old");
      version = "0.170.0";
      await expect(update?.install()).rejects.toThrow("older");
      expect(await readFile(executable, "utf8")).toBe("old");
    });

    it("leaves installations managed by a package manager, or that doctor cannot describe, unrecognised", async () => {
      const home = await temp();
      const executable = await standalone(home);
      const managed: Prober = { find: () => undefined, capture: async () => doctor(true) };
      expect(await selfUpdateFor({ ...report, path: executable, version: "0.177.3" }, managed, home)).toBeUndefined();
      const broken: Prober = { find: () => undefined, capture: async () => { throw new Error("no doctor"); } };
      expect(await selfUpdateFor({ ...report, path: executable, version: "0.177.3" }, broken, home)).toBeUndefined();
    });
  });

  it("uses the npm prefix containing the resolved package", async () => {
    if (process.platform === "win32") return;
    const prefix = await temp();
    const modules = join(prefix, "lib", "node_modules");
    const folder = join(modules, "@openai", "codex");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "cli.js"), "old");
    const bin = join(prefix, "bin");
    await mkdir(bin);
    const executable = join(bin, "codex");
    await symlink(join(folder, "cli.js"), executable);
    const calls: string[][] = [];
    const prober: Prober = { find: () => "npm", capture: async (_path, args) => {
      calls.push([...args]);
      return args[0] === "root" ? join(prefix, "elsewhere", "node_modules") : "2.0.0";
    } };
    const update = await systemProgramUpdateSteps(prober).check({ ...report, path: executable });
    await update?.install();
    expect(calls).toContainEqual(["install", "--global", "--prefix", await realpath(prefix), "@openai/codex@2.0.0"]);
  });
});

it("passes npm prefix paths containing spaces as one argument", async () => {
  const { systemProber } = await import("./programs.js");
  const cwd = await temp();
  const prober = systemProber({ cwd, environment: process.env });
  expect((await prober.capture(process.execPath, ["-p", "process.argv[1]", "prefix with spaces"])).trim()).toBe("prefix with spaces");
});
