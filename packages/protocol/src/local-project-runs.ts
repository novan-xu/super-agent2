import { z } from "zod";
import { LocalProjectId } from "./repositories.js";
import { localSourceKinds, LocalSourceName, WorkstreamId, WorkstreamPath } from "./local-workstreams.js";

export const localRunLockFile = ".superagent2/run.lock";
export const localRunLocksFolder = ".superagent2/locks";
export const localRunManifestFolder = ".superagent2/manifests";
export const localRunsFolder = "runs";
export const localRunRecordFile = "run.json";
export const localRunSchemaVersion = 2;
export const projectRunsFolder = ".superagent2/runs";
export const localRunListLimit = 200;
export const localRunBackupFolder = ".superagent2/backup";
export const localRunExpectedFile = "expected.json";
export const localCheckProblemLimit = 20;

export const LocalRunName = z.string().regex(/^[0-9]{8}-[0-9]{4}_[a-z0-9](?:[a-z0-9-]{0,62})$/);

export const RunWorkstream = z.object({ id: WorkstreamId, path: WorkstreamPath });

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);

export const LocalSourceFile = z.object({
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
  modified: z.number().int(),
  hash: Sha256,
});
export type LocalSourceFile = z.infer<typeof LocalSourceFile>;

export const LocalSourceCopy = z.object({
  name: LocalSourceName,
  path: z.string().min(1),
  kind: z.enum(localSourceKinds),
  copy: z.string().min(1),
  copiedAt: z.iso.datetime({ offset: true }),
  hash: Sha256,
  files: z.array(LocalSourceFile),
});
export type LocalSourceCopy = z.infer<typeof LocalSourceCopy>;

export const SourceWriteBack = z.object({
  source: LocalSourceName,
  target: z.string().min(1),
  size: z.number().int().nonnegative(),
  before: Sha256,
  after: Sha256,
  backup: z.string().min(1),
});
export type SourceWriteBack = z.infer<typeof SourceWriteBack>;

export const LocalProtectedSnapshot = z.object({
  state: z.enum(["file", "missing", "other"]),
  size: z.number().int().nonnegative().nullable(),
  modified: z.number().int().nullable(),
  hash: z.string().nullable(),
});

const LocalProtectedChange = z.object({
  path: z.string().min(1),
  before: LocalProtectedSnapshot,
  after: LocalProtectedSnapshot,
});
export type LocalProtectedChange = z.infer<typeof LocalProtectedChange>;

export const LocalSourceUse = z.object({
  original: z.string().min(1).optional(),
  include: z.string().optional(),
  name: LocalSourceName,
  path: z.string().min(1),
  kind: z.enum(localSourceKinds),
  hash: Sha256,
  copy: z.string().min(1),
  files: z.number().int().nonnegative(),
  size: z.number().int().nonnegative().optional(),
  modified: z.number().int().optional(),
});
export type LocalSourceUse = z.infer<typeof LocalSourceUse>;
export type RunWorkstream = z.infer<typeof RunWorkstream>;

export function runsFolderOf(workstream: { readonly path: string } | null): string {
  return workstream === null ? projectRunsFolder : `${workstream.path}/${localRunsFolder}`;
}

export function runFolderPath(workstream: { readonly path: string } | null, run: string): string {
  return `${runsFolderOf(workstream)}/${run}`;
}

const Commit = z.string().regex(/^[0-9a-f]{40,64}$/);

export const LocalRunChanges = z.object({
  added: z.array(z.string().min(1)),
  changed: z.array(z.string().min(1)),
  deleted: z.array(z.string().min(1)),
});
export type LocalRunChanges = z.infer<typeof LocalRunChanges>;

export const LocalCheckResult = z.object({
  name: z.string().min(1).max(80),
  ok: z.boolean(),
  problems: z.array(z.string()),
  note: z.string().optional(),
});
export type LocalCheckResult = z.infer<typeof LocalCheckResult>;

export const LocalRunChecks = z.object({
  passed: z.boolean(),
  results: z.array(LocalCheckResult),
});
export type LocalRunChecks = z.infer<typeof LocalRunChecks>;

export const LocalRunExpected = z.strictObject({
  outputs: z.array(z.strictObject({
    path: z.string().min(1).max(500).refine((path) => !path.startsWith("/") && !path.includes("\\") && !/^[A-Za-z]:/.test(path) && !path.split("/").includes(".."), { message: "is not a path inside the run folder" }),
    schema: z.string().min(1).max(500).refine((path) => !path.startsWith("/") && !path.includes("\\") && !/^[A-Za-z]:/.test(path) && !path.split("/").includes(".."), { message: "is not a path inside the project" }).optional(),
  })).max(200),
});
export type LocalRunExpected = z.infer<typeof LocalRunExpected>;

export function checksOf(results: readonly LocalCheckResult[]): LocalRunChecks {
  return { passed: results.every((result) => result.ok), results: [...results] };
}

export function clipChecks(checks: LocalRunChecks, limit: number = localCheckProblemLimit): LocalRunChecks {
  return {
    passed: checks.passed,
    results: checks.results.map((result) => result.problems.length <= limit ? result : { ...result, problems: [...result.problems.slice(0, limit), `${result.problems.length - limit} more problems`] }),
  };
}

