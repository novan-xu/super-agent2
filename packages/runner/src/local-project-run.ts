import { createHash } from "node:crypto";
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  checkReport,
  checksOf,
  clipChecks,
  clipRunChanges,
  defaultLargeFileBytes,
  failuresOf,
  localProjectFile,
  LocalProjectId,
  type LocalProjectTarget,
  type LocalCheckResult,
  type LocalRunChanges,
  type LocalRunChecks,
  LocalRunFailure,
  localRunLockFile,
  localRunManifestFolder,
  LocalRunName,
  type LocalRunRecord,
  localRunRecordFile,
  localRunSchemaVersion,
  localRunsFolder,
  type LocalRunSummary,
  mergeFailures,
  type ProjectEdit,
  readLocalProjectFile,
  runFolderPath,
  RunWorkstream,
  runsFolderOf,
  workstreamOf,
} from "@super-agent2/protocol";
import { applyProjectEdits } from "./distillation.js";
import { type CheckOptions, readProjectDeclaration, runCheck } from "./local-project-check.js";
import { z } from "zod";
import type { Git } from "./git.js";

export const manifestHashLimit = 64 * 1024 * 1024;

const Commit = z.string().regex(/^[0-9a-f]{40,64}$/);

export const LocalRunLock = z.object({
  ticket: z.number().int().positive(),
  run: LocalRunName,
  startedAt: z.string().min(1),
  machine: z.string().nullable(),
  base: Commit.nullable(),
  ownerChanges: Commit.nullable(),
});
export type LocalRunLock = z.infer<typeof LocalRunLock>;

export const LocalRunState = z.object({
  project: LocalProjectId,
  root: z.string().min(1),
  run: LocalRunName,
  ticket: z.number().int().positive(),
  startedAt: z.string().min(1),
  base: Commit,
  ownerChanges: Commit.nullable(),
  largeFileBytes: z.number().int().positive(),
  workstream: RunWorkstream.nullable().default(null),
});
export type LocalRunState = z.infer<typeof LocalRunState>;

export const ManifestEntry = z.object({
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
  modified: z.number().int(),
  hash: z.string().nullable(),
});
export type ManifestEntry = z.infer<typeof ManifestEntry>;

export const ProtectedEntry = z.object({
  path: z.string().min(1),
  state: z.enum(["file", "missing", "other"]),
  size: z.number().int().nonnegative().nullable(),
  modified: z.number().int().nullable(),
  hash: z.string().nullable(),
});
export type ProtectedEntry = z.infer<typeof ProtectedEntry>;

export const LocalRunManifest = z.object({
  schema: z.literal(localRunSchemaVersion),
  run: LocalRunName,
  base: Commit,
  workstream: RunWorkstream.nullable().default(null),
  hashLimit: z.number().int().positive(),
  files: z.array(ManifestEntry),
  protected: z.array(ProtectedEntry).default([]),
});
export type LocalRunManifest = z.infer<typeof LocalRunManifest>;

export type OpenedRun = { readonly ok: true; readonly state: LocalRunState; readonly resumed: boolean } | { readonly ok: false; readonly reason: string };

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const split = (output: string): string[] => output.split("\0").filter((part) => part !== "");

export function isRunnerPath(path: string): boolean {
  return path === localRunLockFile || path.startsWith(`${localRunManifestFolder}/`);
}

