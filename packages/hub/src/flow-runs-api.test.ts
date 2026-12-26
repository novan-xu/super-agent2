import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FlowGraph, type FlowRun, type HubToRunner, type MachineReport, protocolVersion, PushPayload, readingBudget, Refusal, roundCap, startingEngineTable, type WorkEvent } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { storeTopic } from "./conversations.js";
import { handOffLark } from "./flow-lark.js";
import type { Hub } from "./hub.js";
import { createPushDevice, receivePush } from "./push-device.js";
import { generateVapidKeys } from "./push.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { attachBrain, requestBrainTool, startOwnerTurn } from "./testing/brain-tools.js";
import { startTestHub } from "./testing/http.js";
import { defaultTopicArchiveMilliseconds } from "./topic-corrections.js";
import { createWorkerSilence } from "./worker-silence.js";

const mac: MachineReport = {
  hostname: "mac", platform: "darwin", arch: "arm64", release: "1", user: "owner", slots: { total: 2, free: 2 },
  programs: (["antigravity", "codex", "claude"] as const).map((id) => ({
    id, installed: true, path: id, version: "1",
    models: id === "antigravity" ? startingEngineTable.antigravity.map(({ model, effort }) => ({ id: model, efforts: [effort] })) : [{ id: startingEngineTable[id].standard.model, efforts: [startingEngineTable[id].standard.effort] }],
    source: "program" as const, problem: null,
  })),
  allowances: [],
};

const graph: FlowGraph = {
  nodes: [
    { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } },
    { id: "brief", kind: "input", title: "Brief", source: { type: "owner", ask: "What should it say?" }, outputs: [{ name: "brief", kind: "text" }] },
    { id: "draft", kind: "agent", title: "Draft", prompt: "Draft it.", inputs: [{ name: "brief", kind: "text" }], outputs: [{ name: "draft", kind: "text" }] },
    { id: "check", kind: "check", title: "Check", command: "node tools/check.mjs", pass: { exitCode: 0 }, inputs: [{ name: "draft", kind: "text" }], outputs: [{ name: "draft", kind: "text" }] },
    { id: "review", kind: "approval", title: "Review", summary: "Read it.", inputs: [{ name: "draft", kind: "text" }], outputs: [{ name: "draft", kind: "text" }] },
    { id: "tell", kind: "output", title: "Tell", destination: { type: "topic" }, inputs: [{ name: "draft", kind: "text" }] },
  ],
  edges: [
    { from: { node: "brief", port: "brief" }, to: { node: "draft", port: "brief" } },
    { from: { node: "draft", port: "draft" }, to: { node: "check", port: "draft" } },
    { from: { node: "check", port: "draft" }, to: { node: "review", port: "draft" } },
    { from: { node: "review", port: "draft" }, to: { node: "tell", port: "draft" } },
  ],
};

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub;
let tickWork: () => void;
let pushes: Buffer[];
let reports: string[];
const vapid = generateVapidKeys();

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-flow-runs-"));
  key = await signingKey("key-1");
  clock = new TestClock();
  pushes = [];
  reports = [];
  hub = await startTestHub({
    environment: { HUB_LARK_INBOX: join(dataDir, "lark"), HUB_PUBLIC_URL: "https://agent.example.org" },
    config: { ...testConfig(dataDir), vapid }, keySource: staticKeySource(keySet(key)), clock,
    report: (line) => { reports.push(line); },
    pushFetch: (_input, init) => { pushes.push(Buffer.from(init?.body as Uint8Array)); return Promise.resolve(new Response(null, { status: 201 })); },
    workTicker: (tick) => {
      tickWork = tick;
      return () => undefined;
    },
  });
  expect(hub.localProjects.create({ slug: "rhino", name: "Rhino", path: join(dataDir, "rhino") }).ok).toBe(true);
});

