import { constants, getPriority, setPriority } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { applyLoadLimits, limitedEnvironment, lowerPriority, testWorkerLimit, testWorkersVariable } from "./load-limits.js";
import { spawnLines } from "./process.js";

afterEach(() => applyLoadLimits(undefined));

describe("testWorkerLimit", () => {
  it("takes the share of the cores and keeps at least two", () => {
    expect(testWorkerLimit(25, 24)).toBe(6);
    expect(testWorkerLimit(25, 8)).toBe(2);
    expect(testWorkerLimit(25, 4)).toBe(2);
    expect(testWorkerLimit(1, 1)).toBe(2);
    expect(testWorkerLimit(100, 24)).toBe(24);
  });
});

describe("limitedEnvironment", () => {
  it("leaves the environment alone without limits and sets the test worker variable with them", () => {
    const base = { PATH: "x" };
    expect(limitedEnvironment(base, undefined)).toBe(base);
    expect(limitedEnvironment(base, { lowPriority: false, testWorkerPercent: 50 }, 16)).toEqual({ PATH: "x", [testWorkersVariable]: "8" });
  });
});

describe("lowerPriority", () => {
  it("asks for the below-normal class only when the limits ask for it", () => {
    const calls: [number, number][] = [];
    const record = (pid: number, priority: number) => { calls.push([pid, priority]); };
    expect(lowerPriority(10, { lowPriority: false, testWorkerPercent: 25 }, record)).toBe(false);
    expect(lowerPriority(undefined, { lowPriority: true, testWorkerPercent: 25 }, record)).toBe(false);
    expect(lowerPriority(10, undefined, record)).toBe(false);
    expect(calls).toEqual([]);
    expect(lowerPriority(10, { lowPriority: true, testWorkerPercent: 25 }, record)).toBe(true);
    expect(calls).toEqual([[10, 10]]);
  });

  it("survives a process that is already gone", () => {
    expect(lowerPriority(10, { lowPriority: true, testWorkerPercent: 25 }, () => { throw new Error("gone"); })).toBe(false);
  });
});

const probe = "const { getPriority } = require('node:os'); const { spawnSync } = require('node:child_process');"
  + "const inner = spawnSync(process.execPath, ['-e', 'console.log(require(\"node:os\").getPriority())'], { encoding: 'utf8' });"
  + "console.log(JSON.stringify({ own: getPriority(), inner: Number(inner.stdout), workers: process.env.SUPERAGENT2_MAX_TEST_WORKERS ?? null }));";

async function probeChild(): Promise<{ own: number; inner: number; workers: string | null }> {
  const messages: unknown[] = [];
  const child = spawnLines({ command: process.execPath, args: ["-e", probe] }, { cwd: process.cwd(), env: process.env, onMessage: (message) => messages.push(message) });
  await child.exited;
  return messages[0] as { own: number; inner: number; workers: string | null };
}

function atNormalPriority(): (() => void) | undefined {
  const before = getPriority();
  if (before < constants.priority.PRIORITY_BELOW_NORMAL) return () => undefined;
  try {
    setPriority(0, constants.priority.PRIORITY_NORMAL);
  } catch {
    return undefined;
  }
  return () => setPriority(0, before);
}

describe("spawnLines", () => {
  it("starts programs with below-normal priority that their own children inherit, and caps the test workers", async (context) => {
    const restore = atNormalPriority();
    if (restore === undefined) return context.skip();
    try {
      applyLoadLimits({ lowPriority: true, testWorkerPercent: 25 });
      const lowered = await probeChild();
      expect(lowered.own).toBe(constants.priority.PRIORITY_BELOW_NORMAL);
      expect(lowered.inner).toBe(constants.priority.PRIORITY_BELOW_NORMAL);
      expect(lowered.workers).toBe(String(testWorkerLimit(25)));
    } finally {
      restore();
    }
  });

  it("starts programs at the priority of their parent when no limits are applied", async () => {
    const plain = await probeChild();
    expect(plain.own).toBe(getPriority());
    expect(plain.inner).toBe(plain.own);
  });
});
