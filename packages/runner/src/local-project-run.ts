import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  checkReport,
  checksOf,
  clipChecks,
  clipRunChanges,
  failuresOf,
  type LocalProtectedChange,
  LocalProtectedSnapshot,
  localCheckScript,
  localCheckScriptPath,
  localProjectFile,
  LocalProjectId,
  type LocalProjectTarget,
  type LocalCheckResult,
  type LocalRunChanges,
  type LocalRunChecks,
  LocalRunFailure,
  localRunBackupFolder,
  localRunLockFile,
  localRunLocksFolder,
  localRunManifestFolder,
  LocalRunName,
  type LocalRunRecord,
  localRunRecordFile,
  localRunSchemaVersion,
  type LocalRunSummary,
  type LocalSource,
  type SourceWriteBack,
  LocalSourceUse,
  type LocalWorkstream,
  mergeFailures,
  type ProjectEdit,
  projectLevel,
  readLocalProjectFile,
  reservedFolder,
  workstreamList,
  runFolderPath,
  RunWorkstream,
  runsFolderOf,
} from "@super-agent2/protocol";
import { applyProjectEdits } from "./distillation.js";
import { type CheckOptions, readProjectDeclaration, runCheck } from "./local-project-check.js";
import { firstLevelFolders, implicitIn, materialiseWorkstream } from "./local-project-scaffold.js";
import { copySource } from "./local-project-sources.js";
import { withRepository } from "./project-git.js";
import { replaceFile } from "./replace-file.js";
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
  workstream: z.string().nullable().default(null),
  sources: z.array(LocalSourceUse).default([]),
  notes: z.array(z.string()).default([]),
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
  sources: z.array(LocalSourceUse).default([]),
  notes: z.array(z.string()).default([]),
});
export type LocalRunState = z.infer<typeof LocalRunState>;

export const ManifestEntry = z.object({
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
  modified: z.number().int(),
  hash: z.string().nullable(),
});
export type ManifestEntry = z.infer<typeof ManifestEntry>;

const ProtectedEntry = LocalProtectedSnapshot.extend({
  path: z.string().min(1),
});
type ProtectedEntry = z.infer<typeof ProtectedEntry>;

export const DirtyEntry = z.object({ path: z.string().min(1), hash: z.string().nullable() });
export type DirtyEntry = z.infer<typeof DirtyEntry>;

export const LocalRunManifest = z.object({
  schema: z.literal(localRunSchemaVersion),
  run: LocalRunName,
  base: Commit,
  workstream: RunWorkstream.nullable().default(null),
  hashLimit: z.number().int().positive(),
  files: z.array(ManifestEntry),
  protected: z.array(ProtectedEntry).default([]),
  dirty: z.array(DirtyEntry).default([]),
  others: z.array(z.string()).default([]),
  held: z.array(z.string()).default([]),
  folders: z.array(z.string()).nullable().default(null),
});
export type LocalRunManifest = z.infer<typeof LocalRunManifest>;

export type OpenedRun = { readonly ok: true; readonly state: LocalRunState; readonly resumed: boolean } | { readonly ok: false; readonly reason: string };

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const split = (output: string): string[] => output.split("\0").filter((part) => part !== "");

const literal = (path: string) => `:(literal)${path}`;
const excluded = (path: string) => `:(exclude,literal)${path}`;

