import { z } from "zod";

export const FolderPath = z.string().trim().min(1).max(4096).refine((path) => !/[\0\r\n]/.test(path));

export const defaultCleanupGiB = 30;
export const CleanupGiB = z.int().min(1).max(65536);
export const CleanupReason = z.enum(["busy", "open", "link", "protected", "recent", "missing", "probe", "failed", "unconfirmed"]);
export type CleanupReason = z.infer<typeof CleanupReason>;

const bytes = z.int().nonnegative();
export const CleanupTarget = z.object({
  name: z.string().min(1).max(80),
  freed: bytes,
  skipped: z.array(CleanupReason).max(CleanupReason.options.length),
  error: z.string().max(32).optional(),
});
export type CleanupTarget = z.infer<typeof CleanupTarget>;

export const CleanupReport = z.object({
  at: z.int().nonnegative(),
  trigger: z.enum(["weekly", "low"]),
  thresholdGiB: CleanupGiB,
  before: bytes,
  after: bytes.nullable(),
  targets: z.array(CleanupTarget).max(64),
});
export type CleanupReport = z.infer<typeof CleanupReport>;

export const CleanupStatus = z.object({
  running: z.uuid().optional(),
  lowSince: z.int().nonnegative().optional(),
  last: CleanupReport.optional(),
});
export type CleanupStatus = z.infer<typeof CleanupStatus>;

export const RetiredFolders = z.object({
  type: z.literal("storage.retired"),
  run: z.uuid(),
  tickets: z.array(z.int().positive()).max(50000),
});
export type RetiredFolders = z.infer<typeof RetiredFolders>;

export const StorageSettings = z.strictObject({
  cleanupEnabled: z.boolean().optional(),
  cleanupGiB: CleanupGiB.optional(),
  projectsDir: FolderPath.optional(),
  artifactsDir: FolderPath.optional(),
});
export type StorageSettings = z.infer<typeof StorageSettings>;

export const storageFolders = ["projectsDir", "artifactsDir"] as const;
export type StorageFolder = (typeof storageFolders)[number];

export const StorageProblem = z.enum(["not-absolute", "not-found", "unreachable"]);
export type StorageProblem = z.infer<typeof StorageProblem>;

const FolderReport = z.object({ path: FolderPath, problem: StorageProblem.optional() });

export const StorageReport = z.object({
  cleanup: CleanupStatus.optional(),
  projectsDir: FolderReport,
  artifactsDir: FolderReport.extend({ reachable: z.boolean().optional() }),
});
export type StorageReport = z.infer<typeof StorageReport>;

export const SetRunnerStorage = z.object({ type: z.literal("storage.set"), settings: StorageSettings });
