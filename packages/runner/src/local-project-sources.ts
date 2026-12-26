import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type LocalSource, type LocalSourceUse, LocalSourceCopy } from "@super-agent2/protocol";

export const sourceRecordFile = "source.json";

export async function publishSourceCopy(partial: string, target: string, copy: string, rename = renameSync, platform = process.platform): Promise<void> {
  const delays = [50, 150, 400];
  for (let attempt = 0; ; attempt++) {
    if (existsSync(target)) throw new Error(`${copy} already exists.`);
    try {
      return rename(partial, target);
    } catch (error) {
      const delay = delays[attempt];
      const code = (error as NodeJS.ErrnoException).code;
      if (platform !== "win32" || delay === undefined || !["EPERM", "EACCES", "EBUSY"].includes(code ?? "")) throw error;
      await sleep(delay);
    }
  }
}

export async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

const two = (value: number) => String(value).padStart(2, "0");

export function sourceDigest(files: readonly Pick<FileState, "path" | "hash">[]): string {
  return createHash("sha256").update(files.map((file) => `${file.path}\0${file.hash}`).join("\n")).digest("hex");
}

export function copyDate(at: Date): string {
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

function globOf(pattern: string): RegExp {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*" && pattern[index + 1] === "*") {
      source += ".*";
      index += 1;
      if (pattern[index + 1] === "/") index += 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, "i");
}

interface FileState {
  readonly path: string;
  readonly size: number;
  readonly modified: number;
  readonly hash: string;
}

function listFolder(folder: string, include: string | undefined): { readonly path: string; readonly size: number; readonly modified: number }[] {
  const match = include === undefined ? undefined : globOf(include);
  const found: { path: string; size: number; modified: number }[] = [];
  const visit = (relative: string) => {
    for (const entry of readdirSync(join(folder, ...relative.split("/").filter((part) => part !== "")), { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && (match === undefined || match.test(path) || match.test(entry.name))) {
        const stat = statSync(join(folder, ...path.split("/")));
        found.push({ path, size: stat.size, modified: Math.trunc(stat.mtimeMs) });
      }
    }
  };
  visit("");
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

export function sourceCopies(root: string, workstream: string): LocalSourceCopy[] {
  const folder = join(root, workstream, "01_inputs");
  if (!existsSync(folder)) return [];
  const copies: LocalSourceCopy[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d{4}-\d\d-\d\d_[a-z0-9-]+(?:_[a-f0-9]{8}(?:_\d+)?)?$/.test(entry.name)) continue;
    try {
      const record = LocalSourceCopy.parse(JSON.parse(readFileSync(join(folder, entry.name, sourceRecordFile), "utf8")));
      if (record.copy === `${workstream}/01_inputs/${entry.name}` && entry.name.slice(11).split("_")[0] === record.name) copies.push(record);
    } catch {
      continue;
    }
  }
  return copies.sort((a, b) => Date.parse(b.copiedAt) - Date.parse(a.copiedAt));
}

export function latestCopy(root: string, workstream: string, name: string): LocalSourceCopy | undefined {
  return sourceCopies(root, workstream).find((copy) => copy.name === name);
}

function placeCopy(from: string, to: string, earlier: string | undefined): void {
  mkdirSync(join(to, ".."), { recursive: true });
  if (earlier !== undefined) {
    try {
      linkSync(earlier, to);
      return;
    } catch {
      copyFileSync(earlier, to);
      return;
    }
  }
  copyFileSync(from, to);
}

export type SourceOutcome = { readonly ok: true; readonly use: LocalSourceUse; readonly created: boolean } | { readonly ok: false; readonly name: string; readonly reason: string };

export async function copySource(root: string, workstream: string, source: LocalSource, at: Date): Promise<SourceOutcome> {
  const original = resolve(root, ...source.path.split("/"));
  let stat;
  try {
    stat = statSync(original);
  } catch {
    return { ok: false, name: source.name, reason: `the source ${source.name} at ${source.path} cannot be found on this machine` };
  }
  if (source.kind === "file" ? !stat.isFile() : !stat.isDirectory()) return { ok: false, name: source.name, reason: `the source ${source.name} at ${source.path} is not a ${source.kind}` };
  const latest = latestCopy(root, workstream, source.name);
  const known = new Map((latest?.files ?? []).map((file) => [file.path, file]));
  const listed = source.kind === "file"
    ? [{ path: basename(original), size: stat.size, modified: Math.trunc(stat.mtimeMs) }]
    : listFolder(original, source.include);
  const files: FileState[] = [];
  for (const item of listed) {
    const before = known.get(item.path);
    const hash = before !== undefined && before.size === item.size && before.modified === item.modified
      ? before.hash
      : await hashFile(source.kind === "file" ? original : join(original, ...item.path.split("/")));
    files.push({ ...item, hash });
  }
  const digest = sourceDigest(files);
  const dated = `${workstream}/01_inputs/${copyDate(at)}_${source.name}`;
  const use: LocalSourceUse = {
    name: source.name, kind: source.kind, path: source.path, original: realpathSync(original), hash: digest, files: files.length,
    copy: dated,
    ...(source.include === undefined ? {} : { include: source.include }),
    ...(source.kind === "file" ? { size: files[0]!.size, modified: files[0]!.modified } : {}),
  };
  if (latest?.hash === digest) {
    return { ok: true, use: { ...use, copy: latest.copy }, created: false };
  }
  const suffix = `${dated}_${digest.slice(0, 8)}`;
  if (existsSync(join(root, dated))) use.copy = suffix;
  for (let index = 2; existsSync(join(root, use.copy)); index++) use.copy = `${suffix}_${index}`;
  const copy = use.copy;
  const target = join(root, copy);
  const partial = `${target}.${randomUUID()}.partial`;
  try {
    mkdirSync(partial, { recursive: true });
    const earlierFolder = latest === undefined ? undefined : join(root, ...latest.copy.split("/"));
    for (const file of files) {
      const previous = known.get(file.path);
      const reuse = previous !== undefined && previous.hash === file.hash && earlierFolder !== undefined && existsSync(join(earlierFolder, ...file.path.split("/")))
        ? join(earlierFolder, ...file.path.split("/"))
        : undefined;
      placeCopy(source.kind === "file" ? original : join(original, ...file.path.split("/")), join(partial, ...file.path.split("/")), reuse);
    }
    const record: LocalSourceCopy = { name: source.name, path: source.path, kind: source.kind, copy, copiedAt: new Date(Math.max(at.getTime(), latest ? Date.parse(latest.copiedAt) + 1 : at.getTime())).toISOString(), hash: digest, files };
    writeFileSync(join(partial, sourceRecordFile), `${JSON.stringify(record, null, 2)}\n`);
    await publishSourceCopy(partial, target, copy);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    return { ok: false, name: source.name, reason: `the source ${source.name} could not be copied: ${error instanceof Error ? error.message : String(error)}` };
  }
  return { ok: true, use, created: true };
}
