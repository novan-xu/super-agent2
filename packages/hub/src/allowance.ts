import { CodexLimits, codexLimits } from "@super-agent2/programs";
import {
  allowanceIdleTime, allowanceMaxAge, AllowanceReading, type AllowanceUpdate, type BalanceReading, type MachineReading,
  type MachineStatus, type ProgramId, programIds,
} from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import type { Runners } from "./runners.js";

const interval = 10 * 60_000;
const amount = z.string().trim().min(1).transform(Number).pipe(z.number().finite());
const DeepSeekBalance = z.object({
  is_available: z.boolean(),
  balance_infos: z.array(z.object({
    currency: z.enum(["CNY", "USD"]), total_balance: amount, granted_balance: amount, topped_up_balance: amount,
  })).min(1),
});

export async function deepSeekBalance(key: string, clock: Clock, signal: AbortSignal, request = fetch): Promise<BalanceReading> {
  const response = await request("https://api.deepseek.com/user/balance", {
    headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok) throw new Error("DeepSeek balance request failed");
  const data = DeepSeekBalance.parse(await response.json());
  return {
    program: "dsh", readAt: clock.now(), available: data.is_available, problem: null,
    wallets: data.balance_infos.map((row) => ({ currency: row.currency, total: row.total_balance, granted: row.granted_balance, toppedUp: row.topped_up_balance })),
  };
}

type Reader = (signal: AbortSignal) => Promise<AllowanceReading>;
type Readers = Partial<Record<ProgramId, Reader>>;

export function hubReaders(clock: Clock, gateway: { rateLimits(signal: AbortSignal): Promise<unknown> } | undefined, key: string | undefined): Readers {
  const readers: Readers = {};
  if (gateway) readers.codex = async (signal) => codexLimits(CodexLimits.parse(await gateway.rateLimits(signal)), clock.now());
  if (key?.trim()) readers.dsh = (signal) => deepSeekBalance(key.trim(), clock, signal);
  return readers;
}

function known(reading: AllowanceReading): boolean {
  return reading.program === "dsh" ? reading.available !== null : reading.state !== "unknown";
}

const platformOrder = { darwin: 0, linux: 1, win32: 2, android: 3 };

function desktops(statuses: MachineStatus[]) {
  return statuses.filter((item) => item.online && item.allowanceMode !== "off" && item.report && item.report.platform !== "android")
    .sort((a, b) => platformOrder[a.report!.platform] - platformOrder[b.report!.platform] || a.name.localeCompare(b.name));
}

function candidates(machines: MachineStatus[], id: ProgramId) {
  return machines.filter(({ report }) => report?.allowanceRequests && !report.updatingPrograms && report.programs.some((entry) =>
    entry.id === id && entry.installed && entry.path !== null && (entry.signedIn === true ||
      (entry.signedIn === undefined && (id === "antigravity" || id === "dsh")))));
}

function unavailable(machines: MachineStatus[], id: ProgramId): AllowanceUpdate {
  const signedOut = machines.find(({ report }) => report?.programs.some((entry) => entry.id === id && entry.installed && entry.signedIn === false));
  if (signedOut) return { state: "stale", reason: "signedOut", machine: signedOut.name };
  const missing = machines.find(({ report }) => report?.programs.some((entry) => entry.id === id && !entry.installed));
  if (missing) return { state: "stale", reason: "missing", machine: missing.name };
  return { state: "stale", reason: "noReader" };
}

interface MonitorOptions {
  database: HubDatabase;
  clock: Clock;
  runners: Pick<Runners, "readAllowance" | "statuses" | "subscribe">;
  readers: Readers;
  changed(): void;
}

export type AllowanceMonitor = ReturnType<typeof createAllowanceMonitor>;

export function createAllowanceMonitor({ database, clock, runners, readers, changed }: MonitorOptions) {
  const last = new Map<ProgramId, MachineReading>();
  const failures = new Map<ProgramId, AllowanceUpdate>();
  const saved = database.connection.prepare("SELECT value FROM hub_settings WHERE key = 'allowance_readings'").get();
  const save = database.connection.prepare(`INSERT INTO hub_settings (key, value, updated_at) VALUES ('allowance_readings', ?, ?)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  if (typeof saved?.["value"] === "string") {
    try {
      const entries = z.array(z.object({ machine: z.string(), reading: AllowanceReading })).parse(JSON.parse(saved["value"]));
      for (const entry of entries) if (known(entry.reading)) last.set(entry.reading.program, entry);
    } catch {
      last.clear();
    }
  }
  const remember = (machine: string, reading: AllowanceReading) => {
    const id = reading.program;
    last.set(id, { machine, reading: { ...reading, problem: null } });
    failures.delete(id);
    save.run(JSON.stringify([...last.values()]), clock.now());
  };
  const pages = new Map<object, number>();
  let closed = false;
  let activeUntil = 0;
  let session: AbortController | undefined;
  let idleTimer: NodeJS.Timeout | undefined;
  let timer: NodeJS.Timeout | undefined;
  const active = () => session !== undefined && clock.now() < activeUntil;
  const eligible = new Map<ProgramId, string[]>();
  const pending = new Set<ProgramId>();
  const read = async (id: ProgramId, signal: AbortSignal) => {
    const local = readers[id];
    let failure: AllowanceUpdate | undefined;
    if (local) {
      try {
        const result = await local(signal);
        if (signal.aborted || !active()) return;
        if (known(result)) {
          remember("hub", result);
          return;
        }
      } catch {
        if (signal.aborted) return;
      }
      failure = { state: "stale", reason: "failed", machine: "hub" };
    }
    const tried = new Set<string>();
    while (!signal.aborted && active()) {
      const machines = desktops(runners.statuses());
      const next = candidates(machines, id).find(({ name }) => !tried.has(name));
      if (!next) {
        failures.set(id, failure ?? unavailable(machines, id));
        return;
      }
      const machine = next.name;
      tried.add(machine);
      const result = await runners.readAllowance(machine, id, signal);
      if (signal.aborted || !active()) return;
      if (result && known(result)) {
        remember(machine, { ...result, readAt: clock.now() });
        return;
      }
      const reason = !result ? "timeout" : result.problem === "signed out" ? "signedOut"
        : result.problem === "Claude Code reports no rate limits for this login" ? "noLimits" : "failed";
      failure = { state: "stale", reason, machine };
    }
  };
  const request = (id: ProgramId) => {
    if (!session || !active() || pending.has(id)) return false;
    const { signal } = session;
    pending.add(id);
    void read(id, signal).catch(() => {
      if (!signal.aborted) failures.set(id, { state: "stale", reason: "failed" });
    }).finally(() => {
      if (signal.aborted) return;
      pending.delete(id);
      changed();
    });
    return readers[id] !== undefined || (eligible.get(id)?.length ?? 0) > 0;
  };
  const refresh = () => programIds.filter(request).length;
  const pause = () => {
    clearInterval(timer);
    clearTimeout(idleTimer);
    session?.abort();
    session = undefined;
    pending.clear();
  };
  const presence = (page: object, visible: boolean, idleMilliseconds = 0) => {
    if (closed) return;
    const now = clock.now();
    if (visible) pages.set(page, now + allowanceIdleTime - idleMilliseconds);
    else pages.delete(page);
    const wasActive = active();
    activeUntil = Math.max(0, ...pages.values());
    clearTimeout(idleTimer);
    if (activeUntil <= now) {
      if (session) {
        pause();
        changed();
      }
      return;
    }
    idleTimer = setTimeout(() => { pause(); changed(); }, activeUntil - now);
    idleTimer.unref();
    if (!wasActive) {
      session?.abort();
      clearInterval(timer);
      pending.clear();
      session = new AbortController();
      timer = setInterval(() => { if (active()) { refresh(); changed(); } }, interval);
      timer.unref();
      refresh();
      changed();
    }
  };

  const sync = () => {
    const statuses = runners.statuses();
    for (const { name, report } of statuses) {
      if (!report || report.platform === "android" || report.allowanceRequests) continue;
      for (const reading of report.allowances) {
        if (known(reading) && reading.readAt <= clock.now() && reading.readAt > (last.get(reading.program)?.reading.readAt ?? -1)) remember(name, reading);
      }
    }
    const machines = desktops(statuses);
    for (const id of programIds) {
      const previous = eligible.get(id) ?? [];
      const names = candidates(machines, id).map(({ name }) => name);
      eligible.set(id, names);
      if (failures.has(id) && names.some((name) => !previous.includes(name))) request(id);
    }
  };
  sync();
  const unsubscribe = runners.subscribe(sync);
  return {
    refresh, presence,
    readings: () => [...last.values()],
    update(id: ProgramId): AllowanceUpdate {
      if (!active()) return { state: "paused" };
      const failure = failures.get(id);
      if (failure) return failure;
      const reading = last.get(id)?.reading;
      if (!reading) return { state: "stale", reason: "never" };
      if (clock.now() - reading.readAt >= allowanceMaxAge) return { state: "stale", reason: "expired" };
      return { state: "current" };
    },
    close() { closed = true; unsubscribe(); pages.clear(); pause(); },
  };
}
