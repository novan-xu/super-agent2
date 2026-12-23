import { cp, lstat, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { selfUpdateFor } from "./program-update-self.js";
import { gt, valid } from "semver";
import type { ProgramId, ProgramReport, ProgramUpdateEntry, ProgramUpdates } from "@super-agent2/protocol";
import type { DesktopApp, DesktopApps } from "./desktop-apps.js";
import type { Prober } from "./programs.js";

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
}

export function systemProgramUpdateSteps(prober: Prober): ProgramUpdateSteps {
  return {
    check: async (program) => {
      const name = packages[program.id];
      const npm = prober.find("npm");
      if (program.path === null) return undefined;
      if (name === undefined || npm === undefined) return selfUpdateFor(program, prober);
      const defaultRoot = (await prober.capture(npm, ["root", "--global"]).catch(() => "")).trim();
      let root = defaultRoot;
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
      if (folder === undefined) return selfUpdateFor(program, prober);
      const latest = (await prober.capture(npm, ["view", `${name}@latest`, "version"])).trim();
      const packageFolder = folder;
      const prefix = process.platform === "win32" ? dirname(root) : dirname(dirname(root));
      return {
        latest,
        install: async () => {
          const backup = await mkdtemp(join(tmpdir(), "sa2-program-"));
          try {
            await cp(packageFolder, join(backup, "package"), { recursive: true, dereference: false });
            const executable = program.path;
            if (executable === null) throw new Error("program path is missing");
            const shims = /\.cmd$/i.test(executable)
              ? [executable, executable.slice(0, -4), `${executable.slice(0, -4)}.ps1`]
              : [executable];
            const present: boolean[] = [];
            for (const [index, shim] of shims.entries()) {
              let exists = true;
              try {
                await lstat(shim);
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
                exists = false;
              }
              present.push(exists);
              if (exists) await cp(shim, join(backup, `executable-${index}`), { dereference: false, verbatimSymlinks: true });
            }
            try {
              await prober.capture(npm, ["install", "--global", "--prefix", prefix, `${name}@${latest}`]);
            } catch (error) {
              await rm(packageFolder, { recursive: true, force: true });
              await cp(join(backup, "package"), packageFolder, { recursive: true, dereference: false });
              for (const [index, shim] of shims.entries()) {
                await rm(shim, { force: true });
                if (present[index]) await cp(join(backup, `executable-${index}`), shim, { dereference: false, verbatimSymlinks: true });
              }
              throw error;
            }
          } finally {
            await rm(backup, { recursive: true, force: true });
          }
        },
      };
    },
  };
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

export function shortError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part !== "") ?? "unknown error";
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

export function unrecognisedNote(program: ProgramReport): string {
  const where = `Unrecognised installation channel at ${program.path ?? "unknown path"}`;
  return program.id === "dsh" ? `${where}; if bundled with DeepSeek Harness Desktop, update through the desktop application` : `${where}; no verified safe updater`;
}

interface Job {
  readonly id: string | null;
  readonly cli: "none" | "installed";
  readonly apps: "all" | readonly ProgramId[];
  readonly quit: readonly ProgramId[];
}

