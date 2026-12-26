import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  antigravityAdapter,
  claudeAdapter,
  codexAdapter,
  dshAdapter,
  type ProgramEvent,
  type ProgramHandle,
  type ProgramSettings,
  type PromptImage,
  boundaryEnvironment,
  workstreamRootVariable,
  projectRootVariable,
  type WorkerAdapter,
  writeRootsVariable,
  type WriteBoundary,
  toolTargets,
  type Termination,
} from "@super-agent2/programs";
import {
  LaneHandback,
  adoptionCounts,
  AdoptionInventory,
  adoptionInventoryFile,
  AdoptionPlan,
  adoptionPlanFile,
  adoptionPlanProblems,
  type AdoptionTarget,
  parseAdoptionDecision,
  type Attachment,
  attachmentPartBytes,
  type AttachmentPart,
  checkReport,
  clipChecks,
  type DeploymentFile,
  type FetchFile,
  type FlowRunPlan,
  isNativeImage,
  localRunExpectedFile,
  flowSources,
  flowUsesPen,
  mentionsPen,
  runFolderPath,
  parseFlowApproval,
  type MessageWork,
  storedName,
  filePartBytes,
  type GitHubAccount,
  type HubToRunner,
  type RunnerToHub,
  repositoryLocation,
  type TaskAssignment,
  WorkEngine,
  type WorkEvent,
  type WorkHeld,
  WorkIssue,
  type WorkSender,
  type WorkTask,
} from "@super-agent2/protocol";
import { z } from "zod";
import {
  type AttachedFile,
  brief,
  type BriefPlace,
  continueText,
  leftoverText,
  lostSessionNote,
  messageText,
  resumeText,
  taskBrief,
  taskContinueText,
  taskLostSessionNote,
  takeoverTaskText,
  takeoverText,
  taskResumeText,
} from "./brief.js";
import { createGit, type Git, InterruptedError, limitProcesses, type ProcessRunner, processLimits, runProcess, type Schedule, systemSchedule } from "./git.js";
import type { HeavyJobs } from "./heavy-jobs.js";
import { type Identity, readIdentity, shimFolder, withoutCredentials, workerEnvironment, writeGhShims } from "./identity.js";
import { type BranchPullReader, checkHandback, type ClosedIssueReader, type PullRequestReader, readBranchPullWith, readClosedIssuesWith, readPullRequestWith } from "./handback.js";
import type { Ledger } from "./ledger.js";
import { systemPen } from "./pen-desktop.js";
import { createPenGate, type PenDesktop, type PenLease } from "./pen-update.js";
import { setPhoneEnvironment } from "./usb-phone.js";
import { findExecutable } from "./programs.js";
import { mergeEnvironment } from "./shell.js";
import { replaceFile } from "./replace-file.js";
import { screenshotTransferFolder, stageScreenshots } from "./screenshots.js";
import { artifactsVariable, requiredCheckout, type StorageSelection, ticketArtifacts } from "./storage.js";
import { boundaryNote, cachedSandboxProbe, localWriteRoots, type SandboxProbe, writeEnforcement } from "./write-boundary.js";
import { currentBranch, folderState, gitHubRemote, pathsInProjects, prepareWorktree, type RemoteUrl, removeWorktree, samePath, saveWork, taskFolderInProjects, trackingRemote, withRepository, type WorkPaths, workPaths } from "./workplace.js";
import { createRemovals } from "./removals.js";
import { withFlowBuiltins } from "./distillation.js";
import { expandModules } from "./modules.js";
import { advanceFlow, decideApproval, type FlowNodeChange, type FlowPlace, FlowRunState, flowExpectedOutputs, handbackPath, initialFlowState } from "./flow-engine.js";
import { compareWithInventory, finishAdoption, restoreAdoption, startExecution, takeInventory, verifyAdoption } from "./local-project-adoption.js";
import { type AdoptionPlace, antigravityTaskPaths, checkTaskHandback, clearOutput, inputFolder, readTaskQuestion, taskQuestionPath, deploymentProblem, listOutput, localTaskPaths, outputFolder, prepareCheckout, prepareScratch, readDeploymentAt, scratchFolder, taskPaths, taskPlace } from "./task.js";
import { finishLocalRun, LocalRunState, openLocalRun, releaseLocalRun, rememberWorkerWrites } from "./local-project-run.js";
import { type DamagedWork, describeDamage, readDamagedWork, rememberLocalRun } from "./damaged-work.js";
import { type CheckOptions, type CommandRunner, defaultCommandRunner, projectCheck } from "./local-project-check.js";

export type WorkMessage = Extract<
  HubToRunner,
  { readonly type: "work.start" | "work.task" | "work.sync" | "work.message" | "work.stop" | "work.file" | "work.attachment.part" }
>;

export type AdapterFactory = (engine: WorkEngine, settings: ProgramSettings) => WorkerAdapter;

export const engineExecutables: Readonly<Record<WorkEngine, string>> = { codex: "codex", claude: "claude", dsh: "dsh", antigravity: "agy" };

export const defaultAdapters: AdapterFactory = (engine, settings) => {
  switch (engine) {
    case "codex":
      return codexAdapter(settings);
    case "claude":
      return claudeAdapter(settings);
    case "dsh":
      return dshAdapter(settings);
    case "antigravity":
      return antigravityAdapter(settings);
  }
};

export const workerCodexConfig: Readonly<Record<string, unknown>> = {
  "shell_environment_policy.inherit": "all",
  "shell_environment_policy.ignore_default_excludes": true,
};

export interface WorksOptions {
  readonly checkPhone?: (serial: string) => Promise<boolean>;
  readonly pen?: () => PenDesktop;
  readonly home: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly send: (message: RunnerToHub) => void;
  readonly now?: () => number;
  readonly adapters?: AdapterFactory;
  readonly localBuild?: (task: TaskAssignment, signal: AbortSignal, log: (output: string) => void) => Promise<string>;
  readonly heavy?: HeavyJobs;
  readonly findProgram?: (executable: string) => string | undefined;
  readonly run?: ProcessRunner;
  readonly remote?: RemoteUrl;
  readonly readPullRequest?: PullRequestReader;
  readonly readClosedIssues?: ClosedIssueReader;
  readonly readBranchPull?: BranchPullReader;
  readonly ledger?: Ledger;
  readonly log?: (line: string) => void;
  readonly changed?: () => void;
  readonly machine?: string;
  readonly storage?: () => StorageSelection;
  readonly runCommand?: CommandRunner;
  readonly probeTimeout?: number;
  readonly probeSandbox?: SandboxProbe;
  readonly deleteTree?: (path: string) => Promise<void>;
  readonly schedule?: Schedule;
  readonly termination?: Termination;
  readonly backgroundTimer?: (expire: () => void) => () => void;
}

export interface Works {
  held(): WorkHeld[];
  pending(): boolean;
  busy(): number;
  jobs(): { id: string; title: string }[];
  stopOnPhone(jobId: string): boolean;
  receive(message: WorkMessage): void;
  connected(): void;
  disconnected(): void;
  idle(): Promise<void>;
  close(): Promise<void>;
}

function movedAsideNote(movedAside: string | null): string {
  return movedAside === null ? "" : `Moved a leftover folder aside to ${movedAside}`;
}

function checkoutMatchNote(paths: WorkPaths): string {
  if (paths.matchedByName === undefined) return paths.overridden ? `Source checkout: ${paths.clone}` : "";
  return `Matched checkout ${paths.clone} by folder name; origin: ${paths.matchedByName.origin ?? "not configured"}`;
}

const WorkspaceLocation = z.object({
  clone: z.string().min(1), worktree: z.string().min(1), scratch: z.string().min(1).optional(),
  shared: z.literal(true).optional(), overridden: z.literal(true).optional(),
  matchedByName: z.object({ origin: z.string().nullable() }).optional(),
});
type WorkspaceLocation = z.infer<typeof WorkspaceLocation>;

function locationOf(paths: WorkPaths): WorkspaceLocation {
  const { clone, worktree, scratch, shared, overridden, matchedByName } = paths;
  return { clone, worktree, scratch, shared, overridden, matchedByName };
}

function useLocation(paths: WorkPaths, workspace: WorkspaceLocation | null | undefined): WorkPaths {
  if (workspace === undefined || workspace === null) return paths;
  return {
    ...paths,
    clone: workspace.clone,
    worktree: workspace.worktree,
    ...(workspace.scratch === undefined ? {} : { scratch: workspace.scratch }),
    ...(workspace.shared === undefined ? {} : { shared: workspace.shared }),
    ...(workspace.overridden === undefined ? {} : { overridden: workspace.overridden }),
    ...(workspace.matchedByName === undefined ? {} : { matchedByName: workspace.matchedByName }),
  };
}

const emptyTurnLimit = 3;
const backgroundLimit = 2 * 60 * 60_000;
const overdueBackground = "A command you left running in the background has not ended after 2 hours. Wait for it in the foreground or stop it, then hand back.";

type Waited = "ended" | "expired";

function afterWait(problem: string, waited: Waited | undefined): string {
  return waited === "expired" ? `${problem} ${overdueBackground}` : problem;
}

export const partLimitMilliseconds = 5 * 60_000;
export const overtakeMilliseconds = 10_000;

const HandbackProgress = z.object({
  head: z.string().nullable(),
  fileSeen: z.boolean(),
  emptyTurns: z.number().int().nonnegative(),
});

const WorkRecord = z.object({
  kind: z
    .enum(["code", "task", "writing"])
    .default("code")
    .transform((kind) => (kind === "writing" ? "task" : kind)),
  ticket: z.number().int().positive(),
  attempt: z.number().int().positive(),
  repository: z.string(),
  branch: z.string(),
  title: z.string(),
  issues: z.array(WorkIssue),
  engine: WorkEngine,
  model: z.string(),
  effort: z.string(),
  session: z.string().nullable(),
  base: z.string().nullable(),
  commit: z.string().nullable().default(null),
  folder: z.number().int().positive().nullable().default(null),
  workspace: WorkspaceLocation.nullable().optional(),
  handbackProgress: HandbackProgress.nullable().default(null),
  question: z.object({ id: z.uuid(), text: z.string() }).nullable().default(null),
  local: LocalRunState.nullable().default(null),
  flow: FlowRunState.nullable().default(null),
  adoption: z.object({
    root: z.string(),
    stage: z.enum(["planning", "approval", "executing", "done"]),
    pending: z.uuid().nullable(),
    nudges: z.number().int().nonnegative(),
  }).nullable().default(null),
  ended: z.boolean(),
  ownerStopSeq: z.int().positive().optional(),
});
type WorkRecord = z.output<typeof WorkRecord>;

const EventLine = z.object({ seq: z.number().int().positive(), at: z.number().int(), event: z.unknown() });

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface Prompt {
  readonly text: string;
  readonly images: readonly PromptImage[];
  readonly message: Pick<MessageWork, "id" | "from" | "text" | "attachments">;
}

function joined(prompts: readonly Prompt[], first?: string): Pick<Prompt, "text" | "images"> {
  return { text: [...(first === undefined ? [] : [first]), ...prompts.map((prompt) => prompt.text)].join("\n\n"), images: prompts.flatMap((prompt) => prompt.images) };
}

export function attachmentFile(folder: string, attachment: Attachment): string {
  return join(folder, "attachments", attachment.id, storedName(attachment.name));
}

interface Asked {
  readonly work: Work;
  readonly request: Extract<RunnerToHub, { readonly type: "work.attachment" }>;
  cancel: () => void;
  readonly resolve: (part: AttachmentPart) => void;
  readonly reject: (error: Error) => void;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function fileToolTargets(name: string, input: string): string[] {
  try {
    const args = JSON.parse(input);
    if (args === null || typeof args !== "object" || Array.isArray(args)) return [];
    if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(name)) return toolTargets(name, args) ?? [];
    if (["write", "edit", "write_file", "edit_file"].includes(name)) {
      const path = args.path ?? args.file_path ?? args.Path;
      if (typeof path === "string") return [path];
    }
  } catch {
    return [];
  }
  return [];
}

interface Work {
  record: WorkRecord;
  paths: WorkPaths;
  preparing: Promise<unknown> | undefined;
  seq: number;
  live: boolean;
  task: WorkTask | undefined;
  assignment: TaskAssignment | undefined;
  deployment?: DeploymentFile;
  buildAbort?: AbortController;
  advancing?: Promise<unknown>;
  penAbort?: AbortController;
  pen?: PenLease;
  handle: ProgramHandle | undefined;
  turn: boolean;
  queue: Prompt[];
  given: Prompt[];
  readonly fetches: Map<string, Promise<string>>;
  messages: Set<string>;
  inbox: Promise<void>;
  generation: number;
  ran: boolean;
  freshTried: boolean;
  stopping: boolean;
  abort: AbortController;
  interrupted: boolean;
  pid: number | undefined;
  boundary?: WriteBoundary;
  waited?: Waited;
}