afterEach(async () => {
  await hub?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const base = `http://127.0.0.1:${hub.address.port}`;
  return fetch(`${base}${path}`, {
    method,
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json", origin: base },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function connectRunner(name = "mac", free = 2) {
  if (hub.machines.get(name) === undefined) hub.machines.add({ name, accessClientId: `${name}.access` });
  const machine = hub.machines.get(name)!;
  const sent: HubToRunner[] = [];
  const runner = hub.runners.attach(machine, { send: (message) => void sent.push(message), close: () => undefined });
  const report = (available: number): MachineReport => ({ ...mac, hostname: name, slots: { total: 2, free: available }, localProjects: [{ id: "local:rhino", path: join(dataDir, "rhino"), reachable: true }] });
  runner.receive({ type: "hello", protocol: protocolVersion, machine: report(free), works: [] });
  const sequences = new Map<string, number>();
  const show = (ticket: number, attempt: number, event: WorkEvent) => {
    const id = `${ticket}:${attempt}`;
    const seq = (sequences.get(id) ?? 0) + 1;
    sequences.set(id, seq);
    runner.receive({ type: "work.event", ticket, attempt, seq, at: clock.now(), event });
  };
  const assignments = () => sent.flatMap((item) => item.type === "work.task" ? [item.task] : []);
  const file = (ticket: number, attempt: number, name: string, content: string) =>
    runner.receive({ type: "work.file.part", ticket, attempt, name, offset: 0, data: Buffer.from(content).toString("base64"), problem: null });
  return { sent, show, file, assignments, slots: (available: number) => runner.receive({ type: "report", machine: report(available) }) };
}

function onMachine(machine: string): FlowGraph {
  return { ...graph, nodes: graph.nodes.map((node) => node.kind === "agent" ? { ...node, machine } : node) };
}

function confirmedFlow(definition = graph): string {
  const flow = hub.flows.create("local:rhino", { title: "Letter", graph: definition });
  hub.flows.confirm(flow.id, 1);
  return flow.id;
}

function legacyTopic(flow: string, repository = "local:rhino"): string {
  const topic = storeTopic(hub.database, clock.now(), "Letter", { repository });
  hub.database.connection.prepare("UPDATE flows SET topic = ? WHERE id = ?").run(topic, flow);
  return topic;
}

async function startRun(flow: string, inputs: Record<string, string> = { brief: "Thank the gardener." }): Promise<FlowRun> {
  const response = await call("POST", `/api/flows/${flow}/runs`, { inputs });
  expect(response.status).toBe(201);
  return ((await response.json()) as { run: FlowRun }).run;
}

describe("flow runs", () => {
  const larkGraph: FlowGraph = {
    nodes: [...graph.nodes, { id: "notify", kind: "output", title: "Send", destination: { type: "lark" }, inputs: [{ name: "draft", kind: "text" }] }],
    edges: [...graph.edges, { from: { node: "review", port: "draft" }, to: { node: "notify", port: "draft" } }],
  };
  const report = { kind: "flow.node", state: "running", node: "notify", larkText: "A report.\n**Literal**" } as const;

  it("checks configuration and encoded size before publishing a private report with a custom title", async () => {
    const run = await startRun(confirmedFlow(larkGraph));
    const plan = hub.flowRuns.plan(run.ticket)!;
    const output = plan.definition.graph.nodes.find((node) => node.id === "notify");
    if (output?.kind !== "output") throw new Error("Missing output");
    output.destination = { type: "lark", title: "Daily update", channel: "automation" };
    const inbox = join(dataDir, "inbox");
    mkdirSync(inbox);
    expect(handOffLark(run.ticket, "notify", "Report", plan)).toMatchObject({ state: "failed", note: expect.stringContaining("not configured") });
    expect(handOffLark(run.ticket, "notify", "界".repeat(1_400_000), plan, inbox).state).toBe("failed");
    expect(readdirSync(inbox)).toEqual([]);
    expect(handOffLark(run.ticket, "notify", "Report", plan, inbox, "http://localhost").state).toBe("done");
    const [file] = readdirSync(inbox);
    const message = JSON.parse(readFileSync(join(inbox, file!), "utf8"));
    expect(message.title).toBe("Daily update");
    expect(message.channel).toBe("automation");
    expect(message.link).toBeUndefined();
    expect(handOffLark(run.ticket, "notify", "Report", plan, inbox).state).toBe("done");
    expect(readdirSync(inbox)).toEqual([file]);
  });

  const stepReport = { en: 'The flow "Letter" finished.\ndraft: Drafted the letter.', zh: "流程 Letter 运行完成。\ndraft: Drafted the letter." };
  const stepDone = { kind: "flow.node", node: "draft", state: "done", note: "Drafted the letter." } as const;
  const conversationOf = (ticket: number) => hub.conversations.entries(hub.tickets.get(ticket)!.conversation!);
  const runSummary = { project: "local:rhino", run: "2026-12-23-letter", omitted: 0 };

  it("posts only the topic output's content after a successful multi-step run and keeps the step notes", async () => {
    const { show, file } = connectRunner();
    const run = await startRun(confirmedFlow());
    tickWork();
    const before = conversationOf(run.ticket).length;
    show(run.ticket, 1, stepDone);
    show(run.ticket, 1, { kind: "flow.node", node: "check", state: "done" });
    show(run.ticket, 1, {
      kind: "delivered", text: "Dear gardener", topicFiles: ["flow-result.txt", "show-picture.png"], run: runSummary, report: stepReport,
      files: [{ name: "show-picture.png", size: 3, mediaType: "image/png" }, { name: "send-letter.txt", size: 4, mediaType: "text/plain" }],
    });
    file(run.ticket, 1, "show-picture.png", "png");
    file(run.ticket, 1, "send-letter.txt", "copy");
    const posted = conversationOf(run.ticket).slice(before);
    expect(posted).toMatchObject([{ kind: "delivery", text: "Dear gardener", report: null, files: [{ name: "show-picture.png", size: 3 }] }]);
    expect(posted).toHaveLength(1);
    expect(JSON.stringify(posted)).not.toContain("Drafted the letter");
    expect(JSON.stringify(posted)).not.toContain("2026-12-23-letter");
    expect(hub.tickets.get(run.ticket)).toMatchObject({ state: "delivered", report: stepReport });
    expect(hub.flowRuns.run(run.ticket)?.notes.draft).toBe("Drafted the letter.");
    expect(await requestBrainTool(hub, "read_ticket", { ticket: run.reference })).toMatchObject({ text: expect.stringContaining("draft: Drafted the letter.") });
  });

  it("posts nothing in the topic after a successful run with no topic output", async () => {
    const silent: FlowGraph = { nodes: graph.nodes.filter((node) => node.id !== "tell"), edges: graph.edges.filter((edge) => edge.to.node !== "tell") };
    const { show, file } = connectRunner();
    const run = await startRun(confirmedFlow(silent));
    tickWork();
    const before = conversationOf(run.ticket);
    show(run.ticket, 1, stepDone);
    show(run.ticket, 1, { kind: "delivered", text: null, topicFiles: ["flow-result.txt"], run: runSummary, report: stepReport, files: [{ name: "send-letter.txt", size: 4, mediaType: "text/plain" }] });
    file(run.ticket, 1, "send-letter.txt", "copy");
    expect(hub.tickets.get(run.ticket)).toMatchObject({ state: "delivered", report: stepReport });
    expect(conversationOf(run.ticket)).toEqual(before);
  });

  it("stops a run at the runner's limit without another guided round and shows the last check output", async () => {
    const { show } = connectRunner();
    const run = await startRun(confirmedFlow());
    tickWork();
    show(run.ticket, 1, { kind: "phase", phase: "started", detail: "Started" });
    show(run.ticket, 1, { kind: "flow.node", node: "check", state: "failed", note: "Missing heading." });
    show(run.ticket, 1, { kind: "failed", failure: "task-failed", flowLimitReached: true, reason: `Failed after 3 returns. ${"x".repeat(4000)} Missing heading.` });
    expect(hub.tickets.get(run.ticket)).toMatchObject({ state: "stopped", round: 0 });
    expect(hub.flowRuns.failureNotice(run.ticket)).not.toBeNull();
    expect(conversationOf(run.ticket).at(-1)).toMatchObject({ kind: "notice", text: expect.stringContaining("Missing heading.") });
  });

  it("posts the failure reason and the completed steps when a run fails", async () => {
    const { show } = connectRunner();
    const run = await startRun(confirmedFlow());
    tickWork();
    hub.database.connection.prepare("UPDATE tickets SET round = ? WHERE id = ?").run(roundCap, run.ticket);
    show(run.ticket, 1, stepDone);
    show(run.ticket, 1, { kind: "flow.node", node: "check", state: "failed", note: "No greeting." });
    show(run.ticket, 1, { kind: "failed", failure: "task-failed", reason: "Check check failed: No greeting." });
    expect(hub.tickets.get(run.ticket)?.state).toBe("stopped");
    expect(conversationOf(run.ticket).at(-1)).toMatchObject({
      kind: "notice", ticket: run.ticket,
      text: "任务「运行流程：Letter」未能完成。\n同一步骤因同一原因连续第 1 次失败。\n失败原因：Check check failed: No greeting.\n已完成的步骤：\ndraft: Drafted the letter.",
    });
  });

  it("counts consecutive failures by node and normalized reason across runs until success", async () => {
    const flow = confirmedFlow();
    const { show } = connectRunner();
    const fail = async (node: string, note: string) => {
      const run = await startRun(flow);
      tickWork();
      hub.database.connection.prepare("UPDATE tickets SET round = ? WHERE id = ?").run(roundCap, run.ticket);
      show(run.ticket, 1, { kind: "flow.node", node, state: "failed", note });
      show(run.ticket, 1, { kind: "failed", failure: "task-failed", reason: note });
      return conversationOf(run.ticket).at(-1);
    };
    expect(await fail("draft", "STOP 1\nfirst")).toMatchObject({ text: expect.stringContaining("连续第 1 次失败") });
    expect(await fail("draft", "stop 2\nsecond")).toMatchObject({ text: expect.stringContaining("连续第 2 次失败") });
    expect(await fail("draft", "STOP 3")).toMatchObject({ text: expect.stringContaining("连续第 3 次失败。建议暂停") });
    expect(await fail("draft", "Missing file")).toMatchObject({ text: expect.stringContaining("连续第 1 次失败") });
    expect(await fail("check", "Missing file")).toMatchObject({ text: expect.stringContaining("连续第 1 次失败") });
    const done = await startRun(flow);
    tickWork();
    show(done.ticket, 1, { kind: "delivered", text: "Done", files: [], report: { en: "Done", zh: "完成" } });
    expect(await fail("check", "Missing file")).toMatchObject({ text: expect.stringContaining("连续第 1 次失败") });
  });

  it("hands off only explicit Lark nodes once, even if the bot removes the file before a retry", async () => {
    const inbox = join(dataDir, "lark");
    mkdirSync(inbox);
    const { show } = connectRunner();
    const ordinary = await startRun(confirmedFlow());
    tickWork();
    show(ordinary.ticket, 1, { ...report, node: "tell" });
    expect(hub.flowRuns.run(ordinary.ticket)?.nodes.tell).toBe("failed");
    show(ordinary.ticket, 1, { kind: "delivered", text: "Done", files: [], report: { en: "Done", zh: "已完成" } });
    const run = await startRun(confirmedFlow(larkGraph));
    tickWork();
    expect(readdirSync(inbox)).toEqual([]);
    show(run.ticket, 1, report);
    const [file] = readdirSync(inbox);
    expect(file).toMatch(/^[a-f0-9]{64}\.json$/);
    const path = join(inbox, file!);
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      source: "super-agent2", id: file!.slice(0, -5), title: "Letter", text: report.larkText, link: `https://agent.example.org/tickets/${run.ticket}`,
    });
    unlinkSync(path);
    show(run.ticket, 1, report);
    expect(readdirSync(inbox)).toEqual([]);
    expect(hub.flowRuns.run(run.ticket)).toMatchObject({ nodes: { notify: "done" }, notes: { notify: expect.stringContaining("handed") } });
  });

  it("records an unavailable Lark inbox on the run and keeps other outputs", async () => {
    const { show } = connectRunner();
    const run = await startRun(confirmedFlow(larkGraph));
    tickWork();
    show(run.ticket, 1, report);
    show(run.ticket, 1, { kind: "flow.node", node: "tell", state: "done" });
    show(run.ticket, 1, { kind: "delivered", text: "Topic report", files: [], report: { en: "Done", zh: "已完成" } });
    expect(hub.flowRuns.run(run.ticket)).toMatchObject({ nodes: { notify: "failed", tell: "done" }, notes: { notify: expect.stringContaining("Cannot write") } });
    expect(hub.flowRuns.outcome(run.ticket)?.text).toBe("Topic report");
  });

  it("admits one concurrent start and names the active run when another start or resume is refused", async () => {
    const flow = confirmedFlow();
    const previous = await startRun(flow);
    expect((await call("POST", `/api/tickets/${previous.ticket}/stop`, {})).status).toBe(202);
    const changed = hub.flows.propose(flow, { title: "Another letter", graph }, "editor");
    hub.flows.confirm(flow, changed.revision);

    const observed: string[] = [];
    const unsubscribe = hub.flows.subscribe((id) => observed.push(id));
    const start = () => call("POST", `/api/flows/${flow}/runs`, { inputs: { brief: "Write once." } });
    const responses = await Promise.all([start(), start()]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const active = hub.flowRuns.list(flow)[0]!;
    expect(active).toMatchObject({ state: "waiting", revision: 2 });
    expect(await responses.find((response) => response.status === 409)!.json()).toMatchObject({ reason: expect.stringContaining(active.reference) });
    const resume = await call("POST", `/api/flows/runs/${previous.ticket}/resume`, {});
    expect(resume.status).toBe(409);
    expect(await resume.json()).toMatchObject({ reason: expect.stringContaining(active.reference) });
    expect(hub.flowRuns.list(flow)).toHaveLength(2);
    expect(observed).toContain(flow);

    const other = await startRun(confirmedFlow());
    expect(other.state).toBe("waiting");
    observed.length = 0;
    expect((await call("POST", `/api/tickets/${active.ticket}/stop`, {})).status).toBe(202);
    expect(observed).toContain(flow);
    unsubscribe();
    expect((await startRun(flow)).revision).toBe(2);
  });

  it("finds a stuck run outside the recent history window", async () => {
    const flow = confirmedFlow();
    const inputs = { brief: "Keep the letter." };
    const oldest = hub.flowRuns.start(flow, inputs);
    hub.tickets.change((writes) => writes.move(oldest.id, "stopped"));
    for (let index = 0; index < 50; index++) {
      const newer = hub.flowRuns.start(flow, inputs);
      hub.tickets.change((writes) => writes.move(newer.id, "stopped"));
    }
    hub.database.connection.prepare("UPDATE tickets SET state = 'stuck', ended_at = NULL WHERE id = ?").run(oldest.id);
    expect(hub.flowRuns.active(flow)).toBe(true);
    expect(hub.flowRuns.list(flow).at(-1)).toMatchObject({ ticket: oldest.id, state: "stuck" });
    expect(() => hub.flowRuns.start(flow, inputs)).toThrow(hub.flowRuns.run(oldest.id)!.reference);
  });

  it("assigns the named machine even when another runner has more free slots", async () => {
    const air = connectRunner("macbook-air");
    const mini = connectRunner("mac-mini", 1);
    const run = await startRun(confirmedFlow(onMachine("mac-mini")));
    expect(hub.tickets.get(run.ticket)).toMatchObject({ requiredMachine: "mac-mini", platform: "macos", machine: "mac-mini" });
    expect((await call("POST", `/api/tickets/${run.ticket}/reassign`, { machine: "macbook-air" })).status).toBe(422);
    expect(mini.assignments()).toMatchObject([{ ticket: run.ticket, flow: { flow: run.flow } }]);
    expect(air.assignments()).toEqual([]);

    mini.show(run.ticket, 1, { kind: "delivered", text: null, files: [], report: { en: "Done", zh: "已完成" } });
    const unpinned = await startRun(confirmedFlow());
    expect(hub.tickets.get(unpinned.ticket)).toMatchObject({ requiredMachine: null, platform: "any", machine: "macbook-air" });
    expect(air.assignments()).toMatchObject([{ ticket: unpinned.ticket, flow: { flow: unpinned.flow } }]);
  });

  it("holds a flow with a phone agent requirement until USB is available", async () => {
    const desktop = connectRunner();
    const flow = confirmedFlow({ ...graph, nodes: graph.nodes.map((node) => node.kind === "agent" ? { ...node, requirements: ["phone"] } : node) });
    const run = await startRun(flow);
    expect(hub.tickets.get(run.ticket)).toMatchObject({ phone: true, state: "waiting", startBlock: { en: "No machine reports the phone attached over USB" } });
    expect(desktop.assignments()).toEqual([]);
  });

  it("waits visibly while the required runner is offline or has no slots", async () => {
    const air = connectRunner("macbook-air");
    hub.machines.add({ name: "mac-mini", accessClientId: "mini.access", system: "macos" });
    const run = await startRun(confirmedFlow(onMachine("mac-mini")));
    expect(hub.tickets.get(run.ticket)).toMatchObject({
      state: "waiting", requiredMachine: "mac-mini", platform: "macos", machine: null,
      startBlock: { pinned: true, en: expect.stringContaining("mac-mini (machine)") },
    });

    const mini = connectRunner("mac-mini", 0);
    await Promise.resolve();
    expect(hub.tickets.get(run.ticket)).toMatchObject({
      state: "waiting", machine: null, startBlock: { pinned: true, en: expect.stringContaining("mac-mini (slot)") },
    });
    expect(mini.assignments()).toEqual([]);
    expect(air.assignments()).toEqual([]);

    mini.slots(1);
    await Promise.resolve();
    expect(hub.tickets.get(run.ticket)).toMatchObject({ state: "working", machine: "mac-mini", startBlock: null });
    expect(mini.assignments()).toMatchObject([{ ticket: run.ticket }]);
    expect(air.assignments()).toEqual([]);
  });

  it("keeps a guided retry on the required runner and waits for its next free slot", async () => {
    const air = connectRunner("macbook-air");
    const mini = connectRunner("mac-mini", 1);
    const run = await startRun(confirmedFlow(onMachine("mac-mini")));
    mini.show(run.ticket, 1, { kind: "delivered", outcome: "failed", text: null, files: [], report: { en: "No result", zh: "没有结果" } });
    mini.slots(0);
    expect(hub.loop.guide(run.ticket, { en: "Retry the failed step.", zh: "重试失败的步骤。" }).ok).toBe(true);
    expect(hub.tickets.get(run.ticket)).toMatchObject({
      requiredMachine: "mac-mini", machine: "mac-mini", work: { attempt: 2, state: "queued", machine: "mac-mini" },
    });
    expect(mini.assignments()).toHaveLength(1);
    expect(air.assignments()).toEqual([]);
    mini.slots(1);
    expect(mini.assignments()).toMatchObject([{ ticket: run.ticket, attempt: 1 }, { ticket: run.ticket, attempt: 2 }]);
    expect(air.assignments()).toEqual([]);
  });

  it("rejects conflicting worker machines on save and when starting a previously confirmed revision", async () => {
    const pinned = onMachine("mac-mini");
    const conflict: FlowGraph = {
      ...pinned,
      nodes: [...pinned.nodes, { id: "render", kind: "script", title: "Render", command: "node render.mjs", machine: "macbook-air", inputs: [], outputs: [] }],
    };
    const definition = { title: "Letter", graph: conflict };
    expect(() => hub.flows.create("local:rhino", definition)).toThrow(/worker-machines.*mac-mini, macbook-air/);

    const flow = confirmedFlow(pinned);
    hub.database.connection.prepare(`INSERT INTO flow_revisions (flow, revision, definition, based_on, origin, proposed_at, confirmed_at, confirmed_by)
      VALUES (?, 2, ?, 1, 'editor', ?, ?, 'owner')`).run(flow, JSON.stringify(definition), clock.now(), clock.now());
    hub.database.connection.prepare("UPDATE flows SET confirmed_revision = 2 WHERE id = ?").run(flow);
    const response = await call("POST", `/api/flows/${flow}/runs`, { inputs: { brief: "Thank the gardener." } });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ problems: [{ rule: "worker-machines", message: expect.stringContaining("mac-mini, macbook-air") }] });
    expect(hub.tickets.list()).toEqual([]);
  });

  it("refuses to run a flow without a confirmed revision or without the owner's inputs", async () => {
    const flow = hub.flows.create("local:rhino", { title: "Letter", graph });
    expect((await call("POST", `/api/flows/${flow.id}/runs`, {})).status).toBe(409);
    hub.flows.confirm(flow.id, 1);
    const missing = await call("POST", `/api/flows/${flow.id}/runs`, { inputs: {} });
    expect(missing.status).toBe(422);
    expect(((await missing.json()) as { problems: { node: string }[] }).problems).toEqual([expect.objectContaining({ node: "brief" })]);
    expect(hub.tickets.list()).toEqual([]);
  });

  it("starts a light task and delivers in the flow's reopened topic after idle archival", async () => {
    const flow = confirmedFlow();
    const topic = legacyTopic(flow);
    clock.advance(defaultTopicArchiveMilliseconds);
    hub.conversations.archiveIdle();
    expect(hub.conversations.get(topic)?.topicState).toBe("archived");
    const { sent, show } = connectRunner();
    const run = await startRun(flow);
    expect(run).toMatchObject({ flow, revision: 1, state: "working", nodes: {}, approval: null, resumable: false, resumeOf: null });
    const ticket = hub.tickets.get(run.ticket)!;
    expect(ticket).toMatchObject({ directDelivery: "transfer", project: "local:rhino", repository: null, conversation: topic });
    hub.conversations.archiveIdle();
    expect(hub.conversations.get(topic)?.topicState).toBe("active");
    tickWork();
    const task = sent.find((message) => message.type === "work.task");
    expect(task?.type === "work.task" ? task.task.flow : undefined).toMatchObject({ flow, revision: 1, project: "local:rhino", inputs: { brief: "Thank the gardener." }, completed: [] });
    expect(task?.type === "work.task" ? task.task.flow?.definition.graph.nodes.map((node) => node.id) : []).toEqual(["start", "brief", "draft", "check", "review", "tell"]);
    expect(task?.type === "work.task" ? task.task.localProject : undefined).toMatchObject({ id: "local:rhino" });
    show(run.ticket, 1, { kind: "phase", phase: "started", detail: "started" });
    show(run.ticket, 1, { kind: "delivered", text: "Dear gardener", files: [], report: { en: "Sent", zh: "已发送" } });
    expect(hub.conversations.entries(topic).at(-1)).toMatchObject({ kind: "delivery", ticket: run.ticket, text: "Dear gardener" });
  });

  it("follows successive topic merges and reopens the final destination", async () => {
    const flow = confirmedFlow();
    const topic = legacyTopic(flow);
    const intermediate = storeTopic(hub.database, clock.now(), "Intermediate", { repository: "local:rhino" });
    const destination = storeTopic(hub.database, clock.now(), "Destination", { repository: "local:rhino" });
    const merge = hub.database.connection.prepare("UPDATE conversations SET merged_into = ?, topic_state = 'archived' WHERE id = ?");
    merge.run(intermediate, topic);
    merge.run(destination, intermediate);
    expect(hub.conversations.archive(destination).ok).toBe(true);
    const run = await startRun(flow);
    expect(hub.tickets.get(run.ticket)?.conversation).toBe(destination);
    expect(hub.conversations.get(destination)?.topicState).toBe("active");
    expect(hub.database.connection.prepare("SELECT topic_state FROM conversations WHERE id = ?").get(topic)).toEqual({ topic_state: "archived" });
  });

  it.each(["missing", "outside the project"])("uses the project's archived flow conversation when the legacy topic is %s", async (state) => {
    const flow = confirmedFlow();
    const shared = hub.flows.conversation("local:rhino");
    const topic = legacyTopic(flow, "owner/other");
    expect(hub.conversations.archive(shared).ok).toBe(true);
    expect(hub.conversations.archive(topic).ok).toBe(true);
    if (state === "missing") hub.database.connection.prepare("DELETE FROM conversations WHERE id = ?").run(topic);
    const run = await startRun(flow);
    expect(hub.tickets.get(run.ticket)?.conversation).toBe(shared);
    expect(hub.conversations.get(shared)?.topicState).toBe("active");
    expect(hub.conversations.get(topic)?.topicState).toBe(state === "missing" ? undefined : "archived");
  });

  it("replaces a stored project conversation that cannot accept the flow's ticket", async () => {
    const flow = confirmedFlow();
    const shared = hub.flows.conversation("local:rhino");
    hub.database.connection.prepare("UPDATE conversations SET repository = 'owner/other' WHERE id = ?").run(shared);
    const run = await startRun(flow);
    const replacement = hub.flows.conversation("local:rhino");
    expect(replacement).not.toBe(shared);
    expect(hub.tickets.get(run.ticket)?.conversation).toBe(replacement);
    expect(hub.conversations.get(replacement)).toMatchObject({ topicState: "active", repository: "local:rhino" });
  });

  it("returns the ticket refusal's reason and leaves the topic archived when a run cannot open a ticket", async () => {
    const flow = confirmedFlow();
    const topic = hub.flows.topicOf(flow);
    const run = await startRun(flow);
    expect((await call("POST", `/api/tickets/${run.ticket}/stop`, {})).status).toBe(202);
    hub.database.connection.prepare("UPDATE tickets SET code = 'zz' WHERE id = ?").run(run.ticket);
    expect(hub.conversations.archive(topic).ok).toBe(true);
    const response = await call("POST", `/api/flows/${flow}/runs`, { inputs: { brief: "Try again." } });
    expect(response.status).toBe(409);
    expect(Refusal.parse(await response.json())).toEqual({ error: "refused", reason: expect.stringContaining("ticket codes") });
    expect(hub.conversations.get(topic)?.topicState).toBe("archived");
    expect(hub.flowRuns.list(flow)).toHaveLength(1);
  });

  it("logs an unexpected owner action failure and reports a generic 500", async () => {
    const flow = confirmedFlow();
    const topic = hub.flows.topicOf(flow);
    expect(hub.conversations.archive(topic).ok).toBe(true);
    hub.database.connection.exec(`CREATE TEMP TRIGGER fail_flow_run BEFORE INSERT ON flow_runs BEGIN
      SELECT RAISE(ABORT, 'Injected run storage failure');
    END`);
    const path = `/api/flows/${flow}/runs`;
    const response = await call("POST", `${path}?sample=private`, { inputs: { brief: "Try to run." } });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(Refusal.parse({ error: "server_error" }));
    const logged = reports.find((line) => line.includes(`HTTP POST ${path} failed:`));
    expect(logged).toContain("Injected run storage failure");
    expect(logged).not.toContain("sample=private");
    expect(hub.conversations.get(topic)?.topicState).toBe("archived");
    expect(hub.flowRuns.list(flow)).toEqual([]);
    expect(hub.tickets.list()).toEqual([]);
  });

  it("excludes undecided approvals from silence notices even after another worker event", async () => {
    const { show } = connectRunner();
    const run = await startRun(confirmedFlow());
    tickWork();
    const notices: number[] = [];
    const silence = createWorkerSilence(hub.database, clock, hub.tickets, (ticket) => notices.push(ticket), () => undefined, () => readingBudget("gpt"), {
      online: (machine) => hub.runners.report(machine) !== undefined,
      lastSeen: (machine) => hub.machines.get(machine)?.lastSeenAt ?? null,
    });
    silence.connected("mac");
    const id = "00000000-0000-4000-8000-0000000000aa";
    show(run.ticket, 1, { kind: "phase", phase: "started", detail: "Started" });
    show(run.ticket, 1, { kind: "flow.node", node: "review", state: "waiting" });
    show(run.ticket, 1, { kind: "flow.approval", id, node: "review", title: "Review", summary: "Read it.", images: [] });
    show(run.ticket, 1, { kind: "session", session: "thread-a" });
    clock.advance(21 * 60_000);
    silence.check();
    expect(notices).toEqual([]);
    hub.flowRuns.decide(run.ticket, id, { approved: true });
    show(run.ticket, 1, { kind: "flow.node", node: "review", state: "approved" });
    clock.advance(21 * 60_000);
    silence.check();
    expect(notices).toEqual([run.ticket]);
  });

  it("records node states, pauses at an approval with a notice, and sends the owner's decision to the worker once", async () => {
    const flow = confirmedFlow();
    const { sent, show } = connectRunner();
    const run = await startRun(flow);
    tickWork();
    const seen: string[] = [];
    const stop = hub.flows.subscribe((changed) => seen.push(changed));
    show(run.ticket, 1, { kind: "phase", phase: "started", detail: "started" });
    show(run.ticket, 1, { kind: "flow.artifacts", folder: "/runs/r1/flow" });
    for (const [node, state] of [["start", "done"], ["brief", "done"], ["draft", "running"], ["draft", "done"], ["check", "running"], ["check", "done"], ["review", "waiting"]] as const) {
      show(run.ticket, 1, { kind: "flow.node", node, state, ...(node === "draft" && state === "done" ? { outputs: { draft: "Hello" } } : {}) });
    }
    const approval = "00000000-0000-4000-8000-0000000000aa";
    show(run.ticket, 1, { kind: "flow.approval", id: approval, node: "review", title: "Review", summary: "Read it.\n\ndraft:\nDear gardener", images: [{ name: "letter.png", data: `data:image/png;base64,${Buffer.from("letter").toString("base64")}` }] });
    stop();
    expect(hub.tickets.get(run.ticket)?.approval).toEqual({ kind: "flow", id: approval, title: "Review" });
    const waiting = ((await (await call("GET", "/api/waiting")).json()) as { cards: unknown[] }).cards;
    expect(waiting).toEqual([expect.objectContaining({ kind: "approval", key: `approval:${approval}`, request: {
      type: "flow", id: approval, flow, title: "Review", summary: "Read it.\n\ndraft:\nDear gardener", images: [{ name: "letter.png", mediaType: "image/png", size: 6 }],
    } })]);
    const image = await call("GET", `/api/tickets/${run.ticket}/approvals/${approval}/images/0`);
    expect([image.status, image.headers.get("content-type"), await image.text()]).toEqual([200, "image/png", "letter"]);
    expect((await call("GET", `/api/tickets/${run.ticket}/approvals/${approval}/images/1`)).status).toBe(404);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((id) => id === flow)).toBe(true);
    const listed = ((await (await call("GET", `/api/flows/${flow}/runs`)).json()) as { runs: FlowRun[] }).runs;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ state: "working", outputs: { draft: { draft: "Hello" } }, nodes: { start: "done", draft: "done", check: "done", review: "waiting" }, approval: { id: approval, node: "review", decision: null } });
    const topic = hub.flows.topicOf(flow);
    const notices = hub.conversations.stream(Number.MAX_SAFE_INTEGER, 50, { kind: "repository", repository: "local:rhino" }).entries.filter((item) => item.topic.id === topic);
    expect(notices.some((item) => item.entry.kind === "notice")).toBe(true);

    expect((await call("POST", `/api/flows/runs/${run.ticket}/approvals/00000000-0000-4000-8000-0000000000bb`, { approved: true })).status).toBe(409);
    const decided = await call("POST", `/api/flows/runs/${run.ticket}/approvals/${approval}`, { approved: false, comment: "Make it warmer." });
    expect(decided.status).toBe(200);
    expect(((await decided.json()) as { run: FlowRun }).run.approval).toMatchObject({ decision: "rejected", comment: "Make it warmer." });
    expect(sent.filter((message) => message.type === "work.message").map((message) => message.type === "work.message" ? message.text : "")).toEqual([`[flow-approval ${approval}] rejected: Make it warmer.`]);
    expect((await call("POST", `/api/flows/runs/${run.ticket}/approvals/${approval}`, { approved: true })).status).toBe(409);
    expect(hub.tickets.get(run.ticket)).toMatchObject({ state: "working" });
    expect(hub.tickets.get(run.ticket)?.approval).toBeUndefined();
    expect(hub.waiting.cards()).toEqual([]);
  });

  it("forwards approval to the runner and clears the row before the node continues", async () => {
    const flow = confirmedFlow();
    const { sent, show } = connectRunner();
    const run = await startRun(flow);
    tickWork();
    const id = "00000000-0000-4000-8000-0000000000ad";
    show(run.ticket, 1, { kind: "phase", phase: "started", detail: "started" });
    show(run.ticket, 1, { kind: "flow.node", node: "review", state: "waiting" });
    show(run.ticket, 1, { kind: "flow.approval", id, node: "review", title: "Review", summary: "Read it.", images: [] });
    expect(hub.waiting.cards()).toMatchObject([{ key: `approval:${id}` }]);
    expect((await call("POST", `/api/flows/runs/${run.ticket}/approvals/${id}`, { approved: true })).status).toBe(200);
    expect(sent).toContainEqual(expect.objectContaining({ type: "work.message", text: `[flow-approval ${id}] approved` }));
    expect(hub.waiting.cards()).toEqual([]);
    expect(hub.tickets.get(run.ticket)?.approval).toBeUndefined();
  });

  it("drops an approval that a later attempt no longer waits for", async () => {
    const flow = confirmedFlow();
    const { show } = connectRunner();
    const run = await startRun(flow);
    tickWork();
    const approval = "00000000-0000-4000-8000-0000000000ac";
    show(run.ticket, 1, { kind: "phase", phase: "started", detail: "started" });
    show(run.ticket, 1, { kind: "flow.node", node: "review", state: "waiting" });
    show(run.ticket, 1, { kind: "flow.approval", id: approval, node: "review", title: "Review", summary: "Read it.", images: [] });
    expect(hub.waiting.cards().map(({ key }) => key)).toEqual([`approval:${approval}`]);
    hub.database.connection.prepare("INSERT INTO ticket_attempts (ticket_id, attempt, machine, engine, model, effort, state, created_at) VALUES (?, 2, 'mac', 'codex', 'model', 'low', 'running', 0)").run(run.ticket);
    expect(hub.waiting.cards()).toEqual([]);
    expect(hub.flowRuns.run(run.ticket)?.approval).toBeNull();
    expect((await call("POST", `/api/flows/runs/${run.ticket}/approvals/${approval}`, { approved: true })).status).toBe(409);
  });

  it("takes the ticket lock for an approval the brain decides, refusing it until the turn has read the current ticket", async () => {
    const flow = confirmedFlow();
    const { sent, show } = connectRunner();
    const run = await startRun(flow);
    tickWork();
    show(run.ticket, 1, { kind: "phase", phase: "started", detail: "started" });
    show(run.ticket, 1, { kind: "flow.node", node: "review", state: "waiting" });
    const approval = "00000000-0000-4000-8000-0000000000aa";
    show(run.ticket, 1, { kind: "flow.approval", id: approval, node: "review", title: "Review", summary: "Read it.", images: [] });
    const scope = await startOwnerTurn(hub, attachBrain(hub), call, "Approve the letter.");
    const read = () => requestBrainTool(hub, "read_ticket", { ticket: run.reference }, scope);
    const decide = () => requestBrainTool(hub, "flow_action", { action: "decide_approval", ownerRequested: true, ticket: run.ticket, approval, input: { approved: true } }, scope);
    const messages = () => sent.filter((message) => message.type === "work.message");

    expect(await decide()).toMatchObject({ isError: true, text: expect.stringContaining("Read ticket") });
    expect(await read()).toMatchObject({ isError: false });
    hub.database.connection.prepare("UPDATE tickets SET branch = ? WHERE id = ?").run("changed-elsewhere", run.ticket);
    expect(await decide()).toMatchObject({ isError: true, text: expect.stringContaining("changed since") });
    expect(messages()).toEqual([]);
    expect(hub.database.connection.prepare("SELECT * FROM flow_approvals").all()).toEqual([]);
    expect(await read()).toMatchObject({ isError: false });
    expect(await decide()).toMatchObject({ isError: false });
    expect(messages()).toHaveLength(1);
    expect(hub.database.connection.prepare("SELECT ticket_id FROM ticket_locks WHERE turn_id = ?").all(scope.turn)).toEqual([{ ticket_id: run.ticket }]);
  });

  it("resumes a stopped run as a new run that carries the finished nodes and their artifacts", async () => {
    const flow = confirmedFlow(onMachine("mac-mini"));
    const air = connectRunner("macbook-air");
    const { assignments, show } = connectRunner("mac-mini", 1);
    const run = await startRun(flow);
    tickWork();
    show(run.ticket, 1, { kind: "phase", phase: "started", detail: "started" });
    show(run.ticket, 1, { kind: "flow.artifacts", folder: "/runs/r1/flow" });
    for (const [node, state] of [["start", "done"], ["brief", "done"], ["draft", "done"], ["check", "failed"], ["draft", "running"]] as const) show(run.ticket, 1, { kind: "flow.node", node, state });
    expect((await call("POST", `/api/flows/runs/${run.ticket}/resume`, {})).status).toBe(409);
    expect((await call("POST", `/api/tickets/${run.ticket}/stop`, {})).status).toBe(202);
    const stopped = hub.flowRuns.run(run.ticket);
    expect(stopped).toMatchObject({ state: "stopped", resumable: true });
    const topic = hub.flows.topicOf(flow);
    expect(hub.conversations.archive(topic).ok).toBe(true);
    expect(hub.conversations.get(topic)?.topicState).toBe("archived");
    const newer = hub.flows.propose(flow, { title: "Letter", graph: onMachine("macbook-air") }, "editor");
    hub.flows.confirm(flow, newer.revision);
    const resumed = await call("POST", `/api/flows/runs/${run.ticket}/resume`, {});
    expect(resumed.status).toBe(201);
    const next = ((await resumed.json()) as { run: FlowRun }).run;
    expect(next).toMatchObject({ resumeOf: run.ticket, revision: 1, state: "working" });
    expect(hub.tickets.get(next.ticket)).toMatchObject({ conversation: topic, requiredMachine: "mac-mini", machine: "mac-mini" });
    expect(hub.conversations.get(topic)?.topicState).toBe("active");
    expect(hub.flowRuns.run(run.ticket)?.resumable).toBe(false);
    expect(hub.flowRuns.plan(next.ticket)).toMatchObject({ completed: ["start", "brief"], artifactsFrom: "/runs/r1/flow", inputs: { brief: "Thank the gardener." } });
    expect((await call("POST", `/api/flows/runs/${run.ticket}/resume`, {})).status).toBe(409);
    expect(assignments()).toMatchObject([{ ticket: run.ticket }, { ticket: next.ticket }]);
    expect(air.assignments()).toEqual([]);
  });

  it("pushes a finished or failed run under 定时任务完成 only while it is on, and not the owner's own stop", async () => {
    const device = createPushDevice();
    expect(hub.push?.subscribe({ endpoint: "http://127.0.0.1:9/device", keys: { p256dh: device.p256dh, auth: device.auth }, applicationServerKey: vapid.publicKey }, "http://localhost")).toBe("saved");
    const received = async () => {
      await hub.push?.idle();
      return pushes.map((body) => PushPayload.parse(JSON.parse(receivePush(device, body)))).sort((one, other) => one.tag.localeCompare(other.tag));
    };
    const flow = confirmedFlow();
    const { show } = connectRunner();
    const begin = async () => {
      const run = await startRun(flow);
      tickWork();
      show(run.ticket, 1, { kind: "phase", phase: "started", detail: "started" });
      return run;
    };
    const deliver = (run: FlowRun) => show(run.ticket, 1, { kind: "delivered", text: "Dear gardener", files: [], report: { en: "Sent", zh: "已发送" } });
    hub.settings.setPushCategories({ schedules: false });
    deliver(await begin());
    expect(await received()).toEqual([]);
    hub.settings.setPushCategories({ schedules: true });
    const done = await begin();
    deliver(done);
    const failed = await begin();
    hub.tickets.stop(failed.ticket, { en: "The check kept failing", zh: "检查一直失败" });
    const owned = await begin();
    expect((await call("POST", `/api/tickets/${owned.ticket}/stop`, {})).status).toBe(202);
    expect(await received()).toEqual([
      { title: "Letter", body: "运行完成", url: `/flows?flow=${flow}`, tag: `flow-run:${done.ticket}` },
      { title: "Letter", body: "运行失败：检查一直失败", url: `/flows?flow=${flow}`, tag: `flow-run:${failed.ticket}` },
    ]);
  });
});
