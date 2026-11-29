import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { localProjectFile, localProjectFolders, localProjectTemplate, readLocalProjectFile, type ScaffoldResult, type ScaffoldTarget } from "@super-agent2/protocol";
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
    return { state: "refused", reason: `${path} is not empty and has no ${localProjectFile}; adopting an existing folder is not supported.` };
  }
  const declared = readLocalProjectFile(text);
  if (declared === undefined) return { state: "refused", reason: `${path} is not empty and its ${localProjectFile} is not valid.` };
  if (declared.id !== id) return { state: "refused", reason: `${path} already belongs to the local project ${declared.id}.` };
  return { state: "existing" };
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
    for (const file of localProjectTemplate(target)) {
      const destination = join(path, ...file.path.split("/"));
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, file.content, { flag: "wx" });
      written.add(file.path.split("/")[0]!);
    }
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
