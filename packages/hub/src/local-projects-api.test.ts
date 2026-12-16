import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HubToRunner, type LocalProject, type LocalProjectReach, type MachineReport, protocolVersion, startingEngineTable } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BrainLink } from "./conversations.js";
import type { Hub } from "./hub.js";
import type { RunnerLink } from "./runners.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { requestBrainTool } from "./testing/brain-tools.js";
import { startTestHub } from "./testing/http.js";

const path = "V:\\Engineering\\Rhino flows";
const writing = {
  title: { en: "Export the drawings", zh: "导出图纸" },
  summary: { en: "Export the latest drawings", zh: "导出最新图纸" },
  task: "Export the latest drawings from the project folder.",
  kind: "operation",
  reason: { en: "A routine export", zh: "常规导出" },
};

function machineReport(hostname: string, platform: MachineReport["platform"], localProjects: LocalProjectReach[] | null): MachineReport {
  return {
    hostname, platform, release: "1", arch: "x64", user: "owner", slots: { total: 2, free: 2 }, allowances: [],
    programs: (["codex", "claude"] as const).map((id) => ({
      id, installed: true, path: id, version: "1", source: "program" as const, problem: null,
      models: [{ id: startingEngineTable[id].standard.model, efforts: [startingEngineTable[id].standard.effort] }],
    })),
    ...(localProjects === null ? {} : { localProjects }),
  };
}

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-local-projects-"));
  key = await signingKey("key-1");
  clock = new TestClock();
  hub = await startTestHub({ config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock, workTicker: () => () => undefined });
});

