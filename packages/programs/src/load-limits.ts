import { availableParallelism, constants, setPriority } from "node:os";

export const testWorkersVariable = "SUPERAGENT2_MAX_TEST_WORKERS";

export interface LoadLimits {
  readonly lowPriority: boolean;
  readonly testWorkerPercent: number;
}

type Environment = Readonly<Record<string, string | undefined>>;

let current: LoadLimits | undefined;

export function applyLoadLimits(limits: LoadLimits | undefined): void {
  current = limits;
}

export function currentLoadLimits(): LoadLimits | undefined {
  return current;
}

export function testWorkerLimit(percent: number, cores: number = availableParallelism()): number {
  return Math.max(2, Math.floor(cores * percent / 100));
}

export function limitedEnvironment<T extends Environment>(environment: T, limits: LoadLimits | undefined = current, cores?: number): T | (T & Record<typeof testWorkersVariable, string>) {
  if (limits === undefined) return environment;
  return { ...environment, [testWorkersVariable]: String(testWorkerLimit(limits.testWorkerPercent, cores)) };
}

export type PrioritySetter = (pid: number, priority: number) => void;

export function lowerPriority(pid: number | undefined, limits: LoadLimits | undefined = current, set: PrioritySetter = setPriority): boolean {
  if (pid === undefined || limits?.lowPriority !== true) return false;
  try {
    set(pid, constants.priority.PRIORITY_BELOW_NORMAL);
    return true;
  } catch {
    return false;
  }
}
