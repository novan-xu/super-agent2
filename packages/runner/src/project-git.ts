import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createGit, type Git, Locks, type ProcessRunner, runProcess } from "./git.js";
import { findExecutable } from "./programs.js";

export type Environment = Readonly<Record<string, string | undefined>>;

export interface ProjectGitOptions {
  readonly platform: NodeJS.Platform;
  readonly environment: Environment;
  readonly run?: ProcessRunner;
  readonly gitProgram?: string;
}

const runtimeNames = /^(PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|SYSTEMDRIVE|LANG|LC_[A-Z_]+|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMW6432)$/i;

export const projectGitIdentity: readonly string[] = ["-c", "safe.directory=*", "-c", "core.autocrlf=false", "-c", "core.quotepath=false", "-c", "commit.gpgsign=false", "-c", "user.name=Super Agent", "-c", "user.email=superagent2@local.invalid"];

const indexRetries = 40;
const indexRetryMilliseconds = 250;
const repositories = new Locks();

export function repositoryKey(root: string, platform: NodeJS.Platform = process.platform): string {
  const path = resolve(root);
  return platform === "win32" || platform === "darwin" ? path.toLowerCase() : path;
}

export function withRepository<T>(root: string, body: () => Promise<T>): Promise<T> {
  return repositories.with(repositoryKey(root), body);
}

export function projectGitProgram(options: ProjectGitOptions): string | undefined {
  return options.gitProgram ?? findExecutable("git", options.environment, options.platform);
}

export async function withProjectGit<T>(options: ProjectGitOptions, program: string, body: (git: Git) => Promise<T>): Promise<T> {
  const profile = mkdtempSync(join(tmpdir(), "super-agent2-project-"));
  try {
    const runtime = Object.fromEntries(Object.entries(options.environment).filter((entry): entry is [string, string] => entry[1] !== undefined && runtimeNames.test(entry[0])));
    const env = { ...runtime, HOME: profile, USERPROFILE: profile, XDG_CONFIG_HOME: profile, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
    const patient = createGit(async (command, args, given) => {
      for (let attempt = 0; ; attempt += 1) {
        const result = await (options.run ?? runProcess)(command, args, given);
        if (result.code === 0 || attempt >= indexRetries || !`${result.stderr}${result.stdout}`.includes("index.lock")) return result;
        await wait(indexRetryMilliseconds);
      }
    }, env, program);
    const git: Git = {
      run: (args, cwd) => patient.run([...projectGitIdentity, ...args], cwd),
      must: (args, cwd) => patient.must([...projectGitIdentity, ...args], cwd),
    };
    return await body(git);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
