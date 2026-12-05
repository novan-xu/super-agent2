import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { type LocalSource, type LocalSourceUse, LocalSourceCopy, sourceCopiesFolder } from "@super-agent2/protocol";

export const sourceRecordFile = "source.json";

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

export function latestCopy(root: string, name: string): LocalSourceCopy | undefined {
  const folder = join(root, ...sourceCopiesFolder.split("/"), name);
  if (!existsSync(folder)) return undefined;
  let latest: LocalSourceCopy | undefined;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const parsed = LocalSourceCopy.safeParse(JSON.parse(readFileSync(join(folder, entry.name, sourceRecordFile), "utf8")));
      if (parsed.success && parsed.data.copy === `${sourceCopiesFolder}/${name}/${entry.name}` && (latest === undefined || parsed.data.copiedAt > latest.copiedAt)) latest = parsed.data;
    } catch {
      continue;
    }
  }
  return latest;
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

export async function copySource(root: string, source: LocalSource, at: Date): Promise<SourceOutcome> {
  const original = resolve(root, ...source.path.split("/"));
  let stat;
  try {
    stat = statSync(original);
  } catch {
    return { ok: false, name: source.name, reason: `the source ${source.name} at ${source.path} cannot be found on this machine` };
  }
  if (source.kind === "file" ? !stat.isFile() : !stat.isDirectory()) return { ok: false, name: source.name, reason: `the source ${source.name} at ${source.path} is not a ${source.kind}` };
  const latest = latestCopy(root, source.name);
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
  const use: LocalSourceUse = {
    name: source.name, kind: source.kind, path: source.path, original: realpathSync(original), hash: digest, files: files.length,
    copy: `${sourceCopiesFolder}/${source.name}/${copyDate(at)}_${digest.slice(0, 8)}`,
    ...(source.include === undefined ? {} : { include: source.include }),
    ...(source.kind === "file" ? { size: files[0]!.size, modified: files[0]!.modified } : {}),
  };
  if (latest?.hash === digest) {
    return { ok: true, use: { ...use, copy: latest.copy }, created: false };
  }
  const copy = use.copy;
  const target = join(root, ...copy.split("/"));
  const partial = `${target}.partial`;
  rmSync(partial, { recursive: true, force: true });
  try {
    const earlierFolder = latest === undefined ? undefined : join(root, ...latest.copy.split("/"));
    for (const file of files) {
      const previous = known.get(file.path);
      const reuse = previous !== undefined && previous.hash === file.hash && earlierFolder !== undefined && existsSync(join(earlierFolder, ...file.path.split("/")))
        ? join(earlierFolder, ...file.path.split("/"))
        : undefined;
      placeCopy(source.kind === "file" ? original : join(original, ...file.path.split("/")), join(partial, ...file.path.split("/")), reuse);
    }
    const record: LocalSourceCopy = { name: source.name, path: source.path, kind: source.kind, copy, copiedAt: at.toISOString(), hash: digest, files };
    writeFileSync(join(partial, sourceRecordFile), `${JSON.stringify(record, null, 2)}\n`);
    if (existsSync(target)) rmSync(target, { recursive: true, force: true });
    renameSync(partial, target);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    return { ok: false, name: source.name, reason: `the source ${source.name} could not be copied: ${error instanceof Error ? error.message : String(error)}` };
  }
  return { ok: true, use, created: true };
}

export function isCopyFile(path: string): boolean {
  return path.startsWith(`${sourceCopiesFolder}/`);
}

export function copyIsComplete(root: string, copy: string): boolean {
  try {
    return lstatSync(join(root, ...copy.split("/"), sourceRecordFile)).isFile();
  } catch {
    return false;
  }
}
