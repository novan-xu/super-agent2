import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowanceFrom, allowanceIdleTime, allowanceMaxAge, type HubToRunner, type MachineReport, type ProgramId, protocolVersion, type ReadAllowance, unknownAllowance } from "@super-agent2/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAllowanceMonitor, deepSeekBalance, hubReaders, type AllowanceMonitor } from "./allowance.js";
import { type HubDatabase, openDatabase } from "./database.js";
import { createStartDefaults } from "./defaults.js";
import { createMachineStore, type MachineStore } from "./machines.js";
import { allowanceReport } from "./reports.js";
import { createRunners, type Runners } from "./runners.js";
import { TestClock } from "./testing/access.js";

let dataDir: string;
let clock: TestClock;
let database: HubDatabase;
let machines: MachineStore;
let runners: Runners;
let monitor: AllowanceMonitor;
const page = {};
const tenMinutes = 600_000;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-allowance-"));
  clock = new TestClock();
  database = openDatabase({ dataDir, clock });
  machines = createMachineStore(database, clock);
  vi.useFakeTimers();
  runners = createRunners({ machines, now: () => clock.now(), pollMilliseconds: 3_600_000 });
});

afterEach(() => {
  monitor?.close();
  runners.close();
  vi.useRealTimers();
  database.connection.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function start(readers: Parameters<typeof createAllowanceMonitor>[0]["readers"] = {}) {
  monitor = createAllowanceMonitor({ database, clock, runners, readers, changed: () => undefined });
  return createStartDefaults({ database, clock, statuses: runners.statuses, allowances: monitor });
}

function connect(name: string, platform: MachineReport["platform"], programs: Partial<Record<ProgramId, boolean>>) {
  machines.add({ name, accessClientId: "0123456789abcdef.access" });
  const sent: HubToRunner[] = [];
  const link = runners.attach(machines.active(name)!, { send: (message) => sent.push(message), close: () => undefined });
  const report: MachineReport = {
    hostname: name, platform, arch: "arm64", user: "owner", release: "1", slots: { total: 2, free: 2 }, allowanceRequests: true,
    programs: Object.entries(programs).map(([id, signedIn]) => ({ id: id as ProgramId, installed: true, signedIn, path: id, version: "1", models: [], source: "none", problem: null })),
    allowances: [],
  };
  link.receive({ type: "hello", protocol: protocolVersion, machine: report, works: [] });
  const requests = () => sent.filter((item): item is ReadAllowance => item.type === "allowance.read");
  return { link, requests, asked: () => requests().map(({ program }) => program) };
}

async function advance(time = 0) {
  clock.advance(time);
  await vi.advanceTimersByTimeAsync(time);
}

it("selects a signed-in reader per program, skipping disabled and Android machines and using Windows last", async () => {
  const defaults = start(hubReaders(clock, { rateLimits: async () => ({ rateLimits: { primary: { usedPercent: 35 } } }) }, undefined));
  const pc = connect("pc", "win32", { codex: true, claude: true, antigravity: true, dsh: true });
  const air = connect("air", "darwin", { claude: true, antigravity: true });
  runners.setAllowanceMode("air", "off");
  const mini = connect("mini", "darwin", { codex: true, claude: false, antigravity: true });
  const phone = connect("phone", "android", { claude: true, dsh: true });
  const linux = connect("linux", "linux", { antigravity: true, dsh: true });
  monitor.presence(page, true);
  await advance();
  expect(defaults.subscriptions().codex).toMatchObject({ remainingPercent: 65, machine: "hub" });
  expect(pc.asked()).toEqual(["claude"]);
  expect(air.asked()).toEqual([]);
  expect(phone.asked()).toEqual([]);
  expect(mini.asked()).toEqual(["antigravity"]);
  expect(linux.asked()).toEqual(["dsh"]);
  const id = mini.requests()[0]!.id;
  pc.link.receive({ type: "allowance.reply", id, reading: unknownAllowance("antigravity", clock.now(), "wrong machine") });
  mini.link.receive({ type: "allowance.reply", id, reading: unknownAllowance("claude", clock.now(), "wrong provider") });
  await advance();
  expect(linux.asked()).toEqual(["dsh"]);
  mini.link.receive({ type: "allowance.reply", id, reading: unknownAllowance("antigravity", clock.now(), "failed") });
  await advance();
  expect(linux.asked()).toEqual(["dsh", "antigravity"]);
  linux.link.closed();
  await advance();
  expect(pc.asked()).toEqual(["claude", "dsh", "antigravity"]);
});

it("uses the shared page gate for scheduled and manual reads, expiring each visible page independently", async () => {
  const rateLimits = vi.fn(async () => ({ rateLimits: { primary: { usedPercent: 1 } } }));
  start(hubReaders(clock, { rateLimits }, undefined));
  const pc = connect("pc", "win32", { claude: true });
  const other = {};
  monitor.presence(page, false);
  expect(monitor.refresh()).toBe(0);
  await advance(tenMinutes);
  expect(rateLimits).not.toHaveBeenCalled();
  expect(pc.asked()).toEqual([]);
  monitor.presence(page, true);
  monitor.presence(other, true);
  expect(rateLimits).toHaveBeenCalledTimes(1);
  await advance(tenMinutes);
  expect(rateLimits).toHaveBeenCalledTimes(2);
  monitor.presence(other, true);
  monitor.presence(page, false);
  await advance(tenMinutes);
  await advance(tenMinutes);
  expect(rateLimits).toHaveBeenCalledTimes(4);
  await advance(tenMinutes);
  expect(monitor.update("claude")).toMatchObject({ state: "paused" });
  expect(monitor.refresh()).toBe(0);
  monitor.presence(other, true, allowanceIdleTime);
  expect(rateLimits).toHaveBeenCalledTimes(4);
  expect(pc.asked()).toHaveLength(4);
  monitor.presence(other, true);
  expect(rateLimits).toHaveBeenCalledTimes(5);
  monitor.presence(other, false);
  await advance(tenMinutes);
  expect(rateLimits).toHaveBeenCalledTimes(5);
  monitor.presence(page, true);
  expect(rateLimits).toHaveBeenCalledTimes(6);
});

it("does not start fallback after a pause or accept a late reply from an earlier session", async () => {
  const defaults = start({ codex: async () => { throw new Error("private"); } });
  const mini = connect("mini", "darwin", { codex: true, claude: true });
  const pc = connect("pc", "win32", { codex: true, claude: true });
  monitor.presence(page, true);
  monitor.presence(page, false);
  await advance();
  expect(mini.asked()).toEqual(["claude"]);
  monitor.presence(page, true);
  await advance();
  mini.link.receive({ type: "allowance.reply", id: mini.requests()[0]!.id, reading: allowanceFrom("claude", clock.now(), [], true) });
  await advance();
  expect(defaults.subscriptions().claude.state).toBe("unknown");
  expect(pc.asked()).toEqual([]);
  await advance(25_000);
  expect(pc.asked().sort()).toEqual(["claude", "codex"]);
});

it("keeps the last success through a signed-out report, an idle pause and a restart without routing on expired data", async () => {
  let defaults = start();
  const mini = connect("mini", "darwin", { claude: false });
  monitor.presence(page, true);
  await advance();
  expect(monitor.update("claude")).toEqual({ state: "stale", reason: "signedOut", machine: "mini" });
  const pc = connect("pc", "win32", { claude: true });
  const readAt = clock.now();
  const reading = allowanceFrom("claude", readAt, [{ name: "session", usedPercent: 100, resetsAt: null }], false);
  pc.link.receive({ type: "allowance.reply", id: pc.requests()[0]!.id, reading });
  await advance();
  expect(defaults.out().has("claude")).toBe(true);
  expect(monitor.update("claude")).toEqual({ state: "current" });
  expect(monitor.refresh()).toBe(1);
  expect(pc.asked()).toEqual(["claude", "claude"]);
  pc.link.closed();
  await advance(tenMinutes);
  const stale = defaults.subscriptions().claude;
  expect(stale).toMatchObject({ readAt, machine: "pc", update: { state: "stale", reason: "signedOut", machine: "mini" }, windows: reading.windows });
  expect(allowanceReport(defaults.subscriptions(), runners.statuses())).toContain("not updating (signed out on mini)");
  monitor.presence(page, false);
  expect(allowanceReport(defaults.subscriptions(), [])).toContain("idle, updates paused");
  monitor.close();
  clock.advance(allowanceMaxAge + 1);
  defaults = start();
  expect(defaults.out().has("claude")).toBe(false);
  expect(defaults.subscriptions().claude).toMatchObject({ readAt, state: "unknown", windows: reading.windows, update: { state: "paused" } });
  mini.link.closed();
  const newReader = connect("new", "darwin", { claude: true });
  monitor.presence(page, true);
  expect(monitor.update("claude")).toEqual({ state: "stale", reason: "expired" });
  newReader.link.receive({ type: "allowance.reply", id: newReader.requests()[0]!.id, reading: unknownAllowance("claude", clock.now(), "private") });
  await advance();
  expect(monitor.update("claude")).toEqual({ state: "stale", reason: "failed", machine: "new" });
  expect(allowanceReport(defaults.subscriptions(), [])).not.toContain("private");
});

it("validates DeepSeek balances and falls back on errors without sharing the key or response", async () => {
  const signal = new AbortController().signal;
  const valid = { is_available: true, balance_infos: [{ currency: "CNY", total_balance: "40", granted_balance: "15", topped_up_balance: "25" }] };
  const balance = await deepSeekBalance("private", clock, signal, async (_url, options) => {
    expect(options?.headers).toEqual({ Authorization: "Bearer private" });
    return Response.json(valid);
  });
  expect(balance.wallets).toEqual([{ currency: "CNY", total: 40, granted: 15, toppedUp: 25 }]);
  await expect(deepSeekBalance("private", clock, signal, async () => Response.json({ ...valid, balance_infos: [] }))).rejects.toThrow();
  let fails = false;
  const defaults = start({ dsh: async () => {
    if (fails) throw new Error("private");
    return balance;
  } });
  const mini = connect("mini", "darwin", { dsh: true });
  monitor.presence(page, true);
  await advance();
  expect(mini.asked()).toEqual([]);
  expect(defaults.balance()).toMatchObject({ machine: "hub", state: "ok" });
  fails = true;
  await advance(tenMinutes);
  expect(mini.asked()).toEqual(["dsh"]);
  await advance(25_000);
  expect(defaults.balance()).toMatchObject({ machine: "hub", wallets: balance.wallets, update: { state: "stale", reason: "timeout" } });
  expect(JSON.stringify(defaults.balance())).not.toContain("private");
});
