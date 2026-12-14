import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunnerToHub } from "@super-agent2/protocol";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { runnerFiles, formatSettings } from "./config.js";
import type { LinkSocketEvents } from "./link.js";
import { startRunnerService, type RunnerService } from "./service.js";
import { taskPaths } from "./task.js";
import { home, programs, sent, start, summary, writeOutput, writingTask } from "./testing/works.js";

const Reply = z.object({
  ok: z.boolean(),
  jobs: z.array(z.object({ id: z.string(), title: z.string() })),
  lease: z.object({ generation: z.uuid(), state: z.string() }).nullable(),
});
let runner: RunnerService | undefined;
afterEach(async () => { await runner?.close(); runner = undefined; });

it("reports the USB device and defers a stale assignment before opening a worker", async () => {
  const files = runnerFiles(home);
  mkdirSync(home, { recursive: true });
  writeFileSync(files.settings, formatSettings({ SUPERAGENT2_HUB: "http://localhost:1234", MACHINE_NAME: "mini", ACCESS_CLIENT_ID: "id", ACCESS_CLIENT_SECRET: "secret", RUNNER_TOKEN: "a".repeat(43) }));
  let hub!: LinkSocketEvents;
  const device = { serial: "abc", model: "Nothing", state: "device" } as const;
  let connected = true;
  runner = await startRunnerService({
    files, platform: "darwin", environment: { SUPERAGENT2_PROGRAM_AUTO_UPDATE: "0" }, log: () => undefined,
    prober: { find: () => undefined, capture: async () => "" },
    probePhones: async () => connected ? [device] : [],
    work: { adapters: programs.factory, findProgram: (name) => `/programs/${name}` },
    connect: (_url, _headers, events) => {
      hub = events;
      return { send: (raw) => sent.push(RunnerToHub.parse(JSON.parse(raw))), terminate: () => undefined, close: () => undefined };
    },
  });
  if (!runner) throw new Error("Runner did not start");
  await runner.probed;
  hub.open();
  hub.message(JSON.stringify({ type: "welcome", protocol: 1, name: "mini" }));
  const reported = () => sent.items.flatMap((msg) => msg.type === "report" ? [msg.machine.phones] : []).at(-1);
  expect(reported()).toEqual([device]);
  const assign = () => hub.message(JSON.stringify({ type: "work.task", task: { ...writingTask(42), phoneSerial: device.serial } }));
  connected = false;
  assign();
  await runner.works.idle();
  expect(reported()).toEqual([]);
  expect(sent.items).toContainEqual({ type: "work.deferred", ticket: 42, attempt: 1 });
  expect(runner.works.busy()).toBe(0);
  connected = true;
  assign();
  expect((await programs.prompted(1)).settings.environment.ANDROID_SERIAL).toBe("abc");
  expect(reported()).toEqual([device]);
});

