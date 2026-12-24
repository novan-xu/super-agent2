import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { chmod, lstat, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { publishFile } from "./replace-file.js";
import { pathKey } from "./workplace.js";

export const removalDelays: readonly number[] = [200, 500, 1000, 2000];

const transientCodes: ReadonlySet<string> = new Set(["EACCES", "EBUSY", "EMFILE", "ENFILE", "ENOTEMPTY", "EPERM"]);

interface Failure {
  readonly path: string;
  readonly error: NodeJS.ErrnoException;
}

async function attempt(path: string, action: () => Promise<unknown>): Promise<Failure | undefined> {
  try {
    await action();
    return undefined;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    return failure.code === "ENOENT" ? undefined : { path, error: failure };
  }
}

async function sweep(folder: string, device?: number): Promise<Failure | undefined> {
  let failure: Failure | undefined;
  const opened = await attempt(folder, async () => {
    const stat = await lstat(folder);
    if (!stat.isDirectory()) {
      failure = await attempt(folder, () => unlink(folder));
      return;
    }
    if (device !== undefined && stat.dev !== device) throw new Error("it is a mount point of another volume");
    const needed = process.platform === "win32" ? 0o200 : 0o700;
    if ((stat.mode & needed) !== needed) await chmod(folder, 0o700);
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const left = entry.isDirectory() ? await sweep(path, stat.dev) : await attempt(path, () => unlink(path));
      failure ??= left;
    }
    failure ??= await attempt(folder, () => rmdir(folder));
  });
  return failure ?? opened;
}

export async function removeTree(path: string, wait: (milliseconds: number) => Promise<unknown> = sleep): Promise<void> {
  for (let pass = 0; ; pass += 1) {
    const failure = await sweep(path);
    if (failure === undefined) return;
    const delay = removalDelays[pass];
    if (delay === undefined || !transientCodes.has(failure.error.code ?? "")) {
      throw new Error(`Could not delete ${failure.path}: ${failure.error.message}`, { cause: failure.error });
    }
    await wait(delay);
  }
}

export interface Removals {
  owns(path: string): boolean;
  begin(path: string): void;
  delete(path: string): Promise<void>;
  finish(path: string): void;
}

const Pending = z.object({ path: z.string(), inode: z.string() });

function inodeOf(path: string): string | undefined {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat?.isDirectory() ? String(stat.ino) : undefined;
}

export function createRemovals(home: string, remove: (path: string) => Promise<void> = removeTree): Removals {
  const folder = join(home, "removals");
  const fileOf = (path: string) => join(folder, `${createHash("sha256").update(pathKey(path)).digest("hex").slice(0, 32)}.json`);
  const finish = (path: string) => rmSync(fileOf(path), { force: true });
  return {
    owns: (path) => {
      let pending;
      try {
        pending = Pending.parse(JSON.parse(readFileSync(fileOf(path), "utf8")));
      } catch {
        return false;
      }
      if (pending.inode === inodeOf(path)) return true;
      finish(path);
      return false;
    },
    begin: (path) => {
      const inode = inodeOf(path);
      if (inode === undefined) return;
      mkdirSync(folder, { recursive: true });
      publishFile(fileOf(path), JSON.stringify({ path, inode }));
    },
    delete: remove,
    finish,
  };
}
