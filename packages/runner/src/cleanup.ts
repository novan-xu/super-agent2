import { lstat, readdir, readFile, rm, statfs } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import type { CleanupReason, CleanupReport, CleanupTarget } from "@super-agent2/protocol";
import { cleanupTargets, temporaryEntry, type Desktop, type Target } from "./cleanup-targets.js";
import type { Activity, CleanupSystem } from "./cleanup-system.js";

const day = 86400000;
const profile = /^(?:Default|Profile \d+|Guest Profile|System Profile)$/;
const browser = /^(?:chromium(?:_headless_shell)?|firefox|webkit|ffmpeg|winldd)-\d+$/;

class Skip {
  constructor(readonly reason: CleanupReason) {}
}

async function checked(path: string) {
  const root = parse(path).root;
  if (!isAbsolute(path) || path === root) throw new Skip("protected");
  let at = root;
  for (const part of relative(root, path).split(sep)) {
    at = join(at, part);
    const stat = await lstat(at);
    if (stat.isSymbolicLink()) throw new Skip("link");
    if (/\.app$/i.test(part)) throw new Skip("protected");
    if (at === path) return stat;
  }
  throw new Skip("protected");
}

interface Candidate {
  path: string;
  file?: boolean;
  clone?: string;
}

async function* sessions(root: string, depth = 0): AsyncGenerator<Candidate> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isFile() && entry.name.endsWith(".jsonl")) yield { path, file: true };
    if (entry.isDirectory() && depth < 3 && /^\d{2,4}$/.test(entry.name)) yield* sessions(path, depth + 1);
  }
}

async function* candidates(target: Target, root: string, platform: Desktop, retired?: ReadonlySet<number>): AsyncGenerator<Candidate> {
  if (!(await checked(root)).isDirectory()) throw new Skip("protected");
  if (!target.select) {
    yield { path: root };
    return;
  }
  if (target.select === "sessions") {
    yield* sessions(root);
    return;
  }
  if (target.select === "tickets" && !retired) throw new Skip("unconfirmed");
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const { name } = entry;
    const path = join(root, name);
    if (target.select === "temporary" && (entry.isFile() || entry.isDirectory()) && temporaryEntry(name, platform === "win32", entry.isFile())) {
      yield { path, file: entry.isFile() };
    }
    if (!entry.isDirectory()) continue;
    if (target.select === "profiles" && profile.test(name)) {
      for (const child of platform === "win32" ? ["Cache", "Code Cache", "GPUCache"] : ["Cache", "Code Cache"]) yield { path: join(path, child) };
    }
    if (target.select === "playwright" && browser.test(name)) yield { path };
    if (target.select === "clones" && /^code_sign_clone\.[a-zA-Z0-9_-]+$/.test(name)) yield { path };
    if (target.select === "tickets") {
      for (const folder of await readdir(path, { withFileTypes: true })) {
        if (!folder.isDirectory() || !/^t[1-9]\d*$/.test(folder.name) || !retired?.has(Number(folder.name.slice(1)))) continue;
        yield { path: join(path, folder.name), clone: name === "_tasks" ? undefined : join(dirname(root), name) };
      }
    }
  }
}

async function verifyWorktree(path: string, clone: string) {
  const marker = join(path, ".git");
  if (!(await checked(marker)).isFile()) throw new Skip("protected");
  const pointer = (await readFile(marker, "utf8")).trim();
  const admin = resolve(path, pointer.slice("gitdir: ".length));
  if (!pointer.startsWith("gitdir: ") || dirname(admin) !== join(clone, ".git", "worktrees")) throw new Skip("protected");
  const back = join(admin, "gitdir");
  if (!(await checked(back)).isFile() || resolve(admin, (await readFile(back, "utf8")).trim()) !== marker) throw new Skip("protected");
}