export function createProgramUpdater(options: {
  steps: ProgramUpdateSteps;
  apps?: DesktopApps;
  automatic?: boolean;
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
  const set = (kind: ProgramUpdateEntry["kind"], program: ProgramId, change: Partial<ProgramUpdateEntry>) => {
    const key = keyOf(kind, program);
    const previous = entries.get(key);
    if (previous === undefined) return;
    entries.set(key, { ...previous, ...change });
    options.changed();
  };
  const settle = (kind: ProgramUpdateEntry["kind"], program: ProgramId, change: Partial<ProgramUpdateEntry>) =>
    set(kind, program, { reason: null, ...change, at: now() });
  const sync = () => {
    const seen = new Set<string>();
    for (const program of options.report()) {
      if (!program.installed) continue;
      const key = keyOf("cli", program.id);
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
    if (![...entries.values()].some((entry) => entry.kind === "app" && entry.state === "waiting")) return;
    waitingTimer = setTimeout(() => { void refreshApps().then(() => run()); }, options.waitingMilliseconds ?? 5 * 60 * 1000);
    waitingTimer.unref?.();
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
      const closedNow = detected.filter((app) => !app.open && entries.get(keyOf("app", app.program))?.state === "waiting").map((app) => app.program);
      if (closedNow.length > 0 && running === undefined) jobs.push({ id: null, cli: "none", apps: closedNow, quit: [] });
      options.changed();
      scheduleWaiting();
    })().finally(() => { detecting = undefined; });
    return detecting;
  };
  const updateCli = async (program: ProgramReport) => {
    settle("cli", program.id, { state: "updating", at: null });
    try {
      const update = await options.steps.check(program);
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
        await options.reprobe();
        const version = options.report().find((entry) => entry.id === program.id)?.version ?? null;
        options.log(`Updated ${program.id} from ${program.version} to ${version ?? "unknown"}`);
        settle("cli", program.id, { state: version === program.version ? "current" : "updated", version, route, available: update.latest ?? version });
      } catch (error) {
        options.log(`Updating ${program.id} from ${program.version} to ${update.latest ?? "vendor stable"} failed: ${String(error)}`);
        await options.reprobe().catch(() => undefined);
        settle("cli", program.id, { state: "failed", reason: `${shortError(error)}; the previous version was kept`, route, available: update.latest });
      }
    } catch (error) {
      options.log(`Checking ${program.id} for updates failed: ${String(error)}`);
      settle("cli", program.id, { state: "failed", reason: `Could not check for an update: ${shortError(error)}` });
    }
  };
  const updateApp = async (app: DesktopApp, quit: boolean): Promise<boolean> => {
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
    let latest: string | null;
    try {
      latest = await route.latest();
    } catch (error) {
      settle("app", app.program, { state: "failed", reason: `Could not check for an update: ${shortError(error)}` });
      return false;
    }
    if (latest === null) {
      settle("app", app.program, { state: "unsupported", reason: "The update source did not name a version" });
      return false;
    }
    if (app.version !== null && !newerVersion(app.version, latest)) {
      settle("app", app.program, { state: "current", available: latest });
      return false;
    }
    let reopen = false;
    if (app.open) {
      if (!quit) {
        settle("app", app.program, { state: "waiting", available: latest });
        return false;
      }
      options.log(`Asking ${app.name} to quit before updating it`);
      if (!await apps.quit(app).catch(() => false)) {
        settle("app", app.program, { state: "waiting", available: latest, reason: `${app.name} did not quit and was left running` });
        return false;
      }
      reopen = true;
    }
    options.log(`Updating ${app.name} from ${app.version ?? "unknown"} to ${latest} through ${app.route ?? "its route"}`);
    try {
      await route.install();
      detected = await apps.detect().catch(() => detected);
      sync();
      const version = detected.find((item) => item.program === app.program)?.version ?? null;
      options.log(`Updated ${app.name} to ${version ?? "unknown"}`);
      settle("app", app.program, { state: "updated", version, available: latest });
      return true;
    } catch (error) {
      options.log(`Updating ${app.name} failed: ${String(error)}`);
      settle("app", app.program, { state: "failed", available: latest, reason: `${shortError(error)}; the previous version was kept` });
      return false;
    } finally {
      if (reopen) await apps.start(app).catch((error: unknown) => options.log(`Could not reopen ${app.name}: ${shortError(error)}`));
    }
  };
  const targets = (job: Job) => ({
    cli: job.cli === "none" ? [] : options.report().filter((program) => program.installed && !bundled(program)).map((program) => program.id),
    apps: options.apps === undefined ? [] : detected.filter((app) => job.apps === "all" || job.apps.includes(app.program)).map((app) => app.program),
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
    const taken = jobs.splice(0);
    const ids = taken.map((job) => job.id).filter((id) => id !== null);
    const cli = taken.some((job) => job.cli === "installed") ? "installed" : "none";
    const apps = taken.some((job) => job.apps === "all") ? "all" as const : [...new Set(taken.flatMap((job) => job.apps === "all" ? [] : job.apps))];
    const quit = new Set(taken.flatMap((job) => job.quit));
    const job: Job = { id: ids.at(-1) ?? null, cli, apps, quit: [...quit] };
    options.lock(true);
    status.state = "running";
    options.changed();
    running = (async () => {
      if (options.apps && (apps === "all" || apps.length > 0 || options.report().some((entry) => entry.id === "dsh" && entry.installed))) await refreshApps();
      else sync();
      markQueued(job);
      const chosen = targets(job);
      for (const id of chosen.cli) {
        if (closed) break;
        const program = options.report().find((entry) => entry.id === id);
        if (program !== undefined) await updateCli(program);
      }
      let reprobe = false;
      for (const id of chosen.apps) {
        if (closed) break;
        const app = detected.find((entry) => entry.program === id);
        if (app !== undefined && await updateApp(app, quit.has(id))) reprobe = true;
      }
      if (reprobe) await options.reprobe().catch((error: unknown) => options.log(`Could not recheck the programs after the app updates: ${shortError(error)}`));
      sync();
    })().catch((error: unknown) => options.log(`Updating programs failed: ${shortError(error)}`)).finally(() => {
      running = undefined;
      status.state = "idle";
      status.at = now();
      if (ids.length > 0) status.finished = ids.at(-1)!;
      options.lock(false);
      options.changed();
      scheduleWaiting();
      run();
    });
  };
  const request = (id: string, quitApps?: readonly ProgramId[]) => {
    status.requested = id;
    const job: Job = quitApps === undefined || quitApps.length === 0
      ? { id, cli: "installed", apps: "all", quit: [] }
      : { id, cli: "none", apps: quitApps, quit: quitApps };
    jobs.push(job);
    sync();
    markQueued(job);
    options.changed();
    run();
  };
  return {
    check: () => {
      if (options.automatic === false) return;
      jobs.push({ id: null, cli: "installed", apps: [], quit: [] });
      run();
    },
    request,
    detect: () => refreshApps().then(() => run()),
    changed: () => run(),
    report: (): ProgramUpdates => {
      sync();
      return { ...status, entries: [...entries.values()].slice(0, 16) };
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

export function newerVersion(installed: string, latest: string): boolean {
  if (valid(installed) && valid(latest)) return newer(installed, latest);
  const parse = (value: string) => /^\d+(?:\.\d+)*$/.test(value.trim()) ? value.trim().split(".").map(Number) : undefined;
  const a = parse(installed);
  const b = parse(latest);
  if (a === undefined || b === undefined) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const difference = (b[i] ?? 0) - (a[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}
