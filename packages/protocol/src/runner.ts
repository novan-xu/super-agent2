import { ProgramModel } from "./program-model.js";
import { MachineReply, MachineRequest } from "./machine-chat.js";
import { UsbPhone } from "./usb-phone.js";
import { z } from "zod";
import { AllowanceReading } from "./allowance.js";
import { TargetName } from "./commands.js";
import { checkCommand } from "./check-file.js";
import { ProtocolVersion } from "./version.js";
import { RetiredFolders, SetRunnerStorage, StorageReport, StorageSettings } from "./storage.js";
import { AttachmentPart, FetchAttachment, FetchFile, FilePart, MessageWork, RunnerWorkEvent, StartTask, StartWork, StopWork, SyncWork, WorkHeld } from "./work.js";
import { RepositoryName } from "./repositories.js";
import { FlowArrival, FlowArrivalAck, SetFlowWatches } from "./flow-watches.js";
import { ChangeLocalProject, ChangeLocalProjectReply, LocalProjectReach, ScaffoldLocalProject, ScaffoldReply, SetLocalProjects } from "./local-projects.js";

export const runnerLinkPath = "/runner/link";
export const runnerReleasePath = "/runner/release";
export const runnerInstallPath = "/runner/install";
export const releaseVersionHeader = "x-superagent2-version";

export const Revision = z.string().regex(/^[0-9a-f]{40}$/);
export type Revision = z.infer<typeof Revision>;
export const runnerTokenHeader = "x-runner-token";
export const accessClientIdHeader = "cf-access-client-id";
export const accessClientSecretHeader = "cf-access-client-secret";

export const reservedTargetNames: readonly string[] = ["hub", "nas"];

export const MachineName = TargetName.max(63).refine((name) => !reservedTargetNames.includes(name), {
  error: "is reserved for a target of the hub",
});
export type MachineName = z.infer<typeof MachineName>;

export const machineSystems = ["windows", "macos", "android"] as const;
export const MachineSystem = z.enum(machineSystems);
export type MachineSystem = z.infer<typeof MachineSystem>;

export const machineAccessWarning = 30 * 24 * 60 * 60 * 1000;

export const programIds = ["codex", "claude", "dsh", "antigravity"] as const;
export const ProgramId = z.enum(programIds);
export type ProgramId = z.infer<typeof ProgramId>;

export { ProgramModel };

export const ProgramReport = z.object({
  id: ProgramId,
  installed: z.boolean(),
  signedIn: z.boolean().optional(),
  path: z.string().nullable(),
  version: z.string().nullable(),
  models: z.array(ProgramModel),
  source: z.enum(["program", "configuration", "none"]),
  problem: z.string().nullable(),
  update: z.object({ channel: z.string().nullable(), note: z.string().nullable() }).optional(),
});
export type ProgramReport = z.infer<typeof ProgramReport>;

export const programUpdateStates = ["unchecked", "current", "queued", "updating", "updated", "failed", "unsupported", "waiting"] as const;
export const ProgramUpdateState = z.enum(programUpdateStates);
export type ProgramUpdateState = z.infer<typeof ProgramUpdateState>;
export const programUpdateKinds = ["cli", "app"] as const;
export const ProgramUpdateKind = z.enum(programUpdateKinds);
export type ProgramUpdateKind = z.infer<typeof ProgramUpdateKind>;

export const ProgramUpdated = z.object({
  from: z.string().max(100).nullable(),
  to: z.string().max(100).nullable(),
  at: z.number().int().nonnegative(),
  automatic: z.boolean(),
});
export type ProgramUpdated = z.infer<typeof ProgramUpdated>;

