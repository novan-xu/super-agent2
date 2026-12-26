import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { lt, valid } from "semver";
import { z } from "zod";
import { discard, move, present, RestoreFailed, shortError, unique } from "./program-restore.js";

const Manifest = z.object({ shims: z.array(z.object({ path: z.string().min(1), present: z.boolean() })).min(1), done: z.boolean() });
type Manifest = z.infer<typeof Manifest>;

type Runs = (executable: string) => Promise<boolean>;

export function stashFor(folder: string): string {
  return join(dirname(folder), `.${basename(folder)}-sa2-previous`);
}

const trashFor = (folder: string) => join(dirname(folder), `.${basename(folder)}-sa2-trash-${unique()}`);
const manifestIn = (stash: string) => join(stash, "manifest.json");
const packageIn = (stash: string) => join(stash, "package");
const shimIn = (stash: string, index: number) => join(stash, `executable-${index}`);

async function readManifest(stash: string): Promise<Manifest | undefined> {
  try {
    return Manifest.parse(JSON.parse(await readFile(manifestIn(stash), "utf8")));
  } catch {
    return undefined;
  }
}

async function versionIn(folder: string): Promise<string | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(folder, "package.json"), "utf8"));
    const version = (parsed as { version?: unknown }).version;
    return typeof version === "string" ? valid(version) ?? undefined : undefined;
  } catch {
    return undefined;
  }
}

async function retire(stash: string, folder: string): Promise<void> {
  const manifest = await readManifest(stash);
  if (manifest?.done === false) await writeFile(manifestIn(stash), JSON.stringify({ ...manifest, done: true })).catch(() => undefined);
  const trash = trashFor(folder);
  try {
    await move(stash, trash);
    await discard(trash);
  } catch {
    if (await discard(packageIn(stash))) await discard(stash);
  }
}

async function restore(folder: string, stash: string, manifest: Manifest | undefined): Promise<void> {
  if (await present(packageIn(stash))) {
    const trash = trashFor(folder);
    if (await present(folder)) await move(folder, trash);
    await move(packageIn(stash), folder);
    await discard(trash);
  }
  for (const [index, shim] of (manifest?.shims ?? []).entries()) {
    if (shim.present && !await present(shimIn(stash, index))) continue;
    if (!shim.present) {
      await rm(shim.path, { force: true });
      continue;
    }
    const replacement = shim.path + ".sa2-restore-" + unique();
    try {
      await cp(shimIn(stash, index), replacement, { dereference: false, verbatimSymlinks: true });
      await move(replacement, shim.path);
    } finally {
      await discard(replacement);
    }
  }
  await retire(stash, folder);
}

async function superseded(folder: string, stash: string, manifest: Manifest, runs: Runs): Promise<boolean> {
  const current = await versionIn(folder);
  const kept = await versionIn(packageIn(stash));
  return current !== undefined && kept !== undefined && !lt(current, kept) && await runs(manifest.shims[0]!.path);
}

export async function repairPackage(folder: string, runs: Runs): Promise<"restored" | "discarded" | undefined> {
  const stash = stashFor(folder);
  if (!await present(stash)) return undefined;
  const manifest = await readManifest(stash);
  const kept = await present(packageIn(stash));
  const command = basename(folder) === "claude-code" ? "claude" : basename(folder);
  const launchers = new Set([command, `${command}.cmd`, `${command}.ps1`]);
  if (manifest?.shims.some((shim) => !launchers.has(basename(shim.path).toLowerCase())) || (!manifest && kept)) {
    throw new RestoreFailed(new Error("An earlier update did not finish"), new Error("Invalid launcher manifest"), stash);
  }
  if (manifest?.done === true || (manifest === undefined && !kept) || (manifest !== undefined && kept && await superseded(folder, stash, manifest, runs))) {
    await retire(stash, folder);
    return "discarded";
  }
  try {
    await restore(folder, stash, manifest);
  } catch (error) {
    throw new RestoreFailed(new Error("An earlier update did not finish"), error, stash);
  }
  return "restored";
}

export async function replacePackage(options: { readonly folder: string; readonly executable: string; readonly install: () => Promise<void>; readonly runs: Runs }): Promise<void> {
  const { folder, executable } = options;
  await repairPackage(folder, options.runs);
  const stash = stashFor(folder);
  if (await present(stash)) throw new Error(`The backup of an earlier update at ${stash} is still in use`);
  const paths = /\.cmd$/i.test(executable) ? [executable, executable.slice(0, -4), `${executable.slice(0, -4)}.ps1`] : [executable];
  const manifest: Manifest = { shims: [], done: false };
  await mkdir(stash);
  try {
    for (const [index, path] of paths.entries()) {
      const exists = await present(path);
      manifest.shims.push({ path, present: exists });
      if (exists) await cp(path, shimIn(stash, index), { dereference: false, verbatimSymlinks: true });
    }
    await writeFile(manifestIn(stash), JSON.stringify(manifest));
    await move(folder, packageIn(stash));
  } catch (error) {
    await discard(stash);
    throw new Error(`The installed package could not be moved aside and was not changed: ${shortError(error)}`);
  }
  try {
    await options.install();
  } catch (error) {
    try {
      await restore(folder, stash, manifest);
    } catch (recovery) {
      throw new RestoreFailed(error, recovery, stash);
    }
    throw error;
  }
  await retire(stash, folder);
}

export async function sweepLeftovers(folder: string): Promise<string[]> {
  if (await versionIn(folder) === undefined) return [];
  const parent = dirname(folder);
  const name = basename(folder).replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const leftover = new RegExp(`^\\.${name}-(?:[A-Za-z0-9]{8}|sa2-trash-[A-Za-z0-9]+)$`);
  const removed: string[] = [];
  for (const entry of await readdir(parent).catch(() => [] as string[])) {
    const path = join(parent, entry);
    if (leftover.test(entry) && await discard(path)) removed.push(path);
  }
  return removed;
}
