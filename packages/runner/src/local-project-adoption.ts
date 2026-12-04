import { createHash } from "node:crypto";
import { createReadStream, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type AdoptionInventory,
  type AdoptionPlan,
  adoptionFileLimit,
  adoptionHashLimit,
  adoptionStagingFolder,
  type AdoptionTarget,
  defaultLargeFileBytes,
  localProjectFile,
  localProjectFileFor,
  localProjectTemplate,
  readLocalProjectFile,
} from "@super-agent2/protocol";
import { z } from "zod";
import type { Git } from "./git.js";
import { absoluteOn } from "./storage.js";

export type AdoptionRefusal = { readonly ok: false; readonly state: "refused" | "unavailable"; readonly reason: string };

const keepFolder = `${adoptionStagingFolder}/keep`;
const stageFolder = `${adoptionStagingFolder}/stage`;

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const native = (root: string, path: string) => join(root, ...path.split("/"));

export async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

interface Walked {
  readonly folders: string[];
  readonly files: { readonly path: string; readonly size: number; readonly modified: number }[];
  readonly links: string[];
}

function walk(root: string, skip: (path: string) => boolean): Walked {
  const folders: string[] = [];
  const files: Walked["files"] = [];
  const links: string[] = [];
  const visit = (relative: string) => {
    for (const entry of readdirSync(relative === "" ? root : native(root, relative), { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (skip(path)) continue;
      const stat = lstatSync(native(root, path));
      if (stat.isSymbolicLink()) links.push(path);
      else if (stat.isDirectory()) {
        folders.push(path);
        visit(path);
      } else if (stat.isFile()) files.push({ path, size: stat.size, modified: stat.mtimeMs });
      else links.push(path);
      if (files.length > adoptionFileLimit) throw new Error(`The folder holds more than ${adoptionFileLimit} files, more than an adoption handles.`);
    }
  };
  visit("");
  return { folders, files, links };
}

const skipGit = (path: string) => path === ".git";
const skipManaged = (path: string) => path === ".git" || path === adoptionStagingFolder;

export interface InventoryOptions {
  readonly platform: NodeJS.Platform;
  readonly git: (body: (git: Git) => Promise<unknown>) => Promise<unknown>;
  readonly now: () => number;
}

export async function takeInventory(target: AdoptionTarget, options: InventoryOptions): Promise<{ readonly ok: true; readonly inventory: AdoptionInventory } | AdoptionRefusal> {
  const root = target.path;
  if (!absoluteOn(options.platform, root)) return { ok: false, state: "unavailable", reason: `${root} is not an absolute path on this machine.` };
  let walked: Walked;
  try {
    if (!existsSync(root) || !statSync(root).isDirectory()) return { ok: false, state: "unavailable", reason: `The folder ${root} cannot be reached on this machine.` };
    if (existsSync(native(root, adoptionStagingFolder))) return { ok: false, state: "refused", reason: `${root} holds ${adoptionStagingFolder}, left by an earlier adoption; remove it or ask for the earlier adoption to be restored first.` };
    const declaration = native(root, localProjectFile);
    if (existsSync(declaration)) {
      const declared = readLocalProjectFile(readFileSync(declaration, "utf8"));
      if (declared !== undefined) return { ok: false, state: "refused", reason: `${root} is already the local project ${declared.id}; register it instead of adopting it.` };
    }
    walked = walk(root, skipGit);
  } catch (error) {
    return { ok: false, state: "unavailable", reason: `${root} cannot be read on this machine: ${reasonOf(error)}` };
  }
  if (walked.links.length > 0) {
    return { ok: false, state: "refused", reason: `${root} holds links or special files that an adoption does not move: ${walked.links.slice(0, 10).join(", ")}${walked.links.length > 10 ? ", …" : ""}. Replace them with the files they point to first.` };
  }
  if (walked.files.length === 0) return { ok: false, state: "refused", reason: `${root} holds no files; create the project with the scaffold instead of adopting it.` };
  let git: AdoptionInventory["git"] = null;
  if (existsSync(join(root, ".git"))) {
    let probed: { readonly head: string | null } | { readonly refused: string[] };
    try {
      probed = await options.git(async (runner) => {
        const status = await runner.run(["status", "--porcelain", "--untracked-files=no"], root);
        if (status.code !== 0) throw new Error(`git status failed: ${`${status.stderr}${status.stdout}`.trim()}`);
        if (status.stdout.trim() !== "") return { refused: status.stdout.trim().split(/\r?\n/).slice(0, 10) };
        const head = await runner.run(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], root);
        return { head: head.code === 0 ? head.stdout.trim() : null };
      }) as typeof probed;
    } catch (error) {
      return { ok: false, state: "refused", reason: `${root} has a .git folder that Git cannot read: ${reasonOf(error)}` };
    }
    if ("refused" in probed) {
      return { ok: false, state: "refused", reason: `The Git repository in ${root} has uncommitted changes, which the adoption would mix into its commit; commit or discard them first: ${probed.refused.join("; ")}` };
    }
    git = { head: probed.head };
  }
  const files: AdoptionInventory["files"] = [];
  try {
    for (const file of walked.files) {
      files.push({ ...file, sha256: file.size <= adoptionHashLimit ? await hashFile(native(root, file.path)) : null });
    }
  } catch (error) {
    return { ok: false, state: "unavailable", reason: `A file in ${root} cannot be read: ${reasonOf(error)}` };
  }
  return { ok: true, inventory: { takenAt: options.now(), git, folders: walked.folders, files } };
}

export async function compareWithInventory(root: string, inventory: AdoptionInventory): Promise<{ readonly problems: string[]; readonly inventory: AdoptionInventory }> {
  const walked = walk(root, skipManaged);
  const known = new Map(inventory.files.map((file) => [file.path, file]));
  const present = new Set(walked.files.map((file) => file.path));
  const problems: string[] = [];
  for (const file of walked.files) {
    const recorded = known.get(file.path);
    if (recorded === undefined) problems.push(`${file.path} was added after the inventory.`);
    else if (recorded.size !== file.size || recorded.modified !== file.modified) problems.push(`${file.path} changed after the inventory.`);
  }
  for (const file of inventory.files) if (!present.has(file.path)) problems.push(`${file.path} was removed after the inventory.`);
  if (walked.links.length > 0) problems.push(`Links were added after the inventory: ${walked.links.slice(0, 5).join(", ")}.`);
  if (problems.length > 0) return { problems, inventory };
  const files: AdoptionInventory["files"] = [];
  for (const file of inventory.files) {
    if (file.sha256 !== null) {
      files.push(file);
      continue;
    }
    files.push({ ...file, sha256: await hashFile(native(root, file.path)) });
  }
  return { problems, inventory: { ...inventory, files } };
}

export const MoveLog = z.object({
  renames: z.array(z.object({ from: z.string(), to: z.string() })),
  deleted: z.array(z.string()),
  createdGit: z.boolean().default(false),
});
export type MoveLog = z.infer<typeof MoveLog>;

export function readMoveLog(path: string): MoveLog | undefined {
  try {
    return MoveLog.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
}

function writeLog(path: string, log: MoveLog): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(log)}\n`, "utf8");
}

function keepCopy(root: string, file: AdoptionInventory["files"][number]): void {
  const source = native(root, file.path);
  const destination = native(root, `${keepFolder}/${file.path}`);
  mkdirSync(dirname(destination), { recursive: true });
  if (file.size > defaultLargeFileBytes) {
    try {
      linkSync(source, destination);
      return;
    } catch {
      rmSync(destination, { force: true });
    }
  }
  copyFileSync(source, destination);
  const seconds = file.modified / 1000;
  utimesSync(destination, seconds, seconds);
}

function rename(root: string, from: string, to: string, log: MoveLog, logPath: string): void {
  const destination = native(root, to);
  if (existsSync(destination)) throw new Error(`${to} already exists, so ${from} cannot move there.`);
  mkdirSync(dirname(destination), { recursive: true });
  renameSync(native(root, from), destination);
  log.renames.push({ from, to });
  writeLog(logPath, log);
}

export interface ExecutionStart {
  readonly root: string;
  readonly target: AdoptionTarget;
  readonly inventory: AdoptionInventory;
  readonly plan: AdoptionPlan;
  readonly logPath: string;
}

export function adoptionDeclaration(target: AdoptionTarget, plan: AdoptionPlan) {
  return { ...localProjectFileFor({ id: target.id, name: target.name, workstreams: plan.workstreams }), sources: [...plan.sources] };
}

export function startExecution(start: ExecutionStart): { readonly ok: true; readonly written: string[] } | { readonly ok: false; readonly reason: string } {
  const { root, inventory, plan, logPath } = start;
  const log: MoveLog = { renames: [], deleted: [], createdGit: false };
  writeLog(logPath, log);
  try {
    for (const file of inventory.files) keepCopy(root, file);
    for (const deletion of plan.deletions) {
      rmSync(native(root, deletion.path), { force: true });
      log.deleted.push(deletion.path);
      writeLog(logPath, log);
    }
    const moving = plan.moves.filter((move) => move.from !== move.to);
    moving.forEach((move, index) => rename(root, move.from, `${stageFolder}/${index}`, log, logPath));
    moving.forEach((move, index) => rename(root, `${stageFolder}/${index}`, move.to, log, logPath));
    const written: string[] = [];
    for (const file of localProjectTemplate({ id: start.target.id, name: start.target.name, workstreams: plan.workstreams })) {
      const destination = native(root, file.path);
      if (file.path === localProjectFile) continue;
      if (existsSync(destination)) continue;
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, file.content, { flag: "wx" });
      written.push(file.path);
    }
    writeFileSync(native(root, localProjectFile), `${JSON.stringify(adoptionDeclaration(start.target, plan), null, 2)}\n`, "utf8");
    written.push(localProjectFile);
    return { ok: true, written };
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
  }
}

export async function verifyAdoption(root: string, inventory: AdoptionInventory, plan: AdoptionPlan): Promise<string[]> {
  const problems: string[] = [];
  const recorded = new Map(inventory.files.map((file) => [file.path, file]));
  for (const move of plan.moves) {
    const file = recorded.get(move.from);
    if (file === undefined) continue;
    const path = native(root, move.to);
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      problems.push(`${move.from} is missing: it should be at ${move.to}.`);
      continue;
    }
    if (!stat.isFile()) {
      problems.push(`${move.to} is not a file; ${move.from} should be there.`);
      continue;
    }
    if (stat.size !== file.size || (await hashFile(path)) !== file.sha256) problems.push(`${move.to} does not have the content of ${move.from} any more.`);
  }
  for (const item of plan.replaced) {
    for (const path of item.into) if (!existsSync(native(root, path))) problems.push(`${path}, which replaces ${item.from}, was not written.`);
  }
  for (const document of plan.documents) if (!existsSync(native(root, document.path))) problems.push(`The planned document ${document.path} was not written.`);
  const stage = native(root, stageFolder);
  if (existsSync(stage) && readdirSync(stage).length > 0) problems.push(`Files were left in ${stageFolder}.`);
  return problems;
}

function removeEmptyFolders(root: string, keep: ReadonlySet<string>): void {
  const walked = walk(root, (path) => path === ".git");
  for (const folder of [...walked.folders].sort((a, b) => b.length - a.length)) {
    if (keep.has(folder)) continue;
    try {
      rmdirSync(native(root, folder));
    } catch {
      continue;
    }
  }
}

export async function restoreAdoption(root: string, inventory: AdoptionInventory, logPath: string): Promise<string[]> {
  const problems: string[] = [];
  const lost: string[] = [];
  const log = readMoveLog(logPath);
  if (log !== undefined) {
    for (const step of [...log.renames].reverse()) {
      const from = native(root, step.from);
      const to = native(root, step.to);
      if (!existsSync(to) || existsSync(from)) continue;
      try {
        mkdirSync(dirname(from), { recursive: true });
        renameSync(to, from);
      } catch (error) {
        problems.push(`${step.to} could not move back to ${step.from}: ${reasonOf(error)}`);
      }
    }
  }
  for (const file of inventory.files) {
    const path = native(root, file.path);
    let intact = false;
    try {
      const stat = lstatSync(path);
      intact = stat.isFile() && stat.size === file.size && (stat.mtimeMs === file.modified || (await hashFile(path)) === file.sha256);
    } catch {
      intact = false;
    }
    if (intact) continue;
    const kept = native(root, `${keepFolder}/${file.path}`);
    if (!existsSync(kept)) {
      problems.push(`${file.path} could not be restored: there is no kept copy.`);
      continue;
    }
    if (file.sha256 !== null && (await hashFile(kept)) !== file.sha256) lost.push(`${file.path} was changed in place, and its kept copy shares that change, so its original content is lost.`);
    try {
      rmSync(path, { recursive: true, force: true });
      mkdirSync(dirname(path), { recursive: true });
      copyFileSync(kept, path);
      const seconds = file.modified / 1000;
      utimesSync(path, seconds, seconds);
    } catch (error) {
      problems.push(`${file.path} could not be restored: ${reasonOf(error)}`);
    }
  }
  if (problems.length > 0) return [...problems, ...lost];
  const known = new Set(inventory.files.map((file) => file.path));
  try {
    const walked = walk(root, skipManaged);
    for (const file of walked.files) if (!known.has(file.path)) rmSync(native(root, file.path), { force: true });
    for (const link of walked.links) rmSync(native(root, link), { force: true });
    rmSync(native(root, adoptionStagingFolder), { recursive: true, force: true });
    removeEmptyFolders(root, new Set(inventory.folders));
    if (log?.createdGit === true) rmSync(join(root, ".git"), { recursive: true, force: true });
  } catch (error) {
    problems.push(`The files the adoption added could not all be removed: ${reasonOf(error)}`);
  }
  if (problems.length === 0) rmSync(logPath, { force: true });
  return [...problems, ...lost];
}

function mergeLines(path: string, wanted: readonly string[]): void {
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  const present = new Set(before.split(/\r?\n/).map((line) => line.trim()));
  const missing = wanted.filter((line) => !present.has(line));
  if (missing.length === 0) return;
  writeFileSync(path, `${before}${before === "" || before.endsWith("\n") ? "" : "\n"}${missing.join("\n")}\n`, "utf8");
}

export async function commitAdoption(git: Git, root: string, target: AdoptionTarget, plan: AdoptionPlan, inventory: AdoptionInventory, logPath: string): Promise<string> {
  const declaration = adoptionDeclaration(target, plan);
  mergeLines(join(root, ".gitattributes"), ["* text=auto eol=lf", ...declaration.binaryPatterns.map((pattern) => `${pattern} binary`)]);
  mergeLines(join(root, ".gitignore"), declaration.binaryPatterns);
  const message = `Adopt the folder as the local project ${target.name}`;
  if (inventory.git === null) {
    const log = readMoveLog(logPath);
    if (log !== undefined) writeLog(logPath, { ...log, createdGit: true });
    await git.must(["init", "--quiet", "--template="], root);
    await git.must(["symbolic-ref", "HEAD", "refs/heads/main"], root);
  }
  try {
    await git.must(["add", "--all", "--", ".", `:(exclude)${adoptionStagingFolder}`], root);
    await git.must(["commit", "--quiet", "--no-verify", "--allow-empty", "-m", message], root);
    return (await git.must(["rev-parse", "HEAD"], root)).trim();
  } catch (error) {
    if (inventory.git !== null) await git.run(["reset", "--quiet"], root);
    throw error;
  }
}

export function finishAdoption(root: string, logPath: string): void {
  rmSync(native(root, adoptionStagingFolder), { recursive: true, force: true });
  rmSync(logPath, { force: true });
}