export function checkReport(checks: LocalRunChecks): string {
  const failed = checks.results.filter((result) => !result.ok);
  if (failed.length === 0) return `All ${checks.results.length} checks passed.`;
  return failed.flatMap((result) => [`${result.name} failed:`, ...result.problems.map((problem) => `  ${problem}`)]).join("\n");
}

export const LocalRunSummary = z.object({
  project: LocalProjectId,
  run: LocalRunName,
  folder: z.string().min(1).optional(),
  workstream: WorkstreamId.nullable().optional(),
  owner: Commit.nullable(),
  base: Commit,
  commit: Commit,
  tracked: LocalRunChanges,
  untracked: LocalRunChanges,
  omitted: z.number().int().nonnegative().default(0),
  checks: LocalRunChecks.optional(),
});
export type LocalRunSummary = z.infer<typeof LocalRunSummary>;

export const localRunFailureLimit = 50;

export const LocalRunFailure = z.object({
  check: z.string().min(1).max(120),
  key: z.string().min(1).max(320),
  line: z.string().max(500),
});
export type LocalRunFailure = z.infer<typeof LocalRunFailure>;

export function normaliseFailureLine(line: string): string {
  return line.trim()
    .replace(/\\/g, "/")
    .replace(/\b[0-9]{8}-[0-9]{4}_[a-z0-9-]+/g, "<run>")
    .replace(/\b(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b/gi, "<hash>")
    .replace(/[0-9]+(?:\.[0-9]+)?/g, "#")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .slice(0, 160);
}

export function firstFailureLine(problems: readonly string[], note?: string): string {
  for (const text of [...problems, note ?? ""]) {
    const line = text.split(/\r?\n/).find((item) => item.trim() !== "");
    if (line !== undefined) return line.trim().slice(0, 500);
  }
  return "";
}

export function failureKey(check: string, line: string): string {
  return `${check.trim().slice(0, 120)} | ${normaliseFailureLine(line)}`;
}

export function failuresOf(checks: LocalRunChecks): LocalRunFailure[] {
  return checks.results.filter((result) => !result.ok).map((result) => {
    const line = firstFailureLine(result.problems, result.note);
    return { check: result.name, key: failureKey(result.name, line), line };
  });
}

export function mergeFailures(earlier: readonly LocalRunFailure[], later: readonly LocalRunFailure[]): LocalRunFailure[] {
  const seen = new Set<string>();
  return [...earlier, ...later].filter((failure) => {
    if (seen.has(failure.key)) return false;
    seen.add(failure.key);
    return true;
  }).slice(-localRunFailureLimit);
}

export const LocalRunRecord = z.object({
  schema: z.literal(localRunSchemaVersion),
  project: LocalProjectId,
  workstream: WorkstreamId.nullable(),
  run: LocalRunName,
  ticket: z.number().int().positive(),
  reference: z.string().min(1).nullable(),
  title: z.string().min(1),
  startedAt: z.iso.datetime({ offset: true }),
  endedAt: z.iso.datetime({ offset: true }),
  outcome: z.enum(["done", "failed"]),
  commits: z.object({ owner: Commit.nullable(), base: Commit }),
  tracked: LocalRunChanges,
  untracked: LocalRunChanges,
  checks: LocalRunChecks.optional(),
  failures: z.array(LocalRunFailure).max(localRunFailureLimit).optional(),
  sources: z.array(LocalSourceUse).max(100).optional(),
  writeBacks: z.array(SourceWriteBack).optional(),
  excludedPaths: z.array(z.string().min(1)).optional(),
  protectedChanges: z.array(LocalProtectedChange).optional(),
});
export type LocalRunRecord = z.infer<typeof LocalRunRecord>;

export function clipRunChanges(tracked: LocalRunChanges, untracked: LocalRunChanges, limit: number = localRunListLimit): { tracked: LocalRunChanges; untracked: LocalRunChanges; omitted: number } {
  let left = limit;
  let omitted = 0;
  const clip = (paths: readonly string[]): string[] => {
    const kept = paths.slice(0, Math.max(0, left));
    left -= kept.length;
    omitted += paths.length - kept.length;
    return kept;
  };
  const clipAll = (changes: LocalRunChanges): LocalRunChanges => ({ added: clip(changes.added), changed: clip(changes.changed), deleted: clip(changes.deleted) });
  const clippedTracked = clipAll(tracked);
  return { tracked: clippedTracked, untracked: clipAll(untracked), omitted };
}

export function localRunText(summary: LocalRunSummary, language: "en" | "zh" = "en"): string {
  const folder = summary.folder ?? `runs/${summary.run}`;
  if (language === "zh") return [
    ...(summary.workstream === undefined || summary.workstream === null ? [] : [`工作线：${summary.workstream}`]),
    `运行目录：${folder}`,
    ...(summary.checks === undefined ? [] : [`检查：${summary.checks.passed ? `${summary.checks.results.length} 项全部通过` : "未通过"}`]),
  ].join("\n");
  return [
    ...(summary.workstream === undefined || summary.workstream === null ? [] : [`Workstream: ${summary.workstream}`]),
    `Run folder: ${folder}`,
    ...(summary.checks === undefined ? [] : [`Checks: ${summary.checks.passed ? `all ${summary.checks.results.length} passed` : "failed"}`]),
  ].join("\n");
}
