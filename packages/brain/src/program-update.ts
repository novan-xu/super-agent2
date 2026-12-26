import { execFile } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { access, mkdir, rename, rm, symlink } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { gt, valid } from "semver";

const exec = promisify(execFile);
const programs = [
  { name: "codex", package: "@openai/codex" },
  { name: "claude", package: "@anthropic-ai/claude-code" },
  { name: "dsh", package: "@deepseek-ai/dsh" },
] as const;
const interval = 6 * 60 * 60 * 1000;
const imagePackages = "/usr/local/lib/node_modules";
const installFolder = new RegExp(`^(?:${programs.map(({ name }) => name).join("|")})-(.+)-\\d+$`);

export interface ProgramLocations {
  readonly image?: string;
  readonly npm?: string;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function versionAt(path: string): string {
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof data !== "object" || data === null || !("version" in data) || typeof data.version !== "string" || valid(data.version) === null) throw new Error(`Missing version in ${path}`);
  return data.version;
}

function linkedExecutable(bin: string, name: string): string | undefined {
  try {
    return resolve(bin, readlinkSync(join(bin, name)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function activeVersion(bin: string, image: string, name: string, packageName: string): string {
  const floor = versionAt(join(image, packageName, "package.json"));
  const executable = linkedExecutable(bin, name);
  if (executable === undefined) return floor;
  const installed = versionAt(join(executable, "..", "..", packageName, "package.json"));
  if (gt(floor, installed)) {
    rmSync(join(bin, name));
    return floor;
  }
  return installed;
}

function unusedInstalls(root: string): string[] {
  const linked = programs.flatMap(({ name }) => linkedExecutable(join(root, "bin"), name) ?? []);
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && valid(installFolder.exec(entry.name)?.[1]) !== null)
    .map((entry) => resolve(root, entry.name))
    .filter((folder) => !linked.some((executable) => executable.startsWith(`${folder}${sep}`)));
}

export async function prepareProgramDirectory(root: string, report: (line: string) => void, image = imagePackages): Promise<void> {
  for (const program of programs) {
    try {
      activeVersion(join(root, "bin"), image, program.name, program.package);
    } catch (error) {
      report(`Could not read the installed ${program.name}: ${messageOf(error)}`);
    }
  }
  try {
    await Promise.all(unusedInstalls(root).map((folder) => rm(folder, { recursive: true, force: true })));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") report(`Could not remove unused program installs: ${messageOf(error)}`);
  }
}

export interface ProgramUpdateSteps {
  current(name: string, packageName: string): Promise<string>;
  latest(packageName: string): Promise<string>;
  install(name: string, packageName: string, version: string): Promise<void>;
}

export async function updatePrograms(steps: ProgramUpdateSteps, report: (line: string) => void): Promise<void> {
  for (const program of programs) {
    try {
      const current = await steps.current(program.name, program.package);
      const latest = await steps.latest(program.package);
      if (valid(current) === null || valid(latest) === null) {
        throw new Error(`invalid version: installed ${current}, latest ${latest}`);
      }
      if (gt(latest, current)) {
        await steps.install(program.name, program.package, latest);
        report(`Updated ${program.name} from ${current} to ${latest}`);
      } else if (gt(current, latest)) {
        report(`Keeping ${program.name} ${current}; npm latest is older (${latest})`);
      }
    } catch (error) {
      report(`Could not update ${program.name}: ${messageOf(error)}`);
    }
  }
}

export function systemProgramUpdateSteps(root: string, { image = imagePackages, npm = "npm" }: ProgramLocations = {}): ProgramUpdateSteps {
  const bin = join(root, "bin");
  return {
    current: async (name, packageName) => activeVersion(bin, image, name, packageName),
    latest: async (packageName) => (await exec(npm, ["view", packageName, "version", "--json"], { timeout: 60_000 })).stdout.trim().replace(/^"|"$/g, ""),
    install: async (name, packageName, version) => {
      await mkdir(bin, { recursive: true });
      const stage = join(root, `${name}-${version}-${Date.now()}`);
      const temporary = join(bin, `.${name}-${process.pid}`);
      try {
        await exec(npm, ["install", "--prefix", stage, "--no-audit", "--no-fund", `${packageName}@${version}`], { timeout: 300_000 });
        const executable = join(stage, "node_modules", ".bin", name);
        await access(executable);
        await symlink(executable, temporary);
        await rename(temporary, join(bin, name));
      } catch (error) {
        await rm(temporary, { force: true });
        await rm(stage, { recursive: true, force: true });
        throw error;
      }
    },
  };
}

export function startProgramUpdates(steps: ProgramUpdateSteps, report: (line: string) => void, refresh: () => void): () => void {
  let updating = false;
  const run = () => {
    if (updating) return;
    updating = true;
    void updatePrograms(steps, report).finally(() => {
      updating = false;
      refresh();
    });
  };
  run();
  const timer = setInterval(run, interval);
  return () => clearInterval(timer);
}
