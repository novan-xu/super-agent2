import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { repairExecutable, selfUpdateFolders, selfUpdateFor, selfUpdateLeftovers } from "./program-update-self.js";
import { repairPackage, replacePackage, sweepLeftovers } from "./program-update-npm.js";
import { failureReason, RestoreFailed, shortError } from "./program-restore.js";
import { gt, valid } from "semver";
import { defaultProgramAutoUpdate, type ProgramAutoUpdate, programCheckHours, type ProgramId, type ProgramReport, type ProgramUpdateChange, type ProgramUpdated, type ProgramUpdateEntry, type ProgramUpdates } from "@super-agent2/protocol";
import { type Attendance, unknownAttendance } from "./attendance.js";
import { AppReopened, type DesktopApp, type DesktopApps, newerVersion, unnamedRelease } from "./desktop-apps.js";
import type { ProgramHistoryStore } from "./program-history.js";
import { CaptureError, type Prober } from "./programs.js";

export { newerVersion, shortError };

const packages: Partial<Record<ProgramId, string>> = { codex: "@openai/codex", claude: "@anthropic-ai/claude-code", dsh: "@deepseek-ai/dsh" };

export function newer(installed: string, latest: string): boolean {
  const a = valid(installed.trim());
  const b = valid(latest.trim());
  return a !== null && b !== null && gt(b, a);
}

