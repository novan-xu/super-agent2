import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type LocalProjectChangeRequest,
  type LocalProjectDeclared,
  localProjectFile,
  LocalProjectFile,
  templateFolders,
  localProjectFileFor,
  localCheckScript,
  localCheckScriptPath,
  localProjectTemplate,
  type LocalProjectTarget,
  type LocalWorkstream,
  implicitWorkstreams,
  type ProjectChangeResult,
  readLocalProjectFile,
  type ScaffoldResult,
  type ScaffoldTarget,
  type TemplateFile,
  workstreamFolders,
  workstreamTemplate,
} from "@super-agent2/protocol";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { replaceFile } from "./replace-file.js";
import { recordRunnerWrites } from "./local-project-receipts.js";
import { absoluteOn } from "./storage.js";

export interface ScaffoldOptions {
  readonly platform: NodeJS.Platform;
}

export function publishFile(file: string, content: string): void {
  const temporary = `${file}.${randomUUID()}.new`;
  try {
    writeFileSync(temporary, content, { flag: "wx" });
    replaceFile(temporary, file, content);
  } finally {
    rmSync(temporary, { force: true });
  }
}

const legacy = LocalProjectFile.pick({ id: true, name: true, workstreams: true, sources: true, protected: true })
  .extend({ schema: z.literal(2) }).strip();

export function projectFromText(root: string, text: string, expectedId?: string): LocalProjectFile {
  const current = readLocalProjectFile(text);
  if (current) return current;
  const invalid = new Error(`${localProjectFile} in ${root} is not a valid structure 3 declaration.`);
  if (text.length > 65_536) throw invalid;
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw invalid;
  }
  const parsed = legacy.safeParse(value);
  if (!parsed.success) throw invalid;
  const old = parsed.data;
  if (expectedId !== undefined && old.id !== expectedId) throw new Error(`${root} belongs to ${old.id}, not ${expectedId}.`);
  for (const item of old.workstreams) {
    if (!lstatSync(join(root, item.path), { throwIfNoEntry: false })?.isDirectory() ||
        !lstatSync(join(root, item.path, "00_rules"), { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`This structure 2 project needs adoption because ${item.path}/00_rules is missing.`);
    }
  }
  const next = { ...localProjectFileFor(old), sources: old.sources, protected: old.protected };
  const path = join(root, localProjectFile);
  if (readFileSync(path, "utf8") !== text) throw new Error(`${path} changed during upgrade. Retry the upgrade.`);
  publishFile(join(root, localCheckScriptPath), localCheckScript);
  publishFile(path, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function existing(path: string, id: string): ScaffoldResult {
  const file = join(path, localProjectFile);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { state: "refused", reason: `${path} is not empty and has no ${localProjectFile}; adopt the folder instead of scaffolding it.` };
  }
  let declared;
  try {
    declared = projectFromText(path, text, id);
  } catch (error) {
    return { state: "refused", reason: reasonOf(error) };
  }
  if (declared.id !== id) return { state: "refused", reason: `${path} already belongs to the local project ${declared.id}.` };
  return { state: "existing" };
}

function writeTemplate(root: string, files: readonly TemplateFile[], written: Set<string>): void {
  for (const file of files) {
    const destination = join(root, ...file.path.split("/"));
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, file.content, { flag: "wx" });
    written.add(file.path.split("/")[0]!);
  }
}

export async function scaffoldLocalProject(target: ScaffoldTarget, options: ScaffoldOptions): Promise<ScaffoldResult> {
  const { path } = target;
  if (!absoluteOn(options.platform, path)) return { state: "unavailable", reason: `${path} is not an absolute path on this machine.` };
  let created = false;
  try {
    if (existsSync(path)) {
      if (!statSync(path).isDirectory()) return { state: "refused", reason: `${path} is not a folder.` };
      if (readdirSync(path).length > 0) return existing(path, target.id);
    } else {
      const parent = dirname(path);
      if (!existsSync(parent) || !statSync(parent).isDirectory()) return { state: "unavailable", reason: `The parent folder ${parent} cannot be reached on this machine.` };
      mkdirSync(path);
      created = true;
    }
  } catch (error) {
    return { state: "unavailable", reason: `${path} cannot be read on this machine: ${reasonOf(error)}` };
  }
  const written = new Set<string>();
  try {
    const files = localProjectTemplate(target);
    for (const folder of templateFolders(target.workstreams ?? [])) {
      mkdirSync(join(path, folder), { recursive: true });
      written.add(folder.split("/")[0]!);
    }
    writeTemplate(path, files, written);
    return { state: "created" };
  } catch (error) {
    if (created) rmSync(path, { recursive: true, force: true });
    else for (const entry of written) rmSync(join(path, entry), { recursive: true, force: true });
    return { state: "failed", reason: reasonOf(error) };
  }
}