async function inspectTree(path: string, target: Target, device: number, cutoff: number, worktree: boolean) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      if (target.command) throw new Skip("link");
      continue;
    }
    if (entry.name.toLowerCase() === ".git" && !(worktree && entry.isFile()) && target.select !== "temporary" && target.name !== "uv") throw new Skip("protected");
    if (/\.app$/i.test(entry.name) && target.select !== "clones" && target.select !== "playwright") throw new Skip("protected");
    const child = join(path, entry.name);
    if (entry.isDirectory() || target.select === "temporary" || target.select === "playwright") {
      const stat = await lstat(child);
      if (stat.isSymbolicLink() || stat.dev !== device) throw new Skip("protected");
      if (target.select === "playwright" && !stat.isDirectory() && Math.max(stat.atimeMs, stat.mtimeMs) >= cutoff) throw new Skip("recent");
      if (target.select === "temporary" && stat.mtimeMs >= cutoff) throw new Skip("recent");
      if (stat.isDirectory()) await inspectTree(child, target, device, cutoff, false);
    }
  }
}

async function available(path: string) {
  const { bavail, bsize } = await statfs(path);
  return bavail * bsize;
}

async function cleanTarget(target: Target, platform: Desktop, system: CleanupSystem, inspect: () => Promise<Activity | undefined>, trigger: CleanupReport["trigger"], at: number, retired?: ReadonlySet<number>) {
  const result: CleanupTarget = { name: target.name, freed: 0, skipped: [] };
  const skip = (reason: CleanupReason) => {
    if (!result.skipped.includes(reason)) result.skipped.push(reason);
  };
  const record = (error: unknown) => {
    if (error instanceof Skip) return skip(error.reason);
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    skip("failed");
    if (typeof code === "string" && /^[A-Z_]+$/.test(code)) result.error = code.slice(0, 32);
  };
  const activity = await inspect();
  if (!activity || (target.select === "clones" && !target.roots.length)) skip("probe");
  else if (target.tools?.test(activity.processes)) skip("busy");
  if (!activity || result.skipped.length) return result;
  const cutoff = at - (target.days ?? 0) * day;
  let cleaned = false;
  for (const root of target.roots) {
    try {
      for await (const { path, file, clone } of candidates(target, root, platform, retired)) {
        try {
          const stat = await checked(path);
          if (file ? !stat.isFile() : !stat.isDirectory()) throw new Skip("protected");
          if (activity.open(path)) throw new Skip("open");
          const used = target.select === "playwright" ? Math.max(stat.atimeMs, stat.mtimeMs) : stat.mtimeMs;
          if (target.days && used >= cutoff) throw new Skip("recent");
          if (clone) await verifyWorktree(path, clone);
          if (!file) await inspectTree(path, target, stat.dev, cutoff, !!clone);
          const parent = dirname(path);
          const latest = await inspect();
          if (!latest) throw new Skip("probe");
          if (target.tools?.test(latest.processes)) throw new Skip("busy");
          if (latest.open(path)) throw new Skip("open");
          if ((await lstat(parent)).dev !== stat.dev) throw new Skip("protected");
          const before = await available(parent);
          const current = await checked(path);
          if (stat.dev !== current.dev || stat.ino !== current.ino || stat.mtimeMs !== current.mtimeMs) throw new Skip("busy");
          if (clone) await system.removeWorktree(clone, path);
          else if (target.command) await system.command(target.command, path, trigger);
          else await rm(path, { recursive: !file });
          cleaned = true;
          result.freed += Math.max(0, before - await available(parent));
        } catch (error) {
          record(error);
        }
      }
    } catch (error) {
      record(error);
    }
  }
  if (!cleaned && !result.skipped.length) skip("missing");
  return result;
}

export async function cleanCaches(platform: Desktop, system: CleanupSystem, trigger: CleanupReport["trigger"], at: number,
  projects?: string, retired?: () => ReadonlySet<number> | undefined): Promise<CleanupTarget[]> {
  const darwinUser = platform === "darwin" ? await system.darwinUser().catch(() => undefined) : undefined;
  const targets = cleanupTargets(platform, system.home, system.temp, darwinUser, projects);
  const results: CleanupTarget[] = [];
  let activity: Activity | undefined;
  let nextProbe = 0;
  const inspect = async () => {
    if (Date.now() >= nextProbe) {
      activity = await system.activity().catch(() => undefined);
      nextProbe = activity ? Date.now() + 2000 : Infinity;
    }
    return activity;
  };
  for (const target of targets) {
    results.push(await cleanTarget(target, platform, system, inspect, trigger, at, retired?.()));
  }
  return results;
}
