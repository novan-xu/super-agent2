import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FolderPath, type LocationProblem, type RepositoryLocation, RepositoryName, storageFolders, type StorageProblem, type StorageReport, StorageSettings } from "@super-agent2/protocol";
import { createGit, type Git, runProcess } from "./git.js";
import { withoutCredentials } from "./identity.js";
import { mergeEnvironment } from "./shell.js";
import { githubRepository, gitHubRemote, isCheckoutRoot, matchesOrigin } from "./workplace.js";
import { replaceFile } from "./replace-file.js";

export const artifactsVariable = "SUPERAGENT2_ARTIFACTS_DIR";

export type StorageSelection = Pick<StorageSettings, "projectsDir" | "artifactsDir" | "repositoryLocations">;

export interface ArtifactFolder {
  readonly path: string;
  readonly unavailable: string | null;
}

export function absoluteOn(platform: NodeJS.Platform, path: string): boolean {
  return platform === "win32" ? /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/i.test(path) : path.startsWith("/");
}

async function inspectLocation(git: Git, { repository, path }: RepositoryLocation, platform: NodeJS.Platform): Promise<{ problem: LocationProblem; origin?: string } | { clone: string }> {
  if (!absoluteOn(platform, path)) return { problem: "not-absolute" };
  let clone: string;
  try {
    clone = realpathSync(path);
  } catch {
    return { problem: "not-found" };
  }
  if (!await isCheckoutRoot(git, clone)) return { problem: "not-checkout" };
  if (!await matchesOrigin(git, clone, gitHubRemote(repository), repository.toLowerCase())) {
    const result = await git.run(["config", "--local", "--get", "remote.origin.url"], clone);
    const origin = RepositoryName.safeParse(githubRepository(result.stdout.trim()));
    return origin.success ? { problem: "wrong-origin", origin: origin.data } : { problem: "wrong-origin" };
  }
  return { clone };
}

export async function requiredCheckout(git: Git, location: RepositoryLocation): Promise<string> {
  const result = await inspectLocation(git, location, process.platform);
  if ("clone" in result) return result.clone;
  const reason = {
    "not-absolute": "the path must be absolute",
    "not-found": "the folder was not found",
    "not-checkout": "the folder is not a Git checkout",
    "wrong-origin": "origin does not name this repository",
  }[result.problem];
  throw new Error(`Cannot use ${location.path} for ${location.repository}: ${reason}`);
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
    private readonly environment: Readonly<Record<string, string | undefined>> = process.env,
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
    const { cleanupEnabled, cleanupGiB, repositoryLocations } = this.requested;
    const selection: StorageSettings = { repositoryLocations };
    const problems: Partial<Record<keyof StorageSettings, StorageProblem>> = {};
    const accepted: StorageSettings = { cleanupEnabled, cleanupGiB, repositoryLocations };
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
    if (this.accepted.repositoryLocations !== repositoryLocations || this.accepted.cleanupEnabled !== cleanupEnabled || this.accepted.cleanupGiB !== cleanupGiB || this.accepted.projectsDir !== accepted.projectsDir || this.accepted.artifactsDir !== accepted.artifactsDir) {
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
      repositoryLocations: [],
      projectsDir: { path: selection.projectsDir ?? join(this.home, "repos"), problem: problems.projectsDir },
      artifactsDir: { path: join(this.home, "artifacts"), problem: problems.artifactsDir },
    };
  }

  async report(): Promise<StorageReport> {
    const { selection, problems } = this.select();
    const shared = selection.artifactsDir;
    const repositoryLocations: StorageReport["repositoryLocations"] = [];
    const git = createGit(runProcess, mergeEnvironment(withoutCredentials(this.environment), {}));
    for (const location of selection.repositoryLocations ?? []) {
      const result = await inspectLocation(git, location, this.platform);
      repositoryLocations.push("problem" in result ? { ...location, ...result } : location);
    }
    const reachable = shared === undefined ? undefined : await sharedPath(shared, [], this.probeTimeout);
    return {
      repositoryLocations,
      projectsDir: { path: selection.projectsDir ?? join(this.home, "repos"), problem: problems.projectsDir },
      artifactsDir: { path: reachable && shared !== undefined ? shared : join(this.home, "artifacts"), reachable, problem: problems.artifactsDir ?? (reachable === false ? "unreachable" : undefined) },
    };
  }
}
