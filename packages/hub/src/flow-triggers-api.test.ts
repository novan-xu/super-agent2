import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { type FlowDefinition, type FlowTrigger, parseTriggerValue } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hub } from "./hub.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { startTestHub } from "./testing/http.js";

const minute = 60_000;
let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-flow-triggers-"));
  clock = new TestClock();
  key = await signingKey("key-1");
  hub = await startTestHub({ config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock, workTicker: () => () => undefined, scheduleTicker: () => () => undefined });
  expect(hub.localProjects.create({ slug: "rhino", name: "Rhino", path: join(dataDir, "rhino") }).ok).toBe(true);
});

afterEach(async () => {
  await hub?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function definition(...triggers: FlowTrigger[]): FlowDefinition {
  return {
    title: "Nightly report",
    graph: {
      nodes: [
        ...triggers.map((trigger, index) => ({ id: `when-${index + 1}`, kind: "trigger" as const, title: `When ${index + 1}`, trigger })),
        { id: "draft", kind: "agent", title: "Draft", prompt: "Draft the report.", inputs: [], outputs: [{ name: "report", kind: "text" }] },
        { id: "tell", kind: "output", title: "Tell", destination: { type: "topic" }, inputs: [{ name: "report", kind: "text" }] },
      ],
      edges: [{ from: { node: "draft", port: "report" }, to: { node: "tell", port: "report" } }],
    },
  };
}

function confirmed(...triggers: FlowTrigger[]): string {
  const flow = hub.flows.create("local:rhino", definition(...triggers));
  hub.flows.confirm(flow.id, 1);
  return flow.id;
}

async function post(path: string): Promise<Response> {
  const base = `http://127.0.0.1:${hub.address.port}`;
  return fetch(`${base}${path}`, { method: "POST", headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json", origin: base }, body: "{}" });
}

const runs = (flow: string) => hub.flowRuns.list(flow);

function ask(source: string, words = "Organize."): number {
  const targets = hub.flowTriggers.requestTargets(source, { id: randomUUID(), kind: "topic", text: words });
  targets.queue();
  return targets.matched;
}

function asked(ticket: number): string[] {
  const value = parseTriggerValue(hub.flowRuns.plan(ticket)?.inputs["when-1"])?.request;
  if (value === undefined || !("json" in value)) throw new Error("The run has no request");
  return (value.json as { requests: { text: string }[] }).requests.map((request) => request.text);
}

describe("flow triggers", () => {
  it.each(["queued", "due"])("skips a broken %s item once and starts another flow in the same pass", (source) => {
    const once = { type: "once", at: clock.now() + minute } as const;
    const broken = confirmed(source === "queued" ? { type: "folder", path: "inputs", items: "files", pattern: "*" } : once);
    const other = confirmed(once);
    if (source === "queued") {
      hub.database.connection.prepare("INSERT INTO flow_trigger_items (flow, node, item, state, inputs, created_at) VALUES (?, 'when-1', 'a', 'queued', '{}', ?)").run(broken, clock.now());
    }
    const topic = hub.flows.topicOf(broken);
    const start = vi.spyOn(hub.flowRuns, "start").mockImplementationOnce(() => { throw new Error("Injected start failure"); });
    clock.advance(minute);
    hub.flowTriggers.tick();
    expect(start.mock.calls.map(([flow]) => flow)).toEqual([broken, other]);
    expect(runs(other)).toHaveLength(1);
    hub.flowTriggers.tick();
    expect(runs(broken)).toHaveLength(0);
    expect(hub.conversations.entries(topic).filter((entry) => entry.kind === "notice" && entry.text.includes("Injected start failure"))).toHaveLength(1);
    if (source === "queued") expect(hub.database.connection.prepare("SELECT state FROM flow_trigger_items WHERE flow = ?").get(broken)).toMatchObject({ state: "skipped" });
  });

  it("starts a cron run in an archived topic once confirmed and skips while a run is active", async () => {
    const nightly = definition({ type: "cron", cron: "*/10 * * * *" });
    nightly.graph.nodes = nightly.graph.nodes.map((node) => node.kind === "agent" ? { ...node, machine: "mac-mini" } : node);
    const pending = hub.flows.create("local:rhino", nightly);
    expect(hub.flows.get(pending.id)?.triggers).toEqual([]);
    clock.advance(30 * minute);
    hub.flowTriggers.tick();
    expect(runs(pending.id)).toEqual([]);
    hub.flows.confirm(pending.id, 1);
    const topic = hub.flows.topicOf(pending.id);
    expect(hub.conversations.archive(topic).ok).toBe(true);
    expect(hub.conversations.get(topic)?.topicState).toBe("archived");
    const next = hub.flows.get(pending.id)!.triggers[0]!;
    expect(next).toMatchObject({ node: "when-1", state: "active", trigger: { type: "cron", cron: "*/10 * * * *" } });
    expect(next.nextAt).toBeGreaterThan(clock.now());
    clock.advance(next.nextAt! - clock.now() - 1);
    hub.flowTriggers.tick();
    expect(runs(pending.id)).toEqual([]);
    clock.advance(1);
    hub.flowTriggers.tick();
    expect(runs(pending.id)).toMatchObject([{ revision: 1, state: "waiting" }]);
    expect(hub.tickets.get(runs(pending.id)[0]!.ticket)).toMatchObject({
      conversation: topic, requiredMachine: "mac-mini", startBlock: { pinned: true, zh: expect.stringContaining("mac-mini") },
    });
    expect(hub.conversations.get(topic)?.topicState).toBe("active");
    expect(hub.flows.get(pending.id)!.triggers[0]!.nextAt).toBe(next.nextAt! + 10 * minute);

    clock.advance(10 * minute);
    hub.flowTriggers.tick();
    expect(runs(pending.id)).toHaveLength(1);
    expect(hub.conversations.entries(topic).at(-1)).toMatchObject({ kind: "notice", text: expect.stringContaining("跳过") });
    expect((await post(`/api/tickets/${runs(pending.id)[0]!.ticket}/stop`)).status).toBe(202);
    clock.advance(10 * minute);
    hub.flowTriggers.tick();
    expect(runs(pending.id)).toHaveLength(2);
  });

  it("runs a one-time trigger once, and pauses and resumes the flow's triggers", async () => {
    const flow = confirmed({ type: "once", at: clock.now() + 5 * minute }, { type: "manual" });
    expect(hub.flows.get(flow)?.triggers).toMatchObject([{ node: "when-1", state: "active", nextAt: clock.now() + 5 * minute }]);
    expect((await post(`/api/flows/${flow}/pause`)).status).toBe(200);
    expect(hub.flows.get(flow)?.triggers).toMatchObject([{ state: "paused", nextAt: null }]);
    clock.advance(6 * minute);
    hub.flowTriggers.tick();
    expect(runs(flow)).toEqual([]);
    expect((await post(`/api/flows/${flow}/resume`)).status).toBe(200);
    expect(hub.flows.get(flow)?.triggers).toMatchObject([{ state: "completed", nextAt: null }]);

    expect(hub.conversations.entries(hub.flows.topicOf(flow)).at(-1)).toMatchObject({ kind: "notice", text: expect.stringContaining("请选一个新时间") });

    const later = confirmed({ type: "once", at: clock.now() + 5 * minute });
    clock.advance(5 * minute);
    hub.flowTriggers.tick();
    hub.flowTriggers.tick();
    expect(runs(later)).toHaveLength(1);
    expect(hub.flows.get(later)?.triggers).toMatchObject([{ state: "completed", nextAt: null }]);
    expect((await post(`/api/flows/${later}/delete`)).status).toBe(200);
    expect(hub.flows.get(later)).toBeUndefined();
  });

  it("isolates a failed service start and consumes its batch without losing another flow's request", () => {
    const broken = confirmed({ type: "service", source: "loom" });
    const other = confirmed({ type: "service", source: "loom" });
    const topic = hub.flows.topicOf(broken);
    vi.spyOn(hub.flowRuns, "start").mockImplementationOnce(() => { throw new Error("Injected service failure"); });
    expect(ask("loom", "First")).toBe(2);
    hub.flowTriggers.tick();
    expect(asked(runs(other)[0]!.ticket)).toEqual(["First"]);
    hub.flowTriggers.tick();
    expect(runs(broken)).toHaveLength(0);
    expect(hub.conversations.entries(topic).filter((entry) => entry.kind === "notice" && entry.text.includes("Injected service failure"))).toHaveLength(1);
    expect(ask("loom", "Second")).toBe(2);
    hub.flowTriggers.tick();
    expect(asked(runs(broken)[0]!.ticket)).toEqual(["Second"]);
  });

  it("starts a run for a service request and runs once more for requests that arrive during it", async () => {
    const flow = confirmed({ type: "service", source: "loom" });
    expect(ask("other")).toBe(0);
    expect(ask("loom", "First")).toBe(1);
    hub.flowTriggers.tick();
    expect(runs(flow)).toHaveLength(1);
    expect(ask("loom", "Second")).toBe(1);
    expect(ask("loom", "Third")).toBe(1);
    hub.flowTriggers.tick();
    expect(runs(flow)).toHaveLength(1);
    expect(asked(runs(flow)[0]!.ticket)).toEqual(["First"]);
    expect((await post(`/api/tickets/${runs(flow)[0]!.ticket}/stop`)).status).toBe(202);
    hub.flowTriggers.tick();
    hub.flowTriggers.tick();
    expect(runs(flow)).toHaveLength(2);
    expect(runs(flow).map((run) => asked(run.ticket))).toContainEqual(["Second", "Third"]);
  });

  it.each(["pause", "revision"])("drops requests still waiting after a %s", async (change) => {
    const flow = confirmed({ type: "service", source: "loom" });
    ask("loom", "First");
    hub.flowTriggers.tick();
    ask("loom", "Waiting");
    if (change === "pause") {
      expect((await post(`/api/flows/${flow}/pause`)).status).toBe(200);
      expect(ask("loom")).toBe(0);
      expect((await post(`/api/flows/${flow}/resume`)).status).toBe(200);
    } else {
      hub.flows.propose(flow, { ...definition({ type: "service", source: "loom" }), title: "Renamed" }, "editor");
      hub.flows.confirm(flow, 2);
    }
    expect((await post(`/api/tickets/${runs(flow)[0]!.ticket}/stop`)).status).toBe(202);
    hub.flowTriggers.tick();
    expect(runs(flow)).toHaveLength(1);
  });

  it("keeps a paused flow paused through revisions that change its executor or its triggers", () => {
    const cron = { type: "cron", cron: "0 9 * * *" } as const;
    const revise = (executor: "worker" | "brain", ...triggers: FlowTrigger[]) => {
      const base = definition(...triggers);
      const next = { ...base, graph: { ...base.graph, nodes: base.graph.nodes.map((node) => node.kind === "agent" ? { ...node, executor } : node) } };
      hub.flows.confirm(flow, hub.flows.propose(flow, next, "brain").revision);
      return hub.flows.get(flow)!;
    };
    const flow = confirmed(cron);
    hub.flowAction(flow, "pause");
    expect(revise("brain", cron)).toMatchObject({ scheduled: true, triggers: [{ state: "paused", nextAt: null }] });
    expect(revise("worker", cron)).toMatchObject({ scheduled: false, triggers: [{ state: "paused", nextAt: null }] });
    expect(revise("brain", cron)).toMatchObject({ scheduled: true, triggers: [{ state: "paused" }] });
    expect(revise("worker", { type: "manual" }).triggers).toEqual([]);
    expect(revise("worker", cron)).toMatchObject({ triggers: [{ state: "paused" }] });
    clock.advance(48 * 60 * minute);
    hub.flowTriggers.tick();
    hub.schedules.tick();
    expect(runs(flow)).toEqual([]);
    hub.flowAction(flow, "resume");
    expect(hub.flows.get(flow)).toMatchObject({ triggers: [{ state: "active" }] });
    expect(revise("brain", cron)).toMatchObject({ scheduled: true, triggers: [{ state: "active" }] });
  });

  it("reports a one-time trigger as missed only when it did not run before the pause", () => {
    const once = { type: "once", at: clock.now() + minute } as const;
    const cron = { type: "cron", cron: "0 9 * * *" } as const;
    const flow = confirmed(once, cron);
    clock.advance(minute);
    hub.flowTriggers.tick();
    expect(runs(flow)).toHaveLength(1);
    hub.flowAction(flow, "pause");
    hub.flows.confirm(flow, hub.flows.propose(flow, { ...definition(once, cron), title: "Renamed" }, "brain").revision);
    hub.flowAction(flow, "resume");
    expect(hub.flows.get(flow)?.triggers).toMatchObject([{ state: "completed" }, { state: "active" }]);
    expect(hub.conversations.entries(hub.flows.topicOf(flow)).filter((entry) => "text" in entry && entry.text?.includes("请选一个新时间"))).toEqual([]);
  });

  it("refuses a step the brain runs unless it is a single scheduled step reporting to the topic", () => {
    const base = definition({ type: "cron", cron: "0 9 * * *" });
    const brain = { ...base, graph: { ...base.graph, nodes: base.graph.nodes.map((node) => node.kind === "agent" ? { ...node, executor: "brain" as const } : node) } };
    const flow = hub.flows.create("local:rhino", brain);
    hub.flows.confirm(flow.id, 1);
    expect(hub.flows.get(flow.id)).toMatchObject({ scheduled: true, triggers: [{ state: "active" }] });
    expect(hub.schedules.list().schedules).toMatchObject([{ id: flow.id, title: "Nightly report", instruction: "Draft the report.", recurrence: { cron: "0 9 * * *" } }]);
    const twice = { ...brain, graph: { ...brain.graph, nodes: [...brain.graph.nodes, { id: "manual", kind: "trigger" as const, title: "Manual", trigger: { type: "manual" as const } }] } };
    expect(() => hub.flows.propose(flow.id, twice, "editor")).toThrow(/brain-flow/);
    const worker = hub.flows.propose(flow.id, base, "editor");
    hub.flows.confirm(flow.id, worker.revision);
    expect(hub.schedules.list().schedules).toEqual([]);
    expect(hub.flows.get(flow.id)).toMatchObject({ scheduled: false, triggers: [{ trigger: { type: "cron" }, state: "active" }] });
  });
});
