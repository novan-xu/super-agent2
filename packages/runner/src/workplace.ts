import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Git } from "./git.js";
import { InterruptedError, Locks } from "./git.js";
import type { Removals } from "./removals.js";
import type { ArtifactFolder } from "./storage.js";

export interface WorkPaths {
  readonly clone: string;
  readonly worktree: string;
  readonly folder: string;
  readonly handback: string;
  readonly scratch?: string;
  readonly shared?: true;
  readonly overridden?: true;
  readonly matchedByName?: { readonly origin: string | null };
  readonly artifacts?: ArtifactFolder;
}

export function workPaths(home: string, repository: string, ticket: number, folderOf: number = ticket): WorkPaths {
  const [owner = "unknown", name = "unknown"] = repository.split("/");
  const folder = join(home, "work", `t${ticket}`);
  return {
    clone: join(home, "repos", owner, name),
    worktree: join(home, "worktrees", `${name}-t${folderOf}`),
    folder,
    handback: join(folder, "handback.json"),
  };
}

export type RemoteUrl = (repository: string) => string;

export const gitHubRemote: RemoteUrl = (repository) => `https://github.com/${repository}.git`;

export interface Leftover {
  readonly branch: string;
  readonly commit: string;
  readonly carried: boolean;
}

export interface Prepared {
  readonly base: string;
  readonly created: boolean;
  readonly switched: boolean;
  readonly from: string;
  readonly leftover: Leftover | null;
  readonly movedAside: string | null;
}

export const leftoverSuffix = "-unfinished";

const locks = new Locks();

export function withClone<T>(clone: string, body: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const key = process.platform === "win32" ? windowsPath(clone) : existsSync(clone) ? realpathSync(clone) : clone;
  return locks.with(`checkout:${key}`, body, signal);
}

export function withRepository<T>(repository: string, body: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return locks.with(`repository:${repository.toLowerCase()}`, body, signal);
}

async function cloneInto(git: Git, args: readonly string[], cwd: string, clone: string): Promise<void> {
  try {
    await git.must(args, cwd);
  } catch (error) {
    if (error instanceof InterruptedError) await rm(clone, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
    throw error;
  }
}

export async function addWorktree(git: Git, paths: WorkPaths, args: readonly string[]): Promise<void> {
  try {
    await git.must(["worktree", "add", ...args], paths.clone);
  } catch (error) {
    if (error instanceof InterruptedError) {
      await rm(paths.worktree, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
      await git.run(["worktree", "remove", "--force", "--force", paths.worktree], paths.clone).catch(() => undefined);
    }
    throw error;
  }
}

export function githubRepository(url: string): string | undefined {
  const scp = /^(?:[^@/]+@)?(?:ssh\.)?github\.com:(?!\/\/)(.+)$/i.exec(url);
  let path = scp?.[1];
  if (path === undefined) {
    try {
      const parsed = new URL(url);
      if (!["github.com", "ssh.github.com"].includes(parsed.hostname) || !["http:", "https:", "ssh:", "git:", "git+ssh:", "ssh+git:"].includes(parsed.protocol)) return undefined;
      path = parsed.pathname;
    } catch {
      return undefined;
    }
  }
  const repository = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "").toLowerCase();
  return /^[a-z0-9-]+\/[a-z0-9_.-]+$/.test(repository) ? repository : undefined;
}

function ownedDirectory(path: string): void {
  try {
    mkdirSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !lstatSync(path).isDirectory()) {
      throw new Error(`The runner needs a directory at ${path}`, { cause: error });
    }
  }
  if (existsAt(join(path, ".git"))) throw new Error(`The runner's directory is occupied by a checkout at ${path}`);
}

function holdsCheckout(folder: string): boolean {
  if (!lstatSync(folder).isDirectory()) return false;
  const marker = join(folder, ".git");
  const stat = lstatSync(marker, { throwIfNoEntry: false });
  if (stat === undefined) return false;
  if (!stat.isFile()) return true;
  const pointer = /^gitdir: (.+)$/m.exec(readFileSync(marker, "utf8"))?.[1]?.trim();
  return pointer === undefined || existsAt(resolve(folder, pointer));
}

