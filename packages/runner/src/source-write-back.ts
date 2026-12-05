import { createHash } from "node:crypto";
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { LocalSourceCopy, localRunBackupFolder, SourceWriteBack, type LocalSourceUse } from "@super-agent2/protocol";
import { z } from "zod";
import { readProjectDeclaration } from "./local-project-check.js";
import { hashFile, sourceDigest, sourceRecordFile } from "./local-project-sources.js";

export interface WriteBackContext {
  readonly root: string;
  readonly run: string;
  readonly receipts: string;
  readonly active?: () => boolean;
  readonly sources: readonly LocalSourceUse[];
}

export const WriteBackFile = SourceWriteBack.extend({ input: z.string(), canonical: z.string() });
export type WriteBackFile = z.infer<typeof WriteBackFile>;

function plainFile(path: string, canonical: string): void {
  if (realpathSync(path) !== canonical || !lstatSync(path).isFile()) throw new Error(`Expected a regular file at ${path}; its location or kind changed.`);
}

function folderFiles(folder: string): string[] {
  const files: string[] = [];
  function visit(path: string) {
    for (const entry of readdirSync(join(folder, path), { withFileTypes: true })) {
      const child = path === "" ? entry.name : `${path}/${entry.name}`;
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile()) files.push(child);
      else throw new Error(`Write-back input ${child} is not a regular file or directory.`);
    }
  }
  visit("");
  return files.sort();
}

export async function planWriteBack(context: WriteBackContext, name: string, artifact: string, kind: string, approval: string): Promise<WriteBackFile[]> {
  const use = context.sources.find((source) => source.name === name);
  if (use?.original === undefined) throw new Error(`Source ${name} has no original location recorded for this run.`);
  const copy = join(context.root, use.copy);
  const record = LocalSourceCopy.parse(JSON.parse(readFileSync(join(copy, sourceRecordFile), "utf8")));
  if (record.name !== name || record.copy !== use.copy || sourceDigest(record.files) !== use.hash) throw new Error(`Source ${name} has a conflicting copy manifest.`);
  const known = new Map(record.files.map((file) => [file.path, file.hash]));
  const original = resolve(context.root, use.path);
  if (realpathSync(original) !== use.original) throw new Error(`Source location changed: ${original}`);
  const artifactStat = lstatSync(artifact);
  if (kind === "file" ? !artifactStat.isFile() || use.kind !== "file" : kind !== "folder" || !artifactStat.isDirectory()) {
    throw new Error(`Write-back for ${name} needs a folder of source-relative files or a file for a single-file source.`);
  }
  const inside = relative(realpathSync(context.root), realpathSync(artifact));
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error(`Replacement input is outside the local project: ${artifact}`);
  const paths = kind === "file" ? [basename(original)] : folderFiles(artifact);
  const files: WriteBackFile[] = [];
  for (const path of paths) {
    if (path === sourceRecordFile && realpathSync(artifact) === realpathSync(copy)) continue;
    const before = known.get(path);
    if (before === undefined || (use.kind === "file" && path !== basename(original))) throw new Error(`File ${path} is outside the copied file list of source ${name}.`);
    const target = use.kind === "file" ? original : join(original, path);
    const canonical = use.kind === "file" ? use.original : join(use.original, path);
    plainFile(target, canonical);
    if (await hashFile(target) !== before) throw new Error(`Source conflict at ${target}: the original changed since the copy.`);
    const input = kind === "file" ? artifact : join(artifact, path);
    const backup = [localRunBackupFolder, context.run, "source-backups", approval, name, path].join("/");
    files.push({ source: name, input, canonical, target, backup, before, after: await hashFile(input), size: statSync(input).size });
  }
  return files;
}

async function verify(path: string, hash: string, description: string): Promise<void> {
  if (await hashFile(path) !== hash) throw new Error(`${description}: ${path}`);
}

function backupLocation(root: string, path: string): string {
  const canonicalRoot = realpathSync(root);
  const location = resolve(canonicalRoot, path);
  const inside = relative(canonicalRoot, location);
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error(`Backup outside project: ${path}`);
  let current = canonicalRoot;
  for (const part of dirname(inside).split(sep)) {
    current = join(current, part);
    mkdirSync(current, { recursive: true });
    if (realpathSync(current) !== current) throw new Error(`Redirected backup folder: ${current}`);
  }
  return location;
}