it.each(["wait", "stop", "unplug"])("arbitrates both assignment orderings and holds the next slot when the owner chooses %s", async (choice) => {
  const files = runnerFiles(home);
  mkdirSync(home, { recursive: true });
  writeFileSync(files.settings, formatSettings({ SUPERAGENT2_HUB: "http://localhost:1234", MACHINE_NAME: "phone", ACCESS_CLIENT_ID: "id", ACCESS_CLIENT_SECRET: "secret", RUNNER_TOKEN: "a".repeat(43) }));
  let hub!: LinkSocketEvents;
  let rpc!: (request: unknown) => z.infer<typeof Reply>;
  let gone = false;
  runner = await startRunnerService({
    files, platform: "android", environment: { SUPERAGENT2_PROGRAM_AUTO_UPDATE: "0" }, log: () => undefined,
    prober: { find: () => undefined, capture: async () => "" },
    phone: {
      groups: { identify: (pgid) => ({ pgid, started: "10", boot: "test", marker: "d37bf475-55b6-466b-b12f-5c499b7af550" }), alive: () => !gone, reap: () => gone },
      listen: async (_path, handle) => { rpc = (request) => Reply.parse(handle(request)); return async () => undefined; },
    },
    work: { adapters: programs.factory, findProgram: (name) => `/programs/${name}` },
    connect: (_url, _headers, events) => {
      hub = events;
      return { send: (raw) => sent.push(RunnerToHub.parse(JSON.parse(raw))), terminate: () => undefined, close: () => undefined };
    },
  });
  if (!runner) throw new Error("Runner did not start");
  hub.open();
  hub.message(JSON.stringify({ type: "welcome", protocol: 1, name: "phone" }));
  const free = () => sent.items.flatMap((msg) => msg.type === "report" ? [msg.machine.slots.free] : []).at(-1);
  const assign = () => hub.message(JSON.stringify({ type: "work.task", task: writingTask(42) }));
  const local = { op: "acquire", holder: "chat", pgid: 42 };
  const first = rpc(local).lease!;
  expect(free()).toBe(0);
  assign();
  expect(runner.works.jobs()).toEqual([]);
  expect(sent.items).toContainEqual({ type: "work.deferred", ticket: 42, attempt: 1 });
  rpc({ op: "travel", on: true });
  gone = true;
  rpc({ op: "release", generation: first.generation });
  expect(free()).toBe(0);
  assign();
  expect(runner.works.jobs()).toEqual([]);
  rpc({ op: "travel", on: false });
  expect(free()).toBe(1);
  assign();
  gone = false;
  const job = { id: "42:1", title: writingTask(42).title };
  expect(rpc(local)).toMatchObject({ ok: false, jobs: [job] });
  if (choice === "unplug") {
    rpc({ op: "power", external: false });
    expect(sent.items.at(-1)).toMatchObject({ type: "report", machine: { phoneAdmission: "battery", slots: { free: 0 } } });
    expect(runner.link.connected()).toBe(true);
  }
  const waiting = rpc({ ...local, op: "wait" }).lease!;
  expect(waiting.state).toBe("waiting");
  hub.message(JSON.stringify({ type: "work.task", task: writingTask(43) }));
  expect(sent.items).toContainEqual({ type: "work.deferred", ticket: 43, attempt: 1 });
  const handle = await programs.prompted(1);
  expect(rpc({ op: "stopRemote", jobId: "42:2", generation: waiting.generation }).ok).toBe(false);
  expect(handle.closed).toBe(false);
  if (choice === "unplug") {
    expect(rpc({ op: "stopRemote", jobId: job.id, generation: waiting.generation }).ok).toBe(false);
    expect(handle.closed).toBe(false);
  }
  if (choice !== "stop") {
    writeOutput(42, { "result.txt": "Hello, world." }, { text: "result.txt", report: summary });
    handle.emit({ type: "turn.finished", outcome: "completed" });
    await runner.works.idle();
    expect(sent.items).toContainEqual(expect.objectContaining({ ticket: 42, event: expect.objectContaining({ kind: "delivered", outcome: "done" }) }));
    expect(rpc({ op: "renew", generation: waiting.generation })).toMatchObject({ lease: { state: "active" }, jobs: [] });
    expect(free()).toBe(0);
    if (choice === "unplug") {
      expect(sent.items.at(-1)).toEqual({ type: "phone.disconnect" });
      hub.message(JSON.stringify({ type: "work.file", ticket: 42, attempt: 1, name: "result.txt", offset: 0, length: 13 }));
      await runner.works.idle();
      expect(sent.items.at(-1)).toMatchObject({ type: "work.file.part", data: Buffer.from("Hello, world.").toString("base64") });
      hub.close(1000, "on battery");
      expect(runner.link.connected()).toBe(false);
      rpc({ op: "power", external: true });
      hub.open();
      expect(sent.items.at(-1)).toMatchObject({ type: "hello", machine: { phoneAdmission: "local", slots: { free: 0 } } });
    }
    return;
  }
  let finish!: () => void;
  handle.close = () => new Promise<void>((resolve) => { finish = resolve; });
  expect(rpc({ op: "stopRemote", jobId: job.id, generation: waiting.generation })).toMatchObject({ ok: true, lease: { state: "waiting" } });
  expect(free()).toBe(0);
  finish();
  await runner.works.idle();
  expect(rpc({ op: "renew", generation: waiting.generation })).toMatchObject({ lease: { state: "active" }, jobs: [] });
  expect(free()).toBe(0);
  const failure = { type: "work.event", ticket: 42, attempt: 1, event: { kind: "failed", failure: "program", reason: "Stopped by the owner on the phone to use it locally" } };
  expect(sent.items).toContainEqual(expect.objectContaining(failure));
  sent.items.length = 0;
  hub.message(JSON.stringify({ type: "work.sync", ticket: 42, attempt: 1, after: 0 }));
  expect(sent.items).toContainEqual(expect.objectContaining(failure));
});

it.each([false, true])("recovers an interrupted owner stop exactly once (failure already journaled: %s)", async (journaled) => {
  const worker = start();
  worker.receive({ type: "work.task", task: writingTask(81) });
  const handle = await programs.prompted(1);
  let finish!: () => void;
  handle.close = () => new Promise<void>((resolve) => { finish = resolve; });
  expect(worker.stopOnPhone("81:1")).toBe(true);
  const folder = taskPaths(home, 81).folder;
  const record = join(folder, "work.json");
  const log = join(folder, "events-1.jsonl");
  const pending = readFileSync(record);
  const beforeFailure = readFileSync(log);
  finish();
  await worker.idle();
  await worker.close();
  writeFileSync(record, pending);
  if (!journaled) writeFileSync(log, beforeFailure);
  const recovered = start();
  await recovered.idle();
  sent.items.length = 0;
  recovered.receive({ type: "work.sync", ticket: 81, attempt: 1, after: 0 });
  expect(sent.items.filter((m) => m.type === "work.event" && m.event.kind === "failed")).toHaveLength(1);
  expect(recovered.held()).toMatchObject([{ ticket: 81, ended: true, live: false }]);
  expect(programs.handles).toHaveLength(1);
});
