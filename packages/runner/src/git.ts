import { spawn } from "node:child_process";
import { basename } from "node:path";
import { endProcess, limitedEnvironment, lowerPriority, type Termination } from "@super-agent2/programs";

export interface RunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type ProcessRunner = (
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: Readonly<Record<string, string>>; readonly signal?: AbortSignal; readonly log?: (line: string) => void; readonly termination?: Termination },
) => Promise<RunResult>;

export const runProcess: ProcessRunner = (command, args, options) =>
  new Promise((resolve) => {
    let child;
    try {
      if (options.signal?.aborted) { resolve({ code: null, stdout: "", stderr: "Cancelled" }); return; }
      child = spawn(command, [...args], { cwd: options.cwd, env: limitedEnvironment({ ...options.env }), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: options.signal !== undefined && process.platform !== "win32" });
      lowerPriority(child.pid);
    } catch (error) {
      resolve({ code: null, stdout: "", stderr: error instanceof Error ? error.message : String(error) });
      return;
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let closed: () => void = () => undefined;
    const gone = new Promise<void>((done) => {
      closed = done;
    });
    const abort = () => {
      const pid = child.pid;
      if (pid === undefined) return;
      void endProcess(pid, gone, { ...options.termination, ...(options.log === undefined ? {} : { log: options.log }) }).then((ended) => {
        if (ended) return;
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        finish(null, `Process ${pid} survived the kill`);
      });
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    let settled = false;
    const finish = (code: number | null, extra = "") => {
      if (settled) {
        return;
      }
      settled = true;
      closed();
      options.signal?.removeEventListener("abort", abort);
      resolve({ code, stdout: Buffer.concat(out).toString("utf8"), stderr: `${Buffer.concat(err).toString("utf8")}${extra}` });
    };
    child.once("error", (error) => finish(null, error.message));
    child.once("close", (code) => finish(code));
  });

export class GitError extends Error {}

export class InterruptedError extends GitError {}

export type Schedule = (milliseconds: number, action: () => void) => () => void;

export const systemSchedule: Schedule = (milliseconds, action) => {
  const timer = setTimeout(action, milliseconds);
  return () => clearTimeout(timer);
};

const minute = 60_000;

export const processLimits = {
  clone: 60 * minute,
  network: 15 * minute,
  git: 10 * minute,
  other: 5 * minute,
  check: 30 * minute,
  stopGrace: minute / 2,
} as const;

function limitOf(command: string, args: readonly string[]): { readonly limit: number; readonly network: boolean; readonly name: string } {
  const program = basename(command).replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();
  if (program === "gh") return { limit: processLimits.other, network: true, name: `gh ${args.slice(0, 3).join(" ")}` };
  if (program !== "git") return { limit: processLimits.other, network: false, name: program };
  const name = `git ${args.join(" ")}`;
  if (args[0] === "clone") return { limit: processLimits.clone, network: true, name };
  const network = args[0] === "fetch" || args[0] === "ls-remote" || args[0] === "push" || (args[0] === "remote" && args[1] === "set-head");
  return { limit: network ? processLimits.network : processLimits.git, network, name };
}

export function limitProcesses(run: ProcessRunner, schedule: Schedule = systemSchedule, log?: (line: string) => void): ProcessRunner {
  return async (command, args, options) => {
    const { limit, network, name } = limitOf(command, args);
    const stop = options.signal;
    if (network && stop?.aborted) throw new InterruptedError(`${name} was not started because the work was stopped`);
    const controller = new AbortController();
    let interrupted: string | undefined;
    const interrupt = (reason: string) => {
      if (controller.signal.aborted) return;
      interrupted = reason;
      log?.(`${reason} (in ${options.cwd})`);
      controller.abort();
    };
    const cancelLimit = schedule(limit, () => interrupt(`${name} did not finish within ${limit / minute} minutes and was stopped`));
    let cancelGrace: (() => void) | undefined;
    const stopped = () => {
      if (network) interrupt(`${name} was stopped together with the work`);
      else cancelGrace = schedule(processLimits.stopGrace, () => interrupt(`${name} was stopped together with the work`));
    };
    if (stop?.aborted) stopped();
    else stop?.addEventListener("abort", stopped, { once: true });
    try {
      const result = await run(command, args, { ...options, signal: controller.signal, ...(log === undefined ? {} : { log }) });
      if (interrupted !== undefined && result.code !== 0) throw new InterruptedError(interrupted);
      return result;
    } finally {
      cancelLimit();
      cancelGrace?.();
      stop?.removeEventListener("abort", stopped);
    }
  };
}

export interface Git {
  readonly signal?: AbortSignal;
  run(args: readonly string[], cwd: string): Promise<RunResult>;
  must(args: readonly string[], cwd: string): Promise<string>;
}

export function createGit(run: ProcessRunner, environment: Readonly<Record<string, string>>, program = "git", signal?: AbortSignal): Git {
  const git: Git = {
    ...(signal === undefined ? {} : { signal }),
    run: (args, cwd) => run(program, args, { cwd, env: environment, ...(signal === undefined ? {} : { signal }) }),
    must: async (args, cwd) => {
      const result = await git.run(args, cwd);
      if (result.code !== 0) {
        const output = `${result.stderr}${result.stdout}`.trim();
        throw new GitError(`git ${args.join(" ")} failed${output === "" ? "" : `: ${output}`}`);
      }
      return result.stdout;
    },
  };
  return git;
}

export class Locks {
  private readonly tails = new Map<string, Promise<void>>();

  async with<T>(key: string, body: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const before = this.tails.get(key) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = before.then(() => mine);
    this.tails.set(key, tail);
    const forget = () => {
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    };
    if (!await turn(before, signal)) {
      release();
      void tail.then(forget);
      throw new InterruptedError("The work was stopped while it waited for other git work on this repository");
    }
    try {
      return await body();
    } finally {
      release();
      forget();
    }
  }
}

function turn(before: Promise<void>, signal: AbortSignal | undefined): Promise<boolean> {
  if (signal === undefined) return before.then(() => true);
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const abort = () => resolve(false);
    signal.addEventListener("abort", abort, { once: true });
    void before.then(() => {
      signal.removeEventListener("abort", abort);
      resolve(!signal.aborted);
    });
  });
}
