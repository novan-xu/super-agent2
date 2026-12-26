import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CleanupReport } from "@super-agent2/protocol";
import { cleanCaches } from "./cleanup.js";
import { createCleanup } from "./cleanup-schedule.js";
import { readActivity, systemCleanup, type CleanupSystem } from "./cleanup-system.js";
import { createRemovals } from "./removals.js";

const hour = 3600000;
const day = 24 * hour;
const GiB = 2 ** 30;
const at = Date.UTC(2026, 11, 14);
let home: string;
let system: CleanupSystem;

beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), "runner-cleanup-")));
  system = {
    home, temp: join(home, "tmp"),
    free: vi.fn(async () => 30 * GiB),
    darwinUser: async () => join(home, "darwin"),
    activity: async () => ({ processes: "", open: () => false }),
    command: vi.fn(async () => undefined),
    removeWorktree: vi.fn(async () => undefined),
  };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function file(name: string, days = 0, from = at) {
  const path = join(home, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "data");
  age(path, days, from);
  return path;
}

function age(path: string, days: number, from = at) {
  const date = new Date(from - days * day);
  utimesSync(path, date, date);
}

it("waits for settings and idle slots, persists weekly and low-space runs and resets the warning only on recovery", async () => {
  let now = at;
  let busy = true;
  let free = 30 * GiB;
  system.free = vi.fn(async () => free);
  const start = () => createCleanup({
    stateDir: home, platform: "darwin", system, changed: vi.fn(), log: vi.fn(),
    now: () => now, busy: () => busy, projects: () => undefined,
  });
  file(".cache/uv/wheels/data");
  let cleanup = start();
  await cleanup.refresh();
  cleanup.configure({});
  await cleanup.refresh();
  busy = false;
  cleanup.configure({ cleanupEnabled: false });
  await cleanup.refresh();
  expect(system.free).not.toHaveBeenCalled();
  cleanup.configure({});
  await Promise.all([cleanup.refresh(), cleanup.refresh()]);
  expect(CleanupReport.parse(cleanup.report().last)).toMatchObject({ trigger: "weekly", before: free, after: free, at });
  expect(system.command).toHaveBeenCalledWith("uv", join(home, ".cache/uv"), "weekly");
  cleanup = start();
  cleanup.configure({});
  now += 7 * day - 1;
  await cleanup.refresh();
  expect(cleanup.report().last?.at).toBe(at);
  now++;
  await cleanup.refresh();
  expect(cleanup.report().last?.at).toBe(now);
  free--;
  now++;
  const firstLow = now;
  await cleanup.refresh();
  expect(cleanup.report()).toMatchObject({ last: { at: now, trigger: "low" }, lowSince: firstLow });
  expect(system.command).toHaveBeenLastCalledWith("uv", join(home, ".cache/uv"), "low");
  cleanup = start();
  cleanup.configure({});
  now += 6 * hour - 1;
  await cleanup.refresh();
  expect(cleanup.report().last?.at).toBe(firstLow);
  now++;
  await cleanup.refresh();
  expect(cleanup.report()).toMatchObject({ last: { at: now }, lowSince: firstLow });
  free = 30 * GiB;
  await cleanup.refresh();
  expect(cleanup.report().lowSince).toBeUndefined();
  cleanup.configure({ cleanupGiB: 31 });
  now += 6 * hour;
  await cleanup.refresh();
  expect(cleanup.report().lowSince).toBe(now);
});

it("rechecks admission after awaiting the volume probe and excludes phones", async () => {
  let busy = false;
  system.free = async () => { busy = true; return 0; };
  const cleanup = createCleanup({ stateDir: home, platform: "win32", system, busy: () => busy, now: () => at, log: vi.fn(), projects: () => undefined, changed: vi.fn() });
  cleanup.configure({});
  await cleanup.refresh();
  expect(cleanup.report().last).toBeUndefined();
  expect(systemCleanup("android", createRemovals(home))).toBeUndefined();
});

