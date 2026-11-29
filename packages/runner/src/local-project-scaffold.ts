import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { localProjectFile, localProjectFolders, localProjectTemplate, readLocalProjectFile, type ScaffoldResult, type ScaffoldTarget } from "@super-agent2/protocol";
import { createGit, type ProcessRunner, runProcess } from "./git.js";
import { findExecutable } from "./programs.js";
import { absoluteOn } from "./storage.js";

type Environment = Readonly<Record<string, string | undefined>>;

export interface ScaffoldOptions {
  readonly platform: NodeJS.Platform;
  readonly environment: Environment;
  readonly run?: ProcessRunner;
  readonly gitProgram?: string;
}

const runtimeNames = /^(PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|SYSTEMDRIVE|LANG|LC_[A-Z_]+|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMW6432)$/i;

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
  const gitProgram = options.gitProgram ?? findExecutable("git", options.environment, options.platform);
  if (gitProgram === undefined) {
    if (created) rmSync(path, { recursive: true, force: true });
    return { state: "unavailable", reason: "Git is not installed on this machine." };
  }
  const written = new Set<string>();
  const profile = mkdtempSync(join(tmpdir(), "super-agent2-scaffold-"));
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
    const runtime = Object.fromEntries(Object.entries(options.environment).filter((entry): entry is [string, string] => entry[1] !== undefined && runtimeNames.test(entry[0])));
    const env = { ...runtime, HOME: profile, USERPROFILE: profile, XDG_CONFIG_HOME: profile, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
    const git = createGit(options.run ?? runProcess, env, gitProgram);
    const local = ["-c", "safe.directory=*", "-c", "core.autocrlf=false", "-c", "user.name=Super Agent", "-c", "user.email=superagent2@local.invalid"];
    written.add(".git");
    await git.must([...local, "init", "--quiet", "--template="], path);
    await git.must([...local, "symbolic-ref", "HEAD", "refs/heads/main"], path);
    await git.must([...local, "add", "--all"], path);
    await git.must([...local, "commit", "--quiet", "-m", "Create the standard local project structure"], path);
    const commit = (await git.must([...local, "rev-parse", "HEAD"], path)).trim();
    return { state: "created", commit };
  } catch (error) {
    if (created) rmSync(path, { recursive: true, force: true });
    else for (const entry of written) rmSync(join(path, entry), { recursive: true, force: true });
    return { state: "failed", reason: reasonOf(error) };
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