export function createWorks(options: WorksOptions): Works {
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const backgroundTimer = options.backgroundTimer ?? ((expire: () => void) => {
    const timer = setTimeout(expire, backgroundLimit);
    timer.unref();
    return () => clearTimeout(timer);
  });
  const acquirePen = createPenGate(options.pen ?? (() => systemPen(options.environment)), options.environment.SUPERAGENT2_PEN_AUTO_UPDATE !== "0");
  const adapters = options.adapters ?? defaultAdapters;
  const find = options.findProgram ?? ((executable: string) => findExecutable(executable, options.environment, process.platform));
  const schedule = options.schedule ?? systemSchedule;
  const run = limitProcesses(options.run ?? runProcess, schedule, log);
  const probeSandbox = options.probeSandbox ?? cachedSandboxProbe(options.home, run);
  const remote = options.remote ?? gitHubRemote;
  const removals = createRemovals(options.home, options.deleteTree);
  const gh = find("gh") ?? "gh";
  const shims = shimFolder(options.home);
  const clean = withoutCredentials(options.environment);
  const identities = new Map<string, Identity | undefined>();
  try {
    writeGhShims(shims, gh);
  } catch (error) {
    log(`Could not write the gh shim in ${shims}: ${messageOf(error)}`);
  }
  const readPullRequest = options.readPullRequest ?? readPullRequestWith(run, gh);
  const readClosedIssues = options.readClosedIssues ?? readClosedIssuesWith(run, gh);
  const readBranchPull = options.readBranchPull ?? readBranchPullWith(run, gh);
  const works = new Map<number, Work>();
  const damaged = new Map<number, DamagedWork>();
  const asked = new Map<string, Asked>();
  const tasks = new Map<Promise<void>, number>();
  let closing = false;
  let linked = true;

  const track = (ticket: number, task: Promise<void>) => {
    const tracked = task.catch((error: unknown) => log(`Work task failed: ${messageOf(error)}`)).finally(() => tasks.delete(tracked));
    tasks.set(tracked, ticket);
  };

  const recordFile = (work: Work) => join(work.paths.folder, "work.json");
  const eventsFile = (paths: WorkPaths, attempt: number) => join(paths.folder, `events-${attempt}.jsonl`);
  const workspaceFolder = join(options.home, "workspaces");
  const workspaceFile = (ticket: number) => join(workspaceFolder, `t${ticket}.json`);
  const knownWorkspace = (work: Work | undefined): WorkspaceLocation | null =>
    work === undefined || work.record.workspace === null ? null : locationOf(work.paths);

  const readWorkspace = (ticket: number): WorkspaceLocation | null => {
    const active = knownWorkspace(works.get(ticket));
    if (active !== null) return active;
    try {
      return WorkspaceLocation.parse(JSON.parse(readFileSync(workspaceFile(ticket), "utf8")));
    } catch {
      return null;
    }
  };

  const save = (work: Work) => {
    mkdirSync(work.paths.folder, { recursive: true });
    const file = recordFile(work);
    const content = JSON.stringify(work.record);
    writeFileSync(`${file}.new`, content);
    replaceFile(`${file}.new`, file, content);
  };

  const repairEvents = (paths: WorkPaths, attempt: number) => {
    const file = eventsFile(paths, attempt);
    if (!existsSync(file)) return;
    const content = readFileSync(file);
    if (content.length === 0 || content.at(-1) === 10) return;
    const start = content.lastIndexOf(10) + 1;
    try {
      EventLine.parse(JSON.parse(content.subarray(start).toString("utf8")));
    } catch {
      truncateSync(file, start);
      log(`Removed an incomplete last line from ${file}`);
      return;
    }
    appendFileSync(file, "\n");
  };

  const lastSeq = (paths: WorkPaths, attempt: number): number => {
    const file = eventsFile(paths, attempt);
    if (!existsSync(file)) {
      return 0;
    }
    let last = 0;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.trim() === "") {
        continue;
      }
      try {
        last = Math.max(last, EventLine.parse(JSON.parse(line)).seq);
      } catch {
        continue;
      }
    }
    return last;
  };

  const messageIds = (paths: WorkPaths, attempt: number): Set<string> => {
    const ids = new Set<string>();
    const file = eventsFile(paths, attempt);
    if (!existsSync(file)) {
      return ids;
    }
    for (const line of readFileSync(file, "utf8").split("\n")) {
      try {
        const event: unknown = EventLine.parse(JSON.parse(line)).event;
        if (typeof event === "object" && event !== null && Reflect.get(event, "kind") === "message" && Reflect.get(event, "waiting") !== true) {
          ids.add(String(Reflect.get(event, "id")));
        }
      } catch {
        continue;
      }
    }
    return ids;
  };

  const load = () => {
    const folder = join(options.home, "work");
    if (!existsSync(folder)) {
      return;
    }
    for (const name of readdirSync(folder)) {
      const file = join(folder, name, "work.json");
      if (!existsSync(file)) continue;
      try {
        const record = WorkRecord.parse(JSON.parse(readFileSync(file, "utf8")));
        const folderOf = record.folder ?? record.ticket;
        const fallback = record.kind === "task" ? taskPaths(options.home, record.ticket, record.repository === "" ? null : record.repository, folderOf) : workPaths(options.home, record.repository, record.ticket, folderOf);
        const located = useLocation(fallback, record.workspace);
        const paths = record.kind === "task" && record.engine === "antigravity" ? antigravityTaskPaths(located, record.ticket) : located;
        works.set(record.ticket, blank(record, paths));
      } catch (error) {
        const ticket = /^t([1-9]\d*)$/.exec(name)?.[1];
        log(`Could not read the work record ${file}${ticket === undefined ? "" : ` of ticket ${ticket}`}: ${describeDamage(error)}`);
        if (ticket !== undefined) damaged.set(Number(ticket), readDamagedWork(join(folder, name), Number(ticket)));
      }
    }
  };

  const rememberLocalRuns = () => {
    for (const { record, paths } of works.values()) {
      if (record.local === null) continue;
      try {
        rememberLocalRun(paths.folder, { root: record.local.root, holder: record.folder ?? record.ticket });
      } catch (error) {
        log(`Could not record the local run of ticket ${record.ticket}: ${messageOf(error)}`);
      }
    }
  };

  const blank = (record: WorkRecord, paths: WorkPaths): Work => {
    try {
      repairEvents(paths, record.attempt);
    } catch (error) {
      log(`Could not repair the event file of ticket ${record.ticket}: ${messageOf(error)}`);
    }
    return {
      record,
      paths,
      preparing: undefined,
      seq: lastSeq(paths, record.attempt),
      live: false,
      task: undefined,
      assignment: undefined,
      handle: undefined,
      turn: false,
      queue: [],
      given: [],
      fetches: new Map(),
      messages: messageIds(paths, record.attempt),
      inbox: Promise.resolve(),
      generation: 0,
      ran: false,
      freshTried: false,
      stopping: false,
      abort: new AbortController(),
      interrupted: false,
      pid: undefined,
    };
  };

  const emit = (work: Work, event: WorkEvent) => {
    if (work.record.ownerStopSeq && !work.record.ended && event.kind !== "failed") return;
    const seq = work.seq + 1;
    const at = now();
    mkdirSync(work.paths.folder, { recursive: true });
    try {
      appendFileSync(eventsFile(work.paths, work.record.attempt), `${JSON.stringify({ seq, at, event })}\n`);
    } catch (error) {
      repairEvents(work.paths, work.record.attempt);
      work.seq = Math.max(work.seq, lastSeq(work.paths, work.record.attempt));
      throw error;
    }
    work.seq = seq;
    options.send({ type: "work.event", ticket: work.record.ticket, attempt: work.record.attempt, seq, at, event });
  };

  const emitMessage = (work: Work, { id, from, text, attachments }: Prompt["message"], delivery: "steered" | "waiting") => {
    emit(work, {
      kind: "message", id, from, text,
      ...(attachments === undefined || attachments.length === 0 ? {} : { attachments }),
      ...(delivery === "steered" ? { delivery } : { delivery: "queued", waiting: true }),
    });
  };

  const takeAsked = (key: string): Asked | undefined => {
    const entry = asked.get(key);
    asked.delete(key);
    entry?.cancel();
    return entry;
  };

  const abandonParts = (work: Work, reason: string) => {
    for (const [key, entry] of [...asked]) {
      if (entry.work === work) takeAsked(key)?.reject(new Error(reason));
    }
  };

  const changed = () => {
    try {
      options.changed?.();
    } catch {
      return;
    }
  };

  interface Credentialed {
    readonly environment: Readonly<Record<string, string>>;
    readonly account: GitHubAccount;
  }

  const tokenOf = (task: Credentialed): string => task.environment["GH_TOKEN"] ?? task.environment["GITHUB_TOKEN"] ?? "";

  const environmentOf = (task: Credentialed, shared = false, allowHooks = false): Record<string, string> => {
    const assigned = Object.fromEntries(Object.entries(task.environment).filter(([name]) => name.toUpperCase() !== "SUPERAGENT2_HUB_VERIFIES"));
    return mergeEnvironment(clean, { ...assigned, ...workerEnvironment(options.environment, tokenOf(task), shims, identities.get(task.account), process.platform, shared, allowHooks) });
  };

  const credentialedOf = (assignment: TaskAssignment): Credentialed | undefined =>
    assignment.checkout === null ? undefined : { environment: assignment.environment, account: assignment.checkout.account };

  const learnIdentity = async (task: Credentialed, signal: AbortSignal) => {
    if (identities.get(task.account) !== undefined) {
      return;
    }
    identities.set(task.account, await readIdentity((command, args, given) => run(command, args, { ...given, signal }), gh, environmentOf(task), options.home));
  };

  const gitFor = (task: Credentialed, shared = false, signal?: AbortSignal): Git => createGit(run, environmentOf(task, shared), find("git") ?? "git", signal);

  const adoptionPlace = (work: Work, assignment: TaskAssignment): AdoptionPlace | undefined => {
    const target = assignment.adoption;
    return target === undefined ? undefined : {
      id: target.id, name: target.name, root: target.path,
      inventory: join(inputFolder(work.paths), adoptionInventoryFile), plan: join(outputFolder(work.paths), adoptionPlanFile),
    };
  };

  const placeOf = (work: Work, assignment: TaskAssignment) => {
    const local = work.record.local;
    return taskPlace(work.paths, assignment.checkout, work.record.commit, options.machine, work.deployment, local === null ? undefined : { id: local.project, root: local.root, run: local.run, folder: runFolderPath(local.workstream, local.run), workstream: local.workstream, sources: local.sources, notes: local.notes }, adoptionPlace(work, assignment));
  };

  const localHolder = (work: Work): number => work.record.folder ?? work.record.ticket;

  const checkOptions: CheckOptions = { environment: options.environment, platform: process.platform, ...(options.runCommand === undefined ? {} : { runCommand: options.runCommand }) };

  const place = (work: Work): BriefPlace => ({
    worktree: work.paths.worktree,
    base: work.record.base ?? "the default branch",
    handback: work.paths.handback,
    ...(work.paths.shared ? { shared: true } : {}),
    ...(work.paths.artifacts === undefined ? {} : { artifacts: work.paths.artifacts }),
  });

  const preparing = async <T>(work: Work, action: () => Promise<T>): Promise<T> => {
    const pending = withRepository(work.record.repository, action, work.abort.signal);
    work.preparing = pending;
    try {
      return await pending;
    } catch (error) {
      if (error instanceof InterruptedError) work.interrupted = true;
      throw error;
    } finally {
      work.preparing = undefined;
    }
  };

  const artifactsNote = (work: Work): string => {
    const artifacts = work.paths.artifacts;
    return artifacts === undefined || artifacts.unavailable === null ? "" : `The shared artifacts folder ${artifacts.unavailable} is unavailable. Outputs go to ${artifacts.path} on this machine.`;
  };

  const closeHandle = async (work: Work) => {
    const handle = work.handle;
    work.handle = undefined;
    work.turn = false;
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
    if (work.pid !== undefined) {
      if (processAlive(work.pid)) log(`Process ${work.pid} of ticket ${work.record.ticket} did not end; it stays recorded for the next cleanup`);
      else options.ledger?.remove(work.pid);
      work.pid = undefined;
    }
  };

  const adoptionFiles = (work: Work) => {
    const folder = join(work.paths.folder, "adoption");
    return { folder, inventory: join(folder, adoptionInventoryFile), proposed: join(folder, "proposed.json"), approved: join(folder, "approved.json"), log: join(folder, "moves.json") };
  };

  const readJsonFile = <T>(schema: z.ZodType<T>, path: string): T | undefined => {
    try {
      return schema.parse(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      return undefined;
    }
  };

  const restoreAdopted = async (work: Work): Promise<string> => {
    const state = work.record.adoption;
    if (state === null || state.stage !== "executing") return "";
    const files = adoptionFiles(work);
    const inventory = readJsonFile(AdoptionInventory, files.inventory);
    const problems = inventory === undefined ? ["the inventory is missing on this machine"] : await restoreAdoption(state.root, inventory, files.log).catch((error: unknown) => [messageOf(error)]);
    work.record = { ...work.record, adoption: { ...state, stage: "planning", pending: null } };
    save(work);
    return problems.length === 0
      ? ` The runner restored ${state.root} from its move log and the kept copies, and nothing was registered.`
      : ` The runner could not fully restore ${state.root}: ${problems.slice(0, 20).join(" ")}`;
  };

  const withRestoreNote = (event: WorkEvent, note: string): WorkEvent => {
    if (note === "") return event;
    if (event.kind === "failed" || event.kind === "unavailable") return { ...event, reason: `${event.reason}${note}` };
    if (event.kind === "delivered") return { ...event, report: { en: `${event.report.en}${note}`, zh: `${event.report.zh}\n运行器已用移动日志和保留的副本恢复文件夹，项目没有登记。` } };
    return event;
  };

  const end = async (work: Work, event: WorkEvent) => {
    if (work.record.ended || work.record.ownerStopSeq) {
      return;
    }
    work.generation += 1;
    work.stopping = true;
    abandonParts(work, "The work ended");
    await closeHandle(work);
    work.pen?.release();
    work.live = false;
    const succeeded = event.kind === "delivered" && event.outcome !== "failed";
    const note = succeeded ? "" : await restoreAdopted(work);
    work.record = { ...work.record, ended: true };
    save(work);
    const warning = work.pen?.warning;
    if (warning && "report" in event && event.report) {
      event = { ...event, report: { en: event.report.en + "\n" + warning.en, zh: event.report.zh + "\n" + warning.zh } };
    }
    emit(work, withRestoreNote(event, note));
    changed();
  };

  const preparePen = async (work: Work, task: WorkTask | TaskAssignment, issueRequiresPen = false) => {
    const flow = "flow" in task ? task.flow : undefined;
    const marked = task.pen || issueRequiresPen || mentionsPen(task.title, task.note)
      || ("task" in task && (mentionsPen(task.task) || task.materials.some((item) => mentionsPen(item.name, item.source, item.text))))
      || (flow && flowUsesPen(flow.definition, flow.inputs, flow.modules));
    if (!marked) return true;
    work.penAbort = new AbortController();
    const pending = acquirePen(work.penAbort.signal, (detail) => emit(work, { kind: "phase", phase: "preparing", detail }));
    work.preparing = pending;
    try {
      work.pen = await pending;
      if (work.stopping) {
        work.pen.release();
        return false;
      }
      emit(work, { kind: "phase", phase: "prepared", detail: work.pen.brief });
      return true;
    } catch (error) {
      const reason = messageOf(error);
      if (!work.stopping) await end(work, { kind: "failed", failure: "prepare", reason, report: {
        en: `Pen preparation failed. ${reason}`, zh: `Pen 启动检查失败。请保存文档并检查 Pen 后重试。\n${reason}`,
      } });
      return false;
    } finally {
      work.preparing = undefined;
    }
  };

  const startTurn = (work: Work, prompt: string, images: readonly PromptImage[] = [], carried: readonly Prompt[] = []) => {
    const handle = work.handle;
    if (handle === undefined || work.record.ended || work.stopping) {
      return;
    }
    work.generation += 1;
    work.turn = true;
    work.given = [...carried];
    emit(work, { kind: "phase", phase: "turn", detail: "The worker is working" });
    try {
      handle.start(work.pen ? `${prompt}\n\n${work.pen.brief}` : prompt, images);
    } catch (error) {
      track(work.record.ticket, end(work, { kind: "failed", failure: "program", reason: messageOf(error) }));
      return;
    }
    for (const { message } of carried) emitMessage(work, message, "steered");
  };

  const startQueued = (work: Work): boolean => {
    const queued = work.queue.splice(0);
    if (queued.length === 0) return false;
    const next = joined(queued);
    startTurn(work, next.text, next.images, queued);
    return true;
  };

  const reportRan = (work: Work, model: string | undefined, effort: string | null | undefined) => {
    if (work.ran && model === undefined) {
      return;
    }
    work.ran = true;
    emit(work, { kind: "ran", model: model ?? work.record.model, effort: effort ?? work.record.effort });
  };

  type Checked = { readonly ok: true; readonly event: WorkEvent } | { readonly ok: false; readonly problem: string };

  const issueContext = (work: Work, task: WorkTask) => ({
    repository: task.repository,
    environment: environmentOf(task, work.paths.shared),
    cwd: work.paths.worktree,
    signal: work.abort.signal,
    outstanding: task.issues.filter((issue) => !task.merged?.includes(issue.number)).map((issue) => issue.number),
  });

  const workingBranch = async (work: Work, task: WorkTask): Promise<string> => {
    if (task.contributor === undefined || !existsSync(work.paths.worktree)) return task.branch;
    const current = await currentBranch(gitFor(task, work.paths.shared), work.paths.worktree);
    return current === undefined || current === "HEAD" ? task.branch : current;
  };

  const checkCode = async (work: Work, task: WorkTask, closedOutside?: readonly number[]): Promise<Checked> => {
    const context = issueContext(work, task);
    try {
      if (task.integrationBranch) {
        if (closedOutside && context.outstanding.every((number) => closedOutside.includes(number))) return { ok: true, event: { kind: "settled" } };
        let raw: unknown;
        try {
          raw = JSON.parse(readFileSync(work.paths.handback, "utf8").replace(/^\uFEFF/, ""));
        } catch {
          return { ok: false, problem: `Write the lane hand-back as valid JSON at ${work.paths.handback}.` };
        }
        const result = LaneHandback.safeParse(raw);
        if (!result.success) return { ok: false, problem: `Give a checked lane head, check: \"quick\" or \"targeted\" and a bilingual summary. ${result.error.message}` };
        const lane = result.data;
        if (lane.outcome === "failed") return { ok: true, event: { kind: "failed", failure: "no-pull-request", reason: lane.report.en, report: lane.report } };
        const git = gitFor(task, work.paths.shared);
        const cwd = work.paths.worktree;
        if ((await git.must(["branch", "--show-current"], cwd)).trim() !== task.branch ||
          (await git.must(["rev-parse", "HEAD"], cwd)).trim() !== lane.head) {
          return { ok: false, problem: `Hand back the exact checked HEAD on ${task.branch}.` };
        }
        return { ok: true, event: { kind: "lane", head: lane.head, report: lane.summary, decisions: lane.decisions } };
      }
      const branch = await workingBranch(work, task);
      const outcome = await checkHandback({
        ...context,
        path: work.paths.handback,
        branch,
        batchClose: task.batchClose,
        contributor: task.contributor === undefined ? undefined : { pullRequest: task.contributor.pullRequest, provisional: task.branch },
        closedOutside,
        readClosedIssues,
        read: readPullRequest,
        readBranchPull,
      });
      if (!outcome.ok) {
        return outcome;
      }
      if (outcome.outcome === "settled") {
        return { ok: true, event: { kind: "settled" } };
      }
      if (outcome.outcome === "failed") {
        return { ok: true, event: { kind: "failed", failure: "no-pull-request", reason: outcome.report.en, report: outcome.report } };
      }
      if (task.contributor !== undefined && work.record.branch !== outcome.branch) {
        work.record = { ...work.record, branch: outcome.branch };
        save(work);
      }
      let screenshots;
      if (outcome.screenshots !== undefined) {
        try {
          const { head, images, newViews } = outcome.screenshots;
          screenshots = { head, newViews, images: stageScreenshots(work.paths.folder, work.record.ticket, work.record.attempt, images) };
        } catch (error) {
          return { ok: false, problem: `The screenshot files could not be handed in: ${messageOf(error)} Correct the files and hand back again.` };
        }
      }
      return {
        ok: true,
        event: {
          kind: "finished",
          pullRequest: outcome.pullRequest,
          url: outcome.url,
          closes: [...outcome.closes],
          report: outcome.report,
          ...(outcome.decisions.length === 0 ? {} : { decisions: [...outcome.decisions] }),
          ...(screenshots === undefined ? {} : { screenshots }),
          ...(task.contributor === undefined ? {} : { branch: outcome.branch }),
        },
      };
    } catch (error) {
      return { ok: false, problem: `The current state of the chain on GitHub could not be checked: ${messageOf(error)}. Check GitHub and hand back again.` };
    }
  };

  const checked = async (work: Work): Promise<Checked | undefined> => {
    if (work.assignment !== undefined) {
      const outcome = checkTaskHandback({ paths: work.paths, agentWringArticle: work.assignment.agentWringArticle });
      if (!outcome.ok) {
        return outcome;
      }
      const local = work.record.local;
      let run;
      if (local !== null) {
        const assignment = work.assignment;
        emit(work, { kind: "phase", phase: "checking", detail: `Running the run check of ${local.project} on ${runFolderPath(local.workstream, local.run)}` });
        let finished;
        try {
          finished = await finishLocalRun({ state: local, writeBacks: work.record.flow?.writeBacks ?? [], reference: assignment.ticketReference ?? null, title: assignment.title, outcome: outcome.outcome, now: new Date(now()), checks: checkOptions });
        } catch (error) {
          return { ok: true, event: { kind: "failed", failure: "prepare", reason: `The worker handed back, but the run in ${local.root} could not be recorded: ${messageOf(error)}` } };
        }
        if (!finished.ok) {
          return { ok: true, event: { kind: "failed", failure: "run-check", reason: `The run check of ${runFolderPath(local.workstream, local.run)} in ${local.root} failed. Fix the work and hand back again. Never weaken, change or skip a check:\n${checkReport(clipChecks(finished.checks))}` } };
        }
        run = finished.summary;
      }
      return {
        ok: true,
        event: {
          kind: "delivered",
          outcome: outcome.outcome,
          ...(work.record.commit === null ? {} : { commit: work.record.commit }),
          text: outcome.text,
          ...(outcome.textZh === undefined ? {} : { textZh: outcome.textZh }),
          ...(outcome.textFiles === undefined ? {} : { textFiles: outcome.textFiles }),
          files: [...outcome.files],
          report: outcome.report,
          ...(outcome.products === undefined ? {} : { products: [...outcome.products] }),
          ...(outcome.decisions.length === 0 ? {} : { decisions: [...outcome.decisions] }),
          ...(run === undefined ? {} : { run }),
        },
      };
    }
    return work.task === undefined ? undefined : checkCode(work, work.task);
  };

  const handbackHead = async (work: Work): Promise<string | null> => {
    const credentialed = work.task ?? (work.assignment === undefined ? undefined : credentialedOf(work.assignment));
    if (credentialed === undefined) {
      return null;
    }
    const ref = work.task === undefined || work.task.contributor !== undefined ? "HEAD" : `refs/heads/${work.task.branch}`;
    try {
      const result = await gitFor(credentialed, work.paths.shared).run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], work.paths.worktree);
      return result.code === 0 ? result.stdout.trim() : null;
    } catch (error) {
      log(`Could not read the head of ticket ${work.record.ticket}: ${messageOf(error)}`);
      return null;
    }
  };

  const initializeHandbackProgress = async (work: Work) => {
    if (work.record.handbackProgress !== null) {
      return;
    }
    const head = await handbackHead(work);
    if (!work.stopping) {
      work.record = { ...work.record, handbackProgress: { head, fileSeen: existsSync(work.paths.handback), emptyTurns: 0 } };
      save(work);
    }
  };

  const flowPlace = (work: Work, assignment: TaskAssignment): FlowPlace => {
    const generation = work.generation;
    const local = work.record.local;
    const scratch = scratchFolder(work.paths);
    const sources = local === null ? undefined : Object.fromEntries(local.sources.map((source) => [
      source.name,
      source.kind === "file" ? join(local.root, ...source.copy.split("/"), basename(source.path)) : join(local.root, ...source.copy.split("/")),
    ]));
    return {
      root: local !== null ? local.root : assignment.checkout === null ? scratch : work.paths.worktree,
      artifacts: join(scratch, "flow"),
      output: outputFolder(work.paths),
      local: local !== null,
      writeBack: local === null ? undefined : { root: local.root, run: local.run, sources: local.sources, receipts: join(work.paths.folder, "source-write-backs"), active: () => generation === work.generation && !work.record.ended && !work.stopping },
      ...(local?.workstream === null || local?.workstream === undefined ? {} : { workstreamRoot: join(local.root, local.workstream.path) }),
      ...(sources === undefined ? {} : { sources }),
    };
  };

  const localFlowEnvironment = (work: Work): Record<string, string> => {
    const local = work.record.local;
    if (local === null) return {};
    return { SUPERAGENT2_PROJECT_ROOT: local.root, ...(local.workstream === null ? {} : { SUPERAGENT2_WORKSTREAM: local.workstream.id, SUPERAGENT2_WORKSTREAM_ROOT: join(local.root, local.workstream.path) }) };
  };

  const flowCheck = async (work: Work, assignment: TaskAssignment, given: FlowRunPlan, waited: Waited | undefined) => {
    if (work.advancing) return;
    const generation = work.generation;
    const where = flowPlace(work, assignment);
    mkdirSync(where.artifacts, { recursive: true });
    const expanded = expandModules(given, where);
    if (!expanded.ok) {
      await end(work, { kind: "failed", failure: "task-failed", reason: expanded.reason });
      return;
    }
    const plan = expanded.plan;
    let state = work.record.flow;
    if (state === null) {
      state = initialFlowState(plan, where);
      emit(work, { kind: "flow.artifacts", folder: where.artifacts });
    }
    const missing = state.current !== null && !existsSync(handbackPath(where, state.current));
    if (missing && waitForBackground(work)) return;
    emit(work, { kind: "phase", phase: "checking", detail: "Advancing the flow" });
    const { signal } = work.abort;
    const checkpoint = (flow: FlowRunState, changes: readonly FlowNodeChange[]) => {
      signal.throwIfAborted();
      work.record = { ...work.record, flow };
      save(work);
      for (const change of changes) emit(work, { kind: "flow.node", ...change, ...(change.note === undefined ? {} : { note: change.note.slice(0, 4000) }) });
    };
    let advanced;
    try {
      const run = withFlowBuiltins(checkOptions.runCommand ?? defaultCommandRunner, () => new Date(now()));
      const environment = Object.fromEntries(Object.entries(clean).filter((entry): entry is [string, string] => entry[1] !== undefined));
      const advancing = advanceFlow(plan, state, where, run, { ...environment, ...localFlowEnvironment(work) }, randomUUID, { signal, checkpoint, waitedForBackground: waited !== undefined });
      work.advancing = advancing;
      advanced = await advancing;
    } catch (error) {
      if (signal.aborted) return;
      await end(work, { kind: "failed", failure: "task-failed", reason: `The flow could not advance: ${messageOf(error)}` });
      return;
    } finally {
      delete work.advancing;
    }
    if (generation !== work.generation || work.record.ended || work.stopping) return;
    checkpoint(advanced.state, advanced.changes);
    const step = advanced.step;
    if (step.kind === "agent") {
      const separate = work.record.flow?.separate ?? null;
      if (step.separate && separate?.node !== step.node) {
        const main = separate?.main ?? work.record.session;
        await closeHandle(work);
        work.record = { ...work.record, session: null, flow: { ...advanced.state, separate: { node: step.node, main } } };
        save(work);
        emit(work, { kind: "phase", phase: "started", detail: `Started a separate session for flow step ${step.node}` });
        openProgram(work, assignment, null);
      } else if (!step.separate && separate !== null) {
        await closeHandle(work);
        work.record = { ...work.record, session: separate.main, flow: { ...advanced.state, separate: null } };
        save(work);
        emit(work, { kind: "phase", phase: "resumed", detail: `Returned to the flow's session after step ${separate.node}` });
        openProgram(work, assignment, separate.main);
      }
      startTurn(work, missing ? afterWait(step.prompt, waited) : step.prompt);
      return;
    }
    if (step.kind === "approval") {
      emit(work, { kind: "flow.approval", id: step.id, node: step.node, title: step.title.slice(0, 200), summary: step.summary, images: step.images, ...(step.writeBacks === undefined ? {} : { writeBacks: step.writeBacks }) });
      return;
    }
    if (step.kind === "waiting") return;
    if (step.kind === "failed") {
      await end(work, { kind: "failed", failure: "task-failed", reason: step.reason, ...(advanced.state.limitReached ? { flowLimitReached: true } : {}) });
      return;
    }
    const local = work.record.local;
    if (local !== null && !advanced.state.wrapped) {
      work.record = { ...work.record, flow: { ...advanced.state, wrapped: true } };
      save(work);
      startTurn(work, `[flow] Every step of the flow is done. Update ${local.workstream === null ? "00_rules" : `${local.workstream.path}/00_rules`}/status.md in the project with the result of this run and where to resume${local.workstream === null ? "" : `, and append an entry for this run at the end of ${local.workstream.path}/00_rules/log.md`}, then end your turn. Do not write a hand-back file; the runner does that.`);
      return;
    }
    mkdirSync(where.output, { recursive: true });
    let textName: string | null = null;
    if (step.text !== null) {
      textName = "flow-result.txt";
      writeFileSync(join(where.output, textName), step.text, "utf8");
    }
    if (local !== null) {
      const runFolder = scratchFolder(work.paths);
      writeFileSync(join(runFolder, localRunExpectedFile), `${JSON.stringify(flowExpectedOutputs(plan, where, runFolder), null, 2)}\n`, "utf8");
    }
    const details = step.report.split("\n").slice(1);
    writeFileSync(work.paths.handback, JSON.stringify({
      outcome: "done",
      report: { en: step.report.slice(0, 4000), zh: [`流程 ${plan.definition.title} 运行完成。`, ...details].join("\n").slice(0, 4000) },
      ...(textName === null ? {} : { text: textName }),
      files: step.files,
    }), "utf8");
    const outcome = await checked(work);
    if (outcome === undefined || generation !== work.generation || work.record.ended || work.stopping) return;
    if (outcome.ok) {
      if (outcome.event.kind === "failed" && outcome.event.failure === "run-check") {
        work.record = { ...work.record, flow: FlowRunState.parse({ done: [], failed: null }) };
        save(work);
      }
      if (outcome.event.kind === "delivered" && step.proposals !== null) emit(work, { kind: "flow.proposals", proposals: step.proposals, workstream: work.record.local?.workstream?.path ?? null });
      await end(work, outcome.event.kind === "delivered" ? { ...outcome.event, topicFiles: [...step.topicFiles, ...(textName === null ? [] : [textName])] } : outcome.event);
      return;
    }
    await end(work, { kind: "failed", failure: "task-failed", reason: outcome.problem });
  };

  const adoptionNudge = async (work: Work, given: string, waited: Waited | undefined) => {
    const state = work.record.adoption;
    if (state === null || waitForBackground(work)) return;
    const problem = afterWait(given, waited);
    const nudges = state.nudges + (waited === undefined ? 1 : 0);
    if (nudges >= emptyTurnLimit) {
      await end(work, { kind: "failed", failure: "task-failed", reason: `No valid ${state.stage === "planning" ? "migration plan" : "hand-back"} after ${nudges} turns. ${problem}` });
      return;
    }
    work.record = { ...work.record, adoption: { ...state, nudges } };
    save(work);
    emit(work, { kind: "message", id: randomUUID(), from: "hub", text: problem, delivery: "steered" });
    startTurn(work, `[hub] ${problem}`);
  };

  const adoptionCheck = async (work: Work, target: AdoptionTarget, waited: Waited | undefined) => {
    const state = work.record.adoption;
    if (state === null || state.stage === "approval" || state.stage === "done") return;
    const generation = work.generation;
    const current = () => generation === work.generation && !work.record.ended && !work.stopping;
    const files = adoptionFiles(work);
    const inventory = readJsonFile(AdoptionInventory, files.inventory);
    if (inventory === undefined) {
      await end(work, { kind: "failed", failure: "prepare", reason: `The inventory of ${state.root} is missing on this machine.` });
      return;
    }
    if (state.stage === "planning") {
      emit(work, { kind: "phase", phase: "checking", detail: "Checking the migration plan against the inventory" });
      const path = join(outputFolder(work.paths), adoptionPlanFile);
      if (!existsSync(path)) {
        const given = checkTaskHandback({ paths: work.paths });
        if (given.ok && given.outcome === "failed") {
          await end(work, { kind: "delivered", outcome: "failed", text: given.text, files: [...given.files], report: given.report, ...(given.decisions.length === 0 ? {} : { decisions: [...given.decisions] }) });
          return;
        }
      }
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/u, ""));
      } catch (error) {
        await adoptionNudge(work, existsSync(path)
          ? `The plan ${path} is not valid JSON (${messageOf(error)}). Write it again and end your turn.`
          : `Write the migration plan as JSON to ${path} as your task describes, then end your turn; nothing in the folder may change before the owner approves it.`, waited);
        return;
      }
      const parsed = AdoptionPlan.safeParse(raw);
      if (!parsed.success) {
        await adoptionNudge(work, `The plan ${path} does not have the expected shape: ${parsed.error.issues.slice(0, 20).map((issue) => `${issue.path.join(".") || "(plan)"}: ${issue.message}`).join("; ")}. Correct it and end your turn.`, waited);
        return;
      }
      const problems = adoptionPlanProblems(parsed.data, inventory);
      if (problems.length > 0) {
        await adoptionNudge(work, `The plan ${path} does not match the inventory:\n- ${problems.join("\n- ")}\nCorrect it and end your turn.`, waited);
        return;
      }
      if (!current()) return;
      const id = randomUUID();
      writeFileSync(files.proposed, JSON.stringify({ id, plan: parsed.data }));
      rmSync(work.paths.handback, { force: true });
      work.record = { ...work.record, adoption: { ...state, stage: "approval", pending: id, nudges: 0 } };
      save(work);
      emit(work, { kind: "adoption.plan", id, project: target.id, counts: adoptionCounts(parsed.data, inventory), plan: parsed.data });
      return;
    }
    const plan = readJsonFile(AdoptionPlan, files.approved);
    if (plan === undefined) {
      await end(work, { kind: "failed", failure: "prepare", reason: `The approved plan of ${state.root} is missing on this machine.` });
      return;
    }
    const outcome = checkTaskHandback({ paths: work.paths });
    if (!outcome.ok) {
      await adoptionNudge(work, outcome.problem, waited);
      return;
    }
    const decisions = outcome.decisions.length === 0 ? {} : { decisions: [...outcome.decisions] };
    if (outcome.outcome === "failed") {
      await end(work, { kind: "delivered", outcome: "failed", text: outcome.text, files: [...outcome.files], report: outcome.report, ...decisions });
      return;
    }
    emit(work, { kind: "phase", phase: "checking", detail: `Verifying every file of ${state.root} against the approved plan and running the project check` });
    const lost = await verifyAdoption(state.root, inventory, plan).catch((error: unknown) => [messageOf(error)]);
    if (!current()) return;
    if (lost.length > 0) {
      await end(work, { kind: "failed", failure: "task-failed", reason: `The adoption failed its verification against the inventory:\n- ${lost.slice(0, 40).join("\n- ")}${lost.length > 40 ? `\n- … and ${lost.length - 40} more` : ""}` });
      return;
    }
    const results = await projectCheck(state.root, checkOptions);
    if (!current()) return;
    const checks = { passed: results.every((result) => result.ok), results };
    if (!checks.passed) {
      await adoptionNudge(work, `The project check of ${state.root} failed. Fix the documents, never the checks, and hand back again:\n${checkReport(clipChecks(checks))}`, waited);
      return;
    }
    work.record = { ...work.record, adoption: { ...state, stage: "done" } };
    save(work);
    try {
      finishAdoption(state.root, files.log);
    } catch (error) {
      log(`Could not remove the adoption's staging folder in ${state.root}: ${messageOf(error)}`);
    }
    emit(work, { kind: "adoption.adopted", project: target.id });
    await end(work, { kind: "delivered", outcome: "done", text: outcome.text, files: [...outcome.files], report: outcome.report, ...decisions });
  };

  const adoptionBoundary = (work: Work, task: TaskAssignment, root: string, writable: boolean): WriteBoundary => ({
    projectRoot: root,
    writeRoots: localWriteRoots(work.paths, undefined, writable ? [scratchFolder(work.paths), root] : [scratchFolder(work.paths)]),
    enforcement: task.engine === "claude" ? "hook" : "check",
  });

  const executeAdoption = async (work: Work, task: TaskAssignment, target: AdoptionTarget) => {
    const state = work.record.adoption;
    if (state === null) return;
    const files = adoptionFiles(work);
    const inventory = readJsonFile(AdoptionInventory, files.inventory);
    const proposed = readJsonFile(z.object({ id: z.string(), plan: AdoptionPlan }), files.proposed);
    if (inventory === undefined || proposed === undefined || proposed.id !== state.pending) {
      await end(work, { kind: "failed", failure: "prepare", reason: `The proposed plan or the inventory of ${state.root} is missing on this machine.` });
      return;
    }
    emit(work, { kind: "phase", phase: "checking", detail: `Checking ${state.root} against its inventory before carrying out the approved plan` });
    let compared;
    try {
      compared = await compareWithInventory(state.root, inventory);
    } catch (error) {
      await end(work, { kind: "failed", failure: "prepare", reason: `${state.root} could not be read: ${messageOf(error)}` });
      return;
    }
    if (work.stopping || work.record.ended) return;
    if (compared.problems.length > 0) {
      await end(work, { kind: "failed", failure: "prepare", reason: `${state.root} changed after the inventory, so the approved plan was not carried out and nothing was moved:\n- ${compared.problems.slice(0, 40).join("\n- ")}` });
      return;
    }
    writeFileSync(files.inventory, JSON.stringify(compared.inventory));
    writeFileSync(files.approved, JSON.stringify(proposed.plan));
    work.record = { ...work.record, adoption: { ...state, stage: "executing", pending: null, nudges: 0 } };
    save(work);
    const started = startExecution({ root: state.root, target, inventory: compared.inventory, plan: proposed.plan, logPath: files.log });
    if (!started.ok) {
      await end(work, { kind: "failed", failure: "task-failed", reason: `The approved plan could not be carried out: ${started.reason}` });
      return;
    }
    if (work.stopping || work.record.ended) return;
    const counts = adoptionCounts(proposed.plan, compared.inventory);
    emit(work, { kind: "phase", phase: "prepared", detail: `Carried out the approved plan in ${state.root}: deleted ${counts.deleted}, moved ${counts.moved} and kept ${counts.unchanged} file(s) in place, and wrote ${started.written.length} standard file(s)` });
    const boundary = adoptionBoundary(work, task, state.root, true);
    work.boundary = boundary;
    await closeHandle(work);
    try {
      openProgram(work, task, work.record.session);
    } catch (error) {
      await end(work, { kind: "failed", failure: "program", reason: messageOf(error) });
      return;
    }
    const prompt = [
      `[hub] The owner approved the migration plan, and the runner carried it out in ${state.root}: it deleted the ${counts.deleted} listed file(s), moved ${counts.moved} file(s), left ${counts.unchanged} in place and wrote the ${started.written.length} standard file(s) that were missing, including .superagent2/project.json.`,
      `The approved plan is in ${files.approved}, and a copy of every original file is kept until the adoption ends.`,
      "Now write the documents of the plan as stage 2 of your task describes, run node .superagent2/check.mjs in the folder, and hand back.",
      boundaryNote(task.engine, boundary),
    ].join("\n");
    startTurn(work, work.record.session === null ? `${taskBrief(task, placeOf(work, task))}\n\n${prompt}` : prompt);
  };

  const prepareAdoption = async (work: Work, task: TaskAssignment, target: AdoptionTarget): Promise<string | undefined> => {
    const files = adoptionFiles(work);
    const state = work.record.adoption;
    if (state !== null && state.root === target.path && existsSync(files.inventory)) {
      work.boundary = adoptionBoundary(work, task, target.path, state.stage === "executing");
      return `Continued the adoption of ${target.path} at its ${state.stage} stage`;
    }
    mkdirSync(files.folder, { recursive: true });
    const leftover = readJsonFile(AdoptionInventory, files.inventory);
    if (existsSync(files.log) && leftover !== undefined) {
      const problems = await restoreAdoption(target.path, leftover, files.log).catch((error: unknown) => [messageOf(error)]);
      if (problems.length > 0) {
        await end(work, { kind: "failed", failure: "prepare", reason: `An earlier attempt left ${target.path} partly adopted, and it could not be restored:\n- ${problems.slice(0, 20).join("\n- ")}` });
        return undefined;
      }
    }
    const taken = await takeInventory(target, { platform: process.platform, now });
    if (!taken.ok) {
      await end(work, { kind: "failed", failure: "prepare", reason: taken.reason });
      return undefined;
    }
    writeFileSync(files.inventory, JSON.stringify(taken.inventory));
    for (const stale of [files.proposed, files.approved]) rmSync(stale, { force: true });
    work.record = { ...work.record, adoption: { root: target.path, stage: "planning", pending: null, nudges: 0 } };
    save(work);
    const boundary = adoptionBoundary(work, task, target.path, false);
    work.boundary = boundary;
    const bytes = taken.inventory.files.reduce((sum, file) => sum + file.size, 0);
    return `Took the inventory of ${target.path}: ${taken.inventory.files.length} file(s), ${bytes} bytes, changing nothing; ${boundaryNote(task.engine, boundary)}`;
  };

  const waitForBackground = (work: Work): boolean => {
    const handle = work.handle;
    const background = handle?.background?.();
    if (!background) return false;
    const generation = work.generation;
    let waiting = true;
    let cancel = (): void => undefined;
    const resume = (waited: Waited) => {
      if (!waiting) return;
      waiting = false;
      cancel();
      if (generation !== work.generation || work.handle !== handle || work.record.ended || work.stopping) return;
      if (waited === "expired") background.abandon();
      work.waited = waited;
      track(work.record.ticket, check(work));
    };
    emit(work, { kind: "phase", phase: "turn", detail: "Waiting for a command the worker left running in the background before asking for the hand-back" });
    cancel = backgroundTimer(() => resume("expired"));
    void background.ended.then(() => resume("ended"));
    return true;
  };

  const check = async (work: Work) => {
    const waited = work.waited;
    work.waited = undefined;
    if (work.task === undefined && work.assignment === undefined) {
      return;
    }
    const question = readTaskQuestion(work.paths);
    const newerHandback = question !== undefined && existsSync(work.paths.handback)
      && statSync(work.paths.handback).mtimeMs > statSync(taskQuestionPath(work.paths)).mtimeMs
      && (work.assignment === undefined || checkTaskHandback({ paths: work.paths, agentWringArticle: work.assignment.agentWringArticle }).ok);
    if (question !== undefined && !newerHandback) {
      if (work.record.question?.text !== question) {
        const pending = { id: randomUUID(), text: question };
        work.record = { ...work.record, question: pending };
        save(work);
        rmSync(taskQuestionPath(work.paths), { force: true });
        emit(work, { kind: "question", ...pending });
        return;
      }
      rmSync(taskQuestionPath(work.paths), { force: true });
    }
    const adoption = work.assignment?.adoption;
    if (work.assignment !== undefined && adoption !== undefined) {
      await adoptionCheck(work, adoption, waited);
      return;
    }
    const plan = work.assignment?.flow;
    if (work.assignment !== undefined && plan !== undefined) {
      await flowCheck(work, work.assignment, plan, waited);
      return;
    }
    const generation = work.generation;
    emit(work, {
      kind: "phase",
      phase: "checking",
      detail: work.assignment === undefined ? "Checking the hand-back and the pull request" : "Checking the hand-back and the files to deliver",
    });
    const outcome = await checked(work);
    if (outcome === undefined || generation !== work.generation || work.record.ended || work.stopping) {
      return;
    }
    if (outcome.ok) {
      await end(work, outcome.event);
      return;
    }
    if (waitForBackground(work)) return;
    const head = await handbackHead(work);
    if (generation !== work.generation || work.record.ended || work.stopping) {
      return;
    }
    const previous = work.record.handbackProgress;
    const filePresent = existsSync(work.paths.handback);
    const committed = head !== null && previous?.head != null && head !== previous.head;
    const newFile = filePresent && !previous?.fileSeen;
    const emptyTurns = committed || newFile ? 0 : (previous?.emptyTurns ?? 0) + (waited === undefined ? 1 : 0);
    work.record = { ...work.record, handbackProgress: {
      head: head ?? previous?.head ?? null,
      fileSeen: filePresent || (previous?.fileSeen ?? false),
      emptyTurns,
    } };
    if (emptyTurns >= emptyTurnLimit) {
      await end(work, {
        kind: "failed",
        failure: "no-pull-request",
        reason: `No valid hand-back after ${emptyTurns} consecutive turns without progress. ${outcome.problem}`,
      });
      return;
    }
    save(work);
    const problem = afterWait(outcome.problem, waited);
    emit(work, { kind: "message", id: randomUUID(), from: "hub", text: problem, delivery: "steered" });
    startTurn(work, `[hub] ${problem}`);
  };

  const openProgram = (work: Work, task: WorkTask | TaskAssignment, session: string | null): void => {
    if (work.stopping) return;
    const credentialed = "repository" in task ? task : credentialedOf(task);
    const environment = credentialed === undefined ? mergeEnvironment(clean, {}) : environmentOf(credentialed, work.paths.shared, "repository" in task);
    if (task.phoneSerial) setPhoneEnvironment(environment, task.phoneSerial);
    if ("repository" in task && task.integrationBranch) {
      environment.SUPERAGENT2_HUB_VERIFIES = "1";
      environment.SUPERAGENT2_BATCH_LANE = "1";
      environment.SUPERAGENT2_CHECK_BASE = `refs/remotes/${trackingRemote(work.paths)}/${task.integrationBranch}`;
    } else if ("repository" in task && task.hubVerifies && !task.batchClose && !task.contributor) environment.SUPERAGENT2_HUB_VERIFIES = "1";
    if (work.paths.shared) environment.GH_REPO = work.record.repository;
    if (work.paths.artifacts !== undefined) environment[artifactsVariable] = work.paths.artifacts.path;
    const boundary = work.record.kind === "task" ? work.boundary : undefined;
    delete environment[writeRootsVariable];
    delete environment[projectRootVariable];
    delete environment[workstreamRootVariable];
    if (boundary !== undefined) Object.assign(environment, boundaryEnvironment(boundary));
    const program = find(engineExecutables[task.engine]);
    if (program === undefined) {
      throw new Error(`${engineExecutables[task.engine]} is not installed on this machine`);
    }
    const adapter = adapters(task.engine, {
      program,
      model: task.model,
      effort: task.effort,
      environment,
      clock: { now },
      client: "super-agent2-worker",
      codexConfig: workerCodexConfig,
      processTree: true,
      log,
      ...(options.termination === undefined ? {} : { termination: options.termination }),
    });
    const handle = adapter.open({ session, tools: null, ...(task.extraMcp === undefined ? {} : { extraMcp: task.extraMcp }), ...(boundary === undefined ? {} : { boundary }), workspace: work.record.kind === "task" && task.engine === "antigravity" && work.record.local === null ? scratchFolder(work.paths) : work.paths.worktree }, (event) => onProgram(work, handle, event));
    work.handle = handle;
    const pid = handle.processId?.();
    if (pid !== undefined) {
      work.pid = pid;
      options.ledger?.add(pid);
    }
  };

  const pendingWrites = new WeakMap<ProgramHandle, Map<string, string[]>>();

  const onProgram = (work: Work, handle: ProgramHandle, event: ProgramEvent) => {
    if (work.handle !== handle || work.record.ended || work.stopping) {
      return;
    }
    switch (event.type) {
      case "session":
        work.record = { ...work.record, session: event.session };
        save(work);
        emit(work, { kind: "session", session: event.session });
        return;
      case "model":
        reportRan(work, event.model, event.effort);
        return;
      case "text":
        if (!work.ran) {
          reportRan(work, undefined, undefined);
        }
        emit(work, { kind: "text", block: event.block, delta: event.delta });
        return;
      case "tool.started":
        if (!work.ran) {
          reportRan(work, undefined, undefined);
        }
        if (work.record.local) {
          const paths = fileToolTargets(event.name, event.input);
          if (paths.length) {
            const pending = pendingWrites.get(handle) ?? new Map<string, string[]>();
            pending.set(event.call, paths);
            pendingWrites.set(handle, pending);
          }
        }
        emit(work, { kind: "tool.started", call: event.call, name: event.name, input: event.input });
        return;
      case "tool.output":
        emit(work, { kind: "tool.output", call: event.call, delta: event.delta });
        return;
      case "tool.finished": {
        const pending = pendingWrites.get(handle);
        if (event.ok && work.record.local) rememberWorkerWrites(work.record.local, event.writtenPaths ?? pending?.get(event.call) ?? []);
        pending?.delete(event.call);
        emit(work, { kind: "tool.finished", call: event.call, output: event.output, ok: event.ok });
        return;
      }
      case "turn.finished": {
        work.turn = false;
        if (!work.ran) {
          reportRan(work, undefined, undefined);
        }
        if (startQueued(work)) return;
        track(work.record.ticket, check(work));
        return;
      }
      case "failed":
        if (event.lostSession && !work.freshTried && (work.task !== undefined || work.assignment !== undefined)) {
          work.freshTried = true;
          const task = work.task;
          const assignment = work.assignment;
          const given = work.given.splice(0);
          const startAgain = (prompt: string) => {
            const next = joined(given, prompt);
            startTurn(work, next.text, next.images);
            work.given = given;
          };
          track(work.record.ticket,
            (async () => {
              await closeHandle(work);
              work.record = { ...work.record, session: null };
              save(work);
              if (assignment !== undefined) {
                openProgram(work, assignment, null);
                startAgain(taskBrief({ ...assignment, note: taskLostSessionNote() }, placeOf(work, assignment)));
              } else if (task !== undefined) {
                const followUp = task.followUp;
                if (followUp !== undefined) emit(work, { kind: "follow-up", outcome: "takeover", lostSession: true });
                openProgram(work, task, null);
                const note = [lostSessionNote(), followUp?.takeoverNote, task.batchClose && task.note].filter(Boolean).join("\n\n");
                const base = work.record.base;
                const state = followUp === undefined || base === null ? "" : takeoverText(
                  await folderState(gitFor(task, work.paths.shared), work.paths.worktree, base, trackingRemote(work.paths)), task.branch, base,
                );
                if (!work.stopping) startAgain([brief({ ...task, note }, place(work)), state].filter(Boolean).join("\n\n"));
              }
            })().catch((error: unknown) => end(work, { kind: "failed", failure: "program", reason: messageOf(error) })),
          );
          return;
        }
        track(work.record.ticket, end(work, { kind: "failed", failure: "program", reason: event.reason }));
        return;
      case "unavailable": {
        const unsent = work.queue.splice(0).map((prompt) => prompt.message.id);
        track(work.record.ticket, end(work, { kind: "unavailable", reason: event.reason, until: event.until, unsent, ...(event.category === undefined ? {} : { category: event.category }) }));
        return;
      }
    }
  };

  const resumeQuestion = (work: Work) => {
    if (work.record.question !== null) {
      emit(work, { kind: "question", ...work.record.question });
      startQueued(work);
      return true;
    }
    return false;
  };

  const begin = async (work: Work, task: WorkTask) => {
    emit(work, { kind: "phase", phase: "preparing", detail: `Preparing ${task.repository} on branch ${task.branch}` });
    await learnIdentity(task, work.abort.signal).catch(() => undefined);
    if (work.stopping) return;
    const git = gitFor(task, work.paths.shared, work.abort.signal);
    let prepared;
    try {
      prepared = await preparing(work, () => prepareWorktree(git, remote, task.repository, task.branch, work.paths, removals, task.integrationBranch, task.mergeDefault));
    } catch (error) {
      if (!work.stopping) await end(work, { kind: "failed", failure: "prepare", reason: messageOf(error) });
      return;
    }
    if (work.task !== task || work.stopping) {
      return;
    }
    work.record = { ...work.record, base: prepared.base };
    save(work);
    if (prepared.movedAside !== null) log(movedAsideNote(prepared.movedAside));
    emit(work, {
      kind: "phase",
      phase: "prepared",
      detail: [prepared.created
        ? `Created the worktree ${work.paths.worktree} on ${task.branch} from ${prepared.from}`
        : prepared.switched
          ? `Switched the worktree ${work.paths.worktree} to the new branch ${task.branch} from ${prepared.from}${
              prepared.leftover === null
                ? ""
                : prepared.leftover.carried
                  ? `, carrying over the uncommitted changes found there (a copy is on ${prepared.leftover.branch})`
                  : `; the uncommitted changes found there did not apply cleanly and are kept on ${prepared.leftover.branch}`
            }`
          : `Reusing the worktree ${work.paths.worktree} on ${task.branch}`, movedAsideNote(prepared.movedAside), checkoutMatchNote(work.paths), artifactsNote(work)].filter(Boolean).join(". "),
    });
    const context = issueContext(work, task);
    let closedOutside: number[];
    let issueRequiresPen = task.issues.some((issue) => mentionsPen(issue.title));
    try {
      closedOutside = await readClosedIssues(context, context.outstanding, (body) => { issueRequiresPen ||= mentionsPen(body); });
    } catch (error) {
      if (!work.stopping) {
        await end(work, { kind: "failed", failure: "prepare", reason: `Could not check the chain's issues on GitHub: ${messageOf(error)}` });
      }
      return;
    }
    if (work.stopping) {
      return;
    }
    let handbackNote = "";
    if (context.outstanding.every((number) => closedOutside.includes(number))) {
      const outcome = await checkCode(work, task, closedOutside);
      if (work.stopping) {
        return;
      }
      if (outcome.ok) {
        await end(work, outcome.event);
        return;
      }
      handbackNote = `[hub] ${outcome.problem}`;
    }
    let baseNote = "";
    const followUp = task.followUp;
    if (followUp !== undefined) {
      const baseRef = `${trackingRemote(work.paths)}/${prepared.base}`;
      const args = followUp.fromCommit === null
        ? ["log", "-1", "--oneline", baseRef, "--"]
        : ["log", "--max-count=20", "--oneline", `${followUp.fromCommit}..${baseRef}`, "--"];
      const history = await git.run(args, work.paths.worktree);
      if (work.stopping) return;
      const changes = history.code === 0 ? history.stdout.trim() || "(no newer commits)" : "(the earlier merge commit could not be compared)";
      baseNote = [
        `This follow-up runs on branch ${task.branch} in ${work.paths.worktree}, based on the current default branch ${prepared.base}.`,
        followUp.fromCommit === null ? "Current default branch head:" : `Recent commits on the default branch since ${followUp.fromCommit}:`,
        changes,
      ].join("\n");
    }
    const currentTask = {
      ...task, closedOutside,
      ...(followUp === undefined ? {} : { followUp: { ...followUp, takeoverNote: [followUp.takeoverNote, baseNote].join("\n\n") } }),
    };
    work.task = currentTask;
    await initializeHandbackProgress(work);
    if (work.stopping) {
      return;
    }
    if (!await preparePen(work, task, issueRequiresPen) || work.stopping) return;
    const session = task.session ?? work.record.session;
    try {
      openProgram(work, task, session);
    } catch (error) {
      await end(work, { kind: "failed", failure: "program", reason: messageOf(error) });
      return;
    }
    if (resumeQuestion(work)) return;
    const where = place(work);
    const waiting = work.queue.splice(0);
    const leftover = prepared.leftover === null ? [] : [leftoverText({ ...prepared.leftover, into: task.branch, base: prepared.base })];
    const state = task.takeover ? [takeoverText(await folderState(git, work.paths.worktree, prepared.base, trackingRemote(work.paths)), task.branch, prepared.base)] : [];
    if (work.task !== currentTask || work.stopping) {
      return;
    }
    if (followUp !== undefined) {
      emit(work, { kind: "follow-up", outcome: followUp.resumeOriginal && session !== null ? "resumed" : "takeover" });
    }
    const withWaiting = (prompt: string) => {
      const next = joined(waiting, [prompt, ...leftover, ...state, handbackNote].filter(Boolean).join("\n\n"));
      startTurn(work, next.text, next.images, waiting);
    };
    if (session === null) {
      emit(work, { kind: "phase", phase: "started", detail: `Started ${task.engine} with ${task.model} at ${task.effort}` });
      const note = followUp === undefined ? currentTask.note : [currentTask.followUp?.takeoverNote, currentTask.note].filter(Boolean).join("\n\n");
      withWaiting(brief({ ...currentTask, note }, where));
      return;
    }
    emit(work, { kind: "phase", phase: "resumed", detail: `Resumed the ${task.engine} session ${session} with ${task.model} at ${task.effort}` });
    const note = [task.note, baseNote].filter(Boolean).join("\n\n");
    withWaiting(note === "" ? resumeText(currentTask, where) : continueText(currentTask, where, note));
  };

  const buildLocal = async (work: Work, task: TaskAssignment) => {
    const controller = new AbortController();
    work.buildAbort = controller;
    emit(work, { kind: "phase", phase: "started", detail: "Building the local edition" });
    let report: Extract<WorkEvent, { kind: "delivered" }>;
    try {
      if (options.localBuild === undefined) throw new Error("This runner does not manage a local installation");
      const logPath = join(work.paths.artifacts?.path ?? work.paths.folder, `local-build-${task.attempt}.log`);
      writeFileSync(logPath, "", { mode: 0o600 });
      const build = options.localBuild;
      const start = () => build(task, controller.signal, (output) => appendFileSync(logPath, output));
      const commit = await (options.heavy === undefined ? start() : options.heavy.run(controller.signal, start));
      work.record = { ...work.record, commit };
      report = {
        kind: "delivered", commit, text: null, files: [],
        report: { en: `Built ${commit} for the local edition.`, zh: `已为本地版构建 ${commit}。` },
      };
    } catch (error) {
      const output = messageOf(error).slice(-12_000);
      report = {
        kind: "delivered", outcome: "failed", text: null, files: [],
        report: { en: `The local build failed.
${output}`, zh: `本地版构建失败。
${output}` },
      };
    }
    delete work.buildAbort;
    if (!work.stopping) await end(work, report);
  };

  const openRun = async (work: Work, task: TaskAssignment, target: NonNullable<TaskAssignment["localProject"]>): Promise<string | undefined> => {
    const precheck = async () => {
      const limit = new AbortController();
      const cancel = schedule(processLimits.check, () => limit.abort());
      try {
        return await projectCheck(target.path, { ...checkOptions, signal: AbortSignal.any([work.abort.signal, limit.signal]) });
      } finally {
        cancel();
      }
    };
    const opened = await openLocalRun({ target, ticket: localHolder(work), title: task.title, machine: options.machine ?? null, now: new Date(now()), precheck, ...(task.edits === undefined ? {} : { edits: task.edits }), ...(target.workstream === undefined ? {} : { workstream: target.workstream }), ...(task.flow === undefined ? {} : { sources: flowSources(task.flow.definition) }) });
    if (work.assignment !== task || work.stopping) return undefined;
    if (!opened.ok) {
      await end(work, { kind: "failed", failure: "prepare", reason: opened.reason });
      return undefined;
    }
    const located = localTaskPaths(work.paths, target.path, runFolderPath(opened.state.workstream, opened.state.run));
    work.paths = task.engine === "antigravity" ? antigravityTaskPaths(located, task.ticket) : located;
    work.record = { ...work.record, local: opened.state, workspace: locationOf(work.paths) };
    save(work);
    rememberLocalRun(work.paths.folder, { root: opened.state.root, holder: localHolder(work) });
    const { state } = opened;
    return `${opened.resumed ? "Continued" : "Started"} the run ${state.run} in ${state.root}`;
  };

  const writeBoundary = async (work: Work, task: TaskAssignment, projectRoot: string): Promise<WriteBoundary> => {
    const program = task.engine === "codex" ? find(engineExecutables.codex) : undefined;
    const sandbox = program !== undefined && await probeSandbox(program, mergeEnvironment(clean, {}), projectRoot).catch(() => false);
    const local = work.record.local;
    const workstreamRoot = local?.workstream === null || local?.workstream === undefined ? undefined : join(projectRoot, local.workstream.path);
    const roots = workstreamRoot === undefined || local === null ? localWriteRoots(work.paths) : localWriteRoots(work.paths, undefined, [workstreamRoot]);
    return { projectRoot, ...(workstreamRoot === undefined ? {} : { workstreamRoot }), writeRoots: roots, enforcement: writeEnforcement(task.engine, sandbox) };
  };

  const beginTask = async (work: Work, task: TaskAssignment) => {
    const target = task.localProject;
    emit(work, { kind: "phase", phase: "preparing", detail: target === undefined
      ? `Preparing the scratch folder ${scratchFolder(work.paths)}${task.checkout === null ? "" : ` and a checkout of ${task.checkout.repository}`}`
      : `Preparing a run in the local project ${target.id} at ${target.path}` });
    const details: string[] = [];
    try {
      if (task.adoption !== undefined) {
        const detail = await prepareAdoption(work, task, task.adoption);
        if (detail === undefined || work.assignment !== task || work.stopping) return;
        details.push(detail);
      }
      if (target !== undefined) {
        const pending = openRun(work, task, target);
        work.preparing = pending;
        const detail = await pending.finally(() => {
          work.preparing = undefined;
        });
        if (detail === undefined || work.assignment !== task || work.stopping) return;
        details.push(detail);
        const boundary = await writeBoundary(work, task, target.path);
        if (work.assignment !== task || work.stopping) return;
        work.boundary = boundary;
        details.push(boundaryNote(task.engine, boundary));
      }
      const files = new Map<string, string>();
      for (const material of task.materials) {
        if (material.attachment !== null && material.attachment !== undefined) {
          files.set(material.name, await fetchAttachment(work, task.attempt, material.attachment));
        }
      }
      if (work.assignment !== task || work.stopping) {
        return;
      }
      prepareScratch(work.paths, task.materials, files);
      if (task.adoption !== undefined) writeFileSync(join(inputFolder(work.paths), adoptionInventoryFile), readFileSync(adoptionFiles(work).inventory));
      details.push(`Prepared the ${target === undefined ? "scratch" : "run"} folder ${scratchFolder(work.paths)} with ${task.materials.length} material(s)`);
      const credentialed = credentialedOf(task);
      if (task.checkout !== null && credentialed !== undefined) {
        await learnIdentity(credentialed, work.abort.signal).catch(() => undefined);
        if (work.stopping) return;
        const wanted = task.checkout;
        const checkout = await preparing(work, () => prepareCheckout(gitFor(credentialed, work.paths.shared, work.abort.signal), remote, wanted, work.paths, removals));
        if (work.assignment !== task || work.stopping) {
          return;
        }
        work.record = { ...work.record, commit: checkout.commit, base: checkout.base };
        save(work);
        if (checkout.movedAside !== null) log(movedAsideNote(checkout.movedAside));
        const matchNote = checkoutMatchNote(work.paths);
        if (matchNote !== "") details.push(matchNote);
        if (checkout.movedAside !== null) details.push(movedAsideNote(checkout.movedAside));
        details.push(`${checkout.created ? "Checked out" : "Kept the checkout of"} ${task.checkout.repository} at ${checkout.commit} in ${work.paths.worktree}`);
        if (task.deploys) {
          const reading = readDeploymentAt(work.paths.worktree);
          const problem = deploymentProblem(reading, options.machine, checkout.commit);
          if (problem !== undefined) {
            await end(work, { kind: "failed", failure: "prepare", reason: problem });
            return;
          }
          if (reading?.ok) work.deployment = reading.file;
        }
      }
    } catch (error) {
      if (!work.stopping) await end(work, { kind: "failed", failure: "prepare", reason: messageOf(error) });
      return;
    }
    if (work.assignment !== task || work.stopping) {
      return;
    }
    const note = artifactsNote(work);
    if (note !== "") details.push(note);
    emit(work, { kind: "phase", phase: "prepared", detail: details.join("; ") });
    await initializeHandbackProgress(work);
    if (work.stopping) {
      return;
    }
    if (!await preparePen(work, task) || work.stopping) return;
    const session = task.session ?? work.record.session;
    try {
      openProgram(work, task, session);
    } catch (error) {
      await end(work, { kind: "failed", failure: "program", reason: messageOf(error) });
      return;
    }
    if (resumeQuestion(work)) return;
    const where = placeOf(work, task);
    const waiting = work.queue.splice(0);
    const credentialedNow = credentialedOf(task);
    const checkoutState = task.takeover && task.checkout !== null && credentialedNow !== undefined ? await folderState(gitFor(credentialedNow, work.paths.shared), work.paths.worktree, null) : null;
    const state = task.takeover ? [takeoverTaskText(listOutput(work.paths), checkoutState, where)] : [];
    if (work.assignment !== task || work.stopping) {
      return;
    }
    const withWaiting = (prompt: string) => {
      const next = joined(waiting, [prompt, ...state].join("\n\n"));
      startTurn(work, next.text, next.images, waiting);
    };
    if (session === null) {
      emit(work, { kind: "phase", phase: "started", detail: `Started ${task.engine} with ${task.model} at ${task.effort}` });
      withWaiting(taskBrief(task, where));
      return;
    }
    emit(work, { kind: "phase", phase: "resumed", detail: `Resumed the ${task.engine} session ${session} with ${task.model} at ${task.effort}` });
    withWaiting(task.note === null ? taskResumeText(task, where) : taskContinueText(task, where, task.note));
  };

  let stoppingPhone: Promise<void> | undefined;
  const checkPhone = async (serial: string) => {
    if (stoppingPhone) await stoppingPhone;
    return options.checkPhone?.(serial) ?? false;
  };

  const start = async (given: { readonly code: WorkTask } | { readonly assignment: TaskAssignment }) => {
    const task = "code" in given ? given.code : given.assignment;
    const existing = works.get(task.ticket);
    if (existing !== undefined && existing.record.attempt === task.attempt && (existing.live || existing.record.ended)) {
      return;
    }
    if (existing?.live === true) {
      existing.stopping = true;
      existing.abort.abort();
      existing.buildAbort?.abort();
      existing.penAbort?.abort();
      existing.generation += 1;
      abandonParts(existing, "A newer attempt replaced this one");
      await closeHandle(existing);
      await existing.advancing?.catch(() => undefined);
      await existing.preparing?.catch(() => undefined);
      existing.pen?.release();
      existing.live = false;
      if (closing) return;
    }
    const folderOf = task.folder ?? task.ticket;
    const repository = "code" in given ? given.code.repository : (given.assignment.checkout?.repository ?? "");
    const fallback = "code" in given ? workPaths(options.home, repository, task.ticket, folderOf) : taskPaths(options.home, task.ticket, repository, folderOf);
    const workspaceOf = "code" in given ? given.code.followUp?.workspaceOf : undefined;
    const storage = options.storage?.() ?? {};
    const location = repositoryLocation(storage, repository);
    const previous = workspaceOf === undefined ? null : readWorkspace(workspaceOf);
    const recreate = previous && (location || previous.overridden) && !existsSync(previous.worktree);
    const workspace = knownWorkspace(existing) ?? (recreate ? null : previous ?? knownWorkspace(works.get(folderOf)));
    const paths = useLocation(fallback, workspace);
    const sameAttempt = existing !== undefined && existing.record.attempt === task.attempt;
    if (existing !== undefined && !sameAttempt) {
      for (const name of existsSync(paths.folder) ? readdirSync(paths.folder) : []) {
        if (name.startsWith("events-")) {
          rmSync(join(paths.folder, name), { force: true });
        }
      }
      rmSync(paths.handback, { force: true });
      rmSync(taskQuestionPath(paths), { force: true });
    }
    const record: WorkRecord = {
      kind: "code" in given ? "code" : "task",
      ticket: task.ticket,
      attempt: task.attempt,
      repository,
      branch: "code" in given ? given.code.branch : "",
      title: task.title,
      issues: "code" in given ? given.code.issues : [],
      engine: task.engine,
      model: task.model,
      effort: task.effort,
      session: sameAttempt ? existing.record.session : null,
      base: sameAttempt ? existing.record.base : null,
      commit: existing === undefined ? null : existing.record.commit,
      folder: task.folder ?? null,
      workspace,
      handbackProgress: sameAttempt ? existing.record.handbackProgress : null,
      question: sameAttempt ? existing.record.question : null,
      flow: sameAttempt ? existing.record.flow : null,
      adoption: sameAttempt ? existing.record.adoption : null,
      local: existing === undefined ? null : existing.record.local,
      ended: false,
    };
    damaged.delete(task.ticket);
    const work = blank(record, paths);
    if (sameAttempt) work.seq = Math.max(work.seq, existing.seq);
    work.live = true;
    if ("code" in given) {
      work.task = given.code;
    } else {
      work.assignment = given.assignment;
    }
    works.set(task.ticket, work);
    save(work);
    changed();
    try {
      if (task.phoneSerial) {
        const checking = checkPhone(task.phoneSerial);
        work.inbox = checking.then(() => undefined, () => undefined);
        const attached = await checking;
        if (work.stopping || closing) return;
        if (!attached) {
          work.live = false;
          changed();
          options.send({ type: "work.deferred", ticket: task.ticket, attempt: task.attempt });
          return;
        }
      }
      const projects = storage.projectsDir ?? (location && join(options.home, "repos"));
      const localProject = "assignment" in given && given.assignment.localProject !== undefined;
      if (workspace === null && projects !== undefined && !localProject && !("assignment" in given && given.assignment.localBuild === true)) {
        await preparing(work, async () => {
          if (work.stopping) return;
          const credentialed = "code" in given ? given.code : credentialedOf(given.assignment);
          if (credentialed === undefined) {
            const { folder, movedAside } = taskFolderInProjects(projects, folderOf, (path) => [...works.values()].some((other) => other !== work && other.live && samePath(other.paths.worktree, path)));
            work.paths = { ...paths, worktree: folder, scratch: folder };
            if (movedAside !== null) {
              log(movedAsideNote(movedAside));
              emit(work, { kind: "phase", phase: "preparing", detail: movedAsideNote(movedAside) });
            }
          } else {
            const git = gitFor(credentialed, true, work.abort.signal);
            const clone = location && await requiredCheckout(git, location);
            if (storage.projectsDir === undefined) mkdirSync(projects, { recursive: true });
            work.paths = await pathsInProjects(git, remote, projects, repository, folderOf, paths, clone);
          }
          work.record = { ...work.record, workspace: locationOf(work.paths) };
          save(work);
        });
      } else if (workspace === null) {
        work.record = { ...work.record, workspace: locationOf(paths) };
        save(work);
      }
      if (work.stopping) return;
      if ("assignment" in given && task.engine === "antigravity") work.paths = antigravityTaskPaths(work.paths, task.ticket);
      if (existing !== undefined && !sameAttempt && "assignment" in given && !given.assignment.takeover) {
        if (localProject) {
          rmSync(work.paths.handback, { force: true });
          rmSync(taskQuestionPath(work.paths), { force: true });
        } else {
          clearOutput(work.paths);
        }
      }
      const artifacts = await ticketArtifacts(options.home, storage.artifactsDir, repository || null, task.ticket, options.probeTimeout);
      if (work.stopping) return;
      work.paths = { ...work.paths, artifacts };
    } catch (error) {
      if (!work.stopping) await end(work, { kind: "failed", failure: "prepare", reason: messageOf(error) });
      return;
    }
    try {
      if ("code" in given) {
        await begin(work, given.code);
      } else if (given.assignment.localBuild === true) {
        await buildLocal(work, given.assignment);
      } else {
        await beginTask(work, given.assignment);
      }
    } catch (error) {
      if (work.stopping) return;
      log(`Ticket ${work.record.ticket} could not be started: ${messageOf(error)}`);
      await end(work, { kind: "failed", failure: "prepare", reason: messageOf(error) });
    }
  };

  const sync = (ticket: number, attempt: number, after: number) => {
    const work = works.get(ticket);
    if (work === undefined || work.record.attempt !== attempt) {
      return;
    }
    work.seq = Math.max(work.seq, after);
    const file = eventsFile(work.paths, attempt);
    if (!existsSync(file)) {
      return;
    }
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.trim() === "") {
        continue;
      }
      let parsed;
      try {
        parsed = EventLine.parse(JSON.parse(line));
      } catch {
        continue;
      }
      if (parsed.seq > after) {
        options.send({ type: "work.event", ticket, attempt, seq: parsed.seq, at: parsed.at, event: parsed.event as WorkEvent });
      }
    }
  };

  const serveFile = async (asked: FetchFile) => {
    const reply = (data: string | null, problem: string | null) =>
      options.send({ type: "work.file.part", ticket: asked.ticket, attempt: asked.attempt, name: asked.name, offset: asked.offset, data, problem });
    const work = works.get(asked.ticket);
    if (work === undefined || work.record.attempt !== asked.attempt) {
      reply(null, `This machine has no matching work for attempt ${asked.attempt}`);
      return;
    }
    const length = Math.min(asked.length, filePartBytes);
    try {
      const folder = work.record.kind === "task" ? outputFolder(work.paths) : screenshotTransferFolder(work.paths.folder, asked.ticket, asked.attempt);
      const path = join(folder, asked.name);
      if (work.record.kind === "code" && (!/^image-[0-9a-f-]{36}\.(png|jpg)$/.test(asked.name) || !lstatSync(folder).isDirectory() || !lstatSync(path).isFile())) {
        reply(null, "The requested file is not a staged screenshot");
        return;
      }
      const handle = await open(path, "r");
      try {
        const buffer = Buffer.alloc(length);
        let read = 0;
        while (read < length) {
          const { bytesRead } = await handle.read(buffer, read, length - read, asked.offset + read);
          if (bytesRead === 0) {
            break;
          }
          read += bytesRead;
        }
        reply(buffer.subarray(0, read).toString("base64"), null);
      } finally {
        await handle.close();
      }
    } catch (error) {
      reply(null, messageOf(error));
    }
  };

  const askPart = (key: string, entry: Asked) => {
    if (!linked) return;
    entry.cancel();
    entry.cancel = schedule(partLimitMilliseconds, () =>
      takeAsked(key)?.reject(new Error(`The hub sent nothing for ${partLimitMilliseconds / 60_000} minutes after it was asked for an attachment`)));
    try {
      options.send(entry.request);
    } catch (error) {
      takeAsked(key)?.reject(error instanceof Error ? error : new Error(messageOf(error)));
    }
  };

  const partKey = (part: { readonly ticket: number; readonly attempt: number; readonly attachment: string; readonly offset: number }) =>
    `${part.ticket}:${part.attempt}:${part.attachment}:${part.offset}`;

  const requestPart = (work: Work, attempt: number, attachment: string, offset: number, length: number): Promise<AttachmentPart> =>
    new Promise((resolve, reject) => {
      const request = { type: "work.attachment" as const, ticket: work.record.ticket, attempt, attachment, offset, length };
      const key = partKey(request);
      takeAsked(key)?.reject(new Error("asked again"));
      const entry: Asked = { work, request, cancel: () => undefined, resolve, reject };
      asked.set(key, entry);
      askPart(key, entry);
    });

  const fetchParts = async (work: Work, attempt: number, attachment: Attachment): Promise<string> => {
    const file = attachmentFile(work.paths.folder, attachment);
    mkdirSync(join(file, ".."), { recursive: true });
    if (!existsSync(file)) {
      writeFileSync(file, "");
    }
    let have = statSync(file).size;
    if (have > attachment.size) {
      truncateSync(file, 0);
      have = 0;
    }
    while (have < attachment.size) {
      if (work.stopping) throw new Error("Work stopped");
      const part = await requestPart(work, attempt, attachment.id, have, Math.min(attachmentPartBytes, attachment.size - have));
      const data = part.data === null ? undefined : Buffer.from(part.data, "base64");
      if (data === undefined || data.length === 0 || have + data.length > attachment.size) {
        throw new Error(`The hub could not send the attachment ${attachment.name} from byte ${have}: ${part.problem ?? "the part was empty or too long"}`);
      }
      appendFileSync(file, data);
      have += data.length;
    }
    return file;
  };

  const fetchAttachment = (work: Work, attempt: number, attachment: Attachment): Promise<string> => {
    const running = work.fetches.get(attachment.id);
    if (running !== undefined) return running;
    const fetching = fetchParts(work, attempt, attachment).finally(() => work.fetches.delete(attachment.id));
    work.fetches.set(attachment.id, fetching);
    return fetching;
  };

  const receivePart = (part: AttachmentPart) => takeAsked(partKey(part))?.resolve(part);

  const collectFiles = async (work: Work, incoming: MessageWork): Promise<AttachedFile[] | undefined> => {
    try {
      const files: AttachedFile[] = [];
      for (const attachment of incoming.attachments ?? []) {
        files.push({ attachment, path: await fetchAttachment(work, incoming.attempt, attachment) });
      }
      return files;
    } catch (error) {
      work.messages.delete(incoming.id);
      log(`Could not fetch the attachments of message ${incoming.id} in attempt ${incoming.attempt}: ${messageOf(error)}`);
      return undefined;
    }
  };

  const deliverMessage = async (work: Work, incoming: MessageWork, files: readonly AttachedFile[]): Promise<void> => {
    const { id, from, text } = incoming;
    const attachments = incoming.attachments ?? [];
    if (!work.live || work.stopping || work.record.ended || work.record.attempt !== incoming.attempt) {
      return;
    }
    const adoption = work.assignment?.adoption;
    const pendingPlan = work.record.adoption?.stage === "approval" ? work.record.adoption.pending : null;
    const adoptionDecision = from === "owner" && adoption !== undefined && pendingPlan !== null ? parseAdoptionDecision(text) : undefined;
    if (adoptionDecision !== undefined && adoption !== undefined && work.assignment !== undefined && work.record.adoption !== null) {
      emit(work, { kind: "message", id, from, text, delivery: "steered" });
      if (adoptionDecision.id !== pendingPlan) return;
      if (adoptionDecision.approved) {
        await executeAdoption(work, work.assignment, adoption);
        return;
      }
      work.record = { ...work.record, adoption: { ...work.record.adoption, stage: "planning", pending: null, nudges: 0 } };
      save(work);
      const comment = adoptionDecision.comment === "" ? "without a comment." : `with this comment: ${adoptionDecision.comment}`;
      startTurn(work, `[owner] The owner declined the migration plan ${comment}\nNothing in the folder changed. Draft a new plan that addresses this, write it again to ${join(outputFolder(work.paths), adoptionPlanFile)}, and end your turn.`);
      return;
    }
    const decision = from === "owner" && work.assignment?.flow !== undefined && work.record.flow?.pending != null ? parseFlowApproval(text) : undefined;
    if (decision !== undefined && work.assignment?.flow !== undefined && work.record.flow !== null) {
      const place = flowPlace(work, work.assignment);
      const expanded = expandModules(work.assignment.flow, place);
      const decided = decideApproval(expanded.ok ? expanded.plan : work.assignment.flow, work.record.flow, place, decision.id, decision.approved, decision.comment);
      emit(work, { kind: "message", id, from, text, delivery: "steered" });
      if (decided === undefined) return;
      work.record = { ...work.record, flow: decided.state };
      save(work);
      for (const change of decided.changes) emit(work, { kind: "flow.node", ...change, ...(change.note === undefined ? {} : { note: change.note.slice(0, 4000) }) });
      track(work.record.ticket, check(work));
      return;
    }
    const question = work.record.question;
    if (question !== null) {
      rmSync(taskQuestionPath(work.paths), { force: true });
      work.record = { ...work.record, question: null };
      save(work);
    }
    const answer = messageText(from, text, files);
    const context = question === null || work.record.session !== null ? undefined
      : work.assignment !== undefined ? taskBrief(work.assignment, placeOf(work, work.assignment))
      : work.task === undefined ? undefined : brief(work.task, place(work));
    const first = context === undefined ? answer : `${context}\n\nYou asked: ${question?.text}\n${answer}`;
    const prompt: Prompt = {
      text: first,
      images: files
        .filter((file) => isNativeImage(file.attachment.mediaType))
        .map((file) => ({ path: file.path, mediaType: file.attachment.mediaType, size: file.attachment.size })),
      message: { id, from, text, attachments },
    };
    const hold = () => {
      work.queue.push(prompt);
      emitMessage(work, prompt.message, "waiting");
    };
    if (work.handle === undefined) {
      hold();
      return;
    }
    if (!work.turn) {
      startTurn(work, prompt.text, prompt.images, [prompt]);
      return;
    }
    if (await work.handle.steer(prompt.text, prompt.images) === "steered") {
      work.given.push(prompt);
      emitMessage(work, prompt.message, "steered");
      return;
    }
    if (!work.turn) {
      await deliverMessage(work, incoming, files);
      return;
    }
    if (!work.stopping) hold();
  };

  const inOrder = (work: Work, action: () => Promise<void>): Promise<void> => {
    const next = work.inbox.then(action);
    work.inbox = next.catch(() => undefined);
    return next;
  };

  const takeMessage = async (work: Work, incoming: MessageWork): Promise<void> => {
    if (!work.live || work.stopping) return;
    const collecting = collectFiles(work, incoming);
    let cancel = () => undefined as void;
    const overtaken = new Promise<"overtaken">((resolve) => {
      if ((incoming.attachments ?? []).length > 0) cancel = schedule(overtakeMilliseconds, () => resolve("overtaken"));
    });
    const files = await Promise.race([collecting, overtaken]);
    cancel();
    if (files === "overtaken") {
      track(work.record.ticket, collecting.then((late) => late === undefined ? undefined : inOrder(work, () => deliverMessage(work, incoming, late))));
      return;
    }
    if (files !== undefined) await deliverMessage(work, incoming, files);
  };

  const message = (incoming: MessageWork) => {
    const work = works.get(incoming.ticket);
    if (work === undefined || work.record.attempt !== incoming.attempt || !work.live || work.stopping || work.record.ended || work.messages.has(incoming.id)) {
      return Promise.resolve();
    }
    work.messages.add(incoming.id);
    const progress = work.record.handbackProgress;
    if ((incoming.from === "owner" || incoming.from === "brain") && progress !== null && progress.emptyTurns > 0) {
      work.record = { ...work.record, handbackProgress: { ...progress, emptyTurns: 0 } };
      save(work);
    }
    return inOrder(work, () => takeMessage(work, incoming));
  };

  const stop = async (ticket: number, keep: boolean, remove: boolean, reportCleanup: boolean) => {
    const work = works.get(ticket);
    if (work === undefined) {
      dropDamaged(ticket, remove);
      return;
    }
    if (work.record.ownerStopSeq && !work.record.ended) {
      await Promise.all([...tasks].filter(([, id]) => id === ticket).map(([task]) => task));
    }
    const task = work.task;
    const open = !work.record.ended;
    work.stopping = true;
    work.abort.abort();
    work.buildAbort?.abort();
    work.penAbort?.abort();
    work.generation += 1;
    abandonParts(work, "The work was stopped");
    await closeHandle(work);
    await work.advancing?.catch(() => undefined);
    await work.preparing?.catch(() => undefined);
    work.pen?.release();
    work.live = false;
    changed();
    const restored = open ? await restoreAdopted(work) : "";
    let saved = { saved: false, detail: `Stopped${restored}` };
    if (keep && task !== undefined) {
      emit(work, { kind: "phase", phase: "saving", detail: "Saving the work on the branch" });
      const pushTo = work.paths.shared ? remote(task.repository) : "origin";
      const branch = task.contributor === undefined ? work.record.branch : await workingBranch(work, task).catch(() => task.branch);
      const unready = work.interrupted && task.contributor === undefined
        && await currentBranch(gitFor(task, work.paths.shared), work.paths.worktree).catch(() => undefined) !== branch;
      saved = unready
        ? { saved: false, detail: "Stopped before the folder was on the branch, so nothing was pushed" }
        : task.contributor !== undefined && task.contributor.pullRequest === null && branch === task.branch
        ? { saved: false, detail: "Left the work in the folder: the contributor branch has not been named under the repository's convention yet, so nothing was pushed" }
        : await saveWork(gitFor(task, work.paths.shared), branch, work.paths, pushTo).catch((error: unknown) => ({ saved: false, detail: messageOf(error) }));
    }
    if (open || (keep && task !== undefined)) {
      if (open) {
        work.record = { ...work.record, ended: true };
        save(work);
      }
      emit(work, { kind: "stopped", saved: saved.saved, detail: saved.detail });
    }
    if (remove && work.record.local !== null) {
      const local = work.record.local;
      const holder = localHolder(work);
      const sharing = [...works.values()].some((other) => other !== work && other.live && other.record.local?.root === local.root && localHolder(other) === holder);
      try {
        if (!sharing && releaseLocalRun(local.root, holder)) log(`Released the run lock of ${local.project} at ${local.root}`);
      } catch (error) {
        log(`Could not release the run lock at ${local.root}: ${messageOf(error)}`);
      }
      emit(work, { kind: "phase", phase: "removed", detail: `Left the local project folder ${local.root} and its run folder ${runFolderPath(local.workstream, local.run)} in place` });
      rmSync(work.paths.folder, { recursive: true, force: true });
      if (works.get(ticket) === work) {
        works.delete(ticket);
      }
    } else if (remove) {
      const git = task === undefined ? createGit(run, mergeEnvironment(clean, {}), find("git") ?? "git") : gitFor(task, work.paths.shared);
      const { worktree } = work.paths;
      const report = (state: "failed" | "reused", reason: string) => {
        if (reportCleanup) emit(work, { kind: "cleanup", state, path: worktree, reason });
      };
      const reused = (movedOn: boolean) => {
        const sharing = [...works.values()].filter((other) => other !== work && samePath(other.paths.worktree, worktree));
        return sharing.some((other) => other.record.ticket >= ticket) || (movedOn && sharing.length > 0);
      };
      let outcome;
      try {
        if (work.record.kind === "code" && work.record.workspace != null) {
          mkdirSync(workspaceFolder, { recursive: true });
          const file = workspaceFile(ticket);
          const content = JSON.stringify(work.record.workspace);
          writeFileSync(`${file}.new`, content);
          replaceFile(`${file}.new`, file, content);
        }
        outcome = await removeWorktree(git, work.record.branch, work.paths, removals, reused);
        if (outcome === "removed" && work.record.kind === "task" && work.record.folder === null) await removals.delete(join(work.paths.folder, "scratch"));
      } catch (error) {
        log(`Could not remove the worktree at ${worktree}: ${messageOf(error)}`);
        report("failed", messageOf(error));
        return;
      }
      if (outcome === "reused") {
        if (works.get(ticket) !== work) return;
        log(`Left the worktree at ${worktree} in place, since another ticket works in it now`);
        report("reused", "Another ticket works in this folder now");
      } else emit(work, {
        kind: "phase",
        phase: "removed",
        detail: work.record.kind === "task" ? `Removed the scratch folder${work.record.repository === "" ? "" : ` and the checkout ${work.paths.worktree}`}` : `Removed the worktree ${work.paths.worktree}`,
      });
      rmSync(work.paths.folder, { recursive: true, force: true });
      if (works.get(ticket) === work) {
        works.delete(ticket);
      }
    }
    changed();
  };

  const dropDamaged = (ticket: number, remove: boolean) => {
    const broken = damaged.get(ticket);
    if (broken === undefined) return;
    if (!remove) {
      log(`The work record of ticket ${ticket} is damaged, so there is nothing to stop or save in ${broken.folder}`);
      return;
    }
    const local = broken.local;
    if (local !== undefined && ![...works.values()].some((other) => other.live && other.record.local?.root === local.root && localHolder(other) === local.holder)) {
      try {
        if (releaseLocalRun(local.root, local.holder)) log(`Released the run lock held by ticket ${ticket} at ${local.root}`);
      } catch (error) {
        log(`Could not release the run lock at ${local.root}: ${messageOf(error)}`);
        return;
      }
    }
    if (broken.unfinishedAdoption) {
      log(`Kept ${broken.folder} of ticket ${ticket}: it holds the move log of an unfinished adoption`);
      return;
    }
    try {
      rmSync(broken.folder, { recursive: true, force: true });
    } catch (error) {
      log(`Could not delete ${broken.folder} of ticket ${ticket}: ${messageOf(error)}`);
      return;
    }
    damaged.delete(ticket);
    log(`Deleted ${broken.folder} of ticket ${ticket}, whose work record was damaged; a worktree it may have had was left in place`);
    changed();
  };

  const jobId = (work: Work) => `${work.record.ticket}:${work.record.attempt}`;
  const ownerReason = "Stopped by the owner on the phone to use it locally";
  const finishOwnerStop = async (work: Work) => {
    const restored = await restoreAdopted(work);
    const terminalSeq = work.record.ownerStopSeq;
    if (terminalSeq === undefined) throw new Error("The phone stop was not recorded");
    if (work.seq < terminalSeq) {
      emit(work, { kind: "failed", failure: "program", reason: ownerReason + restored });
    }
    work.record = { ...work.record, ended: true };
    save(work);
    work.pen?.release();
    work.live = false;
    changed();
  };
  const stopOnPhone = (id: string) => {
    const work = [...works.values()].find((item) => item.live && jobId(item) === id);
    if (!work) return false;
    if (work.stopping) return work.record.ownerStopSeq !== undefined;
    work.record = { ...work.record, ownerStopSeq: work.seq + 1 };
    save(work);
    work.stopping = true;
    work.generation++;
    work.abort.abort();
    work.buildAbort?.abort();
    work.penAbort?.abort();
    abandonParts(work, ownerReason);
    const pending = [...tasks].filter(([, ticket]) => ticket === work.record.ticket).map(([task]) => task);
    track(work.record.ticket, (async () => {
      await closeHandle(work);
      await Promise.all(pending);
      await finishOwnerStop(work);
    })());
    return true;
  };

  load();
  rememberLocalRuns();
  for (const work of works.values()) {
    if (!work.record.ownerStopSeq || work.record.ended) continue;
    work.live = true;
    work.stopping = true;
    track(work.record.ticket, finishOwnerStop(work));
  }

  return {
    pending: () => tasks.size > 0,
    held: () =>
      [...works.values()].map((work) => ({
        ticket: work.record.ticket,
        attempt: work.record.attempt,
        last: work.seq,
        live: work.live,
        ended: work.record.ended,
      })),
    jobs: () => [...works.values()].filter((work) => work.live || (work.stopping && !work.record.ended)).map((work) => ({ id: jobId(work), title: work.record.title })),
    stopOnPhone,
    busy: () => [...works.values()].filter((work) => work.live).length,
    receive: (incoming) => {
      if (closing) {
        return;
      }
      switch (incoming.type) {
        case "work.start":
          track(incoming.task.ticket, start({ code: incoming.task }));
          return;
        case "work.task":
          track(incoming.task.ticket, start({ assignment: incoming.task }));
          return;
        case "work.sync":
          sync(incoming.ticket, incoming.attempt, incoming.after);
          return;
        case "work.message":
          track(incoming.ticket, message(incoming));
          return;
        case "work.attachment.part":
          receivePart(incoming);
          return;
        case "work.stop": {
          const work = works.get(incoming.ticket);
          const pending = stop(incoming.ticket, incoming.save, incoming.remove, incoming.reportCleanup === true);
          if (work?.task?.phoneSerial || work?.assignment?.phoneSerial) {
            stoppingPhone = pending;
            const clear = () => { if (stoppingPhone === pending) stoppingPhone = undefined; };
            void pending.then(clear, clear);
          }
          track(incoming.ticket, pending);
          return;
        }
        case "work.file":
          track(incoming.ticket, serveFile(incoming));
          return;
      }
    },
    connected: () => {
      linked = true;
      for (const [key, entry] of [...asked]) askPart(key, entry);
    },
    disconnected: () => {
      linked = false;
      for (const entry of asked.values()) entry.cancel();
    },
    idle: async () => {
      while (tasks.size > 0) {
        await Promise.all(tasks.keys());
      }
    },
    close: async () => {
      closing = true;
      for (const work of works.values()) {
        work.stopping = true;
        work.abort.abort();
        work.buildAbort?.abort();
        work.penAbort?.abort();
        work.generation += 1;
        abandonParts(work, "The runner is closing");
      }
      await Promise.all([...works.values()].map((work) => closeHandle(work)));
      for (const work of works.values()) work.pen?.release();
      await Promise.all(tasks.keys());
    },
  };
}
