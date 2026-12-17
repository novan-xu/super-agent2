import { randomUUID } from "node:crypto";
import {
  defaultMachineLoadSettings,
  type MachineReply, type MachineRequest,
  type CancelCheck,
  type CheckReply,
  type HubToRunner,
  type Identity,
  type MachineReport,
  type MachineLoadSettings,
  type RunnerLimits,
  type MachineStatus,
  onBattery,
  protocolVersion,
  repositoryLocation,
  runnerCloseCodes,
  type RunnerToHub,
  type WorkDeferred,
  type RunCheck,
  type FetchAttachment,
  type LocalProjectTarget,
  type FlowArrival,
  type FlowWatch,
  type LocalProjectChangeRequest,
  type ProjectChangeResult,
  type ScaffoldResult,
  type ScaffoldTarget,
  type FilePart,
  type RunnerWorkEvent,
  type WorkHeld,
} from "@super-agent2/protocol";
import type { Machine, MachineStore } from "./machines.js";
import { monitorMachineLoad } from "./machine-load.js";
import type { StorageSettings } from "@super-agent2/protocol";

export interface RunnerConnection {
  send(message: HubToRunner): void;
  close(code: number, reason: string): void;
}

export interface RunnerLink {
  receive(message: RunnerToHub): void;
  closed(): void;
}

export type WorkMessageToRunner = Extract<HubToRunner, { readonly type: "work.start" | "work.task" | "work.sync" | "work.message" | "work.stop" | "work.file" | "work.attachment.part" }>;

export interface WorkLink {
  hello(machine: string, works: readonly WorkHeld[]): void;
  readyToDisconnect?(machine: string): boolean;
  deferred?(machine: string, message: WorkDeferred): void;
  event(machine: string, message: RunnerWorkEvent): void;
  part(machine: string, message: FilePart): void;
  attachment?(machine: string, message: FetchAttachment): void;
  closed(machine: string): void;
}

export interface Runners {
  bindChat?(receive: (machine: string, message: MachineReply) => void): void;
  sendChat?(machine: string, message: MachineRequest): boolean;
  bindChecks(receive: (machine: string, message: CheckReply) => void): () => void;
  sendCheck(machine: string, message: RunCheck | CancelCheck): boolean;
  bindWork(link: WorkLink): void;
  sendWork(machine: string, message: WorkMessageToRunner): boolean;
  unsupportedLocation(machine: string, repository: string): boolean;
  refreshAllowance(): number;
  refreshPrograms(machine?: string): Promise<{ name: string; report?: MachineReport; status: "refreshed" | "not reached" | "timed out" }[]>;
  recheckPrograms(machine?: string): void;
  onBattery(machine: string): boolean;
  report(machine: string): MachineReport | undefined;
  setAllowanceMode(machine: string, mode: Machine["allowanceMode"]): boolean;
  setStorage(machine: string, storage: StorageSettings): boolean;
  setLocalProjects(source: (machine: string) => LocalProjectTarget[]): void;
  setFlowWatches(source: (machine: string) => FlowWatch[], arrived: (machine: string, arrival: FlowArrival) => void): void;
  flowWatchesChanged(): void;
  scaffold(machine: string, project: ScaffoldTarget): Promise<ScaffoldResult | undefined>;
  changeProject(machine: string, project: LocalProjectTarget, change: LocalProjectChangeRequest): Promise<ProjectChangeResult | undefined>;
  setLoadSettings(settings: MachineLoadSettings): void;
  heavyJobs(): number;
  admit(identity: Identity, token: string | undefined): Machine | undefined;
  admitLocal(token: string | undefined): Machine | undefined;
  attach(machine: Machine, connection: RunnerConnection): RunnerLink;
  revoke(name: string): Machine | undefined;
  statuses(): MachineStatus[];
  sweep(): void;
  subscribe(listener: () => void): () => void;
  close(): void;
}

export interface RunnersOptions {
  readonly machines: MachineStore;
  readonly retiredFolders?: (machine: string) => number[];
  readonly lowSpace?: (machine: string, free: number, thresholdGiB: number) => void;
  readonly pollMilliseconds?: number;
  readonly version?: string;
  readonly now?: () => number;
  readonly allowanceFallbackMilliseconds?: number;
  readonly scaffoldMilliseconds?: number;
  readonly recheckMilliseconds?: number;
}