function checkRegistration(context: WriteBackContext, files: readonly WriteBackFile[]): void {
  const registered = readProjectDeclaration(context.root).project?.sources ?? [];
  for (const name of new Set(files.map((file) => file.source))) {
    const use = context.sources.find((source) => source.name === name);
    if (!registered.some((source) => source.name === name && source.path === use?.path && source.kind === use.kind && source.include === use.include)) {
      throw new Error(`Source ${name} is no longer registered with its original path, kind and file selection.`);
    }
  }
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

interface StagedFile {
  readonly file: WriteBackFile;
  readonly folder: string;
  readonly backup: string;
}

function reserve(entry: StagedFile, key: string) {
  const marker = join(entry.folder, key);
  if (!existsSync(marker)) {
    try {
      mkdirSync(entry.folder);
    } catch (error) {
      throw new Error(`Cannot reserve ${entry.file.target} for replacement: ${String(error)}`);
    }
    writeFileSync(marker, "", { flag: "wx" });
  }
  plainFile(marker, marker);
}

async function stageReplacement({ file, folder, backup }: StagedFile): Promise<void> {
  await verify(file.target, file.before, "Source conflict since the copy");
  const replacement = join(folder, "replacement");
  rmSync(replacement, { force: true });
  copyFileSync(file.input, replacement, constants.COPYFILE_EXCL);
  chmodSync(replacement, statSync(file.target).mode & 0o777);
  if (statSync(replacement).size !== file.size) throw new Error(`Approved input changed at ${file.input}: its size differs.`);
  await verify(replacement, file.after, `Approved input changed at ${file.input}`);
  if (existsSync(backup)) plainFile(backup, backup);
  else copyFileSync(file.target, backup, constants.COPYFILE_EXCL);
  await verify(backup, file.before, "Source backup differs from the original snapshot");
}

async function restoreReplacements(replaced: StagedFile[]): Promise<string[]> {
  const failures: string[] = [];
  for (const { file, folder, backup } of replaced.reverse()) {
    try {
      plainFile(file.target, file.canonical);
      await verify(file.target, file.after, "File changed again before rollback");
      const restore = join(folder, "restore");
      copyFileSync(backup, restore, constants.COPYFILE_EXCL);
      await verify(restore, file.before, "Backup changed before rollback");
      renameSync(restore, file.target);
    } catch (error) {
      failures.push(`${file.target} (backup ${backup}): ${String(error)}`);
    }
  }
  return failures;
}

export async function applyWriteBack(context: WriteBackContext, files: readonly WriteBackFile[]): Promise<SourceWriteBack[]> {
  checkRegistration(context, files);
  const targets = new Set<string>();
  for (const file of files) {
    if (targets.has(file.canonical)) throw new Error(`Duplicate write-back target: ${file.target}`);
    targets.add(file.canonical);
  }
  const changed = files.filter((file) => file.before !== file.after);
  for (const file of files.filter((item) => item.before === item.after)) {
    plainFile(file.target, file.canonical);
    await verify(file.target, file.before, "Source conflict since the copy");
  }
  if (!changed.length) return [];
  const key = digest(JSON.stringify(changed.map((file) => WriteBackFile.parse(file))));
  mkdirSync(context.receipts, { recursive: true });
  const receipt = join(context.receipts, key);
  const progress = existsSync(receipt) ? z.union([z.literal("done"), z.number().int().nonnegative()]).parse(JSON.parse(readFileSync(receipt, "utf8"))) : 0;
  const save = (value: number | "done") => {
    writeFileSync(`${receipt}.tmp`, JSON.stringify(value));
    renameSync(`${receipt}.tmp`, receipt);
  };
  const staged: StagedFile[] = [];
  const replaced: StagedFile[] = [];
  const records = changed.map((file) => SourceWriteBack.parse(file));
  try {
    for (const [index, file] of changed.entries()) {
      plainFile(file.target, file.canonical);
      const backup = backupLocation(context.root, file.backup);
      const folder = join(dirname(file.canonical), `.sa2-write-${digest(basename(file.canonical).toLowerCase()).slice(0, 20)}`);
      const marker = join(folder, key);
      if (progress === "done") {
        await verify(file.target, file.after, "Completed write-back changed");
        await verify(backup, file.before, "Completed backup changed");
        if (existsSync(marker)) staged.push({ file, folder, backup });
        continue;
      }
      const entry = { file, folder, backup };
      reserve(entry, key);
      staged.push(entry);
      const replacement = join(folder, "replacement");
      if (index < progress && !existsSync(replacement)) {
        await verify(file.target, file.after, "Interrupted write-back changed");
        await verify(backup, file.before, "Interrupted backup changed");
        replaced.push(entry);
        continue;
      }
      await stageReplacement(entry);
    }
    if (progress === "done") return records;
    for (const entry of staged.slice(replaced.length)) {
      const { file, folder } = entry;
      await verify(join(folder, "replacement"), file.after, "Staged replacement changed");
      plainFile(file.target, file.canonical);
      await verify(file.target, file.before, "Source conflict before replacement");
      if (context.active?.() === false) throw new Error("Write-back cancelled.");
      plainFile(file.target, file.canonical);
      save(replaced.length + 1);
      renameSync(join(folder, "replacement"), file.target);
      replaced.push(entry);
      await verify(file.target, file.after, "Write-back verification failed");
    }
    if (context.active?.() === false) throw new Error("Write-back cancelled.");
    save("done");
    return records;
  } catch (error) {
    const failures = await restoreReplacements(replaced);
    if (failures.length) throw new Error(`${String(error)}. Rollback needs attention: ${failures.join(", ")}`);
    if (progress !== "done") rmSync(receipt, { force: true });
    throw error;
  } finally {
    for (const { folder } of staged) {
      plainFile(join(folder, key), join(folder, key));
      for (const name of ["replacement", "restore", key]) rmSync(join(folder, name), { force: true });
      rmdirSync(folder);
    }
  }
}