function moveAside(folder: string, refusal: string): string {
  if (basename(dirname(dirname(folder))).toLowerCase() !== "_agent") {
    throw new Error(`${refusal} It is outside the runner's _agent folder, so the runner does not move it: check that nothing in it is needed, delete the folder, then try again`);
  }
  if (holdsCheckout(folder)) {
    throw new Error(`${refusal} It holds a .git of its own, so the runner does not move it: check that nothing in it is needed, move or delete the folder, then try again`);
  }
  const named = `${folder}.leftover-${new Date().toISOString().slice(0, 19).replaceAll(":", "")}`;
  let target = named;
  for (let index = 2; existsAt(target); index += 1) target = `${named}-${index}`;
  try {
    renameSync(folder, target);
  } catch (error) {
    throw new Error(`${refusal} It could not be moved aside (${(error as Error).message}): close any program that uses the folder, then try again`, { cause: error });
  }
  return target;
}

export interface TaskFolder {
  readonly folder: string;
  readonly movedAside: string | null;
}

export function taskFolderInProjects(projects: string, ticket: number, used: (folder: string) => boolean): TaskFolder {
  const agent = join(realpathSync(projects), "_agent");
  const tasks = join(agent, "_tasks");
  ownedDirectory(agent);
  ownedDirectory(tasks);
  const folder = join(tasks, `t${ticket}`);
  if (!existsAt(folder)) return { folder, movedAside: null };
  const refusal = `The runner's task folder is already occupied at ${folder}.`;
  if (used(folder)) throw new Error(`${refusal} Another ticket is working in it on this machine: try again after that ticket ends`);
  return { folder, movedAside: moveAside(folder, refusal) };
}

function sharedPaths(agent: string, clone: string, ticket: number, paths: WorkPaths): WorkPaths {
  const worktrees = join(agent, basename(clone));
  ownedDirectory(worktrees);
  return { ...paths, clone, worktree: join(worktrees, `t${ticket}`), shared: true };
}

export async function isCheckoutRoot(git: Git, candidate: string): Promise<boolean> {
  if (!existsSync(join(candidate, ".git"))) return false;
  const check = await git.run(["rev-parse", "--show-toplevel"], candidate);
  return check.code === 0 && samePath(check.stdout.trim(), candidate);
}

export async function pathsInProjects(
  git: Git,
  remote: RemoteUrl,
  projects: string,
  repository: string,
  ticket: number,
  paths: WorkPaths,
  override?: string,
): Promise<WorkPaths> {
  const name = repository.split("/").at(-1)!;
  const url = remote(repository);
  const root = realpathSync(projects);
  const key = process.platform === "win32" ? windowsPath(root) : root;
  return locks.with(`projects:${join(key, name.toLowerCase())}`, async () => {
    const agent = join(root, "_agent");
    ownedDirectory(agent);
    if (override !== undefined) return sharedPaths(agent, override, ticket, { ...paths, overridden: true });
    const names = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.toLowerCase() !== "_agent")
      .map((entry) => entry.name)
      .sort((a, b) => a === name ? -1 : b === name ? 1 : a.localeCompare(b, "en"));
    let clone: string | undefined;
    for (const folder of names) {
      const candidate = join(root, folder);
      if (!existsSync(join(candidate, ".git"))) continue;
      if (await matchesOrigin(git, candidate, url, repository.toLowerCase())) {
        clone = candidate;
        break;
      }
    }
    let matchedByName: WorkPaths["matchedByName"];
    if (clone === undefined) {
      const folder = names.find((entry) => entry.toLowerCase() === name.toLowerCase());
      if (folder !== undefined) {
        const candidate = join(root, folder);
        if (!await isCheckoutRoot(git, candidate)) throw new Error(`The projects folder contains ${candidate}, but it is not a Git checkout`);
        const origin = await git.run(["config", "--local", "--get", "remote.origin.url"], candidate);
        matchedByName = { origin: origin.code === 0 ? origin.stdout.trim() : null };
        clone = candidate;
      }
    }
    if (clone === undefined) {
      if (name.toLowerCase() === "_agent") throw new Error("The repository needs a first-level checkout with a folder name other than _agent");
      clone = join(root, name);
      try {
        lstatSync(clone);
        throw new Error(`The projects folder already contains ${clone} but it is not a Git checkout`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      await cloneInto(git, ["clone", "--origin", "origin", "--", url, clone], root, clone);
    }
    return sharedPaths(agent, clone, ticket, matchedByName === undefined ? paths : { ...paths, matchedByName });
  }, git.signal);
}

export async function matchesOrigin(git: Git, checkout: string, url: string, repository: string | undefined): Promise<boolean> {
  for (const args of [["config", "--local", "--get", "remote.origin.url"], ["remote", "get-url", "origin"]]) {
    const result = await git.run(args, checkout);
    const origin = result.stdout.trim();
    if (result.code === 0 && (origin === url || (repository !== undefined && githubRepository(origin) === repository))) {
      return true;
    }
  }
  return false;
}

export async function existingProjectCheckout(git: Git, projects: string, repository: string): Promise<string | undefined> {
  const root = realpathSync(projects);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.toLowerCase() === "_agent") continue;
    const candidate = join(root, entry.name);
    if (existsSync(join(candidate, ".git")) && await matchesOrigin(git, candidate, gitHubRemote(repository), repository.toLowerCase())) return candidate;
  }
  return undefined;
}