export const openAppUpdates = ["idle", "wait"] as const;
export const ProgramAutoUpdate = z.strictObject({
  cli: z.boolean(),
  apps: z.boolean(),
  openApps: z.enum(openAppUpdates),
  idleMinutes: z.number().int().min(5).max(24 * 60),
});
export type ProgramAutoUpdate = z.infer<typeof ProgramAutoUpdate>;
export const ProgramAutoUpdateChange = ProgramAutoUpdate.partial().refine((change) => Object.values(change).some((value) => value !== undefined), { error: "names no setting to change" });
export type ProgramAutoUpdateChange = z.infer<typeof ProgramAutoUpdateChange>;
export const defaultProgramAutoUpdate: Readonly<ProgramAutoUpdate> = { cli: true, apps: true, openApps: "idle", idleMinutes: 30 };
export const programAutoUpdatePath = "/api/settings/program-auto-update";
export const programCheckHours = 6;

export const ProgramUpdateChange = ProgramUpdated.omit({ automatic: true }).extend({ kind: ProgramUpdateKind, program: ProgramId, name: z.string().min(1).max(100) });
export type ProgramUpdateChange = z.infer<typeof ProgramUpdateChange>;

export const AutomaticUpdates = z.object({
  disabled: z.boolean(),
  battery: z.boolean(),
  at: z.number().int().nonnegative().nullable(),
  changes: z.array(ProgramUpdateChange).max(16),
});
export type AutomaticUpdates = z.infer<typeof AutomaticUpdates>;

export const programUpdateReasonCodes = ["android", "unrecognised", "unrecognisedHarness", "noInstalledVersion", "noRoute", "noVersion", "checkFailed", "previousKept", "didNotQuit", "selfUpdating", "storeUnconfirmed", "machineWide", "unknownHarness", "unknownHarnessFrom", "foreignFeed", "notReplaceable", "wrongTeam", "noTeam", "noArchitecture", "antigravityFeed", "harnessFeed", "noAppVersion", "claudeNeedsAdmin", "needsAdmin", "downloadHttp", "checksum", "restoreFailed", "interrupted", "noReportedVersion", "backupInUse", "notMovedAside", "notOneApp", "differentApp", "unadvertisedVersion", "publisherChanged", "downloadSigner", "appChanged", "unreadableApp", "noFeedRelease", "unknownTeam", "signedBy", "signedByNobody", "unsigned", "feedHttp", "installerSigner", "brokenInstall", "appGone", "stillVersion", "otherPublisher", "windowsStatus", "storeSilent", "storeFailed", "storeStopped", "storeNotOffered", "claudeFeedHttp", "claudeFeedPackage", "unreadableDownload", "invalidSignature", "differentPackage", "notNewer", "installSilent", "installRefused", "unknownError", "noArchive", "badVendorVersion"] as const;
export type ProgramUpdateReasonCode = (typeof programUpdateReasonCodes)[number];
export const ProgramUpdateText = z.union([
  z.object({ code: z.enum(programUpdateReasonCodes), values: z.record(z.string(), z.string().max(300)).optional() }),
  z.object({ raw: z.string().max(300) }),
]);
export type ProgramUpdateText = z.infer<typeof ProgramUpdateText>;

export const ProgramUpdateEntry = z.object({
  kind: ProgramUpdateKind,
  program: ProgramId,
  name: z.string().min(1).max(100),
  version: z.string().max(100).nullable(),
  available: z.string().max(100).nullable(),
  state: ProgramUpdateState,
  reason: z.string().max(500).nullable(),
  reasonParts: z.array(ProgramUpdateText).max(4).optional().catch(undefined),
  route: z.string().max(100).nullable(),
  open: z.boolean().optional(),
  at: z.number().int().nonnegative().nullable(),
  updated: ProgramUpdated.optional(),
});
export type ProgramUpdateEntry = z.infer<typeof ProgramUpdateEntry>;

export const ProgramUpdates = z.object({
  state: z.enum(["idle", "queued", "running"]),
  requested: z.uuid().nullable(),
  finished: z.uuid().nullable(),
  at: z.number().int().nonnegative().nullable(),
  entries: z.array(ProgramUpdateEntry).max(16),
  automatic: AutomaticUpdates.optional(),
});
export type ProgramUpdates = z.infer<typeof ProgramUpdates>;

export const programUpdateSettled = (state: ProgramUpdateState) => state !== "queued" && state !== "updating";

export function programIsConfigured(program: ProgramReport): boolean {
  return program.installed && program.signedIn !== false;
}

