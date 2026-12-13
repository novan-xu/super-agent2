import { FlowRunPlan } from "@super-agent2/protocol";
import { expect, it, vi } from "vitest";
import { readClosedIssuesWith } from "./handback.js";
import { ended, events, programs, sent, start, summary, task, writeOutput, writingTask } from "./testing/works.js";

it("holds the worker process until the new Pen version starts and reopens the session", async () => {
  const starting = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const works = start({ pen: () => ({
    version: async () => "2.0.1", running: async () => "2.0.1",
    latest: async () => ({ version: "2.0.3", file: "Pen.zip", sha512: "" }),
    stage: async () => ({ apply: async () => {}, clean: async () => {}, rollback: async () => {} }),
    documents: async () => ["design.pen"], quit: async () => {},
    start: async (version, files) => {
      starting.resolve();
      expect(version).toBe("2.0.3");
      expect(files).toEqual(["design.pen"]);
      await ready.promise;
    },
  }) });
  works.receive({ type: "work.start", task: task(10, { pen: true }) });
  await starting.promise;
  expect(programs.handles).toHaveLength(0);
  ready.resolve();
  await works.idle();
  expect(programs.last().prompts[0]).toContain("Pen 2.0.3 is running");
});

it("leaves unrelated work alone and fails preparation before opening a marked flow", async () => {
  const pen = vi.fn(() => { throw new Error("请保存文档"); });
  const works = start({ pen });
  works.receive({ type: "work.task", task: writingTask(11) });
  await works.idle();
  expect(pen).not.toHaveBeenCalled();
  const flow = FlowRunPlan.parse({ flow: "00000000-0000-4000-8000-000000000001", revision: 1, project: null,
    definition: { title: "Design", graph: { edges: [], nodes: [{ id: "draw", kind: "agent", title: "Draw", prompt: "Draw it", requirements: ["pen"], inputs: [], outputs: [] }] } } });
  works.receive({ type: "work.task", task: writingTask(12, { flow }) });
  await works.idle();
  expect(await ended(12)).toMatchObject({ kind: "failed", failure: "prepare", report: { zh: expect.stringContaining("请保存文档") } });
  expect(programs.handles).toHaveLength(1);
});

it("includes the offline fallback in both the light task brief and its report", async () => {
  const works = start({ pen: () => ({
    version: async () => "2.0.1", running: async () => "2.0.1",
    latest: async () => undefined, documents: vi.fn(), stage: vi.fn(), quit: vi.fn(), start: vi.fn(),
  }) });
  works.receive({ type: "work.task", task: writingTask(13, { light: true, task: "Open design.pen." }) });
  await works.idle();
  const handle = programs.last();
  expect(handle.prompts[0]).toContain("Using Pen 2.0.1");
  writeOutput(13, { "done.txt": "Ready" }, { report: summary, text: "done.txt" });
  handle.emit({ type: "turn.finished", outcome: "completed" });
  expect(await ended(13)).toMatchObject({ kind: "delivered", report: { zh: expect.stringContaining("无法确认 Pen 最新版本") } });
});

it("rechecks open issue bodies at launch for edits since filing", async () => {
  const pen = vi.fn(() => { throw new Error("Pen unavailable"); });
  const readClosedIssues = readClosedIssuesWith(async (_command, args) => {
    expect(args).toContain("state,body");
    return { code: 0, stdout: JSON.stringify({ state: "OPEN", body: "Use Pen.app." }), stderr: "" };
  }, "gh");
  const works = start({ pen, readClosedIssues });
  works.receive({ type: "work.start", task: task(14) });
  await works.idle();
  expect(await ended(14)).toMatchObject({ kind: "failed", failure: "prepare", reason: "Pen unavailable" });
  expect(programs.handles).toHaveLength(0);
});

it("releases Pen only after a stopped worker has closed", async () => {
  let version = "2.0.1";
  let latest = version;
  const quit = vi.fn(async () => { expect(programs.handles[0]?.closed).toBe(true); });
  const works = start({ pen: () => ({
    version: async () => version, running: async () => version,
    latest: async () => ({ version: latest, file: "Pen.zip", sha512: "" }),
    stage: async () => ({ apply: async () => { version = latest; }, clean: async () => {}, rollback: async () => {} }),
    documents: async () => [], quit, start: async () => {},
  }) });
  works.receive({ type: "work.task", task: writingTask(15, { pen: true }) });
  await works.idle();
  latest = "2.0.3";
  works.receive({ type: "work.task", task: writingTask(16, { pen: true }) });
  await sent.until(() => events(16).some(({ event }) => event.kind === "phase" && event.detail.startsWith("Waiting for other Pen workers")));
  expect(quit).not.toHaveBeenCalled();
  expect(programs.handles).toHaveLength(1);
  works.receive({ type: "work.stop", ticket: 15, save: false, remove: false });
  await works.idle();
  expect(quit).toHaveBeenCalledOnce();
  expect(programs.last().prompts[0]).toContain("Pen 2.0.3");
});
