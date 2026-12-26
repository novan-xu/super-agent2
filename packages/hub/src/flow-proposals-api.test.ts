import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DistilHistory, distilFlowDefinition, type DistilProposal, failureKey, type FlowGraph, type FlowProposalCard, type FlowRun, type HubToRunner, type MachineReport, projectEditsOf, protocolVersion, startingEngineTable, type WorkEvent,
} from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Hub } from "./hub.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { startTestHub } from "./testing/http.js";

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
    { id: "pack", kind: "script", title: "Pack", command: "pack", inputs: [], outputs: [] },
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

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-flow-proposals-"));
  key = await signingKey("key-1");
  clock = new TestClock();
  hub = await startTestHub({
    config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock,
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

function connectRunner() {
  hub.machines.add({ name: "mac", accessClientId: "mac.access" });
  const machine = hub.machines.get("mac")!;
  const sent: HubToRunner[] = [];
  const runner = hub.runners.attach(machine, { send: (message) => void sent.push(message), close: () => undefined });
  runner.receive({ type: "hello", protocol: protocolVersion, machine: { ...mac, localProjects: [{ id: "local:rhino", path: join(dataDir, "rhino"), reachable: true }] }, works: [] });
  const sequences = new Map<string, number>();
  const show = (ticket: number, attempt: number, event: WorkEvent) => {
    const id = `${ticket}:${attempt}`;
    const seq = (sequences.get(id) ?? 0) + 1;
    sequences.set(id, seq);
    runner.receive({ type: "work.event", ticket, attempt, seq, at: clock.now(), event });
  };
  return { sent, show };
}

function confirmedFlow(): string {
  const flow = hub.flows.create("local:rhino", { title: "Letter", graph });
  hub.flows.confirm(flow.id, 1);
  return flow.id;
}

async function startRun(flow: string, inputs: Record<string, string> = { brief: "Thank the gardener." }): Promise<FlowRun> {
  const response = await call("POST", `/api/flows/${flow}/runs`, { inputs });
  expect(response.status).toBe(201);
  return ((await response.json()) as { run: FlowRun }).run;
}

const report = { en: "Done.", zh: "完成。" };

function distilFlow(): string {
  const flow = hub.flows.create("local:rhino", distilFlowDefinition());
  hub.flows.confirm(flow.id, 1);
  return flow.id;
}

async function cards(flow: string): Promise<FlowProposalCard[]> {
  const response = await call("GET", `/api/flows/${flow}/proposals`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { proposals: FlowProposalCard[] }).proposals;
}

describe("consolidation proposals", () => {
  it("gives a consolidation run the approvals, rejections and check failures of the project's flows since the last consolidation", async () => {
    const letter = confirmedFlow();
    const { sent, show } = connectRunner();
    const run = await startRun(letter);
    tickWork();
    show(run.ticket, 1, { kind: "phase", phase: "started", detail: "started" });
    show(run.ticket, 1, { kind: "flow.node", node: "draft", state: "failed", note: "No draft" });
    show(run.ticket, 1, { kind: "flow.node", node: "pack", state: "failed", note: "STOP marker" });
    show(run.ticket, 1, { kind: "flow.node", node: "check", state: "failed", note: "Line 3 is longer than 80 characters\nmore output" });
    show(run.ticket, 1, { kind: "flow.node", node: "check", state: "done" });
    show(run.ticket, 1, { kind: "flow.node", node: "review", state: "waiting" });
    const approval = "00000000-0000-4000-8000-0000000000aa";
    show(run.ticket, 1, { kind: "flow.approval", id: approval, node: "review", title: "Review", summary: "Read it.", images: [] });
    expect((await call("POST", `/api/flows/runs/${run.ticket}/approvals/${approval}`, { approved: false, comment: "Add the greeting." })).status).toBe(200);
    show(run.ticket, 1, { kind: "delivered", text: "Dear gardener", files: [], report });

    const distil = distilFlow();
    const first = await startRun(distil, {});
    const history = DistilHistory.parse(JSON.parse(hub.flowRuns.plan(first.ticket)!.inputs["history"]!));
    expect(history).toMatchObject({
      project: "local:rhino", since: null,
      approvals: [{ flow: letter, run: run.reference, node: "review", decision: "rejected", comment: "Add the greeting." }],
      failures: [
        { failure: { check: "Letter/draft", line: "No draft" } },
        { failure: { check: "Letter/pack", line: "STOP marker" } },
        { flow: letter, run: run.reference, failure: { check: "Letter/check", key: failureKey("Letter/check", "Line 3 is longer than 80 characters"), line: "Line 3 is longer than 80 characters" } },
      ],
    });
    expect(history.flows.map((item) => item.title).sort()).toEqual(["Letter", "整理"]);
    tickWork();
    const task = sent.filter((message) => message.type === "work.task").at(-1);
    expect(task?.type === "work.task" ? task.task.flow?.inputs["history"] : undefined).toBe(hub.flowRuns.plan(first.ticket)!.inputs["history"]);
    show(first.ticket, 1, { kind: "phase", phase: "started", detail: "started" });
    show(first.ticket, 1, { kind: "delivered", text: null, files: [], report });

    const second = await startRun(distil, {});
    const later = DistilHistory.parse(JSON.parse(hub.flowRuns.plan(second.ticket)!.inputs["history"]!));
    expect(later.since).toBe(hub.flowRuns.run(first.ticket)!.createdAt);
    expect(later.approvals).toEqual([]);
    expect(later.failures).toEqual([]);
  });

  it("shows the proposals of a finished run; declining changes nothing, a document proposal starts a run with its edits and a flow edit becomes a pending revision", async () => {
    const letter = confirmedFlow();
    const distil = distilFlow();
    const { sent, show } = connectRunner();
    const run = await startRun(distil, {});
    tickWork();
    const evidence = { runs: ["20261001-0900_survey", "20261102-0900_export"], excerpts: ["00_rules/status.md:3: two sentences on one line"] };
    const proposals: DistilProposal[] = [
      { kind: "status", title: "Shorter status", content: "# Status\n\nThe letters are sent.\n", evidence },
      { kind: "decision", title: "Tone", record: "Use a warm tone.", evidence },
      {
        kind: "flow-edit", title: "Add the greeting step", flow: letter, evidence,
        patch: { addNodes: [{ id: "greet", kind: "agent", title: "Greeting", prompt: "Add the greeting.", inputs: [], outputs: [] }] },
      },
    ];
    show(run.ticket, 1, { kind: "phase", phase: "started", detail: "started" });
    show(run.ticket, 1, { kind: "flow.proposals", proposals });
    expect(await cards(distil)).toEqual([]);
    show(run.ticket, 1, { kind: "delivered", text: null, files: [], report });
    const shown = await cards(distil);
    expect(shown.map((card) => [card.index, card.proposal.kind, card.state])).toEqual([[0, "status", "pending"], [1, "decision", "pending"], [2, "flow-edit", "pending"]]);
    expect(shown[1]?.edits).toEqual(projectEditsOf(proposals[1]!));
    const topic = hub.flows.topicOf(distil);
    const notices = hub.conversations.stream(Number.MAX_SAFE_INTEGER, 50, { kind: "repository", repository: "local:rhino" }).entries.filter((item) => item.topic.id === topic && item.entry.kind === "notice");
    expect(notices.length).toBeGreaterThan(0);

    const tickets = hub.tickets.list().length;
    const declined = await call("POST", `/api/flows/runs/${run.ticket}/proposals/0`, { accept: false });
    expect(declined.status).toBe(200);
    expect(((await declined.json()) as { proposal: FlowProposalCard }).proposal).toMatchObject({ state: "declined", result: null });
    expect(hub.tickets.list()).toHaveLength(tickets);
    expect(hub.flows.get(letter)?.latestRevision).toBe(1);
    expect((await call("POST", `/api/flows/runs/${run.ticket}/proposals/0`, { accept: true })).status).toBe(409);
    expect((await call("POST", `/api/flows/runs/${run.ticket}/proposals/7`, { accept: true })).status).toBe(404);

    const accepted = await call("POST", `/api/flows/runs/${run.ticket}/proposals/1`, { accept: true });
    expect(accepted.status).toBe(200);
    const card = ((await accepted.json()) as { proposal: FlowProposalCard }).proposal;
    expect(card).toMatchObject({ state: "accepted", result: { flow: null, revision: null } });
    const applied = hub.tickets.get(card.result!.ticket!)!;
    expect(applied).toMatchObject({ directDelivery: "transfer", project: "local:rhino", conversation: topic });
    expect(hub.flowProposals.edits(applied.id)).toEqual(projectEditsOf(proposals[1]!));
    expect(hub.flowRuns.run(applied.id)).toBeUndefined();
    show(run.ticket, 1, { kind: "phase", phase: "started", detail: "started" });
    tickWork();
    const task = sent.filter((message) => message.type === "work.task" && message.task.ticket === applied.id).at(-1);
    expect(task?.type === "work.task" ? task.task.edits : undefined).toEqual(projectEditsOf(proposals[1]!));
    expect(task?.type === "work.task" ? task.task.task : "").toContain("00_rules/method.md: appended to");

    const revised = await call("POST", `/api/flows/runs/${run.ticket}/proposals/2`, { accept: true });
    expect(revised.status).toBe(200);
    expect(((await revised.json()) as { proposal: FlowProposalCard }).proposal).toMatchObject({ state: "accepted", result: { ticket: null, flow: letter, revision: 2 } });
    const detail = hub.flows.get(letter)!;
    expect(detail).toMatchObject({ confirmedRevision: 1, latestRevision: 2, pending: 1 });
    expect(detail.revisions.at(-1)).toMatchObject({ origin: "distillation", basedOn: 1, state: "pending" });
    expect(hub.flows.revision(letter, 2)?.definition.graph.nodes.map((node) => node.id)).toContain("greet");
    expect((await cards(distil)).map((item) => item.state)).toEqual(["declined", "accepted", "accepted"]);
  });
});
