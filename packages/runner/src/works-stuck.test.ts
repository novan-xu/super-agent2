import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { claudeAdapter } from "@super-agent2/programs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { processLimits, type Schedule } from "./git.js";
import { scaffoldLocalProject } from "./local-project-scaffold.js";
import { taskPaths } from "./task.js";
import { ended, home, kinds, programs, remote, repository, scratch, sent, start, task, writingTask } from "./testing/works.js";
import { workPaths } from "./workplace.js";

let server: Server;
let sockets: Socket[];
let hung: string;
let reached: Promise<void>;

beforeEach(async () => {
  vi.stubEnv("NO_PROXY", "127.0.0.1");
  vi.stubEnv("no_proxy", "127.0.0.1");
  sockets = [];
  let connected: () => void = () => undefined;
  reached = new Promise<void>((resolve) => {
    connected = resolve;
  });
  server = createServer((socket) => {
    sockets.push(socket);
    socket.on("error", () => undefined);
    connected();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  hung = `http://127.0.0.1:${address.port}/repository.git`;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => server.close(resolve));
});

function controlledSchedule() {
  const timers: { readonly milliseconds: number; readonly action: () => void; cancelled: boolean }[] = [];
  const schedule: Schedule = (milliseconds, action) => {
    const timer = { milliseconds, action, cancelled: false };
    timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  const reach = (milliseconds: number) => {
    for (const timer of timers.filter((item) => item.milliseconds === milliseconds && !item.cancelled)) timer.action();
  };
  return { schedule, reach };
}

describe("a repository whose remote never answers", () => {
  it("ends the preparation with a reason at the limit and lets the next ticket proceed", async () => {
    const clock = controlledSchedule();
    let url = hung;
    const works = start({ remote: () => url, schedule: clock.schedule });
    works.receive({ type: "work.start", task: task(20) });
    await reached;
    works.receive({ type: "work.start", task: task(21) });
    url = remote;
    clock.reach(processLimits.clone);
    const last = await ended(20);
    expect(last).toMatchObject({ kind: "failed", failure: "prepare" });
    expect(last.kind === "failed" ? last.reason : "").toContain("did not finish within 60 minutes");
    const handle = await programs.prompted(1);
    expect(handle.options.workspace).toBe(workPaths(home, repository, 21).worktree);
  });

  it("stops the preparation at once and lets the next ticket proceed", async () => {
    let url = hung;
    const works = start({ remote: () => url, schedule: controlledSchedule().schedule });
    works.receive({ type: "work.start", task: task(22) });
    await reached;
    url = remote;
    works.receive({ type: "work.start", task: task(23) });
    works.receive({ type: "work.stop", ticket: 22, save: true, remove: false });
    expect(await ended(22)).toMatchObject({ kind: "stopped", saved: false });
    expect(kinds(22)).not.toContain("failed");
    await programs.prompted(1);
    expect(existsSync(workPaths(home, repository, 23).worktree)).toBe(true);
  });

  it("stops a ticket that is waiting behind another ticket's fetch", async () => {
    const works = start({ remote: () => hung, schedule: controlledSchedule().schedule });
    works.receive({ type: "work.start", task: task(24) });
    await reached;
    works.receive({ type: "work.start", task: task(25) });
    works.receive({ type: "work.stop", ticket: 25, save: false, remove: false });
    expect(await ended(25)).toMatchObject({ kind: "stopped" });
    expect(kinds(24)).toEqual(["phase:preparing"]);
  });

  it("gives way to a newer attempt at once and leaves no partial clone", async () => {
    let url = hung;
    const works = start({ remote: () => url, schedule: controlledSchedule().schedule });
    works.receive({ type: "work.start", task: task(26) });
    await reached;
    url = remote;
    works.receive({ type: "work.start", task: task(26, { attempt: 2 }) });
    const handle = await programs.prompted(1);
    expect(handle.options.workspace).toBe(workPaths(home, repository, 26).worktree);
    expect(kinds(26)).toEqual(["phase:preparing"]);
    expect(kinds(26, 2)).toContain("phase:prepared");
  });
});

describe("a damaged work record", () => {
  async function localWork() {
    const path = join(realpathSync(scratch), "Projects", "rhino");
    mkdirSync(join(path, ".."), { recursive: true });
    const result = await scaffoldLocalProject({ id: "local:rhino", name: "Rhino flows", path, workstreams: [{ id: "work", name: "Work", path: "W" }] }, { platform: process.platform });
    expect(result).toMatchObject({ state: "created" });
    const first = start();
    first.receive({ type: "work.task", task: writingTask(70, { engine: "claude", model: "opus", title: "Export", localProject: { id: "local:rhino", path } }) });
    await programs.prompted(1);
    await first.close();
    return { path, lock: join(path, ".superagent2", "locks", "work.lock"), folder: taskPaths(home, 70).folder };
  }

  it.each([
    { name: "is not JSON", damage: () => "{\"title\": \"secret words", salvage: false },
    { name: "has an unexpected shape", damage: (text: string) => JSON.stringify({ ...JSON.parse(text), engine: "secret words" }), salvage: true },
  ])("is logged and still releases the local project's lock on removal when it $name", async ({ damage, salvage }) => {
    const { path, lock, folder } = await localWork();
    const record = join(folder, "work.json");
    writeFileSync(record, damage(readFileSync(record, "utf8")));
    if (salvage) rmSync(join(folder, "local-run.json"));
    const lines: string[] = [];
    const again = start({ log: (line) => lines.push(line) });
    expect(again.held()).toEqual([]);
    expect(lines).toEqual([expect.stringContaining(`Could not read the work record ${record} of ticket 70`)]);
    expect(lines.join()).not.toContain("secret words");
    expect(existsSync(lock)).toBe(true);
    again.receive({ type: "work.stop", ticket: 70, save: false, remove: true });
    await again.idle();
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(folder)).toBe(false);
    expect(readdirSync(join(path, "W", "02_outputs", "runs"))).toHaveLength(1);
  });
});

describe("a worker process that does not die", () => {
  it("still reports the ticket's result, logs the surviving PID and keeps it for the next cleanup", async () => {
    const stubborn = join(scratch, "stubborn.mjs");
    writeFileSync(stubborn, "process.stdin.resume();\nsetInterval(() => undefined, 1000);\n");
    const lines: string[] = [];
    const ledger: number[] = [];
    const removed: number[] = [];
    const works = start({
      adapters: (_engine, settings) => claudeAdapter({ ...settings, program: stubborn }),
      ledger: { add: (pid) => ledger.push(pid), remove: (pid) => removed.push(pid), cleanup: async () => [] },
      log: (line) => lines.push(line),
      termination: { kill: async () => undefined, wait: async () => undefined },
    });
    works.receive({ type: "work.start", task: task(27, { engine: "claude", model: "claude-haiku-5-5" }) });
    await sent.until(() => kinds(27).includes("phase:turn"));
    const pid = ledger[0]!;
    try {
      works.receive({ type: "work.stop", ticket: 27, save: false, remove: false });
      expect(await ended(27)).toMatchObject({ kind: "stopped" });
      expect(lines).toContainEqual(expect.stringContaining(`Process ${pid} is still running after two kill attempts`));
      expect(removed).toEqual([]);
    } finally {
      process.kill(pid, "SIGKILL");
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 10_000 });
    }
  });
});
