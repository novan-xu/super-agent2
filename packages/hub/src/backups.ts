import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, link, lstat, mkdir, readdir, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { databaseFileName } from "./database.js";
import { intervalTicker, type Ticker } from "./verification.js";

export interface BackupFolders {
  readonly data: string;
  readonly attachments: string;
  readonly destination: string;
}

const dailyCopies = 7;
const weeklyCopies = 4;
const hour = 60 * 60 * 1000;
const day = 24 * hour;
const databasePagesPerStep = 1024;

const dateOf = (time: number) => new Date(time).toISOString().slice(0, 10);

async function unlessAbsent<Result>(work: Promise<Result>): Promise<Result | undefined> {
  try {
    return await work;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

async function digest(file: string, signal: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function unchanged(file: string, earlier: string, signal: AbortSignal): Promise<boolean> {
  const kept = await unlessAbsent(lstat(earlier));
  return kept?.isFile() === true && kept.size === (await lstat(file)).size
    && await digest(file, signal) === await digest(earlier, signal);
}

async function copyKept(from: string, to: string, earlier: string | undefined, signal: AbortSignal): Promise<void> {
  try {
    if (earlier !== undefined && await unchanged(from, earlier, signal)) await link(earlier, to);
    else await copyFile(from, to);
  } catch (error) {
    if (await unlessAbsent(lstat(from)) !== undefined) throw error;
    await rm(to, { force: true });
  }
}

async function copyTree(source: string, target: string, earlier: string | undefined, signal: AbortSignal, excluded?: ReadonlySet<string>): Promise<void> {
  const entries = await unlessAbsent(readdir(source, { withFileTypes: true }));
  if (entries === undefined) return;
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    signal.throwIfAborted();
    if (excluded?.has(entry.name)) continue;
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    const before = earlier === undefined ? undefined : join(earlier, entry.name);
    if (entry.isDirectory()) await copyTree(from, to, before, signal);
    else if (entry.isFile()) await copyKept(from, to, before, signal);
    else throw new Error(`Not a file or folder in the hub's storage: ${from}`);
  }
}

async function copyDatabase(from: string, to: string, signal: AbortSignal): Promise<void> {
  const reader = new DatabaseSync(from, { readOnly: true });
  try {
    reader.exec("BEGIN; SELECT count(*) FROM sqlite_schema");
    await backup(reader, to, { rate: databasePagesPerStep, progress: () => signal.throwIfAborted() });
  } finally {
    reader.close();
  }
}

function expired(newestFirst: readonly string[]): string[] {
  const weeks = new Set<number>();
  return newestFirst.slice(dailyCopies).filter((date) => {
    const weekFromMonday = Math.floor((Date.parse(date) / day + 3) / 7);
    if (weeks.has(weekFromMonday) || weeks.size === weeklyCopies) return true;
    weeks.add(weekFromMonday);
    return false;
  });
}

export async function snapshot(folders: BackupFolders, now: number, signal: AbortSignal = new AbortController().signal): Promise<void> {
  const { data, attachments } = folders;
  await mkdir(folders.destination, { recursive: true, mode: 0o700 });
  await mkdir(attachments, { recursive: true });
  const destination = await realpath(folders.destination);
  for (const folder of [data, attachments]) {
    const source = await realpath(folder);
    if (destination === source || destination.startsWith(source + sep) || source.startsWith(destination + sep)) {
      throw new Error("The backup folder overlaps the live data");
    }
  }
  const stage = join(destination, ".pending");
  await rm(stage, { recursive: true, force: true });
  const copies = (await readdir(destination, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
    .map((entry) => entry.name);
  const date = dateOf(now);
  if (!copies.includes(date)) {
    const newest = copies.toSorted().at(-1);
    const earlier = (tree: string) => (newest === undefined ? undefined : join(destination, newest, tree));
    const excluded = new Set(["previews", databaseFileName, `${databaseFileName}-wal`, `${databaseFileName}-shm`, `${databaseFileName}-journal`]);
    if (dirname(resolve(attachments)) === resolve(data)) excluded.add(basename(attachments));
    try {
      const hub = join(stage, "hub");
      await mkdir(hub, { recursive: true, mode: 0o700 });
      await copyDatabase(join(data, databaseFileName), join(hub, databaseFileName), signal);
      await copyTree(data, hub, earlier("hub"), signal, excluded);
      await copyTree(attachments, join(stage, "attachments"), earlier("attachments"), signal);
      await rename(stage, join(destination, date));
      copies.push(date);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  for (const name of expired(copies.toSorted().reverse())) {
    await rename(join(destination, name), stage);
    await rm(stage, { recursive: true, force: true });
  }
}

export function scheduleBackups(
  folders: BackupFolders,
  now: () => number,
  report: (line: string) => void,
  tellOwner: () => void,
  ticker: Ticker = intervalTicker(hour),
): () => Promise<void> | undefined {
  const stopping = new AbortController();
  let running: Promise<void> | undefined;
  let completed: string | undefined;
  let told: string | undefined;
  const run = () => {
    const time = now();
    const date = dateOf(time);
    if (running !== undefined || completed === date) return;
    running = snapshot(folders, time, stopping.signal)
      .then(() => {
        completed = date;
      }, (error: unknown) => {
        if (stopping.signal.aborted) return;
        report(`Daily backup failed: ${String(error)}`);
        if (told === date) return;
        tellOwner();
        told = date;
      })
      .catch((error: unknown) => report(`Telling the owner about the failed backup failed: ${String(error)}`))
      .finally(() => {
        running = undefined;
      });
  };
  const stop = ticker(run);
  run();
  return () => {
    stop();
    stopping.abort();
    return running;
  };
}