async function exists(git: Git, ref: string, cwd: string): Promise<boolean> {
  return (await git.run(["rev-parse", "--verify", "--quiet", ref], cwd)).code === 0;
}

async function defaultBranch(git: Git, clone: string): Promise<string> {
  await git.run(["remote", "set-head", "origin", "--auto"], clone);
  const head = (await git.must(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], clone)).trim();
  return head.replace(/^origin\//, "");
}

export function trackingRemote(paths: WorkPaths): string {
  return paths.matchedByName === undefined ? "origin" : "superagent2";
}

export async function prepareRepository(git: Git, url: string, repository: string, paths: WorkPaths): Promise<string> {
  const { clone, shared } = paths;
  if (shared) {
    if (!existsSync(join(clone, ".git")) || (await git.run(["rev-parse", "--show-toplevel"], clone)).code !== 0 || (paths.matchedByName === undefined && !await matchesOrigin(git, clone, url, repository.toLowerCase()))) {
      throw new Error(`There is no checkout of ${repository} at ${clone}`);
    }
    const head = await git.must(["ls-remote", "--symref", url, "HEAD"], clone);
    const base = /^ref: refs\/heads\/([^\t\r\n]+)\tHEAD\r?$/m.exec(head)?.[1];
    if (base === undefined) throw new Error("The repository has no default branch");
    const tracking = trackingRemote(paths);
    await git.must(["fetch", "--prune", "--no-auto-maintenance", "--no-recurse-submodules", "--no-write-fetch-head", "--", url, `+refs/heads/*:refs/remotes/${tracking}/*`], clone);
    await git.must(["symbolic-ref", `refs/remotes/${tracking}/HEAD`, `refs/remotes/${tracking}/${base}`], clone);
    return base;
  }
  if (!existsSync(join(clone, ".git"))) {
    rmSync(clone, { recursive: true, force: true });
    mkdirSync(dirname(clone), { recursive: true });
    await cloneInto(git, ["clone", "--no-checkout", url, clone], dirname(clone), clone);
  } else {
    await git.must(["fetch", "--prune", "origin"], clone);
  }
  return defaultBranch(git, clone);
}

async function worktrees(git: Git, clone: string): Promise<string[][]> {
  return (await git.must(["worktree", "list", "--porcelain", "-z"], clone)).split("\0\0").map((record) => record.split("\0"));
}

export function pathKey(path: string): string {
  return process.platform === "win32" ? windowsPath(path) : resolve(path);
}

export function samePath(a: string, b: string): boolean {
  if (process.platform !== "win32") return resolve(a) === resolve(b);
  return resolve(a).toLowerCase() === resolve(b).toLowerCase() || windowsPath(a) === windowsPath(b);
}

function windowsPath(path: string): string {
  let folder = resolve(path);
  const missing: string[] = [];
  while (true) {
    try {
      return join(realpathSync.native(folder), ...missing).toLowerCase();
    } catch (error) {
      const parent = dirname(folder);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === folder) return resolve(path).toLowerCase();
      missing.unshift(basename(folder));
      folder = parent;
    }
  }
}

interface Registration {
  readonly path: string;
  readonly locked: boolean;
}

