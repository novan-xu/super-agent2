import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanCaches } from "./cleanup.js";
import { runningFrom, runningProgram, type WindowsProcess } from "./cleanup-processes.js";
import { readActivity, type CleanupSystem } from "./cleanup-system.js";
import { cleanupTargets } from "./cleanup-targets.js";

const day = 86400000;
const at = Date.UTC(2026, 11, 25);
const windows = process.platform === "win32";

const apps = "C:\\Program Files\\WindowsApps";
const codexApp = `${apps}\\OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0\\app`;
const node = "C:\\Program Files\\nodejs\\node.exe";
const python = "C:\\Python314\\python.exe";

function running(name: string, path: string | undefined, args = "", id = 100): WindowsProcess {
  return { id, name, path, command: path && `"${path}" ${args}` };
}

const unrelated: WindowsProcess[] = [
  running("msedgewebview2.exe", "C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\159.0.4402.78\\msedgewebview2.exe",
    '--embedded-browser-webview=1 --webview-exe-name=SearchHost.exe --user-agent="Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.3538.102 Safari/537.36 Edge/18.26300"'),
  running("Spotify.exe", `${apps}\\SpotifyAB.SpotifyMusic_1.3.14.0_x64__zpdnekdrzrea0\\Spotify.exe`, '--user-agent-product="Chrome/158.0.8127.108 Spotify/1.3.14.3042"'),
  running("ChatGPT.exe", `${codexApp}\\ChatGPT.exe`, "--type=crashpad-handler --user-data-dir=C:\\Users\\demo\\AppData\\Roaming\\Codex\\web\\Codex"),
  running("claude.exe", `${apps}\\Claude_20.3155.1.0_x64__pzs8sxrjxfjjc\\app\\claude.exe`, '--type=crashpad-handler --annotation=prod=Electron --annotation=sentry={"browser":{"name":"Chrome"}}'),
  running("bash.exe", "C:\\Program Files\\Git\\bin\\bash.exe", '-c "npm view x; pnpm -v; pip list; electron -v; codex --version; ls C:/Users/demo/AppData/Local/npm-cache/_npx"'),
  running("sh.exe", "C:\\Program Files\\Git\\usr\\bin\\sh.exe", '"/c/Program Files/nodejs/corepack" pnpm exec vitest run'),
  running("cmd.exe", "C:\\WINDOWS\\system32\\cmd.exe", '/c ""C:\\Users\\demo\\AppData\\Local\\Microsoft\\WindowsApps\\codex-chrome-native-host.exe" chrome-extension://demo/"'),
  running("ChromeAgent.exe", "C:\\Users\\demo\\AppData\\Local\\Quicker\\bin\\NativeMessageHost\\ChromeAgent.exe"),
  running("EdgeGameAssist.exe", `${apps}\\Microsoft.Edge.GameAssist_1.0.4019.0_x64__8wekyb3d8bbwe\\EdgeGameAssist.exe`),
  running("codex-windows-sandbox-service.exe", undefined),
  running("node.exe", node, "C:\\Users\\demo\\.superagent2\\start.mjs run"),
  running("python.exe", python, "C:\\Users\\demo\\tools\\serve.py --cache pip"),
];

