import { describe, expect, it } from "vitest";
import { createGit, InterruptedError, limitProcesses, Locks, processLimits, type ProcessRunner, type RunResult, type Schedule } from "./git.js";
import { defaultCommandRunner } from "./local-project-check.js";

function hanging() {
  const started: string[] = [];
  const timers = new Map<number, () => void>();
  const run: ProcessRunner = (_command, args, options) =>
    new Promise<RunResult>((resolve) => {
      started.push(args.join(" "));
      options.signal?.addEventListener("abort", () => resolve({ code: null, stdout: "", stderr: "" }), { once: true });
    });
  const schedule: Schedule = (milliseconds, action) => {
    timers.set(milliseconds, action);
    return () => timers.delete(milliseconds);
  };
  return { started, timers, run: limitProcesses(run, schedule) };
}

describe("the limits on the runner's processes", () => {
  it.each([
    { args: ["fetch", "--prune", "origin"], limit: processLimits.network },
    { args: ["ls-remote", "--symref", "url", "HEAD"], limit: processLimits.network },
    { args: ["clone", "url", "folder"], limit: processLimits.clone },
    { args: ["status", "--porcelain"], limit: processLimits.git },
  ])("stops git $args.0 at its limit instead of treating it as an answer", async ({ args, limit }) => {
    const { run, timers } = hanging();
    const result = createGit(run, {}).run(args, ".");
    timers.get(limit)!();
    await expect(result).rejects.toThrow(InterruptedError);
    await expect(result).rejects.toThrow(`git ${args.join(" ")} did not finish within ${limit / 60_000} minutes`);
  });

  it("gives a local command some time after a stop and starts no network command", async () => {
    const { run, timers, started } = hanging();
    const controller = new AbortController();
    const git = createGit(run, {}, "git", controller.signal);
    const local = git.run(["switch", "main"], ".");
    controller.abort();
    timers.get(processLimits.stopGrace)!();
    await expect(local).rejects.toThrow("git switch main was stopped together with the work");
    await expect(git.run(["fetch", "origin"], ".")).rejects.toThrow("was not started");
    expect(started).toEqual(["switch main"]);
  });

  it("lets a stopped waiter leave without letting the next one overtake the holder", async () => {
    const locks = new Locks();
    const order: string[] = [];
    let release: () => void = () => undefined;
    const holder = locks.with("repository", () => new Promise<void>((resolve) => {
      release = () => {
        order.push("holder");
        resolve();
      };
    }));
    const controller = new AbortController();
    const stopped = locks.with("repository", async () => order.push("stopped"), controller.signal);
    controller.abort();
    await expect(stopped).rejects.toThrow(InterruptedError);
    const next = locks.with("repository", async () => order.push("next"));
    release();
    await Promise.all([holder, next]);
    expect(order).toEqual(["holder", "next"]);
  });

  it("stops a project check command together with the work", async () => {
    const controller = new AbortController();
    const command = process.platform === "win32" ? "Start-Sleep -Seconds 600" : "sleep 600";
    const outcome = defaultCommandRunner(command, process.cwd(), process.env as Record<string, string>, controller.signal);
    controller.abort();
    expect(await outcome).toMatchObject({ code: null, output: expect.stringContaining("The command was stopped") });
  });
});