export function noProgramsReason(programs: readonly ProgramReport[]): string {
  if (programs.length === 0) return "not checked yet";
  return programs.filter((program) => !programIsConfigured(program)).map((program) => !program.installed
    ? `${program.id} ${program.problem === null ? "not installed" : `failed: ${program.problem}`}`
    : `${program.id} signed out${program.problem === null ? "" : ` (${program.problem})`}`).join("; ");
}

export const ProgramsProbe = z.object({
  at: z.number().int().nonnegative(),
  problems: z.array(z.string().max(1000)).max(20),
  retryAt: z.number().int().nonnegative().nullable(),
});
export type ProgramsProbe = z.infer<typeof ProgramsProbe>;

export const MachinePlatform = z.enum(["win32", "darwin", "linux", "android"]);
export type MachinePlatform = z.infer<typeof MachinePlatform>;

const LoadPercent = z.number().min(0).max(100);

export const MachineLoad = z.object({
  cpuPercent: LoadPercent.nullable(),
  ownCpuPercent: LoadPercent.nullable(),
  gpuPercent: LoadPercent.nullable(),
  sampledAt: z.number().int().nonnegative(),
  high: z.boolean().optional(),
  since: z.number().int().nonnegative().nullable().optional(),
});
export type MachineLoad = z.infer<typeof MachineLoad>;

const ThresholdPercent = LoadPercent.int();
const LoadMinutes = z.number().int().min(1).max(60);

export const MachineLoadSettings = z.strictObject({
  cpuHigh: ThresholdPercent,
  gpuHigh: ThresholdPercent,
  highMinutes: LoadMinutes,
  cpuLow: ThresholdPercent,
  gpuLow: ThresholdPercent,
  lowMinutes: LoadMinutes,
  lowPriority: z.boolean().default(true),
  testWorkerPercent: z.number().int().min(1).max(100).default(25),
  heavyJobs: z.number().int().min(1).max(8).default(1),
}).refine((limits) => limits.cpuLow < limits.cpuHigh && limits.gpuLow < limits.gpuHigh);
export type MachineLoadSettings = z.infer<typeof MachineLoadSettings>;

export const defaultMachineLoadSettings: Readonly<MachineLoadSettings> = {
  cpuHigh: 70, gpuHigh: 85, highMinutes: 2,
  cpuLow: 50, gpuLow: 60, lowMinutes: 5,
  lowPriority: true, testWorkerPercent: 25, heavyJobs: 1,
};

export const MachineReport = z.object({
  machineChat: z.literal(true).optional(),
  pen: z.literal(true).optional(),
  phones: z.array(UsbPhone).optional(),
  hostname: z.string(),
  platform: MachinePlatform,
  release: z.string(),
  arch: z.string(),
  user: z.string(),
  slots: z.object({ total: z.number().int().nonnegative(), free: z.number().int().nonnegative() }),
  programs: z.array(ProgramReport),
  programsProbe: ProgramsProbe.optional(),
  updatingPrograms: z.boolean().optional(),
  programUpdates: ProgramUpdates.optional(),
  phoneAdmission: z.enum(["local", "travel", "battery"]).optional(),
  hubAwareChecks: z.literal(true).optional(),
  repositoryChecks: z.literal(true).optional(),
  allowanceRequests: z.literal(true).optional(),
  allowances: z.array(AllowanceReading).default([]),
  load: MachineLoad.optional(),
  storage: StorageReport.optional(),
  localProjects: z.array(LocalProjectReach).max(500).optional(),
  localProjectScaffold: z.literal(true).optional(),
  localProjectChanges: z.literal(true).optional(),
  version: Revision.optional(),
});
export type MachineReport = z.infer<typeof MachineReport>;

export function loadQueueReason(machine: string): string {
  return `${machine} is under high load. Work starts when its load falls.`;
}

const neverConnected = ", which has never connected.";
const offlineSince = ", offline since ";

export function offlineQueueReason(machine: string, since: number | null): string {
  return `Waiting for ${machine}${since === null ? neverConnected : `${offlineSince}${new Date(since).toISOString()}.`}`;
}

