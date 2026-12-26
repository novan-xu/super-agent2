import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { limitedEnvironment, lowerPriority } from "./load-limits.js";
import { endProcess, type Termination } from "./tree.js";

export interface Invocation {
  readonly command: string;
  readonly args: readonly string[];
}

export function npmShimTarget(shim: string, text: string): string | undefined {
  const match = /"%dp0%\\([^"]+\.[cm]?js)"/i.exec(text);
  return match?.[1] === undefined ? undefined : join(dirname(shim), match[1]);
}

function shimTarget(program: string): string | undefined {
  if (!/\.cmd$/i.test(program)) {
    return undefined;
  }
  try {
    return npmShimTarget(program, readFileSync(program, "utf8"));
  } catch {
    return undefined;
  }
}

export function invocationOf(program: string, args: readonly string[]): Invocation {
  if (/\.[cm]?js$/i.test(program)) {
    return { command: process.execPath, args: [program, ...args] };
  }
  const target = shimTarget(program);
  if (target !== undefined) {
    return { command: process.execPath, args: [target, ...args] };
  }
  return { command: program, args };
}

export interface Exit {
  readonly code: number | null;
  readonly signal: string | null;
}

export interface LineProcess {
  write(value: unknown): void;
  end(): void;
  kill(): void;
  alive(): boolean;
  stderr(): string;
  readonly pid: number | undefined;
  readonly exited: Promise<Exit>;
}

export interface SpawnOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly onMessage: (message: unknown) => void;
  readonly tree?: boolean;
  readonly termination?: Termination | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

const stderrLimit = 4_000;

const drainMilliseconds = 1_000;

export function spawnLines(invocation: Invocation, options: SpawnOptions): LineProcess {
  let child: ChildProcessWithoutNullStreams;
  let tail = "";
  let alive = true;
  let resolveExit: (exit: Exit) => void = () => undefined;
  const exited = new Promise<Exit>((resolve) => {
    resolveExit = resolve;
  });
  try {
    child = spawn(invocation.command, [...invocation.args], {
      cwd: options.cwd,
      env: limitedEnvironment(options.env),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: options.tree === true && process.platform !== "win32",
    });
  } catch (error) {
    alive = false;
    tail = error instanceof Error ? error.message : String(error);
    resolveExit({ code: null, signal: null });
    return {
      write: () => undefined,
      end: () => undefined,
      kill: () => undefined,
      alive: () => false,
      stderr: () => tail,
      pid: undefined,
      exited,
    };
  }
  lowerPriority(child.pid);
  child.on("error", (error) => {
    tail = `${tail}${error.message}\n`.slice(-stderrLimit);
    if (alive) {
      alive = false;
      resolveExit({ code: null, signal: null });
    }
  });
  child.on("exit", (code, signal) => {
    if (!alive) {
      return;
    }
    alive = false;
    const settle = () => {
      clearTimeout(drain);
      resolveExit({ code, signal });
    };
    const drain = setTimeout(settle, drainMilliseconds);
    child.once("close", settle);
  });
  child.stdin.on("error", () => undefined);
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    tail = (tail + chunk).slice(-stderrLimit);
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY });
  lines.on("line", (line) => {
    const text = line.trim();
    if (text === "") {
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    options.onMessage(message);
  });
  let ending = false;
  const end = (pid: number) => {
    if (ending) return;
    ending = true;
    const tree = options.tree === true;
    const kill = options.termination?.kill ?? (tree ? undefined : async () => { child.kill("SIGKILL"); });
    void endProcess(pid, exited, { ...options.termination, ...(kill === undefined ? {} : { kill }), ...(options.log === undefined ? {} : { log: options.log }) }).then((ended) => {
      ending = false;
      if (ended || !alive) return;
      alive = false;
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      resolveExit({ code: null, signal: null });
    });
  };
  return {
    write: (value) => {
      if (alive && child.stdin.writable) {
        child.stdin.write(`${JSON.stringify(value)}\n`);
      }
    },
    end: () => {
      if (child.stdin.writable) {
        child.stdin.end();
      }
    },
    kill: () => {
      if (child.pid !== undefined && (alive || options.tree === true)) {
        end(child.pid);
      }
    },
    alive: () => alive,
    stderr: () => tail.trim(),
    pid: child.pid,
    exited,
  };
}

export function exitReason(name: string, exit: Exit, stderr: string): string {
  const how = exit.signal !== null ? `signal ${exit.signal}` : exit.code === null ? "an error" : `code ${exit.code}`;
  return stderr === "" ? `${name} exited with ${how}` : `${name} exited with ${how}: ${stderr}`;
}
