import { createResident } from "./machine-chat.js";
import { join } from "node:path";
import { applyLoadLimits } from "@super-agent2/programs";
import { accessClientIdHeader, accessClientSecretHeader, type ReadAllowance, defaultMachineLoadSettings, type MachineLoad, noProgramsReason, programCheckHours, type ProgramId, programIsConfigured, type ProgramReport, type ProgramsProbe, runnerTokenHeader } from "@super-agent2/protocol";
import type { PhoneAdmissionOptions, startPhoneAdmission } from "./phone-admission.js";
import { createFolderWatches } from "./folder-watch.js";
import { readAllowance } from "./allowance.js";
import { createChecks } from "./checks.js";
import { createHeavyJobs } from "./heavy-jobs.js";
import { programSignedIn } from "./sign-in.js";
import { loadConfig, readSettingsFile, type RunnerFiles } from "./config.js";
import { createLedger } from "./ledger.js";
import { type Connect, createRunnerLink, type LinkEvent, type RunnerLink } from "./link.js";
import { penLocation } from "./pen-desktop.js";
import { probePhones } from "./usb-phone.js";
import { machineReport } from "./machine.js";
import { createLoadSampler, loadChanged, loadSampleInterval } from "./machine-load.js";
import { inspectPrograms, type Prober, programDefinitions, systemProber } from "./programs.js";
import { createProbeLog, describeProbe, retryBaseMilliseconds, retryDelay, settlePrograms, signedInAgain, signedOutPrograms, signInRecheckMilliseconds } from "./program-registry.js";
import { createProgramUpdater, systemProgramUpdateSteps, type ProgramUpdateSteps } from "./program-update.js";
import { type Attendance, createAttendance } from "./attendance.js";
import { createDesktopApps, type DesktopApps, systemAppSystem } from "./desktop-apps.js";
import { programHistoryFile } from "./program-history.js";
import { createUpdater, systemSteps, type Updater, type UpdateSteps } from "./update.js";
import { createCleanup } from "./cleanup-schedule.js";
import type { CleanupSystem } from "./cleanup-system.js";
import { MachineStorage } from "./storage.js";
import { createLocalProjectReaches, type PathProbe, systemDeclaredReader, systemPathProbe } from "./local-projects.js";
import { changeLocalProject, scaffoldLocalProject } from "./local-project-scaffold.js";
import { createWorks, type WorkMessage, type Works, type WorksOptions } from "./works.js";
import { explain } from "./update-reason.js";

export interface RunnerServiceOptions {
  readonly checkSignIn?: boolean;
  readonly cleanup?: CleanupSystem;
  readonly tokenOnly?: boolean;
  readonly files: RunnerFiles;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly log: (line: string) => void;
  readonly prober?: Prober;
  readonly platform?: NodeJS.Platform;
  readonly connect?: Connect;
  readonly retryDelay?: (attempt: number) => number;
  readonly reprobeMilliseconds?: number;
  readonly retryProbeMilliseconds?: number;
  readonly probePhones?: typeof probePhones;
  readonly sampleLoad?: () => Promise<MachineLoad>;
  readonly now?: () => number;
  readonly work?: Partial<Pick<WorksOptions, "adapters" | "findProgram" | "run" | "remote" | "readPullRequest" | "localBuild">>;
  readonly mainPath?: string;
  readonly version?: string;
  readonly supervised?: boolean;
  readonly restart?: () => void;
  readonly confirmed?: () => void;
  readonly updateSteps?: UpdateSteps;
  readonly programUpdateSteps?: ProgramUpdateSteps;
  readonly desktopApps?: DesktopApps | null;
  readonly attendance?: () => Promise<Attendance>;
  readonly phone?: Pick<PhoneAdmissionOptions, "groups" | "listen">;
  readonly pathProbe?: PathProbe;
  readonly probeTimeout?: number;
}

export interface RunnerService {
  readonly link: RunnerLink;
  readonly works: Works;
  readonly updater: Updater | undefined;
  readonly probed: Promise<void>;
  close(): Promise<void>;
}

function describe(event: LinkEvent): string {
  switch (event.type) {
    case "connecting":
      return `Connecting to ${event.url}`;
    case "connected":
      return `Connected to the hub as ${event.name}${event.version === undefined ? "" : `, which runs ${event.version.slice(0, 7)}`}`;
    case "refused":
      return `The hub refused the connection (HTTP ${event.status})`;
    case "closed":
      return `The connection closed (${event.code}${event.reason === "" ? "" : ` ${event.reason}`}); work goes on, and is synced again when the hub is back`;
    case "ignored":
      return `The hub sent a message of a kind this runner does not know (${event.kind}); it is ignored until the runner moves to the hub's version`;
    case "retrying":
      return `Connecting again in ${Math.round(event.delay / 1000)} s`;
  }
}

