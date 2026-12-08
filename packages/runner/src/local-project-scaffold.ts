import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type LocalProjectChangeRequest,
  type LocalProjectDeclared,
  localProjectFile,
  type LocalProjectFile,
  localProjectFolders,
  localProjectTemplate,
  type LocalProjectTarget,
  type LocalWorkstream,
  implicitWorkstreams,
  type ProjectChangeResult,
  readLocalProjectFile,
  type ScaffoldResult,
  type ScaffoldTarget,
  type TemplateFile,
  workstreamKeptFolders,
  workstreamTemplate,
} from "@super-agent2/protocol";
import { type ProjectGitOptions, projectGitProgram, withProjectGit } from "./project-git.js";
import { absoluteOn } from "./storage.js";

export type ScaffoldOptions = ProjectGitOptions;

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
  const declared = readLocalProjectFile(text);
  if (declared === undefined) return { state: "refused", reason: `${path} is not empty and its ${localProjectFile} is not a valid structure 2 declaration.` };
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
  const gitProgram = projectGitProgram(options);
  if (gitProgram === undefined) {
    if (created) rmSync(path, { recursive: true, force: true });
    return { state: "unavailable", reason: "Git is not installed on this machine." };
  }
  const written = new Set<string>();
  try {
    for (const folder of localProjectFolders) {
      mkdirSync(join(path, folder), { recursive: true });
      written.add(folder.split("/")[0]!);
    }
    writeTemplate(path, localProjectTemplate(target), written);
    written.add(".git");
    const commit = await withProjectGit(options, gitProgram, async (git) => {
      await git.must(["init", "--quiet", "--template="], path);
      await git.must(["symbolic-ref", "HEAD", "refs/heads/main"], path);
      await git.must(["add", "--all"], path);
      await git.must(["commit", "--quiet", "-m", "Create the standard local project structure"], path);
      return (await git.must(["rev-parse", "HEAD"], path)).trim();
    });
    return { state: "created", commit };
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
  const kept = new Set(workstreamKeptFolders.map((folder) => `${workstream.path}/${folder}/.gitkeep`));
  return workstreamTemplate(workstream).filter((file) => {
    const parts = file.path.split("/");
    if (kept.has(file.path)) return !existsSync(join(root, ...parts.slice(0, -1)));
    return !existsSync(join(root, ...parts));
  });
}

export function materialiseWorkstream(root: string, workstream: LocalWorkstream): { readonly ok: true; readonly paths: string[] } | { readonly ok: false; readonly reason: string } {
  const declarationPath = join(root, ...localProjectFile.split("/"));
  const before = readFileSync(declarationPath, "utf8");
  const declared = readLocalProjectFile(before);
  if (declared === undefined) return { ok: false, reason: `${localProjectFile} in ${root} is not a valid structure 2 declaration; correct it first.` };
  if (declared.workstreams.some((item) => item.id === workstream.id || item.path.toLowerCase() === workstream.path.toLowerCase())) return { ok: true, paths: [] };
  const files = missingTemplate(root, workstream);
  for (const file of files) {
    const parts = file.path.split("/");
    for (let end = 2; end < parts.length; end += 1) {
      const place = join(root, ...parts.slice(0, end));
      if (existsSync(place) && !lstatSync(place).isDirectory()) {
        return { ok: false, reason: `The folder ${workstream.path} cannot become a workstream because ${parts.slice(0, end).join("/")} is a file where the structure needs a folder; rename it, and nothing was changed.` };
      }
    }
  }
  const written: string[] = [];
  try {
    for (const file of files) {
      const destination = join(root, ...file.path.split("/"));
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, file.content, { flag: "wx" });
      written.push(file.path);
    }
    writeFileSync(declarationPath, `${JSON.stringify({ ...declared, workstreams: [...declared.workstreams, workstream] }, null, 2)}
`, "utf8");
  } catch (error) {
    for (const path of written) rmSync(join(root, ...path.split("/")), { force: true });
    writeFileSync(declarationPath, before, "utf8");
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
  let before: string;
  try {
    if (!existsSync(root) || !statSync(root).isDirectory()) return { state: "unavailable", reason: `The local project folder ${root} cannot be reached on this machine.` };
    if (!existsSync(declarationPath)) return { state: "refused", reason: `${root} has no ${localProjectFile}; scaffold or adopt the project first.` };
    before = readFileSync(declarationPath, "utf8");
  } catch (error) {
    return { state: "unavailable", reason: `${root} cannot be read on this machine: ${reasonOf(error)}` };
  }
  const declared = readLocalProjectFile(before);
  if (declared === undefined) return { state: "refused", reason: `${localProjectFile} in ${root} is not a valid structure 2 declaration; correct it first.` };
  if (declared.id !== target.id) return { state: "refused", reason: `${root} belongs to the local project ${declared.id}, not ${target.id}.` };
  if (!existsSync(join(root, ".git"))) return { state: "refused", reason: `${root} is not a Git repository; scaffold the project first.` };
  const gitProgram = projectGitProgram(options);
  if (gitProgram === undefined) return { state: "unavailable", reason: "Git is not installed on this machine." };
  let next: LocalProjectFile;
  let message: string;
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
    message = `Add the workstream ${workstream.name}`;
    files = workstreamTemplate(workstream);
    folder = workstream.path;
  } else {
    next = { ...declared, sources: [...change.sources] };
    message = change.sources.length === 0 ? "Remove the registered sources" : `Register the sources ${change.sources.map((source) => source.name).join(", ")}`;
  }
  const createdFolder = folder !== undefined && !existsSync(join(root, folder));
  try {
    writeTemplate(root, files, new Set());
    writeFileSync(declarationPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    const commit = await withProjectGit(options, gitProgram, async (git) => {
      const paths = [localProjectFile, ...(folder === undefined ? [] : [folder])];
      await git.must(["add", "--", ...paths], root);
      const staged = await git.run(["diff", "--cached", "--quiet", "--", ...paths], root);
      if (staged.code === 1) await git.must(["commit", "--quiet", "--no-verify", "-m", message, "--", ...paths], root);
      else if (staged.code !== 0) throw new Error(`git diff --cached failed: ${`${staged.stderr}${staged.stdout}`.trim()}`);
      return (await git.must(["rev-parse", "HEAD"], root)).trim();
    });
    return { state: "changed", commit, declared: declaredOf(next, firstLevelFolders(root)) };
  } catch (error) {
    writeFileSync(declarationPath, before, "utf8");
    if (folder !== undefined) {
      if (createdFolder) rmSync(join(root, folder), { recursive: true, force: true });
      else for (const file of files) rmSync(join(root, ...file.path.split("/")), { force: true });
    }
    return { state: "failed", reason: reasonOf(error) };
  }
}