afterEach(async () => {
  await hub?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function request(route: string, method = "GET", body?: unknown): Promise<Response> {
  const base = `http://127.0.0.1:${hub.address.port}`;
  return fetch(`${base}/api/local-projects${route}`, {
    method,
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), ...(body === undefined ? {} : { "content-type": "application/json", origin: base }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function create(body: Record<string, unknown> = { name: "Rhino flows", path }): Promise<LocalProject> {
  const response = await request("", "POST", body);
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: LocalProject }).project;
}

function connect(name: string, platform: MachineReport["platform"], localProjects: LocalProjectReach[] | null = []): { link: RunnerLink; sent: HubToRunner[] } {
  hub.machines.add({ name, accessClientId: `${name}.access` });
  const machine = hub.machines.get(name);
  if (machine === undefined) throw new Error("The test machine was not stored");
  const sent: HubToRunner[] = [];
  const link = hub.runners.attach(machine, { send: (message) => void sent.push(message), close: () => undefined });
  link.receive({ type: "hello", protocol: protocolVersion, machine: machineReport(name, platform, localProjects), works: [] });
  return { link, sent };
}

async function reach(link: RunnerLink, name: string, platform: MachineReport["platform"], reaches: LocalProjectReach[]): Promise<void> {
  link.receive({ type: "report", machine: machineReport(name, platform, reaches) });
  await settled();
}

function settled(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function startPending() {
  const cards = hub.chains.cards();
  expect(cards.length).toBeGreaterThan(0);
  const chains = cards.map(({ ticket, fingerprint }) => ({ ticket: ticket.id, fingerprint }));
  expect(await hub.chains.starter.start({ assertion: await assertion({ key, clock }), chains })).toMatchObject({ ok: true });
  await hub.chains.idle();
}

function connectBrain(): BrainLink {
  const link = hub.conversations.attach({ send: () => undefined, close: () => undefined });
  link.receive({ type: "hello", protocol: protocolVersion, running: [] });
  return link;
}

function turn(brain: BrainLink, conversation: string, owner?: string) {
  const inputs = owner === undefined ? [] : [hub.conversations.send(conversation, owner)!.id];
  const scope = { conversation, turn: randomUUID() };
  brain.receive({ type: "turn.started", ...scope, provider: "gpt", model: "test", inputs });
  return {
    call: (name: string, args: Record<string, unknown>) => requestBrainTool(hub, name, args, scope),
    finish: () => brain.receive({ type: "turn.finished", ...scope, outcome: "completed", reason: null }),
  };
}

function tasksTo(sent: readonly HubToRunner[]) {
  return sent.filter((message) => message.type === "work.task");
}

describe("local folder projects", () => {
  it("creates, lists, changes and deactivates local projects through the API", async () => {
    const project = await create();
    expect(project).toMatchObject({ id: "local:rhino-flows", name: "Rhino flows", path, machines: null, active: true });
    expect((await create({ name: "Rhino flows", path })).id).toBe("local:rhino-flows-2");
    expect((await request("", "POST", { slug: "rhino-flows", name: "Again", path })).status).toBe(409);
    expect((await request("", "POST", { name: "No path" })).status).toBe(400);
    const changed = await request(`/${project.id}`, "PATCH", { name: "Rhino", path: "W:\\Rhino", machines: ["pc"] });
    expect(changed.status).toBe(200);
    expect(((await changed.json()) as { project: LocalProject }).project).toMatchObject({ name: "Rhino", path: "W:\\Rhino", machines: ["pc"] });
    expect((await request("/local:missing", "PATCH", { name: "x" })).status).toBe(404);
    const deactivated = await request(`/${project.id}/deactivate`, "POST", {});
    expect(((await deactivated.json()) as { project: LocalProject }).project.active).toBe(false);
    const listed = (await (await request("")).json()) as { projects: LocalProject[] };
    expect(listed.projects.map(({ id, active }) => ({ id, active }))).toEqual([
      { id: "local:rhino-flows", active: false },
      { id: "local:rhino-flows-2", active: true },
    ]);
    expect(hub.settings.snapshot().localProjects?.map((entry) => entry.id)).toEqual(["local:rhino-flows", "local:rhino-flows-2"]);
    const reactivated = await request(`/${project.id}`, "PATCH", { active: true });
    expect(((await reactivated.json()) as { project: LocalProject }).project.active).toBe(true);
  });

  it("sends registered paths to runners that probe them and to the machines it allows", async () => {
    const pc = connect("pc", "win32");
    const old = connect("old", "win32", null);
    const project = await create();
    expect(pc.sent.filter((message) => message.type === "projects.set").at(-1)).toEqual({ type: "projects.set", projects: [{ id: project.id, path }] });
    expect(old.sent.some((message) => message.type === "projects.set")).toBe(false);
    await request(`/${project.id}`, "PATCH", { machines: ["mac"] });
    expect(pc.sent.filter((message) => message.type === "projects.set").at(-1)).toEqual({ type: "projects.set", projects: [] });
    const mac = connect("mac", "darwin");
    expect(mac.sent.filter((message) => message.type === "projects.set").at(-1)).toEqual({ type: "projects.set", projects: [{ id: project.id, path }] });
  });

  it("starts daily writing from a local project topic without claiming its project", async () => {
    const project = await create();
    const topic = hub.conversations.create("Notes", false, { kind: "repository", repository: project.id }).id;
    const pc = connect("pc", "win32");
    const request = turn(connectBrain(), topic, "Write a greeting");
    const result = await request.call("open_task_ticket", { ...writing, kind: "writing", task: "Write a greeting.", ownerEngine: "codex" });
    expect(result.isError, result.text).toBe(false);
    request.finish();
    await hub.chains.idle();
    expect(hub.tickets.list()).toMatchObject([{ conversation: topic, state: "working", repository: null }]);
    expect(tasksTo(pc.sent)).toHaveLength(1);
    expect(hub.conversations.get(topic)?.repository).toBe(project.id);
  });

  it("dispatches a task of a local project only to a machine that reaches its folder", async () => {
    const project = await create();
    const mac = connect("mac", "darwin");
    const pc = connect("pc", "win32");
    await reach(mac.link, "mac", "darwin", [{ id: project.id, path, reachable: false, problem: "not-absolute" }]);
    const brain = connectBrain();
    const topic = hub.conversations.create().id;
    const assign = turn(brain, topic, "这个话题属于 Rhino 项目");
    expect(await assign.call("set_topic_repository", { repository: project.id })).toMatchObject({ isError: false });
    assign.finish();
    expect(hub.conversations.get(topic)?.repository).toBe(project.id);
    const start = turn(brain, topic, "导出最新图纸");
    const started = await start.call("open_task_ticket", { ...writing, project: project.id });
    expect(started.isError, started.text).toBe(false);
    start.finish();
    const ticket = hub.tickets.list().find((candidate) => candidate.form === "task");
    expect(ticket).toMatchObject({ project: project.id, state: "pending" });
    expect(tasksTo(mac.sent)).toEqual([]);
    expect(tasksTo(pc.sent)).toEqual([]);
    await reach(pc.link, "pc", "win32", [{ id: project.id, path, reachable: true }]);
    expect(tasksTo(pc.sent)).toEqual([]);
    await startPending();
    expect(tasksTo(pc.sent)).toMatchObject([{ task: { ticket: ticket!.id, localProject: { id: project.id, path } } }]);
    expect(tasksTo(mac.sent)).toEqual([]);
    expect(hub.tickets.get(ticket!.id)).toMatchObject({ state: "working", machine: "pc" });
    const refused = await request(`/${project.id}/deactivate`, "POST", {});
    expect(refused.status).toBe(409);
  });

  it("runs one task at a time in a local project and shows the run with the result", async () => {
    const project = await create();
    const pc = connect("pc", "win32");
    await reach(pc.link, "pc", "win32", [{ id: project.id, path, reachable: true }]);
    const brain = connectBrain();
    const topic = hub.conversations.create().id;
    const assign = turn(brain, topic, "这个话题属于 Rhino 项目");
    await assign.call("set_topic_repository", { repository: project.id });
    assign.finish();
    for (const words of ["导出最新图纸", "再导出一次"]) {
      const start = turn(brain, topic, words);
      const started = await start.call("open_task_ticket", { ...writing, project: project.id });
      expect(started.isError, started.text).toBe(false);
      start.finish();
    }
    await startPending();
    const [first, second] = hub.tickets.list().filter((candidate) => candidate.form === "task").sort((a, b) => a.id - b.id);
    expect(tasksTo(pc.sent).map((message) => message.task.ticket)).toEqual([first!.id]);
    expect(hub.tickets.get(second!.id)?.work).toMatchObject({ state: "queued", reason: expect.stringContaining("only one task runs in a workstream at a time") });
    const run = {
      project: project.id, run: "20261129-0905_export-the-drawings", folder: "W/02_outputs/runs/20261129-0905_export-the-drawings", omitted: 53,
      changes: { added: ["W/02_outputs/runs/20261129-0905_export-the-drawings/output/result.md"], changed: ["W/00_rules/status.md"], deleted: [] },
      checks: { passed: true, results: [{ name: "run-record", ok: true, problems: [] }] },
    };
    pc.link.receive({ type: "work.event", ticket: first!.id, attempt: 1, seq: 1, at: clock.now(), event: { kind: "delivered", outcome: "done", text: "Exported.", files: [], report: { en: "Exported", zh: "已导出" }, run } });
    await settled();
    expect(hub.tickets.get(first!.id)?.state).toBe("delivered");
    const delivery = hub.conversations.stream(Number.MAX_SAFE_INTEGER, 50, { kind: "repository", repository: project.id }).entries
      .filter((item) => item.topic.id === topic).map((item) => item.entry).find((entry) => entry.kind === "delivery");
    expect(delivery).toMatchObject({ text: "Exported.\n\nRun folder: W/02_outputs/runs/20261129-0905_export-the-drawings\nChecks: all 1 passed" });
    expect(hub.work?.events(first!.id)).toContainEqual(expect.objectContaining({ event: expect.objectContaining({ kind: "delivered", run }) }));
    expect(tasksTo(pc.sent).map((message) => message.task.ticket)).toEqual([first!.id, second!.id]);
  });

  it("runs workstreams side by side, queues within one workstream and refuses project-level work", async () => {
    const project = await create();
    const pc = connect("pc", "win32");
    const declared = { workstreams: [{ id: "eps", name: "EPS", path: "01_EPS" }, { id: "stn", name: "Stone", path: "02_STN" }], sources: [] };
    await reach(pc.link, "pc", "win32", [{ id: project.id, path, reachable: true, declared }]);
    const brain = connectBrain();
    const topic = hub.conversations.create().id;
    const assign = turn(brain, topic, "这个话题属于 MET 项目");
    await assign.call("set_topic_repository", { repository: project.id });
    assign.finish();
    const refusals = turn(brain, topic, "画立面");
    const unnamed = await refusals.call("open_task_ticket", { ...writing, project: project.id });
    expect(unnamed).toMatchObject({ isError: true, text: expect.stringContaining("has the workstreams eps (01_EPS), stn (02_STN)") });
    const unknown = await refusals.call("open_task_ticket", { ...writing, project: project.id, workstream: "embeds" });
    expect(unknown).toMatchObject({ isError: true, text: expect.stringContaining("has no workstream embeds") });
    const level = await refusals.call("open_task_ticket", { ...writing, project: project.id, workstream: "project" });
    expect(level).toMatchObject({ isError: true, text: expect.stringContaining("there is no project-level task") });
    expect(level.text).toContain("the workstreams of local:rhino-flows are eps (01_EPS), stn (02_STN)");
    const ticket = await refusals.call("open_task_ticket", { title: { en: "Docs", zh: "文档" }, summary: { en: "Docs", zh: "文档" }, task: "Edit the docs.", kind: "operation", project: project.id, workstream: "project" });
    expect(ticket).toMatchObject({ isError: true, text: expect.stringContaining("there is no project-level task") });
    refusals.finish();
    for (const [words, workstream] of [["画立面", "eps"], ["查石材", "stn"], ["再画一次", "eps"], ["石材再查", "stn"]] as const) {
      const start = turn(brain, topic, words);
      const started = await start.call("open_task_ticket", { ...writing, project: project.id, workstream });
      expect(started.isError, started.text).toBe(false);
      start.finish();
    }
    await startPending();
    const [eps, stn, again, later] = hub.tickets.list().filter((candidate) => candidate.form === "task").sort((a, b) => a.id - b.id);
    expect([eps, stn, again, later].map((ticket) => ticket?.workstream)).toEqual(["eps", "stn", "eps", "stn"]);
    expect(tasksTo(pc.sent).map((message) => [message.task.ticket, message.task.localProject?.workstream])).toEqual([[eps!.id, "eps"], [stn!.id, "stn"]]);
    expect(hub.tickets.get(again!.id)?.work?.reason).toContain(`is running in the workstream eps of the local project ${project.id}`);
    expect(hub.tickets.get(later!.id)?.work?.reason).toContain("is running in the workstream stn");
    const deliver = async (ticket: number) => {
      pc.link.receive({ type: "work.event", ticket, attempt: 1, seq: 1, at: clock.now(), event: { kind: "delivered", outcome: "done", text: "Done.", files: [], report: { en: "Done", zh: "完成" } } });
      await settled();
    };
    await deliver(eps!.id);
    expect(tasksTo(pc.sent).map((message) => message.task.ticket)).toEqual([eps!.id, stn!.id, again!.id]);
    await deliver(stn!.id);
    expect(tasksTo(pc.sent).map((message) => message.task.ticket)).toEqual([eps!.id, stn!.id, again!.id, later!.id]);
  });

  it("runs work in a folder that is not declared yet beside the declared workstreams", async () => {
    const project = await create();
    const pc = connect("pc", "win32");
    const declared = {
      workstreams: [{ id: "eps", name: "EPS", path: "01_EPS" }],
      implicit: [{ id: "door-location", name: "04_door location", path: "04_door location" }],
      sources: [],
    };
    await reach(pc.link, "pc", "win32", [{ id: project.id, path, reachable: true, declared }]);
    const detail = await request(`/${project.id}`, "GET");
    expect(await detail.json()).toMatchObject({ declared: { implicit: [{ id: "door-location", path: "04_door location" }] } });
    const brain = connectBrain();
    const topic = hub.conversations.create().id;
    const assign = turn(brain, topic, "这个话题属于 MET 项目");
    await assign.call("set_topic_repository", { repository: project.id });
    assign.finish();
    const refusals = turn(brain, topic, "放门");
    const unnamed = await refusals.call("open_task_ticket", { ...writing, project: project.id });
    expect(unnamed).toMatchObject({ isError: true, text: expect.stringContaining("eps (01_EPS), door-location (04_door location, a folder not declared yet)") });
    refusals.finish();
    for (const [words, workstream] of [["画立面", "eps"], ["放门", "door-location"]] as const) {
      const start = turn(brain, topic, words);
      const started = await start.call("open_task_ticket", { ...writing, project: project.id, workstream });
      expect(started.isError, started.text).toBe(false);
      start.finish();
    }
    await startPending();
    expect(tasksTo(pc.sent).map((message) => message.task.localProject?.workstream)).toEqual(["eps", "door-location"]);
  });

  it("treats a failed run check as a failure of the worker and keeps the project held", async () => {
    const project = await create();
    const pc = connect("pc", "win32");
    await reach(pc.link, "pc", "win32", [{ id: project.id, path, reachable: true }]);
    const brain = connectBrain();
    const topic = hub.conversations.create().id;
    const assign = turn(brain, topic, "这个话题属于 Rhino 项目");
    await assign.call("set_topic_repository", { repository: project.id });
    assign.finish();
    for (const words of ["导出最新图纸", "再导出一次"]) {
      const start = turn(brain, topic, words);
      expect((await start.call("open_task_ticket", { ...writing, project: project.id })).isError).toBe(false);
      start.finish();
    }
    await startPending();
    const [first, second] = hub.tickets.list().filter((candidate) => candidate.form === "task").sort((a, b) => a.id - b.id);
    const reason = "The run check of W/02_outputs/runs/20261129-0905_export-the-drawings failed.\nwritable-paths failed:\n  AGENTS.md: changed, but it is read-only (AGENTS.md)";
    pc.link.receive({ type: "work.event", ticket: first!.id, attempt: 1, seq: 1, at: clock.now(), event: { kind: "failed", failure: "run-check", reason } });
    await settled();
    expect(hub.tickets.get(first!.id)).toMatchObject({ state: "working", work: { state: "failed", failure: "run-check", reason } });
    expect(hub.tickets.get(second!.id)?.work).toMatchObject({ state: "queued", reason: expect.stringContaining("only one task runs in a workstream at a time") });
    expect(tasksTo(pc.sent).map((message) => message.task.ticket)).toEqual([first!.id]);
  });

  it("keeps a local project's work off machines outside its allowed list", async () => {
    const project = await create({ name: "Rhino flows", path, machines: ["mac"] });
    const pc = connect("pc", "win32");
    await reach(pc.link, "pc", "win32", [{ id: project.id, path, reachable: true }]);
    const brain = connectBrain();
    const topic = hub.conversations.create().id;
    const start = turn(brain, topic, "导出图纸");
    expect((await start.call("open_task_ticket", { ...writing, project: project.id })).isError).toBe(false);
    start.finish();
    await settled();
    expect(tasksTo(pc.sent)).toEqual([]);
    expect(hub.tickets.list().find((candidate) => candidate.form === "task")?.state).toBe("pending");
  });

  it("ignores a reach reported for a path the project no longer has", async () => {
    const project = await create();
    const pc = connect("pc", "win32");
    await reach(pc.link, "pc", "win32", [{ id: project.id, path, reachable: true }]);
    await request(`/${project.id}`, "PATCH", { path: "W:\\Moved" });
    const brain = connectBrain();
    const topic = hub.conversations.create().id;
    const start = turn(brain, topic, "导出图纸");
    expect((await start.call("open_task_ticket", { ...writing, project: project.id })).isError).toBe(false);
    start.finish();
    await settled();
    expect(tasksTo(pc.sent)).toEqual([]);
    await reach(pc.link, "pc", "win32", [{ id: project.id, path: "W:\\Moved", reachable: true }]);
    await startPending();
    expect(tasksTo(pc.sent)).toHaveLength(1);
  });

  it("refuses code-ticket tools and unknown local projects with a clear message", async () => {
    const project = await create();
    const brain = connectBrain();
    const topic = hub.conversations.create().id;
    const call = turn(brain, topic, "提交一个问题");
    const filed = await call.call("file_issue", {
      repository: project.id, title: { en: "Fix it", zh: "修复" }, summary: { en: "Fix it", zh: "修复" }, body: "Fix it.", kind: "fix",
    });
    expect(filed).toMatchObject({ isError: true, text: expect.stringContaining("local folder project, which has no GitHub issues or pull requests, so file_issue cannot use it") });
    const opened = await call.call("open_ticket", { repository: project.id, issue: 1, title_zh: "修复", summary: { en: "Fix it", zh: "修复" }, kind: "fix" });
    expect(opened).toMatchObject({ isError: true, text: expect.stringContaining("open_ticket cannot use it") });
    const arranged = await call.call("arrange_chains", { chains: [{ name: "one", repository: project.id, issues: [1] }] });
    expect(arranged).toMatchObject({ isError: true, text: expect.stringContaining("arrange_chains cannot use it") });
    const checkout = await call.call("open_task_ticket", { ...writing, repository: project.id });
    expect(checkout).toMatchObject({ isError: true, text: expect.stringContaining("local folder project") });
    expect(await call.call("open_task_ticket", { ...writing, project: "local:missing" })).toMatchObject({ isError: true, text: expect.stringContaining("no active local project local:missing") });
    expect(await call.call("set_topic_repository", { repository: "local:missing" })).toMatchObject({ isError: true, text: expect.stringContaining("no active local project") });
    call.finish();
    expect(hub.tickets.list()).toEqual([]);
    expect(hub.conversations.get(topic)?.repository).toBeNull();
  });

  it("opens a visible task ticket labelled with a local project", async () => {
    const project = await create();
    const brain = connectBrain();
    const topic = hub.conversations.create().id;
    const call = turn(brain, topic, "开一个任务");
    const opened = await call.call("open_task_ticket", { ...writing, project: project.id });
    expect(opened.isError, opened.text).toBe(false);
    call.finish();
    expect(hub.tickets.list()[0]).toMatchObject({ form: "task", repository: null, project: project.id });
  });
});
