import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { LocalProjectProblem, LocalProjectReach, LocalProjectTarget } from "@super-agent2/protocol";
import { absoluteOn } from "./storage.js";

export type PathProbe = (path: string) => Promise<LocalProjectProblem | undefined>;

const probeFile = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./local-project-probe.ts" : "./local-project-probe.js", import.meta.url));

const problems: Readonly<Record<number, LocalProjectProblem>> = { 2: "not-found", 3: "not-directory", 4: "not-readable", 5: "not-writable" };

export function systemPathProbe(limit = 5000): PathProbe {
  return (path) => new Promise((resolve) => {
    const child = spawn(process.execPath, [probeFile, path], { stdio: "ignore", windowsHide: true });
    const timer = limit > 0 ? setTimeout(() => {
      child.kill("SIGKILL");
      resolve("unreachable");
    }, limit) : undefined;
    const finish = (problem: LocalProjectProblem | undefined) => {
      clearTimeout(timer);
      resolve(problem);
    };
    child.unref();
    child.once("error", () => finish("unreachable"));
    child.once("exit", (code) => finish(code === 0 ? undefined : problems[code ?? -1] ?? "unreachable"));
  });
}

export interface LocalProjectReachOptions {
  readonly platform: NodeJS.Platform;
  readonly probe: PathProbe;
  readonly changed: () => void;
  readonly log?: (line: string) => void;
}

export interface LocalProjectReaches {
  set(targets: readonly LocalProjectTarget[]): Promise<void>;
  refresh(): Promise<void>;
  report(): LocalProjectReach[];
}

export async function reachOf(target: LocalProjectTarget, platform: NodeJS.Platform, probe: PathProbe): Promise<LocalProjectReach> {
  const problem = absoluteOn(platform, target.path) ? await probe(target.path) : "not-absolute";
  return { id: target.id, path: target.path, reachable: problem === undefined, ...(problem === undefined ? {} : { problem }) };
}

export function createLocalProjectReaches(options: LocalProjectReachOptions): LocalProjectReaches {
  let targets: readonly LocalProjectTarget[] = [];
  let reaches: LocalProjectReach[] = [];
  let reading = 0;
  const refresh = async (): Promise<void> => {
    const current = ++reading;
    const asked = targets;
    const read = await Promise.all(asked.map((target) => reachOf(target, options.platform, options.probe)));
    if (current !== reading) return;
    if (JSON.stringify(read) === JSON.stringify(reaches)) return;
    const before = new Map(reaches.map((reach) => [`${reach.id}\n${reach.path}`, reach.reachable]));
    for (const reach of read) {
      if (before.get(`${reach.id}\n${reach.path}`) !== reach.reachable) {
        options.log?.(`Local project ${reach.id} at ${reach.path} is ${reach.reachable ? "reachable" : `not reachable (${reach.problem ?? "unknown"})`}`);
      }
    }
    reaches = read;
    options.changed();
  };
  return {
    set: (next) => {
      targets = [...next];
      const kept = reaches.filter((reach) => targets.some((target) => target.id === reach.id && target.path === reach.path));
      if (kept.length !== reaches.length) {
        reaches = kept;
        options.changed();
      }
      return refresh();
    },
    refresh,
    report: () => reaches,
  };
}