const own: Record<string, WindowsProcess[]> = {
  npm: [
    running("node.exe", node, '"C:\\Program Files\\nodejs\\\\node_modules\\npm\\bin\\npm-cli.js" install'),
    running("node.exe", node, '"C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js" some-server'),
  ],
  pnpm: [
    running("pnpm-native.exe", "C:\\Users\\demo\\AppData\\Local\\node\\corepack\\v1\\pnpm\\12.18.0\\pnpm-native.exe", "install --frozen-lockfile"),
    running("pnpm.exe", "C:\\Users\\demo\\AppData\\Roaming\\npm\\node_modules\\pnpm\\pnpm.exe", "check --full"),
    running("node.exe", node, '"C:/Program Files/nodejs/node_modules/corepack/dist/corepack.js" pnpm exec vitest run'),
    running("node.exe", node, "C:\\Users\\demo\\AppData\\Local\\node\\corepack\\v1\\pnpm\\10.0.0\\bin\\pnpm.cjs run dev"),
  ],
  pip: [
    running("pip.exe", "C:\\Python314\\Scripts\\pip.exe", "install requests"),
    running("python.exe", python, "-m pip install requests"),
    running("python.exe", python, "-Im pip install requests"),
    running("python.exe", python, '"C:\\Python314\\Scripts\\pip.exe" download requests'),
  ],
  Electron: [
    running("electron.exe", "C:\\work\\app\\node_modules\\electron\\dist\\electron.exe", "."),
    running("node.exe", node, "C:\\work\\app\\node_modules\\.bin\\\\..\\electron-builder\\cli.js --win"),
  ],
  Chrome: [running("chrome.exe", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe")],
  Codex: [
    running("codex.exe", `${codexApp}\\resources\\codex.exe`, "app-server"),
    running("node.exe", node, "C:\\Users\\demo\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js"),
  ],
  Edge: [running("msedge.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe")],
  Gradle: [running("java.exe", "C:\\Java\\bin\\java.exe", "-Xmx2g org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.10")],
  Playwright: [running("node.exe", node, "C:\\work\\app\\node_modules\\@playwright\\test\\cli.js test")],
  _agent: [running("git.exe", "C:\\Program Files\\Git\\mingw64\\bin\\git.exe", "fetch")],
};

const caches: Record<string, string> = {
  npm: "AppData/Local/npm-cache/_cacache/data",
  pnpm: "AppData/Local/pnpm/store/data",
  pip: "AppData/Local/pip/Cache/data",
  Electron: "AppData/Local/electron/Cache/data",
  Chrome: "AppData/Local/Google/Chrome/User Data/Default/Cache/data",
  Codex: ".codex/sessions/2026/01/01/old.jsonl",
  Edge: "AppData/Local/Microsoft/Edge/User Data/Default/Cache/data",
};

const targets = () => cleanupTargets("win32", "C:\\Users\\demo", "C:\\Temp", undefined, "C:\\Projects");

const recorded = (processes: WindowsProcess[]) => JSON.stringify(processes.map(({ id, name, path, command }) =>
  ({ ProcessId: id, Name: name, ExecutablePath: path ?? null, CommandLine: command ?? null })));

describe("Windows programs in use", () => {
  it("judges no target busy because of a word in an unrelated process", () => {
    for (const target of targets()) expect(runningProgram(target, unrelated), target.name).toBeUndefined();
  });

  it.each(Object.entries(own))("judges %s busy when its own program runs", (name, programs) => {
    const target = targets().find((candidate) => candidate.name === name)!;
    for (const program of programs) expect(runningProgram(target, [...unrelated, program]), program.command).toContain(`${program.name} (PID 100`);
  });

  it("says which script made an interpreter count", () => {
    const pnpm = targets().find((target) => target.name === "pnpm")!;
    expect(runningProgram(pnpm, [own.pnpm![2]!])).toBe("node.exe (PID 100, corepack.js pnpm)");
  });

  it("does not take a Playwright browser for the installed Chrome", () => {
    const chrome = targets().find((target) => target.name === "Chrome")!;
    const browser = running("chrome.exe", "C:\\Users\\demo\\AppData\\Local\\ms-playwright\\chromium-12\\chrome-win64\\chrome.exe");
    expect(runningProgram(chrome, [browser])).toBeUndefined();
  });

  it("finds programs that run from a folder without counting mere mentions of it", () => {
    const folder = "C:/Users/demo/AppData/Local/npm-cache/_npx";
    const inside = "C:\\Users\\demo\\AppData\\Local\\npm-cache\\_npx";
    expect(runningFrom(folder, unrelated)).toBeUndefined();
    expect(runningFrom(folder, [running("node.exe", node, `${inside}-other\\server.js`)])).toBeUndefined();
    expect(runningFrom(folder, [running("node.exe", node, `${inside}\\abc\\node_modules\\.bin\\\\..\\server\\index.js`)])).toBe("node.exe (PID 100)");
    expect(runningFrom(folder, [running("node.exe", node, `server.js --cache="${inside}"`)])).toBe("node.exe (PID 100)");
    expect(runningFrom(folder, [running("esbuild.exe", `${inside}\\abc\\esbuild.exe`)])).toBe("esbuild.exe (PID 100)");
  });
});

describe("Windows cleanup", () => {
  let home: string;
  let system: CleanupSystem;
  let processes: WindowsProcess[];
  let held: string[];

  beforeEach(() => {
    home = realpathSync.native(mkdtempSync(join(tmpdir(), "runner-cleanup-windows-")));
    processes = unrelated;
    held = [];
    system = {
      home, temp: join(home, "tmp"),
      free: async () => 0,
      darwinUser: async () => "",
      activity: async () => ({ processes, open: (path) => held.includes(path) }),
      command: vi.fn(async (_tool: "pnpm" | "uv", root: string) => rmSync(root, { recursive: true })),
      removeWorktree: vi.fn(async () => undefined),
    };
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function file(name: string, days = 0) {
    const path = join(home, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "data");
    const date = new Date(at - days * day);
    utimesSync(path, date, date);
    return path;
  }

  it("frees every cache while only unrelated programs run", async () => {
    system.activity = () => readActivity("win32", async () => recorded(unrelated));
    const files = Object.values(caches).map((name) => file(name, 31));
    const log = vi.fn();
    const results = await cleanCaches("win32", system, "weekly", at, undefined, undefined, log);
    for (const path of files) expect(existsSync(path), path).toBe(false);
    for (const name of Object.keys(caches)) expect(results.find((target) => target.name === name)?.skipped, name).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it("keeps a cache whose program runs and names the process in the log", async () => {
    processes = [...unrelated, ...own.Chrome!];
    const cache = file(caches.Chrome!);
    const log = vi.fn();
    const results = await cleanCaches("win32", system, "weekly", at, undefined, undefined, log);
    expect(results.find((target) => target.name === "Chrome")?.skipped).toEqual(["busy"]);
    expect(existsSync(cache)).toBe(true);
    expect(log).toHaveBeenCalledExactlyOnceWith("Cleanup skipped Chrome: chrome.exe (PID 100) is running");
  });

  it("keeps the folder a program runs from and removes its neighbors", async () => {
    const used = file("AppData/Local/ms-playwright/chromium-12/chrome-win64/binary", 15);
    const unused = file("AppData/Local/ms-playwright/firefox-12/binary", 15);
    for (const path of [dirname(dirname(used)), dirname(unused)]) utimesSync(path, new Date(at - 15 * day), new Date(at - 15 * day));
    processes = [running("chrome.exe", join(dirname(used), "chrome.exe"))];
    const log = vi.fn();
    const results = await cleanCaches("win32", system, "weekly", at, undefined, undefined, log);
    expect(existsSync(used)).toBe(true);
    expect(existsSync(unused)).toBe(false);
    expect(results.find((target) => target.name === "Playwright")?.skipped).toEqual(["busy"]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("chrome.exe (PID 100) is using"));
  });

  it("keeps the entire cache when another program holds a nested file open", async () => {
    const open = file("AppData/Local/npm-cache/_cacache/content/data");
    const sibling = file(caches.npm!);
    const unused = file("AppData/Local/npm-cache/_npx/data");
    held = [open];
    const log = vi.fn();
    const results = await cleanCaches("win32", system, "weekly", at, undefined, undefined, log);
    expect(results.find((target) => target.name === "npm")?.skipped).toEqual(["open"]);
    expect(log).toHaveBeenCalledWith(`Cleanup skipped npm: ${open} is open`);
    expect(existsSync(open)).toBe(true);
    expect(existsSync(sibling)).toBe(true);
    expect(existsSync(unused)).toBe(false);
  });

  it("removes old Codex sessions while Codex runs and keeps the open one", async () => {
    processes = [...unrelated, ...own.Codex!];
    const old = file(".codex/sessions/2026/01/01/old.jsonl", 31);
    const compressed = file(".codex/archived_sessions/old.jsonl.zst", 31);
    const other = file(".codex/archived_sessions/old.zst", 31);
    const open = file(".codex/sessions/2026/01/01/open.jsonl.zst", 31);
    const recent = file(".codex/sessions/2026/01/01/recent.jsonl", 29);
    held = [open];
    const results = await cleanCaches("win32", system, "weekly", at);
    for (const path of [old, compressed]) expect(existsSync(path), path).toBe(false);
    for (const path of [open, recent, other]) expect(existsSync(path), path).toBe(true);
    expect(results.find((target) => target.name === "Codex")?.skipped).toContain("open");
  });

  it.runIf(windows)("sees a session file that a handle holds open", async () => {
    system.activity = () => readActivity("win32", async () => recorded([...unrelated, ...own.Codex!]));
    const old = file(".codex/sessions/2026/01/01/old.jsonl", 31);
    const open = file(".codex/sessions/2026/01/01/open.jsonl", 31);
    const handle = openSync(open, "a");
    try {
      const results = await cleanCaches("win32", system, "weekly", at);
      expect(results.find((target) => target.name === "Codex")?.skipped).toEqual(["open"]);
      expect(existsSync(old)).toBe(false);
      expect(existsSync(open)).toBe(true);
    } finally {
      closeSync(handle);
    }
    await cleanCaches("win32", system, "weekly", at);
    expect(existsSync(open)).toBe(false);
  });

  it("fails closed when the process list cannot be read", async () => {
    for (const output of ["", "[]", "msedge.exe"]) await expect(readActivity("win32", async () => output)).rejects.toThrow();
  });
});
