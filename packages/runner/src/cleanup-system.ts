import { execFile } from "node:child_process";
import { closeSync, constants, existsSync, lstatSync, openSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { windowsPowerShell } from "@super-agent2/programs";
import type { CleanupReport } from "@super-agent2/protocol";
import type { WindowsProcess } from "./cleanup-processes.js";
import type { Desktop } from "./cleanup-targets.js";
import { findExecutable } from "./programs.js";
import type { Removals } from "./removals.js";

export interface Activity {
  processes: string | readonly WindowsProcess[];
  open(path: string): boolean;
}

export interface CleanupSystem {
  home: string;
  temp: string;
  free(): Promise<number>;
  darwinUser(): Promise<string>;
  activity(): Promise<Activity>;
  command(tool: "pnpm" | "uv", root: string, trigger: CleanupReport["trigger"]): Promise<void>;
  removeWorktree(clone: string, path: string): Promise<void>;
}

const execute = promisify(execFile);
const probe = async (file: string, args: string[]) => (await execute(file, args, { timeout: 30000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })).stdout;
const privatePath = (path: string) => path.replace(/^\/var\//, "/private/var/");
const exclusiveShare = 0x10000000;

function heldOpen(path: string): boolean {
  try {
    if (process.platform !== "win32" || !lstatSync(path).isFile()) return false;
    closeSync(openSync(path, constants.O_RDONLY | exclusiveShare));
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

const processQuery = [
  "$ErrorActionPreference='Stop'",
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Property ProcessId,Name,ExecutablePath,CommandLine | Select-Object ProcessId,Name,ExecutablePath,CommandLine)",
].join("; ");

function windowsProcesses(output: string): WindowsProcess[] {
  const rows = JSON.parse(output) as { ProcessId: number; Name: string; ExecutablePath: string | null; CommandLine: string | null }[];
  if (!Array.isArray(rows) || !rows.length || rows.some((row) => typeof row.Name !== "string")) throw new Error("No process list");
  return rows.map((row) => ({ id: row.ProcessId, name: row.Name, path: row.ExecutablePath ?? undefined, command: row.CommandLine ?? undefined }));
}

export async function readActivity(platform: Desktop, read = probe): Promise<Activity> {
  if (platform === "win32") {
    const output = await read(windowsPowerShell(process.env), ["-NoProfile", "-NonInteractive", "-Command", processQuery]);
    return { processes: windowsProcesses(output), open: heldOpen };
  }
  const processes = await read("/bin/ps", ["-axww", "-o", "comm=,args="]);
  const output = await read("/usr/sbin/lsof", ["-nP", "-F0n"]);
  const files = new Set<string>();
  for (const field of output.split("\0")) {
    if (!field.startsWith("n/")) continue;
    let path = privatePath(field.slice(1)).toLowerCase();
    while (path && !files.has(path)) {
      files.add(path);
      path = path.slice(0, path.lastIndexOf("/"));
    }
  }
  if (!processes.trim() || !files.size) throw new Error("Incomplete activity probe");
  return { processes, open: (path) => files.has(privatePath(path).toLowerCase()) || processes.includes(path) };
}

export function systemCleanup(platform: NodeJS.Platform, removals: Removals): CleanupSystem | undefined {
  if (platform !== "darwin" && platform !== "win32") return undefined;
  const home = homedir();
  const run = async (tool: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => {
    const program = findExecutable(tool, process.env, platform);
    if (!program || !isAbsolute(program)) throw new Error("Tool unavailable");
    const options = { cwd, env, timeout: 120000, windowsHide: true, maxBuffer: 1024 * 1024 };
    if (platform === "win32" && tool === "pnpm" && /\.(?:cmd|bat)$/i.test(program)) {
      env.SA2_PNPM = program;
      env.SA2_STORE = args.at(-1);
      return (await execute(windowsPowerShell(process.env), ["-NoProfile", "-NonInteractive", "-Command", "& $env:SA2_PNPM store prune --store-dir $env:SA2_STORE; exit $LASTEXITCODE"], options)).stdout;
    }
    return (await execute(program, args, options)).stdout;
  };
  return {
    home, temp: privatePath(tmpdir()),
    free: async () => {
      const { bavail, bsize } = await statfs(home);
      return Math.max(0, bavail * bsize);
    },
    darwinUser: async () => {
      const folder = privatePath((await probe("/usr/bin/getconf", ["DARWIN_USER_DIR"])).trim());
      if (!/^\/private\/var\/folders\/[\w-]+\/[\w-]+\/0\/?$/.test(folder)) throw new Error("Unknown user folder");
      return folder;
    },
    activity: () => readActivity(platform),
    command: async (tool, root, trigger) => {
      const env = { COREPACK_ENABLE_NETWORK: "0", PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "AppData", "Local"), APPDATA: join(home, "AppData", "Roaming") };
      if (tool === "uv") {
        await run(tool, ["cache", trigger === "weekly" ? "prune" : "clean", "--no-config", "--cache-dir", root], home, env);
      } else {
        await run(tool, ["store", "prune", "--store-dir", root], home, env);
      }
    },
    removeWorktree: async (clone, path) => {
      const git = (cwd: string, ...args: string[]) => run("git", ["-c", "core.fsmonitor=false", ...args], cwd, {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: platform === "win32" ? "NUL" : "/dev/null",
      });
      if (await git(path, "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none") !== "") throw new Error("The worktree has local changes");
      if (existsSync(join((await git(path, "rev-parse", "--absolute-git-dir")).trim(), "locked"))) throw new Error("The worktree is locked");
      removals.begin(path);
      await removals.delete(path);
      await git(clone, "worktree", "remove", "--", path);
      removals.finish(path);
    },
  };
}