export function firstLevelFolders(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

export function implicitIn(root: string, file: Pick<LocalProjectFile, "workstreams">): LocalWorkstream[] {
  return implicitWorkstreams(file.workstreams, firstLevelFolders(root));
}

export function declaredOf(file: Pick<LocalProjectFile, "workstreams" | "sources">, folders: readonly string[] = []): LocalProjectDeclared {
  const implicit = implicitWorkstreams(file.workstreams, folders);
  return {
    workstreams: file.workstreams.map(({ id, name, path }) => ({ id, name, path })),
    ...(implicit.length === 0 ? {} : { implicit }),
    sources: file.sources.map(({ name, kind, path }) => ({ name, kind, path })),
  };
}

export function missingTemplate(root: string, workstream: Pick<LocalWorkstream, "name" | "path">): TemplateFile[] {
  return workstreamTemplate(workstream).filter((file) => !existsSync(join(root, file.path)));
}

export function materialiseWorkstream(root: string, workstream: LocalWorkstream): { readonly ok: true; readonly paths: string[] } | { readonly ok: false; readonly reason: string } {
  const declarationPath = join(root, localProjectFile);
  const declared = projectFromText(root, readFileSync(declarationPath, "utf8"));
  if (declared.workstreams.some((item) => item.id === workstream.id || item.path.toLowerCase() === workstream.path.toLowerCase())) return { ok: true, paths: [] };
  const files = missingTemplate(root, workstream);
  for (const name of ["00_rules", ...workstreamFolders]) {
    const place = join(root, workstream.path, name);
    if (existsSync(place) && !lstatSync(place).isDirectory()) {
      return { ok: false, reason: `The folder ${workstream.path} cannot become a workstream because ${workstream.path}/${name} is a file where the structure needs a folder. Nothing was changed.` };
    }
  }
  for (const file of workstreamTemplate(workstream)) {
    const place = join(root, file.path);
    if (existsSync(place) && !lstatSync(place).isFile()) return { ok: false, reason: `${place} must be a regular file.` };
  }
  const written: string[] = [];
  try {
    for (const folder of workstreamFolders) mkdirSync(join(root, workstream.path, folder), { recursive: true });
    for (const file of files) {
      const destination = join(root, ...file.path.split("/"));
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, file.content, { flag: "wx" });
      written.push(file.path);
    }
    const next = LocalProjectFile.parse({ ...declared, workstreams: [...declared.workstreams, workstream] });
    publishFile(declarationPath, `${JSON.stringify(next, null, 2)}\n`);
    recordRunnerWrites(root, [localProjectFile]);
  } catch (error) {
    for (const path of written) rmSync(join(root, ...path.split("/")), { force: true });
    return { ok: false, reason: `The folder ${workstream.path} could not become a workstream: ${reasonOf(error)}` };
  }
  return { ok: true, paths: [localProjectFile, ...written] };
}

function emptyFolder(path: string): boolean {
  return statSync(path).isDirectory() && readdirSync(path).length === 0;
}

export async function changeLocalProject(target: LocalProjectTarget, change: LocalProjectChangeRequest, options: ScaffoldOptions): Promise<ProjectChangeResult> {
  const root = target.path;
  if (!absoluteOn(options.platform, root)) return { state: "unavailable", reason: `${root} is not an absolute path on this machine.` };
  const declarationPath = join(root, ...localProjectFile.split("/"));
  let declared: LocalProjectFile;
  try {
    if (!existsSync(root) || !statSync(root).isDirectory()) return { state: "unavailable", reason: `The local project folder ${root} cannot be reached on this machine.` };
    if (!existsSync(declarationPath)) return { state: "refused", reason: `${root} has no ${localProjectFile}; scaffold or adopt the project first.` };
    declared = projectFromText(root, readFileSync(declarationPath, "utf8"), target.id);
  } catch (error) {
    return { state: "refused", reason: reasonOf(error) };
  }
  if (declared.id !== target.id) return { state: "refused", reason: `${root} belongs to the local project ${declared.id}, not ${target.id}.` };
  let next: LocalProjectFile;
  let files: TemplateFile[] = [];
  let folder: string | undefined;
  if (change.kind === "add-workstream") {
    const workstream = change.workstream;
    if (declared.workstreams.some((item) => item.id === workstream.id)) return { state: "refused", reason: `The workstream ${workstream.id} is already declared.` };
    if (declared.workstreams.some((item) => item.path.toLowerCase() === workstream.path.toLowerCase())) return { state: "refused", reason: `The folder ${workstream.path} is already declared as a workstream.` };
    const place = join(root, workstream.path);
    try {
      if (existsSync(place) && !emptyFolder(place)) return { state: "refused", reason: `${place} already exists and is not an empty folder; a first-level folder already counts as a workstream without registration, so name it in the task and its first run declares it; nothing was changed.` };
    } catch (error) {
      return { state: "refused", reason: `${place} cannot be read: ${reasonOf(error)}` };
    }
    next = { ...declared, workstreams: [...declared.workstreams, workstream] };
    files = workstreamTemplate(workstream);
    folder = workstream.path;
  } else {
    next = { ...declared, sources: [...change.sources] };
  }
  const createdFolder = folder !== undefined && !existsSync(join(root, folder));
  try {
    LocalProjectFile.parse(next);
    if (folder !== undefined) for (const name of workstreamFolders) mkdirSync(join(root, folder, name), { recursive: true });
    writeTemplate(root, files, new Set());
    publishFile(declarationPath, `${JSON.stringify(next, null, 2)}\n`);
    recordRunnerWrites(root, [localProjectFile]);
    return { state: "changed", declared: declaredOf(next, firstLevelFolders(root)) };
  } catch (error) {
    if (folder !== undefined) {
      if (createdFolder) rmSync(join(root, folder), { recursive: true, force: true });
      else for (const file of files) rmSync(join(root, ...file.path.split("/")), { force: true });
    }
    return { state: "failed", reason: reasonOf(error) };
  }
}
