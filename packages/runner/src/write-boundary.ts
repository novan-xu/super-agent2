import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, resolve } from "node:path";
import type { WorkEngine } from "@super-agent2/protocol";
import { invocationOf, probeCodexSandbox, type WriteBoundary, type WriteEnforcement } from "@super-agent2/programs";
import { z } from "zod";
import type { ProcessRunner } from "./git.js";
import type { WorkPaths } from "./workplace.js";

export type SandboxProbe = (program: string, environment: Readonly<Record<string, string | undefined>>, projectRoot: string) => Promise<boolean>;

export function localWriteRoots(paths: WorkPaths, temp: string = tmpdir(), project: readonly string[] = [paths.worktree]): string[] {
  const roots = [...project, paths.folder, paths.artifacts?.path, temp].filter((root): root is string => root !== undefined && root !== "").map((root) => resolve(root));
  return roots.filter((root, index) => roots.findIndex((other) => other.toLowerCase() === root.toLowerCase()) === index);
}

export function writeEnforcement(engine: WorkEngine, codexSandbox: boolean): WriteEnforcement {
  switch (engine) {
    case "codex":
      return codexSandbox ? "sandbox" : "check";
    case "claude":
      return "hook";
    default:
      return "check";
  }
}

const engineNames: Readonly<Record<WorkEngine, string>> = { codex: "Codex", claude: "Claude Code", dsh: "dsh", antigravity: "Antigravity" };

export function boundaryNote(engine: WorkEngine, boundary: WriteBoundary): string {
  const roots = boundary.writeRoots.join(", ");
  switch (boundary.enforcement) {
    case "sandbox":
      return `Write boundary: sandbox; ${engineNames[engine]} runs in its workspace-write sandbox, writable only in ${roots}`;
    case "hook":
      return `Write boundary: hook; ${engineNames[engine]}'s PreToolUse hook refuses file tool writes and obvious shell writes outside ${roots}`;
    case "check":
      return engine === "codex"
        ? `Write boundary: check only; Codex's sandbox did not pass the probe on this machine, so the run check after the hand-back is the only enforcement (allowed: ${roots})`
        : `Write boundary: check only; ${engineNames[engine]} has no write restriction the runner can set, so the run check after the hand-back is the only enforcement (allowed: ${roots})`;
  }
}

const ProbeCache = z.record(z.string(), z.object({ version: z.string(), sandbox: z.boolean() }));

export function probeCachePath(home: string): string {
  return join(home, "write-boundary.json");
}

function readCache(path: string): z.infer<typeof ProbeCache> {
  try {
    return ProbeCache.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return {};
  }
}

export function probeFolder(projectRoot: string): string {
  return join(projectRoot, ".superagent2");
}

export function cachedSandboxProbe(home: string, run: ProcessRunner, probe: SandboxProbe = (program, environment, projectRoot) => probeCodexSandbox({ program, environment }, join(home, "probes"), probeFolder(projectRoot))): SandboxProbe {
  const path = probeCachePath(home);
  return async (program, environment, projectRoot) => {
    const invocation = invocationOf(program, ["--version"]);
    const clean = Object.fromEntries(Object.entries(environment).filter((entry): entry is [string, string] => entry[1] !== undefined));
    const version = await run(invocation.command, invocation.args, { cwd: home, env: clean });
    if (version.code !== 0) {
      return false;
    }
    const key = version.stdout.trim();
    const entry = `${program} on ${parse(resolve(projectRoot)).root}`;
    const cached = readCache(path)[entry];
    if (cached !== undefined && cached.version === key) {
      return cached.sandbox;
    }
    const sandbox = await probe(program, environment, projectRoot);
    mkdirSync(home, { recursive: true });
    writeFileSync(path, `${JSON.stringify({ ...readCache(path), [entry]: { version: key, sandbox } }, null, 2)}\n`);
    return sandbox;
  };
}