it("indexes open macOS paths by ancestor and distinguishes sibling clones", async () => {
  const activity = await readActivity("darwin", async (program) => program.endsWith("ps") ? "Chrome" : "p1\0n/private/var/test/clone.app/bin\0n/Users/demo/test file\0");
  expect(activity.open("/var/test/clone.app")).toBe(true);
  expect(activity.open("/var/test/clone")).toBe(false);
  expect(activity.open("/Users/demo/test file")).toBe(true);
});

it("protects active caches, open clones, newer sessions and every unlisted neighbor", async () => {
  const clone = "darwin/X/com.google.Chrome.code_sign_clone";
  const open = file(`${clone}/code_sign_clone.ACTIVE/Chrome.app/Contents/MacOS/Chrome`);
  const stale = file(`${clone}/code_sign_clone.UNUSED/Chrome.app/Contents/MacOS/Chrome`);
  const old = file(".codex/sessions/2026/01/01/rollout.jsonl", 31);
  const archive = file(".codex/archived_sessions/old.jsonl", 31);
  const openLog = file(".codex/archived_sessions/open.jsonl", 31);
  const cache = file(".npm/_cacache/cache");
  const keep = [
    open, openLog, file(`${clone}/other/Chrome.app/binary`), file(".npm/npmrc"),
    file(".codex/sessions/2026/01/01/new.jsonl", 30), file(".codex/archived_sessions/notes.md", 60),
    file(".gradle/caches/cache"), file("Library/Caches/Google/Chrome/Default/Cache/file"),
    file("Library/Caches/Google/Chrome/Default/History"), file("Services/versions/data"),
    file("Applications/Chrome.app/file"), file("Documents/personal"), file("versions/current"),
  ];
  system.activity = async () => ({
    processes: "Google Chrome\norg.gradle.launcher.daemon.bootstrap.GradleDaemon",
    open: (path) => open.startsWith(path) || openLog === path,
  });
  const targets = await cleanCaches("darwin", system, "weekly", at);
  for (const path of keep) expect(existsSync(path), path).toBe(true);
  for (const path of [stale, old, archive, cache]) expect(existsSync(path), path).toBe(false);
  expect(targets.find((target) => target.name === "code_sign_clone")?.skipped).toContain("open");
  expect(targets.find((target) => target.name === "Gradle")?.skipped).toContain("busy");
});

it("never follows a linked parent, target or nested directory and skips unconfirmed tickets", async () => {
  const outside = file("outside/_cacache/data");
  const work = file("projects/_agent/_tasks/t2/result");
  const active = file("projects/_agent/_tasks/t3/result");
  const owner = file("projects/app/owner");
  const unknown = file("projects/_agent/app/t2/owner");
  symlinkSync(join(home, "outside"), join(home, ".npm"), "junction");
  const cache = file(".bun/install/cache/test");
  symlinkSync(join(home, "outside"), join(dirname(cache), "nested"), "junction");
  mkdirSync(join(home, ".gradle"));
  symlinkSync(join(home, "outside"), join(home, ".gradle/caches"), "junction");
  const projects = join(home, "projects");
  const targets = await cleanCaches("darwin", system, "low", at, projects);
  expect(targets.find((target) => target.name === "npm")?.skipped).toContain("link");
  expect(targets.find((target) => target.name === "Gradle")?.skipped).toContain("link");
  expect(existsSync(work)).toBe(true);
  await cleanCaches("darwin", system, "low", at, projects, () => new Set([2]));
  expect(existsSync(work)).toBe(false);
  for (const path of [active, owner, unknown, outside]) expect(existsSync(path)).toBe(true);
  expect(system.removeWorktree).not.toHaveBeenCalled();
});