function publishFile(file: string, content: string): void {
  const temporary = `${file}.${randomUUID()}.new`;
  try {
    writeFileSync(temporary, content, { flag: "wx" });
    replaceFile(temporary, file, content);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function isRunnerPath(path: string): boolean {
  return path === localRunLockFile || path.startsWith(`${localRunLocksFolder}/`) || path.startsWith(`${localRunManifestFolder}/`);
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

export function lockPathOf(root: string, workstream: string | null): string {
  return workstream === null ? join(root, ...localRunLockFile.split("/")) : join(root, ...localRunLocksFolder.split("/"), `${workstream}.lock`);
}

function readLockFile(file: string): LocalRunLock | "invalid" | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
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

export function readRunLock(root: string, workstream: string | null = null): LocalRunLock | "invalid" | undefined {
  return readLockFile(lockPathOf(root, workstream));
}

export interface HeldLock {
  readonly workstream: string | null;
  readonly lock: LocalRunLock | "invalid";
}

export function heldLocks(root: string): HeldLock[] {
  const held: HeldLock[] = [];
  const project = readRunLock(root, null);
  if (project !== undefined) held.push({ workstream: null, lock: project });
  const folder = join(root, ...localRunLocksFolder.split("/"));
  if (existsSync(folder)) {
    for (const name of readdirSync(folder).filter((item) => item.endsWith(".lock")).sort()) {
      const lock = readLockFile(join(folder, name));
      if (lock !== undefined) held.push({ workstream: name.slice(0, -".lock".length), lock });
    }
  }
  return held;
}

function claimRunLock(root: string, lock: LocalRunLock): boolean {
  const file = lockPathOf(root, lock.workstream);
  mkdirSync(join(file, ".."), { recursive: true });
  try {
    writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`, { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

function writeRunLock(root: string, lock: LocalRunLock): void {
  writeFileSync(lockPathOf(root, lock.workstream), `${JSON.stringify(lock, null, 2)}\n`);
}

export function releaseLocalRun(root: string, ticket: number): boolean {
  let released = false;
  for (const held of heldLocks(root)) {
    if (held.lock === "invalid" || held.lock.ticket !== ticket) continue;
    rmSync(lockPathOf(root, held.workstream), { force: true });
    released = true;
  }
  return released;
}

function describeHolder(held: HeldLock): string {
  if (held.lock === "invalid") return `${held.workstream === null ? localRunLockFile : `${localRunLocksFolder}/${held.workstream}.lock`} cannot be read; remove it if no task is running there`;
  const where = held.workstream === null ? "at the project level" : `in the workstream ${held.workstream}`;
  return `run ${held.lock.run} is ${where} since ${held.lock.startedAt}${held.lock.machine === null ? "" : ` on ${held.lock.machine}`}`;
}

export function conflictingLocks(root: string, workstream: string, ticket: number): HeldLock[] {
  return heldLocks(root).filter((held) => (held.lock === "invalid" || held.lock.ticket !== ticket) && held.workstream === workstream);
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export interface RunScope {
  readonly workstream: RunWorkstream | null;
  readonly others: readonly string[];
}

function scopeSpecs(scope: RunScope): string[] {
  return [".", ...scope.others.map(excluded)];
}

export async function untrackedFiles(git: Git, root: string, scope: RunScope = { workstream: null, others: [] }): Promise<string[]> {
  return split(await git.must(["ls-files", "-z", "--others", "--", ...scopeSpecs(scope)], root)).filter((path) => !isRunnerPath(path)).sort();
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

async function protectedEntries(root: string, paths: readonly string[], known: ReadonlyMap<string, ProtectedEntry>, hashLimit = manifestHashLimit): Promise<ProtectedEntry[]> {
  const entries: ProtectedEntry[] = [];
  for (const path of new Set(paths)) {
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
      : size <= hashLimit ? await hashFile(full).catch(() => null) : null;
    entries.push({ path, state: "file", size, modified, hash });
  }
  return entries;
}

async function protectedChanges(root: string, manifest: LocalRunManifest): Promise<LocalProtectedChange[]> {
  const earlier = new Map(manifest.protected.map((entry) => [entry.path, entry]));
  const current = await protectedEntries(root, [...earlier.keys()], earlier, manifest.hashLimit);
  return current.flatMap(({ path, ...after }) => {
    const { path: _, ...before } = earlier.get(path)!;
    const differs = before.state !== after.state || (before.state === "file" && (
      before.hash !== null && after.hash !== null ? before.hash !== after.hash : before.size !== after.size || before.modified !== after.modified
    ));
    return differs ? [{ path, before, after }] : [];
  });
}

export function sourceFiles(root: string, sources: readonly LocalSource[]): string[] {
  const files: string[] = [];
  for (const source of sources) {
    const place = resolve(root, ...source.path.split("/"));
    if (source.kind === "file") {
      files.push(place);
      continue;
    }
    const visit = (folder: string) => {
      let entries;
      try {
        entries = readdirSync(folder, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isDirectory()) visit(join(folder, entry.name));
        else if (entry.isFile()) files.push(join(folder, entry.name));
      }
    };
    visit(place);
  }
  return files;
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

async function stage(git: Git, root: string, specs: readonly string[], largeFileBytes: number): Promise<void> {
  await git.must(["add", "--all", "--", ...specs, excluded(localRunLockFile), excluded(localRunLocksFolder)], root);
  const added = split(await git.must(["diff", "--cached", "--name-only", "--diff-filter=A", "-z", "--", ...specs], root));
  const large = added.filter((path) => {
    try {
      return lstatSync(join(root, path)).size > largeFileBytes;
    } catch {
      return false;
    }
  });
  for (let start = 0; start < large.length; start += 100) {
    await git.must(["rm", "--cached", "--quiet", "--", ...large.slice(start, start + 100).map(literal)], root);
  }
}

async function commitStaged(git: Git, root: string, specs: readonly string[], message: string): Promise<boolean> {
  const staged = split(await git.must(["diff", "--cached", "--name-only", "--no-renames", "-z", "--", ...specs], root));
  if (staged.length === 0) return false;
  const list = join(mkdirTemp(), "paths");
  try {
    writeFileSync(list, `${staged.map(literal).join("\0")}\0`);
    await git.must(["commit", "--quiet", "--no-verify", "-m", message, `--pathspec-from-file=${list}`, "--pathspec-file-nul"], root);
  } finally {
    rmSync(join(list, ".."), { recursive: true, force: true });
  }
  return true;
}

function mkdirTemp(): string {
  const folder = join(tmpdir(), `super-agent2-paths-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(folder, { recursive: true });
  return folder;
}

async function head(git: Git, root: string): Promise<string> {
  return (await git.must(["rev-parse", "HEAD"], root)).trim();
}

const previousLocalCheckHash = "e503227d39af1040e98ae0796742732f3107464f26c2d15926d79e5e5523f9b5";

async function refreshLocalCheck(git: Git, root: string): Promise<void> {
  const file = join(root, localCheckScriptPath);
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const before = readFileSync(file, "utf8");
  const normalised = before.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  if (createHash("sha256").update(normalised).digest("hex") !== previousLocalCheckHash) return;
  const spec = literal(localCheckScriptPath);
  const status = await git.must(["status", "--porcelain", "--untracked-files=all", "--", spec], root);
  if (status !== "" || readFileSync(file, "utf8") !== before) return;
  publishFile(file, localCheckScript);
  try {
    await git.must(["commit", "--only", "--quiet", "--no-verify", "-m", "Refresh the standard project check", "--", spec], root);
  } catch (error) {
    const committed = await git.run(["show", `HEAD:${localCheckScriptPath}`], root);
    if (committed.code === 0 && committed.stdout === localCheckScript) return;
    if (readFileSync(file, "utf8") === localCheckScript) publishFile(file, before);
    throw error;
  }
}

async function trackedChanges(git: Git, root: string, base: string, specs: readonly string[]): Promise<LocalRunChanges> {
  const parts = split(await git.must(["diff", "--name-status", "--no-renames", "-z", base, "--", ...specs], root));
  const changes: LocalRunChanges = { added: [], changed: [], deleted: [] };
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const status = parts[index]!;
    const path = parts[index + 1]!;
    if (isRunnerPath(path)) continue;
    if (status.startsWith("A")) changes.added.push(path);
    else if (status.startsWith("D")) changes.deleted.push(path);
    else changes.changed.push(path);
  }
  return changes;
}

async function contentHash(root: string, path: string): Promise<string | null> {
  try {
    return lstatSync(join(root, ...path.split("/"))).isFile() ? await hashFile(join(root, ...path.split("/"))) : null;
  } catch {
    return null;
  }
}

export interface RunDeclaration {
  readonly largeFileBytes: number;
  readonly workstream: RunWorkstream;
  readonly workstreams: readonly LocalWorkstream[];
  readonly sources: readonly LocalSource[];
  readonly materialise?: LocalWorkstream;
}

export function runDeclaration(root: string, id: string, workstream: string | undefined): RunDeclaration | string {
  const file = join(root, ...localProjectFile.split("/"));
  if (!existsSync(file)) return `${root} has no ${localProjectFile}, so it is not a local project with workstreams; scaffold or adopt it first; nothing was changed.`;
  const declared = readLocalProjectFile(readFileSync(file, "utf8"));
  if (declared === undefined) return `${localProjectFile} in ${root} is not a valid structure 2 declaration, so the run cannot start; correct it first.`;
  if (declared.id !== id) return `${root} belongs to the local project ${declared.id}, not ${id}; correct the registered path first.`;
  const implicit = implicitIn(root, declared);
  const base = { largeFileBytes: declared.largeFileBytes, workstreams: declared.workstreams, sources: declared.sources };
  const list = workstreamList({ workstreams: declared.workstreams, implicit });
  const chosen = (found: LocalWorkstream): RunDeclaration => ({
    ...base, workstream: { id: found.id, path: found.path }, ...(implicit.includes(found) ? { materialise: found } : {}),
  });
  const all = [...declared.workstreams, ...implicit];
  const named = workstream === projectLevel ? undefined : workstream;
  if (named === undefined) {
    if (all.length === 1) return chosen(all[0]!);
    const legacy = workstream === projectLevel ? "The project level no longer runs tasks, and every run works in one workstream. " : "";
    return all.length === 0
      ? `${legacy}The local project ${id} has no workstream yet, so a run has nowhere to work; create a first-level folder for the work and name it.`
      : `${legacy}The local project ${id} has the workstreams ${list}; name the workstream the run works in.`;
  }
  const found = all.find((item) => item.id === named);
  if (found === undefined) return `The local project ${id} has no workstream ${named}; its workstreams are ${list}.`;
  return chosen(found);
}

function scopeOf(root: string, workstream: RunWorkstream | null, ticket: number): RunScope {
  if (workstream === null) return { workstream, others: [] };
  const declared = readProjectDeclaration(root).project?.workstreams ?? [];
  const locked = new Set(heldLocks(root).filter((held) => held.workstream !== null && (held.lock === "invalid" || held.lock.ticket !== ticket)).map((held) => held.workstream));
  return { workstream, others: declared.filter((item) => item.id !== workstream.id && locked.has(item.id)).map((item) => item.path) };
}

function otherFolders(root: string, workstream: RunWorkstream): string[] {
  return (readProjectDeclaration(root).project?.workstreams ?? []).filter((item) => item.id !== workstream.id).map((item) => item.path);
}

const insideAny = (path: string, folders: readonly string[]) => folders.some((folder) => path.toLowerCase().startsWith(`${folder.toLowerCase()}/`));

export async function runChanges(git: Git, root: string, manifest: LocalRunManifest, ticket = 0): Promise<{ tracked: LocalRunChanges; untracked: LocalRunChanges; after: ManifestEntry[] }> {
  const workstream = manifest.workstream;
  const recordPath = `${runFolderPath(workstream, manifest.run)}/${localRunRecordFile}`;
  const notRecord = (changes: LocalRunChanges): LocalRunChanges => ({
    added: changes.added.filter((path) => path !== recordPath),
    changed: changes.changed.filter((path) => path !== recordPath),
    deleted: changes.deleted.filter((path) => path !== recordPath),
  });
  const scope = scopeOf(root, workstream, ticket);
  let tracked: LocalRunChanges;
  if (workstream === null) {
    tracked = notRecord(await trackedChanges(git, root, manifest.base, ["."]));
  } else {
    const own = await trackedChanges(git, root, manifest.base, [literal(workstream.path)]);
    const others = otherFolders(root, workstream);
    const lockedOthers = new Set(scope.others.map((path) => path.toLowerCase()));
    const outside = await trackedChanges(git, root, await head(git, root), [".", excluded(workstream.path), ...[...others].filter((path) => lockedOthers.has(path.toLowerCase())).map(excluded)]);
    const dirty = new Map(manifest.dirty.map((entry) => [entry.path, entry.hash]));
    const fresh = async (paths: readonly string[]) => {
      const kept: string[] = [];
      for (const path of paths) {
        if (path.startsWith(`${localRunBackupFolder}/`) && !path.startsWith(`${localRunBackupFolder}/${manifest.run}/`)) continue;
        if (dirty.has(path) && dirty.get(path) === await contentHash(root, path)) continue;
        kept.push(path);
      }
      return kept;
    };
    const sorted = (paths: readonly string[]) => [...paths].sort();
    tracked = notRecord({
      added: sorted([...own.added, ...await fresh(outside.added)]),
      changed: sorted([...own.changed, ...await fresh(outside.changed)]),
      deleted: sorted([...own.deleted, ...await fresh(outside.deleted)]),
    });
  }
  const after = await manifestOf(root, await untrackedFiles(git, root, scope), new Map(manifest.files.map((entry) => [entry.path, entry])), manifest.hashLimit);
  const lockedNow = new Set(scope.others.map((path) => path.toLowerCase()));
  const startFiles = manifest.files.filter((entry) => !insideAny(entry.path, [...lockedNow]));
  const untracked = compareManifests(startFiles, after);
  if (workstream !== null && manifest.others.length > 0) {
    const watched = otherFolders(root, workstream).filter((path) => !lockedNow.has(path.toLowerCase()));
    const before = new Set(manifest.others.filter((path) => insideAny(path, watched)));
    const now = new Set(watched.length === 0 ? [] : split(await git.must(["ls-files", "-z", "--others", "--", ...watched.map(literal)], root)));
    const added = [...now].filter((path) => !before.has(path) && !untracked.added.includes(path));
    const deleted = [...before].filter((path) => !now.has(path) && !untracked.deleted.includes(path));
    untracked.added.push(...added);
    untracked.deleted.push(...deleted);
    untracked.added.sort();
    untracked.deleted.sort();
  }
  if (workstream === null) return { tracked, untracked, after };
  const busy = await busyFolders(git, root, manifest, workstream);
  const free = (changes: LocalRunChanges): LocalRunChanges => busy.length === 0 ? changes : {
    added: changes.added.filter((path) => !insideAny(path, busy)),
    changed: changes.changed.filter((path) => !insideAny(path, busy)),
    deleted: changes.deleted.filter((path) => !insideAny(path, busy)),
  };
  return { tracked: free(tracked), untracked: free(untracked), after };
}

async function busyFolders(git: Git, root: string, manifest: LocalRunManifest, workstream: RunWorkstream): Promise<string[]> {
  const busy = new Set<string>(manifest.held);
  if (manifest.folders !== null) {
    const before = new Set(manifest.folders.map((folder) => folder.toLowerCase()));
    for (const folder of firstLevelFolders(root)) if (!before.has(folder.toLowerCase()) && !reservedFolder(folder)) busy.add(folder);
  }
  const current = await head(git, root);
  if (current !== manifest.base) {
    const others = new Map(otherFolders(root, workstream).map((folder) => [folder.toLowerCase(), folder]));
    for (const path of split(await git.must(["diff", "--name-only", "--no-renames", "-z", manifest.base, current], root))) {
      const folder = others.get(path.split("/")[0]!.toLowerCase());
      if (folder !== undefined) busy.add(folder);
    }
  }
  return [...busy].filter((folder) => folder.toLowerCase() !== workstream.path.toLowerCase());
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
  readonly sources?: "all" | readonly string[];
}

function ownerScope(root: string, workstream: RunWorkstream, applied: readonly string[]): string[] {
  return [workstream.path, "inputs", ...applied].filter((path) => existsSync(join(root, ...path.split("/")))).map(literal);
}

async function stageRemovals(git: Git, root: string, applied: readonly string[]): Promise<string[]> {
  const removed = applied.filter((path) => !existsSync(join(root, ...path.split("/"))));
  for (let start = 0; start < removed.length; start += 100) {
    await git.must(["rm", "--cached", "--quiet", "--ignore-unmatch", "--", ...removed.slice(start, start + 100).map(literal)], root);
  }
  return removed.map(literal);
}

async function dirtyOutside(git: Git, root: string, base: string, workstream: RunWorkstream, locked: readonly string[]): Promise<DirtyEntry[]> {
  const paths = split(await git.must(["diff", "--name-only", "--no-renames", "-z", base, "--", ".", excluded(workstream.path), ...locked.map(excluded)], root)).filter((path) => !isRunnerPath(path));
  const entries: DirtyEntry[] = [];
  for (const path of paths) entries.push({ path, hash: await contentHash(root, path) });
  return entries;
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
  const lockName = workstream.id;
  if ((await git.run(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], root)).code !== 0) {
    return refuse(`The Git repository in ${root} has no commit yet. Make a first commit there before a run; nothing was changed.`);
  }
  try {
    await withRepository(root, () => refreshLocalCheck(git, root));
  } catch (error) {
    return refuse(`The standard project check of ${root} could not be refreshed: ${reasonOf(error)}`);
  }
  const held = readRunLock(root, lockName);
  const busy = (found: readonly HeldLock[]) =>
    `Another run holds the workstream ${workstream.id} of ${given.target.id}: ${found.map(describeHolder).join("; ")}. Only one task runs in a workstream at a time; remove a lock file only if its run is no longer active.`;
  const conflicts = conflictingLocks(root, lockName, given.ticket);
  if (conflicts.length > 0) return refuse(busy(conflicts));
  const stateOf = (lock: LocalRunLock & { readonly base: string }): LocalRunState => ({
    project: given.target.id, root, run: lock.run, ticket: given.ticket, startedAt: lock.startedAt, base: lock.base, ownerChanges: lock.ownerChanges, largeFileBytes: limit, workstream,
    sources: lock.sources, notes: lock.notes,
  });
  if (held !== undefined && held !== "invalid" && held.base !== null && existsSync(manifestPathOf(root, held.run))) {
    workstream = readManifest(root, held.run).workstream ?? workstream;
    return { ok: true, state: stateOf({ ...held, base: held.base }), resumed: true };
  }
  if (given.precheck !== undefined) {
    const checks = checksOf(await given.precheck());
    if (!checks.passed) {
      return refuse(`The project check of ${root} fails before the run, so no work started. Fix the project first:\n${checkReport(clipChecks(checks))}`);
    }
  }
  const earlier = held === undefined || held === "invalid" ? undefined : held;
  const run = earlier?.run ?? earlierRun(root, workstream, given.ticket) ?? freeRunName(root, workstream, localRunName(given.now, given.title));
  const lock: LocalRunLock = { ticket: given.ticket, run, startedAt: earlier?.startedAt ?? given.now.toISOString(), machine: given.machine, base: null, ownerChanges: null, workstream: lockName, sources: [], notes: [] };
  if (earlier === undefined && !claimRunLock(root, lock)) return refuse(busy(conflictingLocks(root, lockName, given.ticket)));
  const raced = conflictingLocks(root, lockName, given.ticket);
  if (raced.length > 0) {
    if (earlier === undefined) rmSync(lockPathOf(root, lockName), { force: true });
    return refuse(busy(raced));
  }
  try {
    const edits = given.edits ?? [];
    const prepared = await withRepository(root, async () => {
      const declared = declaration.materialise === undefined ? { ok: true as const, paths: [] } : materialiseWorkstream(root, declaration.materialise);
      if (!declared.ok) throw new Error(declared.reason);
      const applied = applyProjectEdits(root, edits, "owner", workstream.path);
      const specs = ownerScope(root, workstream, [...applied, ...declared.paths.filter((path) => !insideAny(path, [workstream.path]))]);
      await stage(git, root, specs, limit);
      const removals = await stageRemovals(git, root, applied);
      let ownerChanges: string | null = earlier?.ownerChanges ?? null;
      if (await commitStaged(git, root, [...specs, ...removals], `Owner changes before ${run}`)) ownerChanges = await head(git, root);
      const base = await head(git, root);
      const dirty = await dirtyOutside(git, root, base, workstream, scopeOf(root, workstream, given.ticket).others);
      return { ownerChanges, base, dirty };
    });
    const scope = scopeOf(root, workstream, given.ticket);
    const cache = previousManifest(root, run);
    const files = await manifestOf(root, await untrackedFiles(git, root, scope), new Map((cache?.files ?? []).map((entry) => [entry.path, entry])));
    const chosen = given.sources === undefined || given.sources === "all" ? declaration.sources : declaration.sources.filter((source) => (given.sources as readonly string[]).includes(source.name));
    const guarded = await protectedEntries(root, [...protectedPaths(root), ...sourceFiles(root, declaration.sources)], new Map((cache?.protected ?? []).map((entry) => [entry.path, entry])));
    const idle = otherFolders(root, workstream).filter((path) => !scope.others.includes(path));
    const others = idle.length === 0 ? [] : split(await git.must(["ls-files", "-z", "--others", "--", ...idle.map(literal)], root));
    const manifest: LocalRunManifest = {
      schema: localRunSchemaVersion, run, base: prepared.base, workstream, hashLimit: manifestHashLimit, files, protected: guarded, dirty: prepared.dirty, others,
      held: [...scope.others], folders: firstLevelFolders(root).sort(),
    };
    mkdirSync(join(root, ...localRunManifestFolder.split("/")), { recursive: true });
    publishFile(manifestPathOf(root, run), `${JSON.stringify(manifest, null, 2)}\n`);
    const sources: LocalSourceUse[] = [];
    const notes: string[] = [];
    for (const source of chosen) {
      const copied = await copySource(root, source, given.now);
      if (copied.ok) sources.push(copied.use);
      else notes.push(copied.reason);
    }
    const ready = { ...lock, base: prepared.base, ownerChanges: prepared.ownerChanges, sources, notes };
    writeRunLock(root, ready);
    applyProjectEdits(root, edits, "run", workstream.path);
    return { ok: true, state: stateOf(ready), resumed: false };
  } catch (error) {
    if (earlier === undefined) rmSync(lockPathOf(root, lockName), { force: true });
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
  readonly writeBacks?: readonly SourceWriteBack[];
  readonly state: LocalRunState;
  readonly reference: string | null;
  readonly title: string;
  readonly outcome: "done" | "failed";
  readonly now: Date;
  readonly checks: CheckOptions;
}

export type FinishedRun = { readonly ok: true; readonly summary: LocalRunSummary } | { readonly ok: false; readonly checks: LocalRunChecks };

export function runScopeSpecs(workstream: RunWorkstream | null, run: string): string[] {
  if (workstream === null) return ["."];
  return [literal(workstream.path), literal("inputs"), literal(`${localRunManifestFolder}/${run}.json`), literal(`${localRunBackupFolder}/${run}`)];
}

export async function finishLocalRun(git: Git, given: FinishRun): Promise<FinishedRun> {
  const { state } = given;
  const { root, run, base } = state;
  return withRepository(root, async () => {
    await refreshLocalCheck(git, root);
    const specs = runScopeSpecs(state.workstream, run).filter((spec) => spec === "." || existsSync(join(root, ...spec.slice(":(literal)".length).split("/"))));
    const originals = (given.writeBacks ?? []).map((file) => relative(root, file.target))
      .filter((path) => !isAbsolute(path) && !path.startsWith(`..${sep}`) && path !== "..").map((path) => literal(path.split(sep).join("/")));
    if (originals.length && state.workstream !== null) {
      const stageableOriginals = split(await git.must(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...originals], root));
      specs.push(...stageableOriginals.map(literal));
    }
    await stage(git, root, specs, state.largeFileBytes);
    const manifest = readManifest(root, run);
    const { tracked, untracked } = await runChanges(git, root, manifest, state.ticket);
    const observed = await protectedChanges(root, manifest);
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
      ...(observed.length === 0 ? {} : { protectedChanges: observed }),
      ...(given.writeBacks?.length ? { writeBacks: [...given.writeBacks] } : {}),
      ...(state.sources.length === 0 ? {} : { sources: state.sources }),
    };
    const folder = runFolderOf(root, run, state.workstream);
    mkdirSync(folder, { recursive: true });
    const recordFile = join(folder, localRunRecordFile);
    const earlier = earlierFailures(recordFile);
    publishFile(recordFile, `${JSON.stringify(earlier.length === 0 ? record : { ...record, failures: earlier }, null, 2)}\n`);
    const log = await logTexts(git, root, base, state.workstream);
    const checks = checksOf(await runCheck({ root, run, manifest, changes: { tracked, untracked }, options: given.checks, writeBacks: given.writeBacks ?? [], log }));
    const failures = mergeFailures(earlier, failuresOf(checks));
    publishFile(recordFile, `${JSON.stringify({ ...record, checks, ...(failures.length === 0 ? {} : { failures }) }, null, 2)}\n`);
    if (!checks.passed) return { ok: false, checks };
    const folderPath = runFolderPath(state.workstream, run);
    await git.must(["add", "--force", "--", literal(`${folderPath}/${localRunRecordFile}`)], root);
    await commitStaged(git, root, [...specs, literal(`${folderPath}/${localRunRecordFile}`)], `Run ${run}: ${record.title}`);
    const commit = await head(git, root);
    releaseLocalRun(root, state.ticket);
    return { ok: true, summary: { project: state.project, run, folder: folderPath, workstream: state.workstream?.id ?? null, owner: state.ownerChanges, base, commit, ...clipRunChanges(tracked, untracked), checks: clipChecks(checks) } };
  });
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
