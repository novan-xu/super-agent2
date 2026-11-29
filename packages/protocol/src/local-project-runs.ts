import { z } from "zod";
import { LocalProjectId } from "./repositories.js";

export const localRunLockFile = ".superagent2/run.lock";
export const localRunManifestFolder = ".superagent2/manifests";
export const localRunsFolder = "runs";
export const localRunRecordFile = "run.json";
export const localRunSchemaVersion = 1;
export const localRunListLimit = 200;

export const LocalRunName = z.string().regex(/^[0-9]{8}-[0-9]{4}_[a-z0-9](?:[a-z0-9-]{0,62})$/);

const Commit = z.string().regex(/^[0-9a-f]{40,64}$/);

export const LocalRunChanges = z.object({
  added: z.array(z.string().min(1)),
  changed: z.array(z.string().min(1)),
  deleted: z.array(z.string().min(1)),
});
export type LocalRunChanges = z.infer<typeof LocalRunChanges>;

export const LocalRunSummary = z.object({
  project: LocalProjectId,
  run: LocalRunName,
  owner: Commit.nullable(),
  base: Commit,
  commit: Commit,
  tracked: LocalRunChanges,
  untracked: LocalRunChanges,
  omitted: z.number().int().nonnegative().default(0),
});
export type LocalRunSummary = z.infer<typeof LocalRunSummary>;

export const LocalRunRecord = z.object({
  schema: z.literal(localRunSchemaVersion),
  project: LocalProjectId,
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

const shortCommit = (commit: string) => commit.slice(0, 12);

function changeLines(heading: string, changes: LocalRunChanges): string[] {
  const entries = [
    ...changes.added.map((path) => `+ ${path}`),
    ...changes.changed.map((path) => `~ ${path}`),
    ...changes.deleted.map((path) => `- ${path}`),
  ];
  return entries.length === 0 ? [`${heading}: none`] : [`${heading}:`, ...entries];
}

export function localRunText(summary: LocalRunSummary): string {
  return [
    `Run folder: runs/${summary.run}`,
    ...(summary.owner === null ? [] : [`Owner changes committed first: ${shortCommit(summary.owner)}`]),
    `Commits: ${shortCommit(summary.base)}..${shortCommit(summary.commit)}`,
    ...changeLines("Files in Git", summary.tracked),
    ...changeLines("Files outside Git", summary.untracked),
    ...(summary.omitted === 0 ? [] : [`${summary.omitted} more changes are listed in runs/${summary.run}/run.json.`]),
  ].join("\n");
}
