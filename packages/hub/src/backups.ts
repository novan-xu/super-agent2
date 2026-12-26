import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, link, lstat, mkdir, readdir, realpath, rename, rm } from "node:fs/promises";
import { join, sep } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { databaseFileName } from "./database.js";

type Folders = { data: string; attachments: string; destination: string };

async function digest(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function copyTree(source: string, target: string, previous?: string, skip?: (name: string) => boolean) {
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (skip?.(entry.name)) continue;
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    const old = previous && join(previous, entry.name);
    if (entry.isDirectory()) {
      await copyTree(from, to, old);
      continue;
    }
    if (!entry.isFile()) throw new Error("Unexpected non-file in hub storage");
    const before = await lstat(from, { bigint: true });
    const prior = old ? await lstat(old, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      return undefined;
    }) : undefined;
    if (old && prior?.isFile() && prior.size === before.size && await digest(from) === await digest(old)) {
      await link(old, to);
    } else {
      await copyFile(from, to);
    }
    const after = await lstat(from, { bigint: true });
    if (before.ino !== after.ino || before.ctimeNs !== after.ctimeNs) throw new Error("File changed during backup");
  }
}

function expired(days: string[]) {
  const weeks = new Set<number>();
  return days.slice(7).filter((day) => {
    const week = Math.floor((Date.parse(day) / 86400000 + 3) / 7);
    if (weeks.has(week) || weeks.size >= 4) return true;
    weeks.add(week);
    return false;
  });
}

export async function snapshot(folders: Folders, now: number) {
  const day = new Date(now).toISOString().slice(0, 10);
  const { data, attachments, destination } = folders;
  await mkdir(destination, { recursive: true, mode: 0o700 });
  await mkdir(attachments, { recursive: true, mode: 0o700 });
  const root = await realpath(destination);
  for (const source of [data, attachments]) {
    const path = await realpath(source);
    if (root === path || root.startsWith(path + sep) || path.startsWith(root + sep)) throw new Error("Backup storage overlaps live data");
  }
  const days = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
    .map((entry) => entry.name).sort().reverse();
  const stage = join(root, ".pending");
  await rm(stage, { recursive: true, force: true });
  if (!days.includes(day)) {
    const previous = days[0] && join(root, days[0]);
    await mkdir(stage, { mode: 0o700 });
    try {
      const hub = join(stage, "hub");
      await mkdir(hub);
      const reader = new DatabaseSync(join(data, databaseFileName), { readOnly: true });
      try {
        reader.exec("BEGIN; SELECT count(*) FROM sqlite_schema");
        await backup(reader, join(hub, databaseFileName), { rate: 128 });
      } finally {
        reader.close();
      }
      await copyTree(data, hub, previous && join(previous, "hub"), (name) =>
        name === "previews" || /^hub\.sqlite(?:-wal|-shm|-journal)?$/.test(name) || join(data, name) === attachments);
      await copyTree(attachments, join(stage, "attachments"), previous && join(previous, "attachments"));
      await rename(stage, join(root, day));
      days.unshift(day);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  for (const name of expired(days)) await rm(join(root, name), { recursive: true });
}

export function scheduleBackups(folders: Folders, now: () => number, failed: (error: unknown) => void) {
  let pending: Promise<void> | undefined;
  let completed: string | undefined;
  let warned: string | undefined;
  const run = () => {
    const time = now();
    const day = new Date(time).toISOString().slice(0, 10);
    if (pending || completed === day) return;
    pending = snapshot(folders, time).then(() => {
      completed = day;
    }).catch((error: unknown) => {
      if (warned !== day) {
        failed(error);
        warned = day;
      }
    }).finally(() => { pending = undefined; });
  };
  const timer = setInterval(run, 3600000);
  timer.unref();
  run();
  return () => {
    clearInterval(timer);
    return pending;
  };
}