export const programRecheckInterval = 15 * 60 * 1000;

export const allowanceFallbackDelay = 2 * 60 * 1000;

interface Link {
  readonly machine: Machine;
  readonly connection: RunnerConnection;
  report: MachineReport | undefined;
  readonly load: ReturnType<typeof monitorMachineLoad>;
  allowanceMode: boolean | undefined;
}

const limitsOf = (settings: MachineLoadSettings): RunnerLimits => ({ type: "limits.set", lowPriority: settings.lowPriority, testWorkerPercent: settings.testWorkerPercent, heavyJobs: settings.heavyJobs });

const readsAllowance = (report: MachineReport | null | undefined): boolean => report !== undefined && report !== null && report.platform !== "win32" && report.platform !== "android";

export function createRunners(options: RunnersOptions): Runners {
  const { machines } = options;
  const links = new Map<string, Link>();
  let loadSettings = defaultMachineLoadSettings;
  const refreshes = new Map<string, { name: string; finish: (report?: MachineReport) => void }>();
  let work: WorkLink | undefined;
  let checks: ((machine: string, message: CheckReply) => void) | undefined;
  let localProjects: ((machine: string) => LocalProjectTarget[]) | undefined;
  const scaffolds = new Map<string, { name: string; finish: (result?: ScaffoldResult) => void }>();
  const changes = new Map<string, { name: string; finish: (result?: ProjectChangeResult) => void }>();
  let flowWatches: ((machine: string) => FlowWatch[]) | undefined;
  let arrivals: ((machine: string, arrival: FlowArrival) => void) | undefined;
  const sendStorage = (link: Link, settings: StorageSettings) => {
    const storage = link.report?.storage;
    if (!storage) return;
    const { cleanupEnabled, cleanupGiB, repositoryLocations, ...folders } = settings;
    const supported: StorageSettings = folders;
    if (storage.cleanup) Object.assign(supported, { cleanupEnabled, cleanupGiB });
    if (storage.repositoryLocations && repositoryLocations) supported.repositoryLocations = repositoryLocations;
    link.connection.send({ type: "storage.set", settings: supported });
  };
  const unsupportedLocation = (name: string, repository: string) =>
    links.get(name)?.report?.storage?.repositoryLocations === undefined &&
    repositoryLocation(machines.active(name)?.storage ?? {}, repository) !== undefined;
  const sendProjects = (link: Link) => {
    if (localProjects !== undefined && link.report?.localProjects !== undefined) link.connection.send({ type: "projects.set", projects: localProjects(link.machine.name) });
    if (flowWatches !== undefined && link.report?.localProjects !== undefined) link.connection.send({ type: "flow.watches", watches: flowWatches(link.machine.name) });
  };
  const tellWork = (body: (link: WorkLink) => void) => {
    if (work === undefined) {
      return;
    }
    try {
      body(work);
    } catch {
      return;
    }
  };
  const now = options.now ?? Date.now;
  const fallbackDelay = options.allowanceFallbackMilliseconds ?? allowanceFallbackDelay;
  const disabledReaders = new Set<string>();
  const readerSeenAt = new Map<string, number>();
  for (const machine of machines.list()) {
    if (machine.allowanceMode === "off") disabledReaders.add(machine.name);
    else if (machine.revokedAt === null && readsAllowance(machine.report) && machine.lastSeenAt !== null) readerSeenAt.set(machine.name, machine.lastSeenAt);
  }
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  let closing = false;
  const primary = (link: Link) => !disabledReaders.has(link.machine.name) && readsAllowance(link.report);
  const updateAllowanceMode = () => {
    clearTimeout(fallbackTimer);
    fallbackTimer = undefined;
    if (closing) return;
    const online = [...links.values()].some(primary);
    const remaining = Math.max(...readerSeenAt.values()) + fallbackDelay - now();
    for (const link of links.values()) {
      if (link.report === undefined) continue;
      const read = primary(link) || (link.report.platform === "win32" && !disabledReaders.has(link.machine.name) && !online && remaining <= 0);
      if (link.allowanceMode === read) continue;
      link.allowanceMode = read;
      link.connection.send({ type: "allowance.mode", read });
    }
    if (!online && remaining > 0) {
      fallbackTimer = setTimeout(updateAllowanceMode, Math.max(1000, remaining));
      fallbackTimer.unref();
    }
  };
  const left = (link: Link) => {
    if (primary(link)) readerSeenAt.set(link.machine.name, now());
    updateAllowanceMode();
  };
  let chat: ((machine: string, message: MachineReply) => void) | undefined;
  const listeners = new Set<() => void>();
  const announce = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        continue;
      }
    }
  };

  const drop = (link: Link, code: number, reason: string) => {
    if (links.get(link.machine.name) === link) {
      links.delete(link.machine.name);
      tellWork((bound) => bound.closed(link.machine.name));
      left(link);
    }
    link.connection.close(code, reason);
    announce();
  };

  const sweep = () => {
    for (const link of [...links.values()]) {
      const current = machines.active(link.machine.name);
      if (current === undefined || current.tokenHash !== link.machine.tokenHash) {
        drop(link, runnerCloseCodes.revoked, "revoked");
      }
    }
  };

  const timer = setInterval(() => {
    try {
      if (machines.changed()) {
        sweep();
        announce();
      }
    } catch {
      return;
    }
  }, options.pollMilliseconds ?? 1000);
  timer.unref();

  const statuses = (): MachineStatus[] =>
    machines
      .list()
      .filter((machine) => machine.revokedAt === null)
      .map((machine) => {
        const link = links.get(machine.name);
        const online = link?.report !== undefined;
        return {
          name: machine.name,
          online,
          createdAt: machine.createdAt,
          lastSeenAt: machine.lastSeenAt,
          report: link?.report ?? machine.report,
          ...(machine.allowanceMode === "off" ? { allowanceMode: machine.allowanceMode } : {}),
          ...(Object.keys(machine.storage).length === 0 ? {} : { storage: machine.storage }),
          ...(machine.system === null ? {} : { system: machine.system }),
          ...(machine.accessExpiresAt === null ? {} : { accessExpiresAt: machine.accessExpiresAt }),
        };
      });

  const rechecked = new Map<string, number>();
  const refreshPrograms = async (name?: string) => {
    const names = name === undefined ? statuses().map((status) => status.name) : [name];
    return Promise.all(names.map(async (machine) => {
      const link = links.get(machine);
      if (link?.report === undefined || onBattery(link.report)) return { name: machine, status: "not reached" as const };
      const id = randomUUID();
      return new Promise<{ name: string; report?: MachineReport; status: "refreshed" | "timed out" }>((resolve) => {
        const finish = (report?: MachineReport) => {
          clearTimeout(timer);
          refreshes.delete(id);
          resolve(report === undefined ? { name: machine, status: "timed out" } : { name: machine, status: "refreshed", report });
        };
        const timer = setTimeout(() => finish(), 30000);
        refreshes.set(id, { name: machine, finish });
        link.connection.send({ type: "programs.refresh", id });
      });
    }));
  };

  return {
    bindChat: (receive) => { chat = receive; },
    sendChat: (name, message) => {
      const link = links.get(name);
      if (!link?.report?.machineChat || machines.active(name)?.tokenHash !== link.machine.tokenHash) return false;
      link.connection.send(message);
      return true;
    },
    bindChecks: (receive) => {
      checks = receive;
      return () => { if (checks === receive) checks = undefined; };
    },
    sendCheck: (name, message) => {
      const link = links.get(name);
      if (link?.report?.repositoryChecks !== true || link.report.platform === "android") return false;
      if (message.type === "check.run" && unsupportedLocation(name, message.repository)) return false;
      link.connection.send(message);
      return true;
    },
    bindWork: (link) => {
      work = link;
    },
    unsupportedLocation,
    sendWork: (name, message) => {
      const link = links.get(name);
      if (link?.report === undefined) {
        return false;
      }
      link.connection.send(message);
      return true;
    },
    refreshAllowance: () => {
      let count = 0;
      for (const link of links.values()) {
        if (link.allowanceMode === true) { link.connection.send({ type: "allowance.refresh" }); count++; }
      }
      return count;
    },
    refreshPrograms,
    recheckPrograms: (name) => {
      for (const machine of name === undefined ? [...links.keys()] : [name]) {
        const report = links.get(machine)?.report;
        if (report === undefined || report.platform === "android") continue;
        const last = rechecked.get(machine);
        if (last !== undefined && now() - last < (options.recheckMilliseconds ?? programRecheckInterval)) continue;
        rechecked.set(machine, now());
        void refreshPrograms(machine);
      }
    },
    onBattery: (name) => onBattery(links.get(name)?.report ?? machines.active(name)?.report),
    report: (name) => links.get(name)?.report,
    setLoadSettings: (settings) => {
      if (JSON.stringify(settings) === JSON.stringify(loadSettings)) return;
      const previous = loadSettings;
      loadSettings = settings;
      for (const link of links.values()) link.load.reset();
      if (JSON.stringify(limitsOf(settings)) !== JSON.stringify(limitsOf(previous))) {
        for (const link of links.values()) if (link.report !== undefined) link.connection.send(limitsOf(settings));
      }
      announce();
    },
    heavyJobs: () => loadSettings.heavyJobs,
    scaffold: (machine, project) => {
      const link = links.get(machine);
      if (link?.report?.localProjectScaffold !== true) return Promise.resolve(undefined);
      const id = randomUUID();
      return new Promise<ScaffoldResult | undefined>((resolve) => {
        const finish = (result?: ScaffoldResult) => {
          clearTimeout(timer);
          scaffolds.delete(id);
          resolve(result);
        };
        const timer = setTimeout(() => finish(), options.scaffoldMilliseconds ?? 120_000);
        scaffolds.set(id, { name: machine, finish });
        link.connection.send({ type: "projects.scaffold", id, project });
      });
    },
    changeProject: (machine, project, change) => {
      const link = links.get(machine);
      if (link?.report?.localProjectChanges !== true) return Promise.resolve(undefined);
      const id = randomUUID();
      return new Promise<ProjectChangeResult | undefined>((resolve) => {
        const finish = (result?: ProjectChangeResult) => {
          clearTimeout(timer);
          changes.delete(id);
          resolve(result);
        };
        const timer = setTimeout(() => finish(), options.scaffoldMilliseconds ?? 120_000);
        changes.set(id, { name: machine, finish });
        link.connection.send({ type: "projects.change", id, project, change });
      });
    },
    setLocalProjects: (source) => {
      localProjects = source;
      for (const link of links.values()) sendProjects(link);
    },
    setFlowWatches: (source, arrived) => {
      flowWatches = source;
      arrivals = arrived;
      for (const link of links.values()) sendProjects(link);
    },
    flowWatchesChanged: () => {
      for (const link of links.values()) {
        if (flowWatches !== undefined && link.report?.localProjects !== undefined) link.connection.send({ type: "flow.watches", watches: flowWatches(link.machine.name) });
      }
    },
    setAllowanceMode: (name, mode) => {
      if (!machines.setAllowanceMode(name, mode)) return false;
      if (mode === "off") {
        disabledReaders.add(name);
        readerSeenAt.delete(name);
      } else disabledReaders.delete(name);
      updateAllowanceMode();
      announce();
      return true;
    },
    setStorage: (name, storage) => {
      if (!machines.setStorage(name, storage)) {
        return false;
      }
      const link = links.get(name);
      if (link) sendStorage(link, storage);
      announce();
      return true;
    },
    admit: (identity, token) => {
      if (identity.kind !== "service" || token === undefined) {
        return undefined;
      }
      const machine = machines.byToken(token);
      if (machine === undefined || machine.accessClientId !== identity.clientId) {
        return undefined;
      }
      return machine;
    },
    admitLocal: (token) => token === undefined ? undefined : machines.byToken(token),
    attach: (machine, connection) => {
      const previous = links.get(machine.name);
      if (previous !== undefined) {
        drop(previous, runnerCloseCodes.replaced, "replaced");
      }
      const previousReport = machines.active(machine.name)?.report;
      const link: Link = { machine, connection, report: undefined, load: monitorMachineLoad(now, previousReport?.load), allowanceMode: undefined };
      links.set(machine.name, link);
      let disconnecting = false;
      const finishDisconnect = () => {
        if (!disconnecting || !onBattery(link.report)) return;
        if (work?.readyToDisconnect?.(machine.name) === false) return;
        drop(link, 1000, "on battery");
      };
      return {
        receive: (message) => {
          if (links.get(machine.name) !== link) {
            return;
          }
          if (message.type === "hello" || message.type === "report") {
            if (machine.system === "android" && message.machine.platform !== "android") {
              drop(link, runnerCloseCodes.protocol, "Android registration requires an Android runner");
              return;
            }
            const first = link.report === undefined;
            const load = link.load.read(message.machine.load, loadSettings);
            const report = load === undefined ? message.machine : { ...message.machine, load };
            const cleanup = report.storage?.cleanup;
            const previous = (link.report ?? previousReport)?.storage?.cleanup;
            const request = cleanup?.running;
            const sendFolders = request !== undefined && link.report?.storage?.cleanup?.running !== request;
            link.report = report;
            machines.seen(machine.name, report);
            if (message.type === "report" && message.refreshId !== undefined) {
              const refresh = refreshes.get(message.refreshId);
              if (refresh?.name === machine.name) refresh.finish(report);
            }
            if (first) {
              connection.send({ type: "welcome", protocol: protocolVersion, name: machine.name, ...(options.version === undefined ? {} : { version: options.version }) });
              sendStorage(link, machines.active(machine.name)?.storage ?? {});
              link.connection.send(limitsOf(loadSettings));
              sendProjects(link);
            }
            if (report.platform === "darwin" || report.platform === "win32") {
              if (sendFolders && options.retiredFolders) {
                connection.send({ type: "storage.retired", run: request, tickets: options.retiredFolders(machine.name) });
              }
              const last = cleanup?.last;
              if (cleanup?.lowSince !== undefined && previous?.lowSince !== cleanup.lowSince && last?.after != null && last.after < last.thresholdGiB * 2 ** 30) {
                options.lowSpace?.(machine.name, last.after, last.thresholdGiB);
              }
            }
            updateAllowanceMode();
            if (message.type === "hello") {
              tellWork((bound) => bound.hello(machine.name, message.works));
            }
            announce();
            return;
          }
          if (message.type === "machine.event") { chat?.(machine.name, message); return; }
          if (message.type === "phone.disconnect") {
            if (!onBattery(link.report)) return;
            disconnecting = true;
            finishDisconnect();
            return;
          }
          if (message.type === "work.deferred") {
            tellWork((bound) => bound.deferred?.(machine.name, message));
            return;
          }
          if (message.type === "work.event") {
            tellWork((bound) => bound.event(machine.name, message));
            return;
          }
          if (message.type === "work.file.part") {
            tellWork((bound) => bound.part(machine.name, message));
            finishDisconnect();
            return;
          }
          if (message.type === "projects.scaffold.reply") {
            const pending = scaffolds.get(message.id);
            if (pending?.name === machine.name) pending.finish(message.result);
            return;
          }
          if (message.type === "projects.change.reply") {
            const pending = changes.get(message.id);
            if (pending?.name === machine.name) pending.finish(message.result);
            return;
          }
          if (message.type === "check.reply") {
            checks?.(machine.name, message);
            return;
          }
          if (message.type === "flow.arrival") {
            arrivals?.(machine.name, message);
            return;
          }
          tellWork((bound) => bound.attachment?.(machine.name, message));
        },
        closed: () => {
          if (links.get(machine.name) === link) {
            links.delete(machine.name);
            machines.seen(machine.name);
            tellWork((bound) => bound.closed(machine.name));
            left(link);
            for (const pending of [...scaffolds.values()]) if (pending.name === machine.name) pending.finish();
            for (const pending of [...changes.values()]) if (pending.name === machine.name) pending.finish();
          }
          announce();
        },
      };
    },
    revoke: (name) => {
      const machine = machines.revoke(name);
      sweep();
      announce();
      return machine;
    },
    statuses,
    sweep,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      closing = true;
      clearInterval(timer);
      clearTimeout(fallbackTimer);
      for (const refresh of refreshes.values()) refresh.finish();
      for (const pending of [...scaffolds.values()]) pending.finish();
      for (const pending of [...changes.values()]) pending.finish();
      listeners.clear();
      for (const link of [...links.values()]) {
        drop(link, runnerCloseCodes.closing, "hub closing");
      }
    },
  };
}
