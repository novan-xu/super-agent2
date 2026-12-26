import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { type ProgramId, programIsConfigured, type ProgramReport } from "@super-agent2/protocol";
import type { ProgramProbe } from "./programs.js";

export const doubtHoldMilliseconds = 30 * 60 * 1000;
export const retryBaseMilliseconds = 60 * 1000;
export const retryLongestMilliseconds = 15 * 60 * 1000;
export const signInRecheckMilliseconds = 5 * 60 * 1000;

export interface Settled {
  readonly programs: ProgramReport[];
  readonly problems: string[];
  readonly kept: ProgramId[];
  readonly retry: boolean;
}

export function settlePrograms(
  previous: readonly ProgramReport[],
  probes: readonly ProgramProbe[],
  doubtedSince: Map<ProgramId, number>,
  now: number,
  hold = doubtHoldMilliseconds,
): Settled {
  const problems: string[] = [];
  const kept: ProgramId[] = [];
  const programs = probes.map(({ report, doubt }) => {
    const prior = previous.find((entry) => entry.id === report.id);
    const carried = prior?.update !== undefined && prior.installed && report.installed && prior.path === report.path ? { ...report, update: prior.update } : report;
    if (doubt === null) {
      doubtedSince.delete(report.id);
      return carried;
    }
    const since = doubtedSince.get(report.id) ?? now;
    doubtedSince.set(report.id, since);
    const keep = prior !== undefined && programIsConfigured(prior) && (report.path === null || report.path === prior.path) && now - since < hold;
    if (keep) {
      kept.push(report.id);
      problems.push(`${report.id}: ${doubt}; kept the result from before while retrying`);
      return prior;
    }
    problems.push(`${report.id}: ${doubt}`);
    return carried;
  });
  return { programs, problems, kept, retry: problems.length > 0 || !programs.some(programIsConfigured) };
}

export function signedOutPrograms(programs: readonly ProgramReport[]): ProgramId[] {
  return programs.filter((program) => program.installed && program.signedIn === false).map((program) => program.id);
}

export function signedInAgain(programs: readonly ProgramReport[], probes: readonly ProgramProbe[]): ProgramReport[] {
  return probes
    .filter(({ report, doubt }) => doubt === null && programIsConfigured(report) && report.models.length > 0 && signedOutPrograms(programs).includes(report.id))
    .map(({ report }) => {
      const update = programs.find((entry) => entry.id === report.id && entry.path === report.path)?.update;
      return update === undefined ? report : { ...report, update };
    });
}

export function retryDelay(attempt: number, base = retryBaseMilliseconds, longest = retryLongestMilliseconds): number {
  return Math.min(longest, base * 2 ** Math.min(attempt, 16));
}

export function describeProbe(probe: ProgramProbe): string {
  const { report } = probe;
  const took = `${(probe.milliseconds / 1000).toFixed(1)} s`;
  if (!report.installed) return `${report.id}: ${report.problem === null ? "not installed" : `failed (${report.problem})`}, ${took}`;
  const account = report.signedIn === undefined ? "" : report.signedIn ? ", signed in" : ", not signed in";
  const problem = report.problem === null ? "" : `, problem: ${report.problem}`;
  return `${report.id}: ${report.version ?? "version unknown"} at ${report.path ?? "?"}${account}, ${report.models.length} models from ${report.source}${problem}, ${took}`;
}

export interface ProbeLog {
  write(line: string): void;
}

export const probeLogLimit = 2 * 1024 * 1024;

export function createProbeLog(path: string, limit = probeLogLimit, now: () => number = Date.now): ProbeLog {
  return {
    write: (line) => {
      try {
        mkdirSync(dirname(path), { recursive: true });
        let size = 0;
        try {
          size = statSync(path).size;
        } catch {
          size = 0;
        }
        if (size > limit) renameSync(path, path.replace(/(\.log)?$/, ".1.log"));
        appendFileSync(path, `${new Date(now()).toISOString()} ${line}\n`);
      } catch {
        return;
      }
    },
  };
}