async function registeredWorktree(git: Git, paths: WorkPaths): Promise<Registration | undefined> {
  const registrations = await worktrees(git, paths.clone);
  for (const [entry, ...fields] of registrations.slice(1)) {
    if (!entry?.startsWith("worktree ")) continue;
    const path = entry.slice("worktree ".length);
    if (samePath(path, paths.worktree)) return { path, locked: fields.some((field) => field === "locked" || field.startsWith("locked ")) };
  }
  return undefined;
}

function existsAt(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

async function workingWorktree(git: Git, paths: WorkPaths, registered: boolean): Promise<boolean> {
  if (!registered || !lstatSync(paths.worktree).isDirectory() || !lstatSync(join(paths.worktree, ".git"), { throwIfNoEntry: false })?.isFile()) return false;
  const common = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
  const worktree = await git.run(common, paths.worktree);
  const clone = await git.run(common, paths.clone);
  return worktree.code === 0 && clone.code === 0 && samePath(worktree.stdout.trim(), clone.stdout.trim());
}

function occupiedWorktree(paths: WorkPaths): string {
  return `The runner's worktree path is already occupied at ${paths.worktree}. The folder is not a working worktree of ${paths.clone}, and the runner has no record of starting to remove it.`;
}

async function checkSharedWorktree(git: Git, paths: WorkPaths, registered: boolean): Promise<void> {
  if (!existsAt(paths.worktree) || await workingWorktree(git, paths, registered)) return;
  throw new Error(`${occupiedWorktree(paths)} It was left alone. It may be left over from an earlier ticket: check that nothing in it is needed, delete the folder, then try again`);
}

export async function discardWorktree(git: Git, paths: WorkPaths, removals: Removals): Promise<void> {
  const { clone, worktree, shared } = paths;
  if (!shared) {
    await removals.delete(worktree);
    await git.run(["worktree", "remove", "--force", worktree], clone);
    await removals.delete(worktree);
    return;
  }
  const registered = await registeredWorktree(git, paths);
  if (registered?.locked) throw new Error(`The worktree at ${worktree} is locked in Git, so it was left alone`);
  if (!removals.owns(worktree)) {
    await checkSharedWorktree(git, paths, registered !== undefined);
    removals.begin(worktree);
  }
  await removals.delete(worktree);
  if (registered !== undefined) {
    const args = ["worktree", "remove", "--force", registered.path];
    const result = await git.run(args, clone);
    await removals.delete(worktree);
    if (result.code !== 0 && await registeredWorktree(git, paths) !== undefined) {
      throw new Error(`git ${args.join(" ")} failed: ${`${result.stderr}${result.stdout}`.trim()}`);
    }
  }
  removals.finish(worktree);
}

async function deleteBranch(git: Git, paths: WorkPaths, branch: string): Promise<void> {
  if (branch === "") return;
  if (!paths.shared) {
    await git.run(["branch", "-D", branch], paths.clone);
    return;
  }
  const ref = `refs/heads/${branch}`;
  if (!(await worktrees(git, paths.clone)).some((fields) => fields.includes(`branch ${ref}`))) {
    await git.must(["update-ref", "-d", ref], paths.clone);
  }
}

export async function checkWorktreePath(git: Git, paths: WorkPaths, removals: Removals): Promise<string | null> {
  if (!paths.shared) {
    await git.run(["worktree", "prune"], paths.clone);
    return null;
  }
  const registered = await registeredWorktree(git, paths);
  if (removals.owns(paths.worktree) || (registered !== undefined && !existsAt(paths.worktree))) {
    await discardWorktree(git, paths, removals);
    return null;
  }
  if (!existsAt(paths.worktree) || await workingWorktree(git, paths, registered !== undefined)) return null;
  if (registered?.locked) throw new Error(`The worktree at ${paths.worktree} is locked in Git, so it was left alone`);
  const movedAside = moveAside(paths.worktree, occupiedWorktree(paths));
  if (registered !== undefined) await discardWorktree(git, paths, removals);
  return movedAside;
}

export async function currentBranch(git: Git, worktree: string): Promise<string | undefined> {
  const result = await git.run(["rev-parse", "--abbrev-ref", "HEAD"], worktree);
  return result.code === 0 ? result.stdout.trim() : undefined;
}

async function setAside(git: Git, worktree: string, current: string): Promise<{ readonly branch: string; readonly commit: string } | null> {
  if (current.endsWith(leftoverSuffix)) {
    if ((await git.must(["status", "--porcelain", "--untracked-files=all"], worktree)).trim() !== "") {
      await git.must(["add", "-A"], worktree);
      await git.must(["commit", "--no-verify", "-m", "Work left uncommitted in the folder before it moved to the next branch"], worktree);
    }
    return { branch: current, commit: (await git.must(["rev-parse", "HEAD"], worktree)).trim() };
  }
  if ((await git.must(["status", "--porcelain", "--untracked-files=all"], worktree)).trim() === "") {
    return null;
  }
  const branch = `${current}${leftoverSuffix}`;
  await git.must(["switch", "--no-track", "-C", branch], worktree);
  await git.must(["add", "-A"], worktree);
  await git.must(["commit", "--no-verify", "-m", `Work left uncommitted in the folder when it moved on from ${current}`], worktree);
  return { branch, commit: (await git.must(["rev-parse", "HEAD"], worktree)).trim() };
}

async function carryOver(git: Git, worktree: string, commit: string): Promise<boolean> {
  if ((await git.run(["cherry-pick", "--no-commit", commit], worktree)).code === 0) {
    await git.run(["cherry-pick", "--quit"], worktree);
    await git.run(["reset", "-q"], worktree);
    return true;
  }
  await git.run(["cherry-pick", "--quit"], worktree);
  await git.must(["reset", "-q", "--hard", "HEAD"], worktree);
  await git.must(["clean", "-fdq"], worktree);
  return false;
}

export async function prepareWorktree(git: Git, remote: RemoteUrl, repository: string, branch: string, paths: WorkPaths, removals: Removals, integrationBranch?: string, mergeDefault = false): Promise<Prepared> {
  return withClone(paths.clone, async () => {
    const defaultBase = await prepareRepository(git, remote(repository), repository, paths);
    const base = integrationBranch ?? defaultBase;
    const tracking = trackingRemote(paths);
    const movedAside = await checkWorktreePath(git, paths, removals);
    if (existsSync(paths.worktree)) {
      const current = await currentBranch(git, paths.worktree);
      if (current === branch) {
        return { base, created: false, switched: false, from: branch, leftover: null, movedAside };
      }
      if (current !== undefined && current !== "HEAD") {
        const aside = await setAside(git, paths.worktree, current);
        const from = (await exists(git, `refs/heads/${branch}`, paths.clone)) ? branch : (await exists(git, `refs/remotes/${tracking}/${branch}`, paths.clone)) ? `${tracking}/${branch}` : `${tracking}/${base}`;
        const switching = from === branch ? ["switch", branch] : ["switch", !paths.shared && from === `${tracking}/${branch}` ? "--track" : "--no-track", "-C", branch, from];
        const switched = await git.run(switching, paths.worktree);
        if (switched.code !== 0) {
          throw new Error(`git ${switching.join(" ")} failed in ${paths.worktree}${aside === null ? "" : `; the uncommitted work is kept on the local branch ${aside.branch}`}: ${`${switched.stderr}${switched.stdout}`.trim()}`);
        }
        const leftover = aside === null ? null : { ...aside, carried: await carryOver(git, paths.worktree, aside.commit) };
        if (/^sa2\/(?:ticket-|[a-z]{2}-\d{4}-\d{2}-\d{2}-)/.test(current) && !current.endsWith(leftoverSuffix) && !(await exists(git, `refs/remotes/${tracking}/${current}`, paths.clone))) {
          await deleteBranch(git, paths, current);
        }
        return { base, created: false, switched: true, from, leftover, movedAside };
      }
      await discardWorktree(git, paths, removals);
    }
    mkdirSync(dirname(paths.worktree), { recursive: true });
    if (await exists(git, `refs/heads/${branch}`, paths.clone)) {
      await addWorktree(git, paths, [paths.worktree, branch]);
      return { base, created: true, switched: false, from: branch, leftover: null, movedAside };
    }
    if (await exists(git, `refs/remotes/${tracking}/${branch}`, paths.clone)) {
      await addWorktree(git, paths, [paths.shared ? "--no-track" : "--track", "-b", branch, paths.worktree, `${tracking}/${branch}`]);
      return { base, created: true, switched: false, from: `${tracking}/${branch}`, leftover: null, movedAside };
    }
    await addWorktree(git, paths, ["--no-track", "-b", branch, paths.worktree, `${tracking}/${base}`]);
    if (integrationBranch && mergeDefault) {
      const result = await git.run(["merge", "--no-edit", "--ff", `refs/remotes/${tracking}/${defaultBase}`], paths.worktree);
      if (result.code !== 0 && (await git.run(["rev-parse", "-q", "--verify", "MERGE_HEAD"], paths.worktree)).code !== 0) {
        throw new Error(`Cannot merge the default branch: ${result.stderr}${result.stdout}`);
      }
    }
    return { base, created: true, switched: false, from: `${tracking}/${base}`, leftover: null, movedAside };
  }, git.signal);
}

export async function removeWorktree(git: Git, branch: string, paths: WorkPaths, removals: Removals, reused: (movedOn: boolean) => boolean): Promise<"removed" | "reused"> {
  return withClone(paths.clone, async () => {
    const cloned = existsSync(join(paths.clone, ".git"));
    if (existsAt(paths.worktree)) {
      const current = cloned && branch !== "" && existsAt(join(paths.worktree, ".git")) ? await currentBranch(git, paths.worktree) : undefined;
      const movedOn = current !== undefined && current !== branch && current !== "HEAD";
      if (reused(movedOn)) {
        if (movedOn) await deleteBranch(git, paths, branch);
        return "reused";
      }
    }
    if (cloned) {
      await discardWorktree(git, paths, removals);
      if (!paths.shared) await git.run(["worktree", "prune"], paths.clone);
      await deleteBranch(git, paths, branch);
    } else if (!paths.shared || removals.owns(paths.worktree)) {
      await removals.delete(paths.worktree);
      removals.finish(paths.worktree);
    }
    if (existsAt(paths.worktree)) throw new Error(`The folder ${paths.worktree} still exists, and its source checkout ${paths.clone} is gone`);
    return "removed";
  });
}

export interface Saved {
  readonly saved: boolean;
  readonly detail: string;
}

export interface FolderState {
  readonly commits: string;
  readonly status: string;
  readonly unread: readonly string[];
}

async function readState(git: Git, args: readonly string[], cwd: string): Promise<{ readonly text: string; readonly problem: string | null }> {
  const result = await git.run(args, cwd);
  return result.code === 0 ? { text: result.stdout.trim(), problem: null } : { text: "", problem: `git ${args.join(" ")} failed: ${`${result.stderr}${result.stdout}`.trim()}` };
}

export async function folderState(git: Git, worktree: string, base: string | null, tracking = "origin"): Promise<FolderState> {
  const unread: string[] = [];
  let commits = "";
  if (base !== null) {
    const log = await readState(git, ["log", "--oneline", `${tracking}/${base}..HEAD`], worktree);
    commits = log.text;
    if (log.problem !== null) {
      unread.push(log.problem);
    }
  }
  const status = await readState(git, ["status", "--short", "--untracked-files=all"], worktree);
  if (status.problem !== null) {
    unread.push(status.problem);
  }
  return { commits, status: status.text, unread };
}

export async function saveWork(git: Git, branch: string, paths: WorkPaths, pushTo = "origin"): Promise<Saved> {
  if (!existsSync(paths.worktree)) {
    return { saved: false, detail: "The worktree is gone, so there was nothing to save" };
  }
  await git.must(["add", "-A"], paths.worktree);
  const staged = await git.run(["diff", "--cached", "--quiet"], paths.worktree);
  if (staged.code === 1) {
    await git.must(["commit", "--no-verify", "-m", "Save work in progress on the worker branch"], paths.worktree);
  }
  const pushed = await git.run(["push", pushTo, `HEAD:refs/heads/${branch}`], paths.worktree);
  if (pushed.code !== 0) {
    return { saved: false, detail: `git push failed: ${`${pushed.stderr}${pushed.stdout}`.trim()}` };
  }
  return { saved: true, detail: staged.code === 1 ? "Committed the uncommitted changes and pushed the branch" : "Pushed the branch" };
}