export async function startRunnerService(options: RunnerServiceOptions): Promise<RunnerService | undefined> {
  const { files, log } = options;
  const platform = options.platform ?? process.platform;
  const settings = readSettingsFile(files.settings);
  if (settings === undefined) {
    log(`There are no settings in ${files.settings}; run the setup first.`);
    return undefined;
  }
  const loaded = loadConfig(settings, options.tokenOnly, platform);
  if (!loaded.ok) {
    log(`The settings in ${files.settings} are not usable:`);
    for (const problem of loaded.problems) {
      log(`  ${problem}`);
    }
    return undefined;
  }
  const { config } = loaded;
  const storage = new MachineStorage(files.home, config.storage ?? {}, platform, log, options.probeTimeout, options.environment);
  let storageReport = storage.initialReport();
  let storageReading = 0;
  const refreshStorage = () => {
    void cleanup?.refresh();
    const reading = ++storageReading;
    void storage.report().then((current) => {
      if (reading === storageReading && JSON.stringify(current) !== JSON.stringify(storageReport)) {
        storageReport = current;
        bound?.update();
      }
    });
  };
  const localProjects = createLocalProjectReaches({ platform, probe: options.pathProbe ?? systemPathProbe(), ...(options.pathProbe === undefined ? { declared: systemDeclaredReader() } : {}), changed: () => bound?.update(), log });
  const folderWatches = platform === "android" ? undefined : createFolderWatches({
    file: join(files.home, "flow-watches.json"), platform, log,
    send: (message) => bound?.send(message),
    connected: () => bound?.connected() === true,
  });
  const heavy = createHeavyJobs(defaultMachineLoadSettings.heavyJobs);
  applyLoadLimits(defaultMachineLoadSettings);
  const ledger = createLedger({ path: files.running });
  let programs: ProgramReport[] = [];
  let programsProbe: ProgramsProbe | undefined;
  let closed = false;
  let bound: RunnerLink | undefined;
  let updater: Updater | undefined;
  let programUpdater: ReturnType<typeof createProgramUpdater> | undefined;
  let updatingPrograms = false;
  let load: MachineLoad = { cpuPercent: null, ownCpuPercent: null, gpuPercent: null, sampledAt: Date.now() };
  let ready = false;
  let phone: Awaited<ReturnType<typeof startPhoneAdmission>> | undefined;
  const onBattery = () => phone?.reason() === "battery";
  let powerChanged: (() => void) | undefined;
  const changed = () => {
    powerChanged?.();
    bound?.update();
    updater?.changed();
    programUpdater?.changed();
  };
  if (platform === "android") {
    const { startPhoneAdmission } = await import("./phone-admission.js");
    phone = await startPhoneAdmission({
      home: files.home, log, changed, now: options.now,
      jobs: () => ready ? works.jobs() : [],
      updating: () => !ready || updatingPrograms,
      stop: (jobId) => ready && works.stopOnPhone(jobId),
      ...options.phone,
    });
  }
  const leftovers = await ledger.cleanup().catch(async (error: unknown) => {
    await phone?.close();
    throw error;
  });
  if (leftovers.length > 0) {
    log(`Stopped ${leftovers.length} process tree(s) left running by an earlier runner: ${leftovers.join(", ")}`);
  }
  const queued: WorkMessage[] = [];
  let projectJobs = 0;
  const waitingProjects: (() => void)[] = [];
  const startProject = (job: () => Promise<void>) => {
    if (cleaning()) {
      waitingProjects.push(() => startProject(job));
      return;
    }
    projectJobs++;
    void job().catch((error: unknown) => log(`Local project change failed: ${String(error)}`)).finally(() => { projectJobs--; });
  };
  let phones: Awaited<ReturnType<typeof probePhones>>;
  let readingPhones: Promise<void> | undefined;
  const refreshPhones = async () => {
    if (phone || closed) return;
    const reading = (options.probePhones ?? probePhones)(platform, options.environment).then((devices) => {
      if (readingPhones !== reading || closed) return;
      readingPhones = undefined;
      if (JSON.stringify(phones) !== JSON.stringify(devices)) {
        phones = devices;
        bound?.update();
      }
    });
    readingPhones = reading;
    await reading;
  };
  const works = createWorks({
    checkPhone: async (serial) => {
      await refreshPhones();
      return phones?.some((item) => item.state === "device" && item.serial === serial) === true;
    },
    home: files.home,
    environment: options.environment,
    send: (message) => bound?.send(message),
    ledger,
    log,
    machine: config.name,
    storage: () => storage.selection(),
    ...(options.probeTimeout === undefined ? {} : { probeTimeout: options.probeTimeout }),
    changed,
    heavy,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...options.work,
  });
  const chat = createResident({
    home: files.home, environment: options.environment, send: (message) => bound?.send(message),
    ledger, heavy, changed, ...options.work,
  });
  const busy = () => (phone ? works.jobs().length : works.busy()) + checks.busy();
  const cleanup = options.cleanup && (platform === "darwin" || platform === "win32") ? createCleanup({
    stateDir: files.home, platform, system: options.cleanup, log, now: options.now ?? Date.now,
    projects: () => storage.selection().projectsDir,
    busy: () => closed || chat.busy() || updatingPrograms || projectJobs > 0 || busy() > 0 || works.pending(),
    changed: () => {
      if (!cleaning() && !closed) {
        for (const message of queued.splice(0)) works.receive(message);
        for (const start of waitingProjects.splice(0)) start();
      }
      changed();
    },
  }) : undefined;
  const cleaning = () => cleanup?.report().running !== undefined;
  const checks = createChecks({
    home: files.home, environment: options.environment, storage: () => storage.selection(), ledger, log,
    ...(options.probeTimeout === undefined ? {} : { probeTimeout: options.probeTimeout }),
    heavy,
    available: () => !phone?.reason() && !cleaning() && !updatingPrograms && busy() < config.slots,
    send: (reply) => bound?.send(reply),
    changed,
  });
  let requestAllowance: (request: ReadAllowance) => void = () => undefined;
  let requestPrograms: (id: string) => void = () => undefined;
  const report = () => ({
    ...(phone?.reason() ? { phoneAdmission: phone.reason() } : {}),
    ...machineReport(config.slots, programs, platform, [], (cleaning() || updatingPrograms || phone?.reason() || (phone && closed)) ? config.slots : busy()),
    ...(phones === undefined ? {} : { phones }),
    ...(penLocation(platform, options.environment) ? { pen: true as const } : {}),
    ...(programsProbe === undefined ? {} : { programsProbe }),
    updatingPrograms,
    ...(programUpdater === undefined ? {} : { programUpdates: programUpdater.report() }),
    storage: cleanup ? { ...storageReport, cleanup: cleanup.report() } : storageReport,
    ...(platform === "android" ? {} : {
      allowanceRequests: true as const,
      machineChat: true as const,
      hubAwareChecks: true as const,
      repositoryChecks: true as const,
      localProjects: localProjects.report(),
      localProjectScaffold: true as const,
      localProjectChanges: true as const,
    }),
    ...(phone ? {} : { load }),
    ...(options.version === undefined ? {} : { version: options.version }),
  });
  const receive = (message: WorkMessage) => {
    if (phone && (message.type === "work.start" || message.type === "work.task")) {
      const { ticket, attempt } = message.task;
      const known = works.held().find((item) => item.ticket === ticket && item.attempt === attempt);
      if (known?.live || known?.ended) return;
      if (closed || phone.reason() || updatingPrograms || busy() >= config.slots) {
        bound?.update();
        bound?.send({ type: "work.deferred", ticket, attempt });
        return;
      }
    }
    if (!phone && (updatingPrograms || cleaning())) queued.push(message);
    else works.receive(message);
  };
  ready = true;
  const link = createRunnerLink({
    chat: (message) => { if (!phone) chat.receive(message); },
    config, android: platform === "android",
    retiredFolders: (message) => cleanup?.retired(message),
    setStorage: (settings) => { storage.apply(settings); cleanup?.configure(settings); refreshStorage(); },
    setLimits: (limits) => {
      applyLoadLimits(limits);
      heavy.setLimit(limits.heavyJobs);
      log(`Load limits: ${limits.lowPriority ? "below-normal priority" : "normal priority"}, ${limits.testWorkerPercent}% of the cores for tests, ${limits.heavyJobs} heavy job(s) at a time`);
    },
    setLocalProjects: (projects) => { void localProjects.set(projects); },
    setFlowWatches: (message) => folderWatches?.set(message.watches, message.unresolved),
    flowArrived: (ack) => folderWatches?.acknowledge(ack),
    scaffold: (request) => startProject(async () => {
      log(`Scaffolding the local project ${request.project.id} at ${request.project.path}`);
      const result = await scaffoldLocalProject(request.project, { platform });
      log(`Scaffolding ${request.project.id}: ${result.state}${"reason" in result ? ` (${result.reason})` : ""}`);
      bound?.send({ type: "projects.scaffold.reply", id: request.id, result });
      void localProjects.refresh();
    }),
    changeProject: (request) => startProject(async () => {
      log(`Changing the local project ${request.project.id} at ${request.project.path}: ${request.change.kind}`);
      const result = await changeLocalProject(request.project, request.change, { platform });
      log(`Changing ${request.project.id}: ${result.state}${"reason" in result ? ` (${result.reason})` : ""}`);
      bound?.send({ type: "projects.change.reply", id: request.id, result });
      void localProjects.refresh();
    }),
    readAllowance: (request) => requestAllowance(request),
    refreshPrograms: (id) => requestPrograms(id),
    updatePrograms: (request) => {
      if (closed) return;
      log(`Updating programs as the owner asked${request.quit === undefined ? "" : `, quitting ${request.quit.join(", ")} first`}`);
      programUpdater?.request(request.id, request.quit);
    },
    setAutoUpdate: (settings) => {
      if (closed) return;
      log(`Automatic updates: CLIs ${settings.cli ? "on" : "off"}, desktop apps ${settings.apps ? "on" : "off"}, open apps ${settings.openApps === "wait" ? "wait until closed" : `quit after ${settings.idleMinutes} min without input`}`);
      programUpdater?.configure(settings);
    },
    report,
    check: (request) => {
      if (phone && request.type === "check.run") {
        bound?.send({ type: "check.reply", id: request.id, result: { state: "unavailable", reason: "Android runners do not offer repository checks" } });
      } else checks.receive(request);
    },
    works: () => ({ held: works.held, connected: works.connected, disconnected: () => { void chat.stop(); works.disconnected(); }, receive }),
    ...(options.connect === undefined ? {} : { connect: options.connect }),
    ...(options.retryDelay === undefined ? {} : { retryDelay: options.retryDelay }),
    onEvent: (event) => {
      log(describe(event));
      if (event.type === "connected") {
        updater?.confirmed();
        options.confirmed?.();
        if (!onBattery()) updater?.announced(event.version);
        bound?.update();
      }
    },
  });
  bound = link;
  const now = options.now ?? Date.now;
  if (options.mainPath !== undefined) {
    updater = createUpdater({
      home: files.home,
      mainPath: options.mainPath,
      version: options.version,
      supervised: options.supervised ?? false,
      steps:
        options.updateSteps ??
        systemSteps({
          hub: config.hub,
          headers: { [accessClientIdHeader]: config.accessClientId, [accessClientSecretHeader]: config.accessClientSecret, [runnerTokenHeader]: config.runnerToken },
          platform,
          environment: options.environment,
          nodePath: process.execPath,
        }),
      busy: () => busy() + (chat.busy() || cleaning() || updatingPrograms || phone?.reserved() || onBattery() ? 1 : 0),
      restart: options.restart ?? (() => undefined),
      log,
      now,
      paused: onBattery,
    });
  }
  const prober = options.prober ?? systemProber({ platform, environment: options.environment, cwd: files.probe });
  const definitions = programDefinitions(config.models);
  let probing = false;
  let starting = !onBattery();
  const checkSignIn = options.checkSignIn
    ? async (id: ProgramReport["id"], path: string, version: string | null) => {
      if (phone && (id === "dsh" || id === "antigravity")) return { signedIn: null, reason: "This program's sign-in check is disabled on Android" };
      if (id === "antigravity") {
        if (programs.some((entry) => entry.id === id && entry.path === path && entry.signedIn)) return { signedIn: true as const };
        return undefined;
      }
      return programSignedIn(id, path, version, options.environment, prober);
    }
    : undefined;
  const probeLog = createProbeLog(files.probeLog);
  const doubtedSince = new Map<ProgramId, number>();
  const retryBase = options.retryProbeMilliseconds ?? retryBaseMilliseconds;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retries = 0;
  let backgroundProbe: (reason: string) => void = () => undefined;
  const scheduleRetry = (needed: boolean): number | null => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    if (phone || !needed || closed) {
      retries = 0;
      return null;
    }
    const delay = retryDelay(retries++, retryBase);
    retryTimer = setTimeout(() => backgroundProbe("retry"), delay);
    retryTimer.unref();
    return now() + delay;
  };
  const probe = async (reason: string) => {
    probeLog.write(`Probe (${reason}) started`);
    const probes = await inspectPrograms(definitions, prober, checkSignIn, now);
    for (const entry of probes) probeLog.write(`  ${describeProbe(entry)}`);
    const settled = settlePrograms(phone ? [] : programs, probes, doubtedSince, now());
    programs = settled.programs;
    const retryAt = scheduleRetry(settled.retry);
    programsProbe = { at: now(), problems: settled.problems.slice(0, 20).map((problem) => problem.slice(0, 1000)), retryAt };
    const listed = programs.filter(programIsConfigured)
      .map((program) => `${program.id} ${program.version ?? "?"} (${program.models.length} models from ${program.source})`)
      .join(", ") || `none signed in (${noProgramsReason(programs)})`;
    const problems = settled.problems.length === 0 ? "" : `; problems: ${settled.problems.join("; ")}`;
    const retrying = retryAt === null ? "" : `; checking again at ${new Date(retryAt).toISOString()}`;
    probeLog.write(`Probe (${reason}) settled: ${listed}${problems}${retrying}`);
    log(`Programs: ${listed}${problems}${retrying}`);
    link.update();
  };
  let flushPrograms: () => void = () => undefined;
  let reportSoon = false;
  const desktopApps = options.desktopApps !== undefined ? options.desktopApps ?? undefined
    : phone || options.prober !== undefined ? undefined : createDesktopApps(systemAppSystem(options.environment));
  const attendance = options.attendance ?? (phone || options.prober !== undefined ? undefined : createAttendance(systemAppSystem(options.environment)));
  programUpdater = createProgramUpdater({
    steps: options.programUpdateSteps ?? systemProgramUpdateSteps(prober),
    ...(desktopApps === undefined ? {} : { apps: desktopApps }),
    automatic: !phone && options.environment.SUPERAGENT2_PROGRAM_AUTO_UPDATE !== "0",
    settings: null,
    ...(attendance === undefined ? {} : { attendance }),
    history: programHistoryFile(join(files.home, "program-updates.json"), log),
    ...(phone ? { unsupported: explain("android") } : {}),
    now,
    busy: () => busy() + (chat.busy() || cleaning() || probing || starting ? 1 : 0),
    report: () => programs,
    changed: () => {
      if (reportSoon) return;
      reportSoon = true;
      queueMicrotask(() => { reportSoon = false; link.update(); });
    },
    reprobe: () => probe("after a program update"),
    lock: (active) => {
      updatingPrograms = active;
      link.update();
      if (!active) for (const message of queued.splice(0)) works.receive(message);
      if (!active) { updater?.changed(); flushPrograms(); }
    },
    log,
  });
  if (!onBattery()) link.start();
  const sampleLoad = phone ? undefined : options.sampleLoad ?? createLoadSampler({ platform });
  let readingLoad = false;
  const refreshLoad = () => {
    if (!readingPhones) void refreshPhones();
    if (!sampleLoad || readingLoad) return;
    readingLoad = true;
    void sampleLoad().then((reading) => {
      if (!closed && loadChanged(load, reading)) {
        load = reading;
        link.update();
      }
    }).catch(() => undefined).finally(() => { readingLoad = false; });
  };
  let loadTimer: NodeJS.Timeout | undefined;
  let storageTimer: NodeJS.Timeout | undefined;
  if (!phone) {
    refreshLoad();
    loadTimer = setInterval(refreshLoad, loadSampleInterval);
    loadTimer.unref();
    refreshStorage();
    storageTimer = setInterval(() => { refreshStorage(); void localProjects.refresh(); }, 30000);
    storageTimer.unref();
  }
  const failed = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    probeLog.write(`Could not list the programs: ${message}`);
    log(`Could not list the programs: ${message}`);
  };
  const probed = onBattery() ? Promise.resolve() : probe("runner start").finally(() => { starting = false; }).then(() => { programUpdater?.check(); void programUpdater?.detect(); }).catch((error: unknown) => {
    failed(error);
    scheduleRetry(true);
  }).then(() => programUpdater?.changed());
  backgroundProbe = (reason) => {
    if (closed) return;
    if (updatingPrograms || probing) {
      if (reason === "retry") {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => backgroundProbe(reason), retryBase);
        retryTimer.unref();
      }
      return;
    }
    probing = true;
    void probe(reason).then(() => { programUpdater?.check(); void programUpdater?.detect(); }).catch((error: unknown) => {
      failed(error);
      scheduleRetry(true);
    }).finally(() => {
      probing = false;
      flushPrograms();
      programUpdater?.changed();
    });
  };
  const timer = phone ? undefined : setInterval(() => backgroundProbe("periodic"), options.reprobeMilliseconds ?? programCheckHours * 60 * 60 * 1000);
  timer?.unref();
  const recheckSignIns = () => {
    if (closed || updatingPrograms || probing) return;
    const signedOut = signedOutPrograms(programs);
    if (signedOut.length === 0) return;
    probing = true;
    void (async () => {
      const probes = await inspectPrograms(definitions.filter((definition) => signedOut.includes(definition.id)), prober, checkSignIn, now);
      const recovered = signedInAgain(programs, probes);
      if (closed || recovered.length === 0) return;
      programs = programs.map((entry) => recovered.find((report) => report.id === entry.id) ?? entry);
      const listed = recovered.map((report) => `${report.id} ${report.version ?? "?"}`).join(", ");
      probeLog.write(`Sign-in recheck found signed in again: ${listed}`);
      log(`Signed in again: ${listed}`);
      link.update();
    })().catch(failed).finally(() => {
      probing = false;
      flushPrograms();
      programUpdater?.changed();
    });
  };
  const signInTimer = phone ? undefined : setInterval(recheckSignIns, signInRecheckMilliseconds);
  signInTimer?.unref();
  requestAllowance = ({ id, program }) => {
    if (phone || closed || updatingPrograms) return;
    const source = programs.find((entry) => entry.id === program);
    void readAllowance(prober, programs, now, program).then(async (reading) => {
      if (closed) return;
      if (reading.problem && source?.path && source.signedIn && program !== "antigravity" && checkSignIn && !updatingPrograms) {
        const account = await checkSignIn(program, source.path, source.version);
        if (account?.signedIn === false) reading.problem = "signed out";
      }
      if (closed) return;
      link.send({ type: "allowance.reply", id, reading });
      const signedIn = reading.problem === null ? true : reading.problem === "signed out" ? false : undefined;
      if (source && signedIn !== undefined && source.signedIn !== signedIn && programs.includes(source)) {
        programs = programs.map((entry) => entry === source ? { ...entry, signedIn } : entry);
        link.update();
      }
    }).catch(() => undefined);
  };
  const pendingPrograms: string[] = [];
  let resumeProbe = false;
  flushPrograms = () => {
    if (closed || onBattery() || updatingPrograms || probing || (!resumeProbe && pendingPrograms.length === 0)) return;
    probing = true;
    void (async () => {
      const ids = pendingPrograms.splice(0);
      try {
        await probed;
        if (updatingPrograms) { pendingPrograms.unshift(...ids); return; }
        if (closed || onBattery()) return;
        const reason = resumeProbe ? "external power restored" : "asked by the hub";
        resumeProbe = false;
        await probe(reason);
        if (!phone) await localProjects.refresh();
        for (const id of ids) link.send({ type: "report", machine: report(), refreshId: id });
      } catch (error) {
        log(`Could not recheck the programs: ${String(error)}`);
      } finally {
        probing = false;
        flushPrograms();
        programUpdater?.changed();
      }
    })();
  };
  requestPrograms = (id) => {
    if (onBattery()) link.send({ type: "report", machine: report(), refreshId: id });
    else { pendingPrograms.push(id); flushPrograms(); }
  };
  if (phone) {
    let battery = onBattery();
    powerChanged = () => {
      if (closed) return;
      const previous = battery;
      battery = onBattery();
      if (battery) {
        pendingPrograms.length = 0;
        resumeProbe = false;
        if (!previous) log("On battery, finishing accepted work before disconnecting from the hub");
        if (!busy()) link.pause();
      } else if (previous) {
        log("External power restored, resuming the hub link");
        link.start();
        resumeProbe = true;
        flushPrograms();
      }
    };
    if (battery) log("On battery, staying offline");
  }
  return {
    link,
    works,
    updater,
    probed,
    close: async () => {
      closed = true;
      ready = false;
      updater?.close();
      applyLoadLimits(undefined);
      clearInterval(loadTimer);
      clearInterval(timer);
      clearInterval(signInTimer);
      clearTimeout(retryTimer);
      clearInterval(storageTimer);
      folderWatches?.close();
      await cleanup?.settled();
      await programUpdater?.close();
      await chat.stop();
      await checks.close();
      await works.close();
      await link.close();
      await phone?.close();
    },
  };
}