export async function npmPackageFor(path: string, root: string, name: string): Promise<string | undefined> {
  const folder = resolve(root, name);
  try {
    const target = await realpath(path);
    const realFolder = await realpath(folder);
    if (target === realFolder || target.startsWith(`${realFolder}${sep}`)) return folder;
    if (/\.cmd$/i.test(path)) {
      const text = await readFile(path, "utf8");
      const relative = name.replaceAll("/", "[\\\\/]");
      if (new RegExp(`node_modules[\\\\/]${relative}[\\\\/]`, "i").test(text) && resolve(dirname(path), "node_modules") === resolve(root)) return folder;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export interface ProgramUpdateSteps {
  check(program: ProgramReport): Promise<{ latest: string | null; channel?: string; install(): Promise<void> } | undefined>;
  repair?(programs: readonly ProgramReport[]): Promise<{ lines: readonly string[]; changed: boolean }>;
}

export function systemProgramUpdateSteps(prober: Prober, home = homedir()): ProgramUpdateSteps {
  const verify = async (executable: string) => {
    const output = await prober.capture(executable, ["--version"]);
    if (!/\b\d+\.\d+\.\d+\b/.test(output)) throw new Error("The updated program did not report a version");
  };
  const runs = (executable: string) => verify(executable).then(() => true, () => false);
  return {
    check: async (program) => {
      const name = packages[program.id];
      const npm = prober.find("npm");
      if (program.path === null) return undefined;
      if (name === undefined || npm === undefined) return selfUpdateFor(program, prober, home);
      const defaultRoot = (await prober.capture(npm, ["root", "--global"]).catch(() => "")).trim();
      let root = defaultRoot;
      if (root !== "") await repairPackage(resolve(root, name), runs);
      let folder = await npmPackageFor(program.path, root, name);
      if (folder === undefined) {
        const target = await realpath(program.path).catch(() => "");
        const marker = `${sep}node_modules${sep}${name.replaceAll("/", sep)}${sep}`;
        const index = target.lastIndexOf(marker);
        if (index >= 0) {
          root = target.slice(0, index + `${sep}node_modules`.length);
          folder = await npmPackageFor(program.path, root, name);
        }
      }
      if (folder === undefined) return selfUpdateFor(program, prober, home);
      await repairPackage(folder, runs);
      const latest = (await prober.capture(npm, ["view", `${name}@latest`, "version"])).trim();
      const packageFolder = folder;
      const prefix = process.platform === "win32" ? dirname(root) : dirname(dirname(root));
      return {
        latest,
        install: async () => {
          const executable = program.path;
          if (executable === null) throw new Error("program path is missing");
          await prober.settled?.(executable);
          await replacePackage({
            folder: packageFolder, executable, runs,
            install: async () => {
              try {
                await prober.capture(npm, ["install", "--global", "--prefix", prefix, `${name}@${latest}`], { stderr: true });
                await verify(executable);
              } catch (error) {
                await Promise.allSettled([prober.settled?.(npm), prober.settled?.(executable)]);
                throw installFailure(error);
              }
            },
          });
        },
      };
    },
    repair: async (programs) => {
      const lines: string[] = [];
      let changed = false;
      const attempt = async (what: string, repair: () => Promise<"restored" | "discarded" | undefined>) => {
        try {
          if (await repair() !== "restored") return;
          changed = true;
          lines.push(`Restored the previous version of ${what} after an update that did not finish`);
        } catch (error) {
          lines.push(`Could not restore ${what}: ${String(error)}`);
        }
      };
      const npm = prober.find("npm");
      const roots = new Set(programs.flatMap((program) => program.path === null ? [] : [
        resolve(dirname(program.path), "node_modules"),
        resolve(dirname(program.path), "..", "lib", "node_modules"),
      ]));
      const root = npm === undefined ? "" : (await prober.capture(npm, ["root", "--global"]).catch(() => "")).trim();
      if (root !== "") roots.add(resolve(root));
      for (const folder of roots) {
        for (const name of Object.values(packages)) {
          const installed = resolve(folder, name);
          await attempt(name, () => repairPackage(installed, runs));
          for (const removed of await sweepLeftovers(installed).catch(() => [])) lines.push(`Removed the leftover folder ${removed}`);
        }
      }
      for (const folder of selfUpdateFolders(programs, home)) {
        for (const executable of await selfUpdateLeftovers(folder)) await attempt(executable, () => repairExecutable(executable, runs));
      }
      return { lines, changed };
    },
  };
}

function installFailure(error: unknown): unknown {
  if (!(error instanceof CaptureError)) return error;
  const output = error.output
    .replaceAll(/(:\/\/)[^\s/@]+@/g, "$1***@")
    .replaceAll(/(_authToken|_auth|_password)=\S+/g, "$1=***")
    .trim().slice(-6_000);
  const code = /^npm (?:error|ERR!) code (\S+)/m.exec(output)?.[1];
  return new Error(`${code === undefined ? "" : `npm failed with ${code}: `}${error.message}${output === "" ? "" : `\n${output}`}`);
}

const engineNames: Record<ProgramId, string> = { codex: "Codex", claude: "Claude Code", dsh: "dsh", antigravity: "Antigravity CLI" };
const harnessChannel = "DeepSeek Harness Desktop";

async function bundledHarnessPath(apps: readonly DesktopApp[], programs: readonly ProgramReport[]) {
  const harness = apps.find((app) => app.program === "dsh" && app.source.kind === "mac");
  const path = programs.find((program) => program.installed && program.id === "dsh")?.path;
  if (!harness || !path) return undefined;
  const target = await realpath(path).catch(() => undefined);
  const bundle = await realpath(harness.location).catch(() => undefined);
  return bundle && target === join(bundle, "Contents", "Resources", "runtime", "cli", "bin", "dsh") ? path : undefined;
}

export function unrecognisedNote(program: ProgramReport): string {
  const where = `Unrecognised installation channel at ${program.path ?? "unknown path"}`;
  return program.id === "dsh" ? `${where}; if bundled with DeepSeek Harness Desktop, update through the desktop application` : `${where}; no verified safe updater`;
}

interface Job {
  readonly id: string | null;
  readonly automatic: boolean;
  readonly scheduled?: boolean;
  readonly cli: "none" | "installed";
  readonly apps: "all" | readonly ProgramId[];
  readonly quit: readonly ProgramId[];
}

export function createProgramUpdater(options: {
  steps: ProgramUpdateSteps;
  apps?: DesktopApps;
  automatic?: boolean;
  settings?: ProgramAutoUpdate | null;
  attendance?: () => Promise<Attendance>;
  history?: ProgramHistoryStore;
  unsupported?: string;
  busy(): number;
  report(): readonly ProgramReport[];
  reprobe(): Promise<void>;
  lock(active: boolean): void;
  changed(): void;
  log(line: string): void;
  now?: () => number;
  waitingMilliseconds?: number;
}) {
  const now = options.now ?? Date.now;
  const jobs: Job[] = [];
  let running: Promise<void> | undefined;
  let closed = false;
  let detecting: Promise<void> | undefined;
  let detected: DesktopApp[] = [];
  let bundledPath: string | undefined;
  const bundled = (program: ProgramReport) => program.id === "dsh" && program.path === bundledPath;
  let waitingTimer: ReturnType<typeof setTimeout> | undefined;
  const status: { state: ProgramUpdates["state"]; requested: string | null; finished: string | null; at: number | null } = { state: "idle", requested: null, finished: null, at: null };
  const entries = new Map<string, ProgramUpdateEntry>();
  const keyOf = (kind: ProgramUpdateEntry["kind"], program: ProgramId) => `${kind}:${program}`;
  let settings: ProgramAutoUpdate | null = options.settings === undefined ? defaultProgramAutoUpdate : options.settings;
  let checkWhenConfigured = false;
  let held = false;
  const pendingRecovery = new Set<ProgramId>();
  const askedToWait = new Set<ProgramId>();
  const refusedAt = new Map<ProgramId, number>();
  const past = options.history?.read();
  let checkedAt = past?.at ?? null;
  let changes: ProgramUpdateChange[] = past?.changes ?? [];
  const updated = new Map<string, ProgramUpdated>((past?.updated ?? []).map(({ kind, program, ...rest }) => [keyOf(kind, program), rest]));
  const remember = () => options.history?.write({
    at: checkedAt, changes,
    updated: [...updated].map(([key, value]) => {
      const [kind, program] = key.split(":") as [ProgramUpdateEntry["kind"], ProgramId];
      return { ...value, kind, program };
    }),
  });
  const allowed = (kind: ProgramUpdateEntry["kind"]) =>
    options.automatic !== false && options.unsupported === undefined && settings !== null && (kind === "cli" ? settings.cli : settings.apps);
  const attendance = async (): Promise<Attendance> => await options.attendance?.().catch(() => unknownAttendance) ?? unknownAttendance;
  const unattended = ({ idleMilliseconds, battery }: Attendance) =>
    !battery && settings?.openApps === "idle" && idleMilliseconds !== null && idleMilliseconds >= settings.idleMinutes * 60_000 && options.busy() === 0;
  const mayAsk = (program: ProgramId) => now() - (refusedAt.get(program) ?? -Infinity) >= programCheckHours * 60 * 60 * 1000;
  const recordUpdate = (kind: ProgramUpdateEntry["kind"], program: ProgramId, name: string, from: string | null, to: string | null, automatic: boolean) => {
    if (from === to) return;
    updated.set(keyOf(kind, program), { from, to, at: now(), automatic });
    if (automatic) changes = [...changes.filter((change) => change.kind !== kind || change.program !== program), { kind, program, name, from, to, at: now() }].slice(-16);
    remember();
  };
  const set = (kind: ProgramUpdateEntry["kind"], program: ProgramId, change: Partial<ProgramUpdateEntry>) => {
    const key = keyOf(kind, program);
    const previous = entries.get(key);
    if (previous === undefined) return;
    entries.set(key, { ...previous, ...change });
    options.changed();
  };
  const settle = (kind: ProgramUpdateEntry["kind"], program: ProgramId, change: Partial<ProgramUpdateEntry>) => {
    if (kind === "app" && change.state !== "waiting" && change.state !== "updating") askedToWait.delete(program);
    set(kind, program, { reason: null, ...change, at: now() });
  };
  const sync = () => {
    const seen = new Set<string>();
    for (const program of options.report()) {
      const key = keyOf("cli", program.id);
      if (!program.installed && !pendingRecovery.has(program.id) && entries.get(key)?.state !== "updating") continue;
      seen.add(key);
      const existing = entries.get(key);
      const previous = existing?.route === harnessChannel && !bundled(program) ? undefined : existing;
      const version = program.version;
      const route = program.update?.channel ?? previous?.route ?? null;
      entries.set(key, previous === undefined
        ? { kind: "cli", program: program.id, name: engineNames[program.id], version, available: null, state: options.unsupported === undefined ? "unchecked" : "unsupported", reason: options.unsupported ?? null, route, at: null }
        : { ...previous, version, route });
    }
    for (const app of detected) {
      const key = keyOf("app", app.program);
      seen.add(key);
      const previous = entries.get(key);
      const base = { kind: "app" as const, program: app.program, name: app.name, version: app.version, route: app.route, open: app.open };
      entries.set(key, previous === undefined
        ? { ...base, available: null, state: app.unsupported === undefined ? "unchecked" : "unsupported", reason: app.unsupported ?? null, at: null }
        : { ...previous, ...base, ...(app.unsupported === undefined || previous.state === "queued" || previous.state === "updating" ? {} : { state: "unsupported" as const, reason: app.unsupported }) });
    }
    for (const key of [...entries.keys()]) if (!seen.has(key)) entries.delete(key);
    const cli = entries.get(keyOf("cli", "dsh"));
    const desktop = entries.get(keyOf("app", "dsh"));
    if (cli && desktop && options.report().some(bundled)) {
      const { state, available, reason, at } = desktop;
      entries.set(keyOf("cli", "dsh"), { ...cli, route: harnessChannel, state, available, reason, at });
    }
  };
  const scheduleWaiting = () => {
    clearTimeout(waitingTimer);
    waitingTimer = undefined;
    if (closed || options.apps === undefined) return;
    if (!held && ![...entries.values()].some((entry) => entry.kind === "app" && entry.state === "waiting")) return;
    waitingTimer = setTimeout(() => { void refreshApps().then(() => run()); }, options.waitingMilliseconds ?? 5 * 60 * 1000);
    waitingTimer.unref?.();
  };
  const queueWaiting = async () => {
    const waiting = detected.filter((app) => entries.get(keyOf("app", app.program))?.state === "waiting");
    const closedNow = waiting.filter((app) => !app.open).map((app) => app.program);
    const asked = closedNow.filter((program) => askedToWait.has(program));
    if (asked.length > 0) jobs.push({ id: null, automatic: false, cli: "none", apps: asked, quit: [] });
    if (!allowed("app") && !held) return;
    const own = closedNow.filter((program) => !askedToWait.has(program));
    const open = settings?.openApps === "idle" ? waiting.filter((app) => app.open && mayAsk(app.program)).map((app) => app.program) : [];
    if (options.busy() > 0 || (own.length === 0 && open.length === 0 && !held)) return;
    const present = await attendance();
    if (present.battery) return;
    if (held) {
      held = false;
      check();
      return;
    }
    const ready = [...own, ...(unattended(present) ? open : [])];
    if (ready.length > 0) jobs.push({ id: null, automatic: true, cli: "none", apps: ready, quit: [] });
  };
  const check = () => {
    if (options.automatic === false) return;
    if (settings === null) {
      checkWhenConfigured = true;
      return;
    }
    jobs.push({ id: null, automatic: true, scheduled: true, cli: "installed", apps: "all", quit: [] });
    run();
  };
  const refreshApps = async () => {
    if (options.apps === undefined || closed) return;
    if (detecting !== undefined) return detecting;
    detecting = (async () => {
      try {
        detected = await options.apps!.detect();
        bundledPath = await bundledHarnessPath(detected, options.report());
      } catch (error) {
        options.log(`Could not list the desktop apps: ${shortError(error)}`);
      }
      sync();
      if (running === undefined) await queueWaiting();
      options.changed();
      scheduleWaiting();
    })().finally(() => { detecting = undefined; });
    return detecting;
  };
  const updateCli = async (program: ProgramReport, automatic: boolean) => {
    settle("cli", program.id, { state: "updating", at: null });
    try {
      const update = await options.steps.check(program);
      pendingRecovery.delete(program.id);
      if (update === undefined) {
        settle("cli", program.id, { state: "unsupported", reason: unrecognisedNote(program), route: null });
        return;
      }
      const route = update.channel ?? "npm";
      options.log(`${program.id} update channel: ${route}`);
      if (program.version === null) {
        settle("cli", program.id, { state: "unsupported", reason: "The installed version could not be read", route, available: update.latest });
        return;
      }
      if (update.latest !== null && !newer(program.version, update.latest)) {
        settle("cli", program.id, { state: "current", route, available: update.latest });
        return;
      }
      options.log(`Updating ${program.id} from ${program.version} to ${update.latest ?? "vendor stable"}`);
      try {
        await update.install();
        await options.reprobe().catch((error: unknown) => options.log(`Could not recheck ${program.id} after its update: ${shortError(error)}`));
        const version = options.report().find((entry) => entry.id === program.id)?.version ?? null;
        options.log(`Updated ${program.id} from ${program.version} to ${version ?? "unknown"}`);
        recordUpdate("cli", program.id, engineNames[program.id], program.version, version, automatic);
        settle("cli", program.id, { state: version === program.version ? "current" : "updated", version, route, available: update.latest ?? version });
      } catch (error) {
        options.log(`Updating ${program.id} from ${program.version} to ${update.latest ?? "vendor stable"} failed: ${String(error)}`);
        if (error instanceof RestoreFailed) pendingRecovery.add(program.id);
        await options.reprobe().catch(() => undefined);
        settle("cli", program.id, { state: "failed", reason: failureReason(error), route, available: update.latest });
      }
    } catch (error) {
      if (error instanceof RestoreFailed) pendingRecovery.add(program.id);
      options.log(`Checking ${program.id} for updates failed: ${String(error)}`);
      settle("cli", program.id, { state: "failed", reason: error instanceof RestoreFailed ? failureReason(error) : `Could not check for an update: ${shortError(error)}` });
    }
  };
  const refusal = (app: DesktopApp) => `${app.name} did not quit and was left running`;
  const updateApp = async (app: DesktopApp, quit: boolean, automatic: boolean): Promise<boolean> => {
    const apps = options.apps!;
    if (app.unsupported !== undefined) {
      settle("app", app.program, { state: "unsupported", reason: app.unsupported });
      return false;
    }
    const route = apps.route(app);
    if (route === undefined) {
      settle("app", app.program, { state: "unsupported", reason: "No verified update route for this installation" });
      return false;
    }
    settle("app", app.program, { state: "updating", at: null });
    let release: Awaited<ReturnType<typeof route.latest>>;
    try {
      release = await route.latest();
    } catch (error) {
      settle("app", app.program, { state: "failed", reason: `Could not check for an update: ${shortError(error)}` });
      return false;
    }
    if (release === null) {
      settle("app", app.program, { state: "unsupported", reason: "The update source did not name a version" });
      return false;
    }
    const latest = release === unnamedRelease ? null : release;
    if (latest !== null && app.version !== null && !newerVersion(app.version, latest)) {
      settle("app", app.program, { state: "current", available: latest });
      return false;
    }
    let reopen = false;
    if (app.open) {
      if (!automatic) askedToWait.add(app.program);
      if (!quit && !(automatic && settings?.openApps === "idle" && mayAsk(app.program) && unattended(await attendance()))) {
        const refused = mayAsk(app.program) ? null : refusal(app);
        settle("app", app.program, { state: "waiting", available: latest, reason: refused });
        return false;
      }
      options.log(`Asking ${app.name} to quit before updating it`);
      if (!await apps.quit(app).catch(() => false)) {
        refusedAt.set(app.program, now());
        settle("app", app.program, { state: "waiting", available: latest, reason: refusal(app) });
        return false;
      }
      refusedAt.delete(app.program);
      reopen = true;
    }
    options.log(`Updating ${app.name} from ${app.version ?? "unknown"} to ${latest ?? "the newer version"} through ${app.route ?? "its route"}`);
    try {
      await route.install();
      detected = await apps.detect().catch(() => detected);
      sync();
      const version = detected.find((item) => item.program === app.program)?.version ?? null;
      options.log(`Updated ${app.name} to ${version ?? "unknown"}`);
      recordUpdate("app", app.program, app.name, app.version, version, automatic);
      settle("app", app.program, { state: "updated", version, available: latest ?? version });
      return true;
    } catch (error) {
      if (error instanceof AppReopened) {
        options.log(error.message);
        if (!automatic) askedToWait.add(app.program);
        settle("app", app.program, { state: "waiting", available: latest });
        return false;
      }
      options.log(`Updating ${app.name} failed: ${String(error)}`);
      settle("app", app.program, { state: "failed", available: latest, reason: failureReason(error) });
      return false;
    } finally {
      if (reopen) await apps.start(app).catch((error: unknown) => options.log(`Could not reopen ${app.name}: ${shortError(error)}`));
    }
  };
  const targets = (job: Pick<Job, "cli" | "apps">) => ({
    cli: job.cli === "none" ? [] : options.report().filter((program) => program.installed && !bundled(program)).map((program) => program.id),
    apps: options.apps === undefined ? [] : detected.filter((app) => job.apps === "all" || job.apps.includes(app.program)).map((app) => app.program),
  });
  const combined = (from: readonly Job[]): Pick<Job, "cli" | "apps"> => ({
    cli: from.some((job) => job.cli === "installed") ? "installed" : "none",
    apps: from.some((job) => job.apps === "all") ? "all" : [...new Set(from.flatMap((job) => job.apps === "all" ? [] : job.apps))],
  });
  const markQueued = (job: Job) => {
    if (job.id === null) return;
    const { cli, apps } = targets(job);
    for (const id of cli) set("cli", id, { state: "queued", reason: null });
    for (const id of apps) {
      const entry = entries.get(keyOf("app", id));
      if (entry !== undefined && entry.state !== "updating") set("app", id, { state: "queued", reason: null });
    }
  };
  const run = () => {
    if (closed || jobs.length === 0 || running !== undefined) return;
    if (options.unsupported !== undefined) {
      const ids = jobs.splice(0).map((job) => job.id).filter((id) => id !== null);
      sync();
      for (const entry of entries.values()) settle(entry.kind, entry.program, { state: "unsupported", reason: options.unsupported });
      if (ids.length > 0) Object.assign(status, { state: "idle", finished: ids.at(-1)!, at: now() });
      options.changed();
      return;
    }
    if (options.busy() > 0) {
      if (jobs.some((job) => job.id !== null) && status.state !== "queued") {
        status.state = "queued";
        options.changed();
      }
      return;
    }
    const taken = jobs.splice(0).map((job): Job => job.automatic
      ? { ...job, cli: allowed("cli") ? job.cli : "none", apps: allowed("app") ? job.apps : [] } : job)
      .filter((job) => job.cli === "installed" || job.apps === "all" || job.apps.length > 0);
    if (taken.length === 0) return;
    const ids = taken.map((job) => job.id).filter((id) => id !== null);
    const requested = taken.filter((job) => !job.automatic);
    const quit = new Set(taken.flatMap((job) => job.quit));
    options.lock(true);
    status.state = "running";
    options.changed();
    running = (async () => {
      if (requested.length < taken.length) {
        const wasHeld = held;
        held = (await attendance()).battery;
        if (held && !wasHeld) options.log("On battery, automatic program updates wait for external power");
      }
      const active = held ? requested : taken;
      if (active.length === 0) return;
      const { cli, apps } = combined(active);
      if (options.apps !== undefined && (apps === "all" || apps.length > 0 || options.report().some((entry) => entry.id === "dsh" && entry.installed))) await refreshApps();
      else sync();
      if (cli === "installed" && options.steps.repair !== undefined) {
        const repaired = await options.steps.repair(options.report()).catch((error: unknown) => ({ lines: [`Could not repair an earlier program update: ${shortError(error)}`], changed: false }));
        for (const line of repaired.lines) options.log(line);
        if (repaired.changed) {
          await options.reprobe().catch((error: unknown) => options.log(`Could not recheck the programs after the repair: ${shortError(error)}`));
          sync();
        }
      }
      if (!held && taken.some((job) => job.scheduled)) changes = [];
      for (const job of requested) markQueued(job);
      const chosen = targets({ cli, apps });
      const asked = targets(combined(requested));
      for (const id of chosen.cli) {
        if (closed) break;
        const automatic = !asked.cli.includes(id);
        if (automatic && !allowed("cli")) continue;
        const program = options.report().find((entry) => entry.id === id);
        if (program !== undefined) await updateCli(program, automatic);
      }
      let reprobe = false;
      for (const id of chosen.apps) {
        if (closed) break;
        const automatic = !asked.apps.includes(id);
        if (automatic && !allowed("app")) continue;
        const app = detected.find((entry) => entry.program === id);
        if (app !== undefined && await updateApp(app, quit.has(id), automatic)) reprobe = true;
      }
      if (reprobe) await options.reprobe().catch((error: unknown) => options.log(`Could not recheck the programs after the app updates: ${shortError(error)}`));
      sync();
      if (!held && !closed && taken.some((job) => job.scheduled)) {
        checkedAt = now();
        remember();
      }
    })().catch((error: unknown) => options.log(`Updating programs failed: ${shortError(error)}`)).finally(() => {
      running = undefined;
      status.state = "idle";
      if (ids.length > 0) Object.assign(status, { finished: ids.at(-1)!, at: now() });
      options.lock(false);
      options.changed();
      scheduleWaiting();
      run();
    });
  };
  const request = (id: string, quitApps?: readonly ProgramId[]) => {
    status.requested = id;
    const job: Job = quitApps === undefined || quitApps.length === 0
      ? { id, automatic: false, cli: "installed", apps: "all", quit: [] }
      : { id, automatic: false, cli: "none", apps: quitApps, quit: quitApps };
    jobs.push(job);
    sync();
    markQueued(job);
    options.changed();
    run();
  };
  const configure = (next: ProgramAutoUpdate) => {
    const previous = settings;
    settings = next;
    if (options.automatic === false) return;
    if (!next.apps) {
      for (const entry of entries.values()) {
        if (entry.kind === "app" && entry.state === "waiting" && !askedToWait.has(entry.program)) set("app", entry.program, { state: "unchecked", reason: null });
      }
    }
    if (!next.cli && !next.apps) held = false;
    if (previous === null ? checkWhenConfigured : (next.cli && !previous.cli) || (next.apps && !previous.apps)) {
      checkWhenConfigured = false;
      check();
    }
    options.changed();
  };
  return {
    check,
    configure,
    request,
    detect: () => refreshApps().then(() => run()),
    changed: () => run(),
    report: (): ProgramUpdates => {
      sync();
      return {
        ...status,
        entries: [...entries.values()].slice(0, 16).map((entry) => {
          const last = updated.get(keyOf(entry.kind, entry.program));
          return last === undefined ? entry : { ...entry, updated: last };
        }),
        ...(options.unsupported === undefined ? { automatic: { disabled: options.automatic === false, battery: held, at: checkedAt, changes } } : {}),
      };
    },
    close: async () => {
      closed = true;
      clearTimeout(waitingTimer);
      await detecting;
      await running;
    },
    settled: async () => {
      while (running !== undefined || detecting !== undefined) {
        await detecting;
        await running;
      }
    },
  };
}