export function parseOfflineQueueReason(machine: string, reason: string): { readonly since: number | null } | null {
  if (reason === offlineQueueReason(machine, null)) return { since: null };
  const prefix = `Waiting for ${machine}${offlineSince}`;
  const since = reason.startsWith(prefix) ? Date.parse(reason.slice(prefix.length, -1)) : Number.NaN;
  return Number.isNaN(since) ? null : { since };
}

export function phoneQueueReason(machine: string, admission: MachineReport["phoneAdmission"]): string | null {
  switch (admission) {
    case "battery": return `${machine} is offline on battery.`;
    case "travel": return `${machine} is in travel mode.`;
    case "local": return `${machine} is reserved for local use.`;
    default: return null;
  }
}

export function onBattery(report: MachineReport | null | undefined): boolean {
  return report?.platform === "android" && report.phoneAdmission === "battery";
}

export const RunnerHello = z.object({
  type: z.literal("hello"),
  protocol: ProtocolVersion,
  machine: MachineReport,
  works: z.array(WorkHeld).default([]),
});
export type RunnerHello = z.infer<typeof RunnerHello>;

export const RunnerReport = z.object({
  type: z.literal("report"),
  machine: MachineReport,
  refreshId: z.string().uuid().optional(),
});
export type RunnerReport = z.infer<typeof RunnerReport>;

export const CheckResult = z.discriminatedUnion("state", [
  z.object({ state: z.literal("finished"), exitCode: z.number().int(), artifact: z.string().min(1).max(4096), output: z.string().max(24_000) }),
  z.object({ state: z.literal("unavailable"), reason: z.string().max(1000) }),
  z.object({ state: z.literal("busy") }),
]);
export type CheckResult = z.infer<typeof CheckResult>;

export const CheckReply = z.object({ type: z.literal("check.reply"), id: z.string().uuid(), result: CheckResult });
export type CheckReply = z.infer<typeof CheckReply>;

export const WorkDeferred = z.object({ type: z.literal("work.deferred"), ticket: z.int().positive(), attempt: z.int().positive() });
export type WorkDeferred = z.infer<typeof WorkDeferred>;

const PhoneDisconnect = z.object({ type: z.literal("phone.disconnect") });

export const AllowanceReply = z.object({ type: z.literal("allowance.reply"), id: z.uuid(), reading: AllowanceReading });
export const RunnerToHub = z.discriminatedUnion("type", [AllowanceReply, MachineReply, RunnerHello, RunnerReport, PhoneDisconnect, RunnerWorkEvent, WorkDeferred, FilePart, FetchAttachment, CheckReply, ScaffoldReply, ChangeLocalProjectReply, FlowArrival]);
export type RunnerToHub = z.infer<typeof RunnerToHub>;

export const RunnerWelcome = z.object({
  type: z.literal("welcome"),
  protocol: ProtocolVersion,
  name: MachineName,
  version: Revision.optional(),
});
export type RunnerWelcome = z.infer<typeof RunnerWelcome>;

export const ReadAllowance = z.object({ type: z.literal("allowance.read"), id: z.uuid(), program: ProgramId });
export type ReadAllowance = z.infer<typeof ReadAllowance>;

export const MachineAllowance = z.object({ mode: z.enum(["auto", "off"]) }).strict();
export type MachineAllowance = z.infer<typeof MachineAllowance>;

export const AllowanceMode = z.object({ type: z.literal("allowance.mode"), read: z.boolean() });
export type AllowanceMode = z.infer<typeof AllowanceMode>;

export const RefreshPrograms = z.object({ type: z.literal("programs.refresh"), id: z.string().uuid() });