it("removes only a clean registered worktree without forcing away local edits", async () => {
  const projects = join(home, "projects");
  const clone = join(projects, "repo");
  const root = join(projects, "_agent", "repo");
  const clean = join(root, "t1");
  const dirty = join(root, "t2");
  mkdirSync(clone, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: clone, stdio: "pipe" });
  git("init", "--quiet");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", "base");
  git("worktree", "add", "--detach", clean);
  git("worktree", "add", "--detach", dirty);
  writeFileSync(join(dirty, "local"), "unsaved");
  const kept = file("store/kept");
  writeFileSync(join(clone, ".git", "info", "exclude"), "node_modules\n");
  mkdirSync(join(clean, "node_modules"));
  symlinkSync(dirname(kept), join(clean, "node_modules", "outside"), "junction");
  symlinkSync(join(home, "missing"), join(clean, "node_modules", "dangling"), "junction");
  const desktop = process.platform === "win32" ? "win32" : "darwin";
  system.removeWorktree = systemCleanup(desktop, createRemovals(home))!.removeWorktree;
  const targets = await cleanCaches(desktop, system, "weekly", at, projects, () => new Set([1, 2]));
  expect(targets.find((target) => target.name === "_agent")?.skipped).toContain("failed");
  expect(existsSync(clean)).toBe(false);
  expect(existsSync(kept)).toBe(true);
  expect(existsSync(join(dirty, "local"))).toBe(true);
  expect(existsSync(join(clone, ".git"))).toBe(true);
});

it("keeps runner-like names inside protected services and application bundles", async () => {
  const service = file("Services/_agent/_tasks/t1/private");
  const temp = file("Services/temp/data.tmp", 14);
  const app = file(".npm/_npx/Example.app/Contents/MacOS/binary");
  system.temp = dirname(temp);
  await cleanCaches("win32", system, "low", at, join(home, "Services"), () => new Set([1]));
  await cleanCaches("darwin", system, "low", at);
  for (const path of [service, temp, app]) expect(existsSync(path)).toBe(true);
});

it("uses Windows profile boundaries, checks ages and continues after a removal failure", async () => {
  const later = Date.UTC(2100, 0, 1);
  const aged = (name: string, days = 0) => file(name, days, later);
  const root = "AppData/Local";
  const browsers = `${root}/ms-playwright`;
  const expired = aged(`${browsers}/chromium-12/binary`, 15);
  const recent = aged(`${browsers}/firefox-12/binary`, 10);
  const held = aged(`${browsers}/webkit-12/binary`, 15);
  const read = aged(`${browsers}/ffmpeg-12/binary`, 15);
  utimesSync(read, new Date(later - 10 * day), new Date(later - 15 * day));
  age(dirname(expired), 15, later);
  age(dirname(recent), 10, later);
  age(dirname(held), 15, later);
  age(dirname(read), 15, later);
  aged(`${root}/uv/cache/data`);
  const clean = [expired, aged("tmp/old.tmp", 8), aged(`${root}/Google/Chrome/User Data/Profile 1/GPUCache/data`), aged(`${root}/pip/Cache/http`)];
  const keep = [recent, held, read, aged("tmp/old.pdf", 40), aged("tmp/recent.tmp", 6), aged(`${root}/Microsoft/Edge/User Data/Default/Code Cache/js`), aged(`${root}/Google/Chrome/User Data/Profile 1/Bookmarks`)];
  system.command = async () => { throw Object.assign(new Error(), { code: "EBUSY" }); };
  system.activity = async () => ({
    ...await readActivity("win32", async () => JSON.stringify([{ ProcessId: 4, Name: "msedge.exe", ExecutablePath: null, CommandLine: null }])),
    open: (path) => path === held,
  });
  const log = vi.fn();
  const targets = await cleanCaches("win32", system, "low", later, undefined, undefined, log);
  const playwright = targets.find((target) => target.name === "Playwright");
  const evidence = (path: string) => existsSync(path) ? JSON.stringify({
    playwright,
    log: log.mock.calls,
    times: [dirname(path), path].map((entry) => {
      const { atime, mtime } = statSync(entry);
      return { entry, atime, mtime };
    }),
  }) : path;
  expect(targets.find((target) => target.name === "uv")).toMatchObject({ skipped: ["failed"], error: "EBUSY" });
  for (const path of keep) expect(existsSync(path), path).toBe(true);
  for (const path of clean) expect(existsSync(path), evidence(path)).toBe(false);
  expect(playwright?.skipped.toSorted()).toEqual(["open", "recent"]);
});

it("fails closed when activity cannot be inspected", async () => {
  const cache = file(".npm/_npx/data");
  system.activity = async () => { throw new Error("lsof failed"); };
  const targets = await cleanCaches("darwin", system, "low", at);
  expect(targets.every((target) => target.skipped.includes("probe"))).toBe(true);
  expect(existsSync(cache)).toBe(true);
});