export function localRunName(at: Date, title: string): string {
  const two = (value: number) => String(value).padStart(2, "0");
  const stamp = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}`;
  const slug = title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return `${stamp}_${slug === "" ? "run" : slug}`;
}

function freeRunName(root: string, workstream: RunWorkstream | null, wanted: string): string {
  let name = wanted;
  const taken = (candidate: string) => existsSync(join(root, ...runFolderPath(workstream, candidate).split("/"))) || existsSync(manifestPathOf(root, candidate));
  for (let suffix = 2; taken(name); suffix += 1) name = `${wanted}-${suffix}`;
  return name;
}

export function runFolderOf(root: string, run: string, workstream: RunWorkstream | null): string {
  return join(root, ...runFolderPath(workstream, run).split("/"));
}

export function manifestPathOf(root: string, run: string): string {
  return join(root, ...localRunManifestFolder.split("/"), `${run}.json`);
}

const lockPathOf = (root: string) => join(root, ...localRunLockFile.split("/"));

export function readRunLock(root: string): LocalRunLock | "invalid" | undefined {
  let text: string;
  try {
    text = readFileSync(lockPathOf(root), "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed = LocalRunLock.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : "invalid";
  } catch {
    return "invalid";
  }
}

function claimRunLock(root: string, lock: LocalRunLock): boolean {
  mkdirSync(join(root, ".superagent2"), { recursive: true });
  try {
    writeFileSync(lockPathOf(root), `${JSON.stringify(lock, null, 2)}\n`, { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

function writeRunLock(root: string, lock: LocalRunLock): void {
  writeFileSync(lockPathOf(root), `${JSON.stringify(lock, null, 2)}\n`);
}

export function releaseLocalRun(root: string, ticket: number): boolean {
  const lock = readRunLock(root);
  if (lock === undefined || lock === "invalid" || lock.ticket !== ticket) return false;
  rmSync(lockPathOf(root), { force: true });
  return true;
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export async function untrackedFiles(git: Git, root: string): Promise<string[]> {
  return split(await git.must(["ls-files", "-z", "--others", "--", "."], root)).filter((path) => !isRunnerPath(path)).sort();
}

export async function manifestOf(root: string, paths: readonly string[], known: ReadonlyMap<string, ManifestEntry> = new Map(), hashLimit = manifestHashLimit): Promise<ManifestEntry[]> {
  const entries: ManifestEntry[] = [];
  for (const path of paths) {
    const full = join(root, path);
    let stat;
    try {
      stat = lstatSync(full);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const size = stat.size;
    const modified = Math.trunc(stat.mtimeMs);
    const previous = known.get(path);
    const hash = previous !== undefined && previous.size === size && previous.modified === modified
      ? previous.hash
      : size <= hashLimit ? await hashFile(full) : null;
    entries.push({ path, size, modified, hash });
  }
  return entries;
}

export async function protectedEntries(root: string, paths: readonly string[], known: ReadonlyMap<string, ProtectedEntry> = new Map(), hashLimit = manifestHashLimit): Promise<ProtectedEntry[]> {
  const entries: ProtectedEntry[] = [];
  for (const path of paths) {
    const full = isAbsolute(path) ? path : join(root, ...path.split("/"));
    let stat;
    try {
      stat = lstatSync(full);
    } catch {
      entries.push({ path, state: "missing", size: null, modified: null, hash: null });
      continue;
    }
    if (!stat.isFile()) {
      entries.push({ path, state: "other", size: null, modified: null, hash: null });
      continue;
    }
    const size = stat.size;
    const modified = Math.trunc(stat.mtimeMs);
    const previous = known.get(path);
    const hash = previous !== undefined && previous.state === "file" && previous.size === size && previous.modified === modified
      ? previous.hash
      : size <= hashLimit ? await hashFile(full) : null;
    entries.push({ path, state: "file", size, modified, hash });
  }
  return entries;
}

export function previousManifest(root: string, run: string): LocalRunManifest | undefined {
  const folder = join(root, ...localRunManifestFolder.split("/"));
  if (!existsSync(folder)) return undefined;
  const names = readdirSync(folder).filter((name) => name.endsWith(".json") && name !== `${run}.json`).sort().reverse();
  for (const name of names) {
    try {
      return LocalRunManifest.parse(JSON.parse(readFileSync(join(folder, name), "utf8")));
    } catch {
      continue;
    }
  }
  return undefined;
}

export function compareManifests(before: readonly ManifestEntry[], after: readonly ManifestEntry[]): LocalRunChanges {
  const earlier = new Map(before.map((entry) => [entry.path, entry]));
  const later = new Map(after.map((entry) => [entry.path, entry]));
  const added = after.filter((entry) => !earlier.has(entry.path)).map((entry) => entry.path).sort();
  const deleted = before.filter((entry) => !later.has(entry.path)).map((entry) => entry.path).sort();
  const changed = after.filter((entry) => {
    const previous = earlier.get(entry.path);
    if (previous === undefined) return false;
    if (previous.size !== entry.size) return true;
    return previous.hash !== null && entry.hash !== null ? previous.hash !== entry.hash : previous.modified !== entry.modified;
  }).map((entry) => entry.path).sort();
  return { added, changed, deleted };
}

export function readManifest(root: string, run: string): LocalRunManifest {
  return LocalRunManifest.parse(JSON.parse(readFileSync(manifestPathOf(root, run), "utf8")));
}

async function stageAll(git: Git, root: string, largeFileBytes: number): Promise<void> {
  await git.must(["add", "--all", "--", ".", `:(exclude)${localRunLockFile}`], root);
  const added = split(await git.must(["diff", "--cached", "--name-only", "--diff-filter=A", "-z"], root));
  const large = added.filter((path) => {
    try {
      return lstatSync(join(root, path)).size > largeFileBytes;
    } catch {
      return false;
    }
  });
  for (let start = 0; start < large.length; start += 100) {
    await git.must(["rm", "--cached", "--quiet", "--", ...large.slice(start, start + 100)], root);
  }
}

async function hasStaged(git: Git, root: string): Promise<boolean> {
  const result = await git.run(["diff", "--cached", "--quiet"], root);
  if (result.code === 0) return false;
  if (result.code === 1) return true;
  throw new Error(`git diff --cached failed: ${`${result.stderr}${result.stdout}`.trim()}`);
}

async function head(git: Git, root: string): Promise<string> {
  return (await git.must(["rev-parse", "HEAD"], root)).trim();
}

async function trackedChanges(git: Git, root: string, base: string): Promise<LocalRunChanges> {
  const parts = split(await git.must(["diff", "--name-status", "--no-renames", "-z", base, "--"], root));
  const changes: LocalRunChanges = { added: [], changed: [], deleted: [] };
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const status = parts[index]!;
    const path = parts[index + 1]!;
    if (status.startsWith("A")) changes.added.push(path);
    else if (status.startsWith("D")) changes.deleted.push(path);
    else changes.changed.push(path);
  }
  return changes;
}

export function runDeclaration(root: string, id: string, workstream: string | undefined): { readonly largeFileBytes: number; readonly workstream: RunWorkstream } | string {
  const file = join(root, ...localProjectFile.split("/"));
  if (!existsSync(file)) return `${root} has no ${localProjectFile}, so it is not a local project with workstreams; scaffold or adopt it first; nothing was changed.`;
  const declared = readLocalProjectFile(readFileSync(file, "utf8"));
  if (declared === undefined) return `${localProjectFile} in ${root} is not a valid structure 2 declaration, so the run cannot start; correct it first.`;
  if (declared.id !== id) return `${root} belongs to the local project ${declared.id}, not ${id}; correct the registered path first.`;
  const ids = declared.workstreams.map((item) => item.id).join(", ");
  if (workstream === undefined) {
    if (declared.workstreams.length === 1) {
      const only = declared.workstreams[0]!;
      return { largeFileBytes: declared.largeFileBytes, workstream: { id: only.id, path: only.path } };
    }
    return declared.workstreams.length === 0
      ? `The local project ${id} declares no workstream yet, so a run has nowhere to work; add a workstream first.`
      : `The local project ${id} has the workstreams ${ids}; name the workstream the run works in.`;
  }
  const found = workstreamOf(declared, workstream);
  if (found === undefined) return `The local project ${id} has no workstream ${workstream}; its workstreams are ${ids === "" ? "none" : ids}.`;
  return { largeFileBytes: declared.largeFileBytes, workstream: { id: found.id, path: found.path } };
}

export async function runChanges(git: Git, root: string, manifest: LocalRunManifest): Promise<{ tracked: LocalRunChanges; untracked: LocalRunChanges; after: ManifestEntry[] }> {
  const recordPath = `${runFolderPath(manifest.workstream, manifest.run)}/${localRunRecordFile}`;
  const all = await trackedChanges(git, root, manifest.base);
  const tracked: LocalRunChanges = {
    added: all.added.filter((path) => path !== recordPath),
    changed: all.changed.filter((path) => path !== recordPath),
    deleted: all.deleted.filter((path) => path !== recordPath),
  };
  const after = await manifestOf(root, await untrackedFiles(git, root), new Map(manifest.files.map((entry) => [entry.path, entry])), manifest.hashLimit);
  return { tracked, untracked: compareManifests(manifest.files, after), after };
}

export function protectedPaths(root: string): string[] {
  return readProjectDeclaration(root).project?.protected ?? [];
}

export interface OpenRun {
  readonly target: LocalProjectTarget;
  readonly ticket: number;
  readonly title: string;
  readonly machine: string | null;
  readonly now: Date;
  readonly precheck?: () => Promise<readonly LocalCheckResult[]>;
  readonly edits?: readonly ProjectEdit[];
  readonly workstream?: string;
}

export async function openLocalRun(git: Git, given: OpenRun): Promise<OpenedRun> {
  const root = given.target.path;
  const refuse = (reason: string): OpenedRun => ({ ok: false, reason });
  try {
    if (!existsSync(root) || !statSync(root).isDirectory()) return refuse(`The local project folder ${root} cannot be reached on this machine.`);
  } catch (error) {
    return refuse(`The local project folder ${root} cannot be read on this machine: ${reasonOf(error)}`);
  }
  if (!existsSync(join(root, ".git"))) {
    return refuse(`The local project folder ${root} is not a Git repository, so a run cannot take snapshots of it. Scaffold the project or run git init there and make a first commit; nothing was changed.`);
  }
  const declaration = runDeclaration(root, given.target.id, given.workstream);
  if (typeof declaration === "string") return refuse(declaration);
  const limit = declaration.largeFileBytes;
  let workstream = declaration.workstream;
  if ((await git.run(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], root)).code !== 0) {
    return refuse(`The Git repository in ${root} has no commit yet. Make a first commit there before a run; nothing was changed.`);
  }
  const held = readRunLock(root);
  if (held === "invalid") return refuse(`${localRunLockFile} in ${root} cannot be read. Remove it if no task is running in the project.`);
  if (held !== undefined && held.ticket !== given.ticket) {
    return refuse(`Another run holds ${localRunLockFile} in ${root}: run ${held.run} since ${held.startedAt}${held.machine === null ? "" : ` on ${held.machine}`}. Only one task runs in a local project at a time; remove the file only if that run is no longer active.`);
  }
  const stateOf = (lock: LocalRunLock & { readonly base: string }): LocalRunState => ({
    project: given.target.id, root, run: lock.run, ticket: given.ticket, startedAt: lock.startedAt, base: lock.base, ownerChanges: lock.ownerChanges, largeFileBytes: limit, workstream,
  });
  if (held !== undefined && held.base !== null && existsSync(manifestPathOf(root, held.run))) {
    workstream = readManifest(root, held.run).workstream ?? workstream;
    return { ok: true, state: stateOf({ ...held, base: held.base }), resumed: true };
  }
  if (given.precheck !== undefined) {
    const checks = checksOf(await given.precheck());
    if (!checks.passed) {
      return refuse(`The project check of ${root} fails before the run, so no work started and nothing was changed. Fix the project first:\n${checkReport(clipChecks(checks))}`);
    }
  }
  const run = held?.run ?? earlierRun(root, workstream, given.ticket) ?? freeRunName(root, workstream, localRunName(given.now, given.title));
  const lock: LocalRunLock = { ticket: given.ticket, run, startedAt: held?.startedAt ?? given.now.toISOString(), machine: given.machine, base: null, ownerChanges: null };
  if (held === undefined && !claimRunLock(root, lock)) return refuse(`Another run took ${localRunLockFile} in ${root} just now. Only one task runs in a local project at a time.`);
  try {
    const edits = given.edits ?? [];
    applyProjectEdits(root, edits, "owner", workstream.path);
    await stageAll(git, root, limit);
    let ownerChanges: string | null = held?.ownerChanges ?? null;
    if (await hasStaged(git, root)) {
      await git.must(["commit", "--quiet", "--no-verify", "-m", `Owner changes before ${run}`], root);
      ownerChanges = await head(git, root);
    }
    const base = await head(git, root);
    const cache = previousManifest(root, run);
    const files = await manifestOf(root, await untrackedFiles(git, root), new Map((cache?.files ?? []).map((entry) => [entry.path, entry])));
    const guarded = await protectedEntries(root, protectedPaths(root), new Map((cache?.protected ?? []).map((entry) => [entry.path, entry])));
    const manifest: LocalRunManifest = { schema: localRunSchemaVersion, run, base, workstream, hashLimit: manifestHashLimit, files, protected: guarded };
    mkdirSync(join(root, ...localRunManifestFolder.split("/")), { recursive: true });
    writeFileSync(manifestPathOf(root, run), `${JSON.stringify(manifest, null, 2)}\n`);
    const ready = { ...lock, base, ownerChanges };
    writeRunLock(root, ready);
    applyProjectEdits(root, edits, "run", workstream.path);
    return { ok: true, state: stateOf(ready), resumed: false };
  } catch (error) {
    if (held === undefined) rmSync(lockPathOf(root), { force: true });
    return refuse(`The run in ${root} could not be prepared: ${reasonOf(error)}`);
  }
}

const EarlierRecord = z.object({ ticket: z.number().int().positive() });
const EarlierFailures = z.object({ failures: z.array(LocalRunFailure).default([]) });

function earlierFailures(file: string): LocalRunFailure[] {
  if (!existsSync(file)) return [];
  try {
    const parsed = EarlierFailures.safeParse(JSON.parse(readFileSync(file, "utf8")));
    return parsed.success ? parsed.data.failures : [];
  } catch {
    return [];
  }
}

function earlierRun(root: string, workstream: RunWorkstream | null, ticket: number): string | undefined {
  const folder = join(root, ...runsFolderOf(workstream).split("/"));
  if (!existsSync(folder)) return undefined;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() || !LocalRunName.safeParse(entry.name).success) continue;
    try {
      const record = EarlierRecord.safeParse(JSON.parse(readFileSync(join(folder, entry.name, localRunRecordFile), "utf8")));
      if (record.success && record.data.ticket === ticket) return entry.name;
    } catch {
      continue;
    }
  }
  return undefined;
}

export interface FinishRun {
  readonly state: LocalRunState;
  readonly reference: string | null;
  readonly title: string;
  readonly outcome: "done" | "failed";
  readonly now: Date;
  readonly checks: CheckOptions;
}

export type FinishedRun = { readonly ok: true; readonly summary: LocalRunSummary } | { readonly ok: false; readonly checks: LocalRunChecks };

export async function finishLocalRun(git: Git, given: FinishRun): Promise<FinishedRun> {
  const { state } = given;
  const { root, run, base } = state;
  await stageAll(git, root, state.largeFileBytes);
  const manifest = readManifest(root, run);
  const { tracked, untracked } = await runChanges(git, root, manifest);
  const title = given.title.replace(/\s+/g, " ").trim().slice(0, 150);
  const record: LocalRunRecord = {
    schema: localRunSchemaVersion,
    project: state.project,
    workstream: state.workstream?.id ?? null,
    run,
    ticket: state.ticket,
    reference: given.reference,
    title: title === "" ? run : title,
    startedAt: state.startedAt,
    endedAt: given.now.toISOString(),
    outcome: given.outcome,
    commits: { owner: state.ownerChanges, base },
    tracked,
    untracked,
  };
  const folder = runFolderOf(root, run, state.workstream);
  mkdirSync(folder, { recursive: true });
  const recordFile = join(folder, localRunRecordFile);
  const earlier = earlierFailures(recordFile);
  writeFileSync(recordFile, `${JSON.stringify(earlier.length === 0 ? record : { ...record, failures: earlier }, null, 2)}\n`);
  const protectedNow = await protectedEntries(root, manifest.protected.map((entry) => entry.path), new Map(manifest.protected.map((entry) => [entry.path, entry])), manifest.hashLimit);
  const log = await logTexts(git, root, base, state.workstream);
  const checks = checksOf(await runCheck({ root, run, manifest, changes: { tracked, untracked }, protectedNow, options: given.checks, log }));
  const failures = mergeFailures(earlier, failuresOf(checks));
  writeFileSync(recordFile, `${JSON.stringify({ ...record, checks, ...(failures.length === 0 ? {} : { failures }) }, null, 2)}\n`);
  if (!checks.passed) return { ok: false, checks };
  const folderPath = runFolderPath(state.workstream, run);
  await git.must(["add", "--force", "--", `${folderPath}/${localRunRecordFile}`], root);
  await git.must(["commit", "--quiet", "--no-verify", "-m", `Run ${run}: ${record.title}`], root);
  const commit = await head(git, root);
  releaseLocalRun(root, state.ticket);
  return { ok: true, summary: { project: state.project, run, folder: folderPath, workstream: state.workstream?.id ?? null, owner: state.ownerChanges, base, commit, ...clipRunChanges(tracked, untracked), checks: clipChecks(checks) } };
}

export async function logTexts(git: Git, root: string, base: string, workstream: RunWorkstream | null): Promise<{ readonly before: string | null; readonly after: string | null }> {
  if (workstream === null) return { before: null, after: null };
  const path = `${workstream.path}/docs/log.md`;
  const shown = await git.run(["show", `${base}:${path}`], root);
  let after: string | null;
  try {
    after = readFileSync(join(root, ...path.split("/")), "utf8");
  } catch {
    after = null;
  }
  return { before: shown.code === 0 ? shown.stdout : null, after };
}
