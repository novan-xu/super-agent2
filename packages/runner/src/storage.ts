import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FolderPath, storageFolders, type StorageProblem, type StorageReport, StorageSettings } from "@super-agent2/protocol";
import { replaceFile } from "./replace-file.js";

export const artifactsVariable = "SUPERAGENT2_ARTIFACTS_DIR";

export interface StorageSelection {
  readonly projectsDir?: string | undefined;
  readonly artifactsDir?: string | undefined;
}

export interface ArtifactFolder {
  readonly path: string;
  readonly unavailable: string | null;
}

export function absoluteOn(platform: NodeJS.Platform, path: string): boolean {
  return platform === "win32" ? /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/i.test(path) : path.startsWith("/");
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

const probeFile = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./storage-probe.ts" : "./storage-probe.js", import.meta.url));

export const defaultProbeTimeout = 3000;

function sharedPath(root: string, parts: readonly string[] = [], probeTimeout = defaultProbeTimeout): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [probeFile, root, ...parts], { stdio: "ignore", windowsHide: true });
    const timer = probeTimeout > 0 ? setTimeout(() => {
      child.kill("SIGKILL");
      resolve(false);
    }, probeTimeout) : undefined;
    const finish = (reachable: boolean) => {
      clearTimeout(timer);
      resolve(reachable);
    };
    child.unref();
    child.once("error", () => finish(false));
    child.once("exit", (code) => finish(code === 0));
  });
}

export async function ticketArtifacts(home: string, root: string | undefined, repository: string | null, ticket: number, probeTimeout = defaultProbeTimeout): Promise<ArtifactFolder> {
  const repositoryName = repository?.split("/").at(-1)?.toLowerCase() ?? "_tasks";
  const parts = [repositoryName, "tickets", `t${ticket}`];
  if (root !== undefined && await sharedPath(root, parts, probeTimeout)) {
    return { path: join(root, ...parts), unavailable: null };
  }
  const path = join(home, "artifacts", ...parts);
  await mkdir(path, { recursive: true });
  return { path, unavailable: root ?? null };
}

export class MachineStorage {
  private readonly file: string;
  private requested: StorageSettings = {};
  private accepted: StorageSettings = {};

  constructor(
    private readonly home: string,
    private readonly env: StorageSettings,
    private readonly platform = process.platform,
    private readonly log: (line: string) => void = () => undefined,
    private readonly probeTimeout = defaultProbeTimeout,
  ) {
    this.file = join(home, "storage.json");
    try {
      this.accepted = this.requested = StorageSettings.parse(JSON.parse(readFileSync(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.log(`Could not read storage settings from ${this.file}`);
    }
  }

  apply(settings: StorageSettings): void {
    this.requested = settings;
    this.select();
  }

  private problem(folder: keyof StorageSettings, path: string): StorageProblem | undefined {
    if (!FolderPath.safeParse(path).success || !absoluteOn(this.platform, path)) return "not-absolute";
    if (folder === "projectsDir" && !isDirectory(path)) return "not-found";
    return undefined;
  }

  private select(): { selection: StorageSettings; problems: Partial<Record<keyof StorageSettings, StorageProblem>> } {
    const selection: StorageSettings = {};
    const problems: Partial<Record<keyof StorageSettings, StorageProblem>> = {};
    const { cleanupEnabled, cleanupGiB } = this.requested;
    const accepted: StorageSettings = { cleanupEnabled, cleanupGiB };
    for (const folder of storageFolders) {
      const asked = this.requested[folder];
      const local = this.env[folder];
      const before = this.accepted[folder];
      const problem = asked === undefined ? undefined : this.problem(folder, asked);
      const chosen = problem === undefined ? asked : before;
      if (chosen !== undefined) accepted[folder] = chosen;
      const fallbackProblem = local === undefined || chosen === local ? undefined : this.problem(folder, local);
      if (chosen !== undefined && (chosen === asked ? problem === undefined : this.problem(folder, chosen) === undefined)) {
        selection[folder] = chosen;
      } else if (local !== undefined && chosen !== local && fallbackProblem === undefined) {
        selection[folder] = local;
      }
      const reported = problem ?? (asked === undefined ? fallbackProblem : undefined);
      if (reported !== undefined) problems[folder] = reported;
    }
    if (this.accepted.cleanupEnabled !== cleanupEnabled || this.accepted.cleanupGiB !== cleanupGiB || this.accepted.projectsDir !== accepted.projectsDir || this.accepted.artifactsDir !== accepted.artifactsDir) {
      this.accepted = accepted;
      try {
        mkdirSync(this.home, { recursive: true });
        const content = JSON.stringify(accepted);
        writeFileSync(`${this.file}.new`, content);
        replaceFile(`${this.file}.new`, this.file, content);
      } catch {
        this.log(`Could not save storage settings to ${this.file}`);
      }
    }
    return { selection, problems };
  }

  selection(): StorageSelection {
    return this.select().selection;
  }

  initialReport(): StorageReport {
    const { selection, problems } = this.select();
    return {
      projectsDir: { path: selection.projectsDir ?? join(this.home, "repos"), problem: problems.projectsDir },
      artifactsDir: { path: join(this.home, "artifacts"), problem: problems.artifactsDir },
    };
  }

  async report(): Promise<StorageReport> {
    const { selection, problems } = this.select();
    const shared = selection.artifactsDir;
    const reachable = shared === undefined ? undefined : await sharedPath(shared, [], this.probeTimeout);
    return {
      projectsDir: { path: selection.projectsDir ?? join(this.home, "repos"), problem: problems.projectsDir },
      artifactsDir: { path: reachable && shared !== undefined ? shared : join(this.home, "artifacts"), reachable, problem: problems.artifactsDir ?? (reachable === false ? "unreachable" : undefined) },
    };
  }
}
