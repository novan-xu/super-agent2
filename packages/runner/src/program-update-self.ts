import { cp, lstat, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { ProgramReport } from "@super-agent2/protocol";
import type { Prober } from "./programs.js";
import { UpdateError } from "./update-reason.js";
import { lt, valid } from "semver";
import { discard, move, present, RestoreFailed, shortError, unique } from "./program-restore.js";

const savedPrefix = ".sa2-previous-";

const savedFor = (executable: string) => join(dirname(executable), `${savedPrefix}${basename(executable)}`);

async function putBack(saved: string, executable: string): Promise<void> {
  const folder = dirname(executable);
  const replacement = join(folder, `.sa2-restore-${unique()}`);
  const aside = join(folder, `.sa2-trash-${unique()}`);
  try {
    await cp(saved, replacement, { dereference: false, verbatimSymlinks: true });
    const occupied = await present(executable);
    if (occupied) await move(executable, aside);
    try {
      await move(replacement, executable);
    } catch (error) {
      if (occupied) await move(aside, executable);
      throw error;
    }
  } finally {
    await discard(replacement);
  }
  await discard(aside);
}

export async function repairExecutable(executable: string, runs: (executable: string) => Promise<boolean>): Promise<"restored" | "discarded" | undefined> {
  const saved = savedFor(executable);
  if (!await present(saved)) return undefined;
  if (await present(executable) && await runs(executable)) {
    await discard(saved);
    return "discarded";
  }
  try {
    await putBack(saved, executable);
  } catch (error) {
    throw new RestoreFailed(new UpdateError("interrupted"), error, saved);
  }
  await discard(saved);
  return "restored";
}

export async function selfUpdateLeftovers(folder: string): Promise<string[]> {
  const interrupted: string[] = [];
  for (const entry of await readdir(folder).catch(() => [] as string[])) {
    if (/^\.sa2-previous-(?:codex|claude|agy)(?:\.exe)?$/i.test(entry)) interrupted.push(join(folder, entry.slice(savedPrefix.length)));
    else if (/^\.sa2-(?:trash|restore)-[a-f0-9]{8}$/.test(entry)) await discard(join(folder, entry));
  }
  return interrupted;
}

export function selfUpdateFolders(programs: readonly ProgramReport[], home = homedir()): string[] {
  return [...new Set([
    resolve(home, ".local", "bin"),
    resolve(home, "AppData", "Local", "agy", "bin"),
    ...programs.flatMap((program) => program.path === null ? [] : [dirname(resolve(program.path))]),
  ])];
}

async function standaloneCodex(executable: string, localBin: string, home: string, prober: Prober): Promise<boolean> {
  try {
    const file = await lstat(executable);
    const target = file.isSymbolicLink() ? await realpath(executable) : executable;
    const codexHome = resolve(home, ".codex");
    if (!/^codex(?:\.exe)?$/i.test(basename(executable)) || (dirname(executable) !== localBin && !target.startsWith(`${await realpath(codexHome)}${sep}`))) return false;
    if (!(await stat(target)).isFile()) return false;
    const output = await prober.capture(executable, ["doctor", "--json"]);
    const doctor: unknown = JSON.parse(output.slice(output.indexOf("{")));
    const details = (doctor as { checks?: { installation?: { details?: Record<string, unknown> } } }).checks?.installation?.details;
    if (details === undefined) return false;
    const managers = Object.entries(details).filter(([key]) => /^managed by /i.test(key));
    return managers.length > 0 && managers.every(([, value]) => value === "false");
  } catch { return false; }
}

export async function selfUpdateFor(program: ProgramReport, prober: Prober, home = homedir()) {
  const path = program.path;
  if (path === null || program.version === null) return undefined;
  const executable = resolve(path);
  const localBin = resolve(home, ".local", "bin");
  let channel: string;
  let args: string[];
  if (program.id === "claude" && dirname(executable) === localBin && /^claude(?:\.exe)?$/i.test(basename(executable))) {
    const versions = resolve(home, ".local", "share", "claude", "versions");
    try {
      if (!(await stat(versions)).isDirectory()) return undefined;
      const file = await lstat(executable);
      if (file.isSymbolicLink()) {
        const target = await realpath(executable);
        if (!target.startsWith(`${await realpath(versions)}${sep}`)) return undefined;
      } else if (!/\.exe$/i.test(executable) || !file.isFile()) return undefined;
    } catch { return undefined; }
    channel = "Claude Code native";
    args = ["install", "latest"];
  } else if (program.id === "antigravity" && (
    (dirname(executable) === localBin && basename(executable) === "agy") ||
    resolve(executable).toLowerCase() === resolve(home, "AppData", "Local", "agy", "bin", "agy.exe").toLowerCase()
  )) {
    try { if (!(await lstat(executable)).isFile()) return undefined; } catch { return undefined; }
    channel = "Antigravity CLI";
    args = ["update"];
  } else if (program.id === "codex" && await standaloneCodex(executable, localBin, home, prober)) {
    channel = "Codex standalone";
    args = ["update"];
  } else return undefined;
  const installed = program.version;
  return {
    latest: null,
    channel,
    install: async () => {
      const runs = async (path: string) => prober.capture(path, ["--version"]).then(() => true, () => false);
      await prober.settled?.(executable);
      await repairExecutable(executable, runs);
      const saved = savedFor(executable);
      try {
        await cp(executable, saved, { dereference: false, verbatimSymlinks: true });
      } catch (error) {
        await discard(saved);
        throw error;
      }
      try {
        await prober.capture(executable, args);
        const output = await prober.capture(executable, ["--version"]);
        const version = /\b(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)/.exec(output)?.[1];
        if (version === undefined || valid(version) === null || lt(version, installed)) {
          throw new UpdateError("badVendorVersion", { version: version ?? shortError(output) });
        }
      } catch (error) {
        try {
          await prober.settled?.(executable);
          await putBack(saved, executable);
        } catch (recovery) {
          throw new RestoreFailed(error, recovery, saved);
        }
        await discard(saved);
        throw error;
      }
      await discard(saved);
    },
  };
}