export const UpdatePrograms = z.object({ type: z.literal("programs.update"), id: z.uuid(), quit: z.array(ProgramId).max(programIds.length).optional() });
export type UpdatePrograms = z.infer<typeof UpdatePrograms>;
export const SetProgramAutoUpdate = z.object({ type: z.literal("programs.auto"), settings: z.object(ProgramAutoUpdate.shape) });
export type SetProgramAutoUpdate = z.infer<typeof SetProgramAutoUpdate>;
export const ProgramUpdateRequest = z.strictObject({ machine: MachineName.optional(), quit: z.array(ProgramId).min(1).max(programIds.length).optional() })
  .refine((request) => request.quit === undefined || request.machine !== undefined, { error: "quit needs a machine" });
export type ProgramUpdateRequest = z.infer<typeof ProgramUpdateRequest>;
export const programUpdateOutcomes = ["sent", "offline", "outdated"] as const;
export const ProgramUpdateOutcome = z.object({ name: MachineName, status: z.enum(programUpdateOutcomes) });
export type ProgramUpdateOutcome = z.infer<typeof ProgramUpdateOutcome>;
export const ProgramUpdateReply = z.object({ machines: z.array(ProgramUpdateOutcome) });
export type ProgramUpdateReply = z.infer<typeof ProgramUpdateReply>;

export const RunnerLimits = z.object({
  type: z.literal("limits.set"),
  lowPriority: z.boolean(),
  testWorkerPercent: z.number().int().min(1).max(100),
  heavyJobs: z.number().int().min(1).max(8),
});
export type RunnerLimits = z.infer<typeof RunnerLimits>;

export const RunCheck = z.object({
  type: z.literal("check.run"), id: z.string().uuid(), ticket: z.number().int().positive(), repository: RepositoryName,
  pullRequest: z.number().int().positive(), head: Revision, command: checkCommand,
});
export type RunCheck = z.infer<typeof RunCheck>;
export const CancelCheck = z.object({ type: z.literal("check.cancel"), id: z.string().uuid() });
export type CancelCheck = z.infer<typeof CancelCheck>;

export const HubToRunner = z.discriminatedUnion("type", [...MachineRequest.options, RunnerWelcome, ReadAllowance, AllowanceMode, RefreshPrograms, UpdatePrograms, SetProgramAutoUpdate, SetRunnerStorage, RetiredFolders, RunnerLimits, SetLocalProjects, ScaffoldLocalProject, ChangeLocalProject, SetFlowWatches, FlowArrivalAck, StartWork, StartTask, SyncWork, MessageWork, StopWork, FetchFile, AttachmentPart, RunCheck, CancelCheck]);
export type HubToRunner = z.infer<typeof HubToRunner>;

export const runnerCloseCodes = {
  replaced: 4000,
  revoked: 4003,
  protocol: 4002,
  closing: 1001,
} as const;

export const RunnerSetup = z.object({
  hub: z.url({ protocol: /^https?$/ }),
  name: MachineName,
  accessClientId: z.string().min(1),
  accessClientSecret: z.string().min(1).optional(),
  runnerToken: z.string().min(43).optional(),
});
export type RunnerSetup = z.infer<typeof RunnerSetup>;

export const runnerSetupPrefix = "superagent2-runner-setup:";

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): string {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)));
}

export function encodeRunnerSetup(setup: RunnerSetup): string {
  return `${runnerSetupPrefix}${toBase64Url(JSON.stringify(RunnerSetup.parse(setup)))}`;
}

export function decodeRunnerSetup(text: string): RunnerSetup | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith(runnerSetupPrefix)) {
    return undefined;
  }
  try {
    const parsed = RunnerSetup.safeParse(JSON.parse(fromBase64Url(trimmed.slice(runnerSetupPrefix.length))));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export const MachineStatus = z.object({
  name: MachineName,
  online: z.boolean(),
  createdAt: z.number().int(),
  lastSeenAt: z.number().int().nullable(),
  report: MachineReport.nullable(),
  system: MachineSystem.optional(),
  accessExpiresAt: z.number().int().optional(),
  allowanceMode: MachineAllowance.shape.mode.optional(),
  storage: StorageSettings.optional(),
});
export type MachineStatus = z.infer<typeof MachineStatus>;

export const MachineList = z.object({
  machines: z.array(MachineStatus),
});
export type MachineList = z.infer<typeof MachineList>;
