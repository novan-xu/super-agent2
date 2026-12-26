import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrainInput, type FlowDetail, type FlowExport, type FlowGraph, type FlowList, type FlowProblem, type FlowRevision, protocolVersion, type RunningTurn } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BrainLink, storeTopic } from "./conversations.js";
import { createPeerFlows } from "./peer-flows.js";
import { createPeerQueue, type PeerPayload } from "./peer-exchange.js";
import type { Hub } from "./hub.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { attachBrain, requestBrainTool, startToolTurn } from "./testing/brain-tools.js";
import { startTestHub } from "./testing/http.js";

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-flows-"));
  key = await signingKey("key-1");
  clock = new TestClock();
  hub = await startTestHub({ config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock, workTicker: () => () => undefined });
  const created = hub.localProjects.create({ slug: "rhino", name: "Rhino", path: join(dataDir, "rhino") });
  expect(created.ok).toBe(true);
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

function graph(): FlowGraph {
  return {
    nodes: [
      { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } },
      { id: "site", kind: "input", title: "Site", source: { type: "project-path", path: "inputs/site.3dm" }, outputs: [{ name: "site", kind: "file" }] },
      { id: "brief", kind: "input", title: "Brief", source: { type: "owner", ask: "Describe the brief." }, outputs: [{ name: "brief", kind: "text" }] },
      {
        id: "design", kind: "agent", title: "Design", prompt: "Model the massing.",
        inputs: [{ name: "site", kind: "file" }, { name: "brief", kind: "text" }],
        outputs: [{ name: "model", kind: "file" }, { name: "renders", kind: "images" }],
      },
      { id: "deliver", kind: "output", title: "Deliver", destination: { type: "project-path", path: "deliverables/model.3dm" }, inputs: [{ name: "model", kind: "file" }] },
      { id: "show", kind: "output", title: "Show", destination: { type: "transfer" }, inputs: [{ name: "renders", kind: "images" }] },
    ],
    edges: [
      { from: { node: "site", port: "site" }, to: { node: "design", port: "site" } },
      { from: { node: "brief", port: "brief" }, to: { node: "design", port: "brief" } },
      { from: { node: "design", port: "model" }, to: { node: "deliver", port: "model" } },
      { from: { node: "design", port: "renders" }, to: { node: "show", port: "renders" } },
    ],
  };
}

async function create(definition: unknown = { title: "Massing", description: "Site to model", graph: graph() }): Promise<FlowDetail> {
  const response = await call("POST", "/api/flows", { project: "local:rhino", definition });
  expect(response.status).toBe(201);
  return ((await response.json()) as { flow: FlowDetail }).flow;
}

describe("flows API", () => {
  it("persists layout separately and ignores position-only proposals", async () => {
    const flow = await create();
    expect((await call("POST", `/api/flows/${flow.id}/layout`, { node: "start", position: { x: 120, y: 80 } })).status).toBe(200);
    expect(hub.flows.revision(flow.id, 1)?.definition.graph.nodes[0]?.position).toEqual({ x: 120, y: 80 });
    expect((await call("POST", `/api/flows/${flow.id}/layout`, { node: "start", position: { x: "invalid", y: 0 } })).status).toBe(400);
    const moved = { title: "Massing", description: "Site to model", graph: graph() };
    moved.graph.nodes[0] = { ...moved.graph.nodes[0]!, position: { x: 200, y: 100 } };
    const response = await call("POST", `/api/flows/${flow.id}/revisions`, { definition: moved, basedOn: 1 });
    expect((await response.json() as { revision: number }).revision).toBe(1);
    expect(hub.flows.get(flow.id)?.revisions).toHaveLength(1);
    expect(hub.flows.revision(flow.id, 1)?.definition.graph.nodes[0]?.position).toEqual({ x: 200, y: 100 });
    const changed = await call("POST", `/api/flows/${flow.id}/revisions`, { definition: { ...moved, title: "Changed" }, basedOn: 1 });
    expect((await changed.json() as { revision: number }).revision).toBe(2);
    expect(hub.flows.revision(flow.id, 2)?.definition.graph.nodes[0]?.position).toEqual({ x: 200, y: 100 });
  });

  it("creates a flow as a pending first revision that is not yet runnable", async () => {
    const flow = await create();
    expect(flow).toMatchObject({ project: "local:rhino", title: "Massing", description: "Site to model", latestRevision: 1, confirmedRevision: null, pending: 1 });
    expect(flow.revisions).toEqual([expect.objectContaining({ revision: 1, origin: "editor", basedOn: null, state: "pending", confirmedAt: null, confirmedBy: null })]);
    expect(hub.flows.confirmed(flow.id)).toBeUndefined();
    const listed = (await (await call("GET", "/api/flows?project=local:rhino")).json()) as { flows: FlowDetail[] };
    expect(listed.flows.map((item) => item.id)).toEqual([flow.id]);
    expect(((await (await call("GET", "/api/flows?project=owner/other")).json()) as { flows: unknown[] }).flows).toEqual([]);
  });

  it("refuses a flow for an unknown project or an invalid graph and names the failing rule", async () => {
    expect((await call("POST", "/api/flows", { project: "local:missing", definition: { title: "X", graph: graph() } })).status).toBe(404);
    const broken = graph();
    broken.edges.pop();
    broken.edges.push({ from: { node: "design", port: "model" }, to: { node: "show", port: "renders" } });
    const response = await call("POST", "/api/flows", { project: "local:rhino", definition: { title: "X", graph: broken } });
    expect(response.status).toBe(422);
    const body = (await response.json()) as { error: string; problems: FlowProblem[] };
    expect(body.error).toBe("invalid_flow");
    expect(body.problems).toEqual([expect.objectContaining({ rule: "port-kind", node: "show", port: "renders" })]);
    const schema = await call("POST", "/api/flows", { project: "local:rhino", definition: { title: "X", graph: { nodes: [{ id: "a", kind: "branch" }], edges: [] } } });
    expect(schema.status).toBe(422);
    expect(((await schema.json()) as { problems: FlowProblem[] }).problems[0]?.rule).toBe("schema");
    expect(hub.flows.list()).toEqual([]);
  });

  it("revises, confirms with who and when, and keeps revisions immutable", async () => {
    const flow = await create();
    clock.advance(1_000);
    const confirmed = await call("POST", `/api/flows/${flow.id}/revisions/1/confirm`, {});
    expect(confirmed.status).toBe(200);
    const first = ((await confirmed.json()) as { flow: FlowDetail }).flow;
    expect(first).toMatchObject({ confirmedRevision: 1, pending: 0 });
    expect(first.revisions[0]).toMatchObject({ state: "confirmed", confirmedAt: clock.now(), confirmedBy: hub.flows.confirmed(flow.id)?.confirmedBy });
    expect(first.revisions[0]?.confirmedBy).toMatch(/@/);

    const changed = graph();
    changed.nodes.push({ id: "note", kind: "output", title: "Note", destination: { type: "topic" }, inputs: [{ name: "renders", kind: "images" }] });
    changed.edges.push({ from: { node: "design", port: "renders" }, to: { node: "note", port: "renders" } });
    const proposed = await call("POST", `/api/flows/${flow.id}/revisions`, { definition: { title: "Massing v2", graph: changed }, basedOn: 1 });
    expect(proposed.status).toBe(201);
    expect(((await proposed.json()) as { revision: number }).revision).toBe(2);
    expect((await call("POST", `/api/flows/${flow.id}/revisions`, { definition: { title: "Stale", graph: graph() }, basedOn: 1 })).status).toBe(409);
    expect(hub.flows.confirmed(flow.id)?.revision).toBe(1);

    const third = await call("POST", `/api/flows/${flow.id}/revisions`, { definition: { title: "Massing v3", graph: changed }, basedOn: 2 });
    expect(third.status).toBe(201);
    clock.advance(1_000);
    const later = ((await (await call("POST", `/api/flows/${flow.id}/revisions/3/confirm`, {})).json()) as { flow: FlowDetail }).flow;
    expect(later).toMatchObject({ title: "Massing v3", confirmedRevision: 3, latestRevision: 3, pending: 0 });
    expect(later.revisions.map((revision) => revision.state)).toEqual(["confirmed", "superseded", "confirmed"]);
    expect((await call("POST", `/api/flows/${flow.id}/revisions/2/confirm`, {})).status).toBe(409);
    expect((await call("POST", `/api/flows/${flow.id}/revisions/3/confirm`, {})).status).toBe(409);
    expect((await call("POST", `/api/flows/${flow.id}/revisions/3/discard`, {})).status).toBe(409);
    expect(hub.flows.confirmed(flow.id)?.definition.title).toBe("Massing v3");

    const revision = ((await (await call("GET", `/api/flows/${flow.id}/revisions/1`)).json()) as { revision: FlowRevision }).revision;
    expect(revision.definition.title).toBe("Massing");
    const { connection } = hub.database;
    expect(() => connection.prepare("UPDATE flow_revisions SET definition = '{}' WHERE flow = ? AND revision = 1").run(flow.id)).toThrow(/immutable/);
    expect(() => connection.prepare("UPDATE flow_revisions SET confirmed_by = 'someone' WHERE flow = ? AND revision = 1").run(flow.id)).toThrow(/already decided/);
    expect(() => connection.prepare("DELETE FROM flow_revisions WHERE flow = ?").run(flow.id)).toThrow(/kept/);
  });

  it("discards a pending revision and refuses to confirm a flow without a trigger", async () => {
    const withoutTrigger = graph();
    withoutTrigger.nodes.shift();
    const flow = await create({ title: "Draft", graph: withoutTrigger });
    const refused = await call("POST", `/api/flows/${flow.id}/revisions/1/confirm`, {});
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { problems: FlowProblem[] }).problems.map((problem) => problem.rule)).toEqual(["no-trigger"]);
    const revision = ((await (await call("GET", `/api/flows/${flow.id}/revisions/1`)).json()) as { revision: FlowRevision }).revision;
    expect(revision.problems.map((problem) => problem.rule)).toEqual(["no-trigger"]);
    const discarded = ((await (await call("POST", `/api/flows/${flow.id}/revisions/1/discard`, {})).json()) as { flow: FlowDetail }).flow;
    expect(discarded).toMatchObject({ pending: 0, confirmedRevision: null });
    expect(discarded.revisions[0]).toMatchObject({ state: "discarded", discardedAt: clock.now() });
    expect((await call("POST", `/api/flows/${flow.id}/revisions/1/confirm`, {})).status).toBe(409);
  });

  it("creates a pending revision when the content of a discarded one is saved again", async () => {
    const flow = await create();
    await call("POST", `/api/flows/${flow.id}/revisions/1/confirm`, {});
    const definition = { title: "Massing v2", graph: graph() };
    const save = async (basedOn: number) => (await (await call("POST", `/api/flows/${flow.id}/revisions`, { definition, basedOn })).json()) as { flow: FlowDetail; revision: number };
    expect((await save(1)).revision).toBe(2);
    await call("POST", `/api/flows/${flow.id}/revisions/2/discard`, {});
    const again = await save(2);
    expect(again).toMatchObject({ revision: 3, flow: { pending: 1, latestRevision: 3, completion: "pending" } });
    expect(again.flow.revisions.map((revision) => revision.state)).toEqual(["confirmed", "discarded", "pending"]);
    const prompt = hub.database.connection.prepare("SELECT e.prompt FROM conversation_entries e JOIN flow_revisions r ON r.completion_entry = e.id WHERE r.flow = ? AND r.revision = 3").get(flow.id);
    expect(prompt?.["prompt"]).toContain('Changes since revision 1: {"fields":["title","description"]');
    expect((await save(3)).revision).toBe(3);
    expect((await call("POST", `/api/flows/${flow.id}/revisions/3/confirm`, {})).status).toBe(200);
  });

  it("exports one revision as a file and imports it back as a proposed revision", async () => {
    const flow = await create();
    const exported = await call("GET", `/api/flows/${flow.id}/revisions/1/export`);
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-disposition")).toBe('attachment; filename="Massing-r1.flow.json"');
    const file = (await exported.json()) as FlowExport;
    expect(file).toEqual({ format: "super-agent2/flow", version: 1, flow: { title: "Massing", description: "Site to model", graph: graph() }, source: { flow: flow.id, revision: 1, project: "local:rhino" } });

    const copy = await call("POST", "/api/flows", { project: null, definition: file.flow, origin: "import" });
    expect(copy.status).toBe(201);
    const { flow: copied } = await copy.json() as { flow: FlowDetail };
    expect(copied.topic).toBeNull();
    expect(copied.revisions[0]).toMatchObject({ origin: "import", basedOn: null, state: "pending" });

    const imported = await call("POST", `/api/flows/${flow.id}/import`, { ...file, flow: { ...file.flow, title: "Massing imported" } });
    expect(imported.status).toBe(201);
    const body = (await imported.json()) as { flow: FlowDetail; revision: number };
    expect(body.revision).toBe(2);
    expect(body.flow.revisions[1]).toMatchObject({ origin: "import", basedOn: 1, state: "pending", title: "Massing imported" });
    expect(hub.flows.revision(flow.id, 2)?.definition.graph).toEqual(graph());

    expect((await call("POST", `/api/flows/${flow.id}/import`, { format: "other", version: 1, flow: file.flow })).status).toBe(422);
    const invalid = { ...file, flow: { ...file.flow, graph: { ...file.flow.graph, edges: [...file.flow.graph.edges, file.flow.graph.edges[0]] } } };
    const refused = await call("POST", `/api/flows/${flow.id}/import`, invalid);
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { problems: FlowProblem[] }).problems.map((problem) => problem.rule)).toEqual(["input-fed-twice"]);
    expect((await call("GET", `/api/flows/${flow.id}/revisions/9/export`)).status).toBe(404);
  });

  it("serves only known flows and refuses writes from another origin", async () => {
    const flow = await create();
    expect((await call("GET", "/api/flows/00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await call("POST", "/api/flows/00000000-0000-4000-8000-000000000000/revisions/1/confirm", {})).status).toBe(404);
    expect((await call("POST", `/api/flows/${flow.id}/revisions/1/confirm`, { extra: true })).status).toBe(400);
    const base = `http://127.0.0.1:${hub.address.port}`;
    const foreign = await fetch(`${base}/api/flows/${flow.id}/revisions/1/confirm`, {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json", origin: "https://elsewhere.example" },
      body: "{}",
    });
    expect(foreign.status).toBe(403);
    expect(hub.flows.get(flow.id)?.confirmedRevision).toBeNull();
  });

  it("announces changes to listeners with the flow and its project", async () => {
    const seen: string[] = [];
    const stop = hub.flows.subscribe((flow, project) => seen.push(`${project} ${flow}`));
    const flow = await create();
    await call("POST", `/api/flows/${flow.id}/revisions/1/confirm`, {});
    stop();
    expect(seen).toEqual([`local:rhino ${flow.id}`, `local:rhino ${flow.id}`]);
  });
});

describe("flow conversations and brain tools", () => {
  const agentStep = { id: "summarize", kind: "agent", title: "Summarize", prompt: "Summarize the model.", inputs: [{ name: "model", kind: "file" }], outputs: [{ name: "summary", kind: "text" }] };
  const summaryEdge = { from: { node: "design", port: "model" }, to: { node: "summarize", port: "model" } };

  async function openConversation(project: string | null): Promise<Response> {
    return call("POST", "/api/flows/conversation", { project });
  }

  async function projectConversation(project: string | null): Promise<string> {
    const response = await openConversation(project);
    expect(response.status).toBe(200);
    return ((await response.json()) as { topic: string }).topic;
  }

  function ownTopic(flow: string, title: string, project: string | null): string {
    const topic = storeTopic(hub.database, clock.now(), title, { repository: project });
    hub.database.connection.prepare("UPDATE flows SET topic = ? WHERE id = ?").run(topic, flow);
    return topic;
  }

  function capturingBrain(): { link: BrainLink; inputs: BrainInput[] } {
    const inputs: BrainInput[] = [];
    const link = hub.conversations.attach({ send: (message) => { if (message.type === "input") inputs.push(message.input); }, close: () => undefined });
    link.receive({ type: "hello", protocol: protocolVersion, running: [] });
    return { link, inputs };
  }

  async function flowsPageTurn(brain: BrainLink, topic: string, flow: string | null, words = "看看这个流程"): Promise<RunningTurn> {
    const sent = await call("POST", `/api/conversations/${topic}/messages`, { text: words, flowFocus: { flow } });
    expect(sent.status).toBe(202);
    const { entry } = (await sent.json()) as { entry: { id: string } };
    const turn = randomUUID();
    brain.receive({ type: "turn.started", conversation: topic, turn, provider: "gpt", model: "test", inputs: [entry.id] });
    return { conversation: topic, turn };
  }

  it("queues the newest offline sketch and lets the brain complete it once for owner confirmation", async () => {
    const flow = await create();
    await call("POST", `/api/flows/${flow.id}/revisions/1/confirm`, {});
    const topic = await projectConversation("local:rhino");
    const endpoint = `/api/flows/${flow.id}/revisions`;
    const step = { ...agentStep, title: "", prompt: "", description: "整理模型", inputs: [{ name: "model" }] };
    const sketch = { title: "First sketch", graph: { nodes: [...graph().nodes, step], edges: graph().edges } };
    expect((await call("POST", endpoint, { definition: sketch, basedOn: 1 })).status).toBe(201);
    const saved = await call("POST", endpoint, { definition: { ...sketch, title: "Latest sketch" }, basedOn: 2 });
    expect(await saved.json()).toMatchObject({ flow: { completion: "pending", confirmedRevision: 1 }, revision: 3 });
    const revision = hub.flows.revision(flow.id, 3)!;
    expect(revision.definition.graph.nodes.at(-1)).toMatchObject({ prompt: "", inputs: [{ name: "model", kind: "untyped" }] });
    expect((await call("POST", `${endpoint}/3/confirm`, {})).status).toBe(422);
    const { link, inputs } = capturingBrain();
    expect(inputs).toHaveLength(1);
    expect(inputs[0]!.text).toContain("basedOn 3");
    expect(inputs[0]!.text).toContain("Latest sketch");
    const turn = { conversation: topic, turn: randomUUID() };
    link.receive({ type: "turn.started", ...turn, provider: "gpt", model: "test", inputs: [inputs[0]!.id] });
    const completed = await requestBrainTool(hub, "propose_flow_revision", { flow: flow.id, basedOn: 3, patch: { replaceNodes: [{ ...agentStep, description: step.description }], addEdges: [summaryEdge] } }, turn);
    expect(completed.isError, completed.text).toBe(false);
    expect(inputs).toHaveLength(1);
    expect(hub.flows.get(flow.id)?.completion).toBeUndefined();
    expect(hub.flows.revision(flow.id, 4)).toMatchObject({ origin: "brain", basedOn: 3, state: "pending", problems: [] });
    expect(hub.flows.confirmed(flow.id)?.revision).toBe(1);
    expect((await call("POST", `${endpoint}/4/confirm`, {})).status).toBe(200);
  });

  it("keeps relay routing during automatic completion while accepting a corrected port type", async () => {
    const flow = await create();
    const original = graph();
    const edge = original.edges[0]!;
    const relay = { id: "junction", title: "Relay", kind: "relay" as const, port: { name: "site", kind: "untyped" as const }, position: { x: 300, y: 40 } };
    const end = { node: relay.id, port: relay.port.name };
    const sketch = { title: "Massing", graph: { nodes: [...original.nodes, relay], edges: [{ from: edge.from, to: end }, { from: end, to: edge.to }, ...original.edges.slice(1)] } };
    const topic = await projectConversation("local:rhino");
    const { link, inputs } = capturingBrain();
    expect((await call("POST", `/api/flows/${flow.id}/revisions`, { basedOn: 1, definition: sketch })).status).toBe(201);
    const turn = { conversation: topic, turn: randomUUID() };
    link.receive({ type: "turn.started", ...turn, provider: "gpt", model: "test", inputs: [inputs[0]!.id] });
    const bypass = await requestBrainTool(hub, "propose_flow_revision", { flow: flow.id, basedOn: 2, definition: { title: "Massing", graph: original } }, turn);
    expect(bypass.isError).toBe(true);
    expect(bypass.text).toContain("Keep the saved relay nodes");
    const completed = await requestBrainTool(hub, "propose_flow_revision", { flow: flow.id, basedOn: 2, patch: { replaceNodes: [{ ...relay, port: { name: "site", kind: "file" } }] } }, turn);
    expect(completed.isError, completed.text).toBe(false);
    expect(hub.flows.revision(flow.id, 3)?.definition.graph.edges).toEqual(sketch.graph.edges);
  });

  it("refuses stale completion turns even against a fresh base and signals an unresolved request", async () => {
    const flow = await create();
    const topic = await projectConversation("local:rhino");
    const { link, inputs } = capturingBrain();
    const save = (title: string, basedOn: number) => call("POST", `/api/flows/${flow.id}/revisions`, { definition: { title, graph: graph() }, basedOn });
    await save("First", 1);
    const first = { conversation: topic, turn: randomUUID() };
    link.receive({ type: "turn.started", ...first, provider: "gpt", model: "test", inputs: [inputs[0]!.id] });
    await save("Second", 2);
    for (const basedOn of [2, 3]) {
      const refused = await requestBrainTool(hub, "propose_flow_revision", { flow: flow.id, basedOn, patch: { title: "Stale" } }, first);
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("superseded");
    }
    link.receive({ type: "turn.finished", ...first, outcome: "completed", reason: null });
    expect(hub.flows.get(flow.id)?.completion).toBe("pending");
    const second = { conversation: topic, turn: randomUUID() };
    link.receive({ type: "turn.started", ...second, provider: "gpt", model: "test", inputs: [inputs[1]!.id] });
    link.receive({ type: "turn.finished", ...second, outcome: "completed", reason: null });
    expect(hub.flows.get(flow.id)).toMatchObject({ latestRevision: 3, completion: "needs-review" });
  });

  it("creates flows without a topic of their own and keeps one conversation per project", async () => {
    const flow = await create();
    const second = await create({ title: "Second", graph: graph() });
    expect(flow.topic).toBeNull();
    expect(second.topic).toBeNull();
    const topic = await projectConversation("local:rhino");
    expect(hub.conversations.get(topic)).toMatchObject({ title: "流程对话", repository: "local:rhino" });
    expect(await projectConversation("local:rhino")).toBe(topic);
    expect(hub.flows.topicOf(flow.id)).toBe(topic);
    expect(hub.flows.topicOf(second.id)).toBe(topic);
    const daily = await projectConversation(null);
    expect(daily).not.toBe(topic);
    expect(hub.conversations.get(daily)?.repository).toBeNull();
    expect(hub.flows.topicOf(hub.flows.create(null, { title: "Daily", graph: graph() }).id)).toBe(daily);
    expect(hub.conversations.list().filter((item) => item.repository === "local:rhino").map((item) => item.id)).toEqual([topic]);
    expect((await openConversation("local:missing")).status).toBe(404);
  });

  it("opens a project conversation before any flow exists, restores it when archived and follows a merge", async () => {
    const topic = await projectConversation("local:rhino");
    expect(hub.flows.list("local:rhino")).toEqual([]);
    expect(hub.conversations.archive(topic).ok).toBe(true);
    expect(hub.conversations.get(topic)?.topicState).toBe("archived");
    expect(await projectConversation("local:rhino")).toBe(topic);
    expect(hub.conversations.get(topic)?.topicState).toBe("active");
    const destination = storeTopic(hub.database, clock.now(), "Rhino", { repository: "local:rhino" });
    hub.database.connection.prepare("UPDATE conversations SET merged_into = ? WHERE id = ?").run(destination, topic);
    expect(await projectConversation("local:rhino")).toBe(destination);
    hub.database.connection.prepare("UPDATE conversations SET merged_into = NULL WHERE id = ?").run(topic);
    expect(await projectConversation("local:rhino")).toBe(destination);
  });

  it("keeps the topics of existing flows and restores one when its editor is opened", async () => {
    const flow = await create();
    const legacy = ownTopic(flow.id, "Massing", "local:rhino");
    const fresh = await create({ title: "Fresh", graph: graph() });
    expect(hub.flows.forTopic(legacy)?.id).toBe(flow.id);
    expect(hub.flows.topicOf(flow.id)).toBe(legacy);
    expect(hub.conversations.archive(legacy).ok).toBe(true);
    expect((await call("POST", `/api/flows/${flow.id}/open`, {})).status).toBe(200);
    expect(hub.conversations.get(legacy)?.topicState).toBe("active");
    await hub.close();
    hub = await startTestHub({ config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock, workTicker: () => () => undefined });
    expect(hub.flows.get(flow.id)?.topic).toBe(legacy);
    expect(hub.flows.get(fresh.id)?.topic).toBeNull();
  });

  it("names the focused flow in the brain's turn and reads it without an ID", async () => {
    const flow = await create();
    const other = await create({ title: "Other", graph: graph() });
    const topic = await projectConversation("local:rhino");
    const { link, inputs } = capturingBrain();
    const focused = await flowsPageTurn(link, topic, flow.id);
    expect(inputs.at(-1)?.text).toContain(`looking at the flow "Massing" (ID ${flow.id}, latest revision 1)`);
    const read = await requestBrainTool(hub, "read_flow", {}, focused);
    expect(read.isError, read.text).toBe(false);
    expect(JSON.parse(read.text)).toMatchObject({ flow: { id: flow.id }, latest: { revision: 1 } });
    link.receive({ type: "turn.finished", ...focused, outcome: "completed", reason: null });

    const switched = await flowsPageTurn(link, topic, other.id, "换一个");
    expect(switched.conversation).toBe(topic);
    expect(JSON.parse((await requestBrainTool(hub, "read_flow", {}, switched)).text)).toMatchObject({ flow: { id: other.id } });
    link.receive({ type: "turn.finished", ...switched, outcome: "completed", reason: null });

    const none = await flowsPageTurn(link, topic, null, "新建一个流程");
    expect(inputs.at(-1)?.text).toContain("no flow selected");
    const listed = JSON.parse((await requestBrainTool(hub, "read_flow", {}, none)).text) as FlowList;
    expect(listed.flows.map((item) => item.id)).toEqual([flow.id, other.id]);
    const refused = await requestBrainTool(hub, "propose_flow_revision", { basedOn: 1, patch: { title: "X" } }, none);
    expect(refused.isError).toBe(true);
    link.receive({ type: "turn.finished", ...none, outcome: "completed", reason: null });

    const plain = hub.conversations.send(topic, "普通消息");
    const elsewhere = randomUUID();
    link.receive({ type: "turn.started", conversation: topic, turn: elsewhere, provider: "gpt", model: "test", inputs: [plain!.id] });
    expect(inputs.at(-1)?.text).not.toContain("流程 page");
    const unfocused = JSON.parse((await requestBrainTool(hub, "read_flow", {}, { conversation: topic, turn: elsewhere })).text) as FlowList;
    expect(unfocused.flows.map((item) => item.id)).toEqual([flow.id, other.id]);
  });

  it("shows a flow created from the project conversation in the project's list", async () => {
    const topic = await projectConversation("local:rhino");
    const { link } = capturingBrain();
    const turn = await flowsPageTurn(link, topic, null, "帮我起草第一个流程");
    const changed = vi.fn();
    const stop = hub.flows.subscribe(changed);
    const created = await requestBrainTool(hub, "flow_action", { action: "create", ownerRequested: true, input: { project: "local:rhino", definition: { title: "Draft", graph: graph() } } }, turn);
    stop();
    expect(created.isError, created.text).toBe(false);
    const listed = hub.flows.list("local:rhino");
    expect(listed.map((item) => item.title)).toEqual(["Draft"]);
    expect(changed).toHaveBeenCalledWith(listed[0]!.id, "local:rhino");
    expect(hub.flows.topicOf(listed[0]!.id)).toBe(topic);
  });

  it("reads the flow of its own topic and lists the flows of a project topic", async () => {
    const flow = await create();
    const own = ownTopic(flow.id, "Massing", "local:rhino");
    const dailyFlow = hub.flows.create(null, { title: "Daily", graph: graph() });
    const brain = attachBrain(hub);
    const result = await requestBrainTool(hub, "read_flow", {}, startToolTurn(brain, own));
    expect(result.isError, result.text).toBe(false);
    const read = JSON.parse(result.text) as { flow: FlowDetail; latest: FlowRevision; link: string };
    expect(read.flow.id).toBe(flow.id);
    expect(read.latest).toMatchObject({ revision: 1, state: "pending" });
    expect(read.latest.definition.graph).toEqual(graph());
    expect(read.link).toBe(`/flows?flow=${flow.id}`);
    const projectTopic = storeTopic(hub.database, clock.now(), "Rhino", { repository: "local:rhino" });
    const listed = JSON.parse((await requestBrainTool(hub, "read_flow", {}, startToolTurn(brain, projectTopic))).text) as FlowList;
    expect(listed.flows.map((item) => item.id)).toEqual([flow.id]);
    const dailyTopic = hub.conversations.create().id;
    for (const [topic, args] of [[dailyTopic, {}], [projectTopic, { all: true }], [own, { all: true }]] as const) {
      const all = await requestBrainTool(hub, "read_flow", args, startToolTurn(brain, topic));
      expect(all.isError, all.text).toBe(false);
      expect((JSON.parse(all.text) as FlowList).flows.map((item) => item.id)).toEqual([flow.id, dailyFlow.id]);
    }
  });

  it.each(["owner/rhino", null])("reads and proposes a pending revision of a flow in %s from another repository", async (project) => {
    hub.repositories.link("owner/rhino", "novan-xu");
    hub.repositories.link("owner/garden", "novan-xu");
    const definition = { title: "Routine", graph: { nodes: [{ id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } }], edges: [] } };
    const flow = hub.flows.create(project, definition);
    expect((await call("POST", `/api/flows/${flow.id}/revisions/1/confirm`, {})).status).toBe(200);
    const brain = attachBrain(hub);
    const elsewhere = storeTopic(hub.database, clock.now(), "Garden", { repository: "owner/garden" });
    const turn = startToolTurn(brain, elsewhere);
    const read = await requestBrainTool(hub, "read_flow", { flow: flow.id }, turn);
    expect(read.isError, read.text).toBe(false);
    expect(JSON.parse(read.text)).toMatchObject({
      flow: { id: flow.id, project, latestRevision: 1 },
      latest: { revision: 1, definition, state: "confirmed" },
      link: `/flows?flow=${flow.id}`,
    });

    const changed = vi.fn();
    const stop = hub.flows.subscribe(changed);
    const proposed = await requestBrainTool(hub, "propose_flow_revision", { flow: flow.id, basedOn: 1, patch: { title: "Revised routine" } }, turn);
    stop();
    expect(proposed.isError, proposed.text).toBe(false);
    expect(proposed.text).toContain(`[流程](/flows?flow=${flow.id})`);
    expect(changed).toHaveBeenCalledExactlyOnceWith(flow.id, project);

    const { link } = capturingBrain();
    const fromFlowsPage = await requestBrainTool(hub, "read_flow", {}, await flowsPageTurn(link, await projectConversation(project), flow.id));
    expect(fromFlowsPage.isError, fromFlowsPage.text).toBe(false);
    expect(JSON.parse(fromFlowsPage.text)).toMatchObject({
      flow: { id: flow.id, confirmedRevision: 1, latestRevision: 2, pending: 1 },
      latest: { revision: 2, origin: "brain", basedOn: 1, state: "pending", definition: { ...definition, title: "Revised routine" } },
    });
  });

  it("proposes a patch to the focused flow as a pending brain revision that only the owner confirms", async () => {
    const flow = await create();
    const { link } = capturingBrain();
    const turn = await flowsPageTurn(link, await projectConversation("local:rhino"), flow.id);
    const result = await requestBrainTool(hub, "propose_flow_revision", { basedOn: 1, patch: { addNodes: [agentStep], addEdges: [summaryEdge] } }, turn);
    expect(result.isError, result.text).toBe(false);
    expect(result.text).toContain(`[流程](/flows?flow=${flow.id})`);
    const detail = hub.flows.get(flow.id)!;
    expect(detail.revisions[1]).toMatchObject({ revision: 2, origin: "brain", basedOn: 1, state: "pending" });
    expect(detail.confirmedRevision).toBeNull();
    expect(hub.flows.revision(flow.id, 2)?.definition.graph.nodes.map((node) => node.id)).toContain("summarize");
    const tools = await requestBrainTool(hub, "confirm_flow_revision", { flow: flow.id, revision: 2 }, turn);
    expect(tools.isError).toBe(true);
    expect((await call("POST", `/api/flows/${flow.id}/revisions/2/confirm`, {})).status).toBe(200);
  });

  it("refuses invalid proposals with the failing rule and stale or ambiguous ones", async () => {
    const flow = await create();
    const { link } = capturingBrain();
    const turn = await flowsPageTurn(link, await projectConversation("local:rhino"), flow.id);
    const invalid = await requestBrainTool(hub, "propose_flow_revision", { basedOn: 1, patch: { addNodes: [agentStep] } }, turn);
    expect(invalid.isError).toBe(true);
    expect(invalid.text).toContain("missing-input");
    const unknown = await requestBrainTool(hub, "propose_flow_revision", { basedOn: 1, patch: { removeNodes: ["ghost"] } }, turn);
    expect(unknown).toMatchObject({ isError: true });
    expect(unknown.text).toContain("ghost");
    const both = await requestBrainTool(hub, "propose_flow_revision", { basedOn: 1, patch: {}, definition: { title: "X", graph: graph() } }, turn);
    expect(both).toMatchObject({ isError: true });
    const malformed = await requestBrainTool(hub, "propose_flow_revision", { basedOn: 1, definition: { title: "X", graph: { nodes: [{ id: "a", kind: "branch" }], edges: [] } } }, turn);
    expect(malformed).toMatchObject({ isError: true });
    expect((await call("POST", `/api/flows/${flow.id}/revisions`, { definition: { title: "Owner edit", graph: graph() } })).status).toBe(201);
    const stale = await requestBrainTool(hub, "propose_flow_revision", { basedOn: 1, definition: { title: "Brain edit", graph: graph() } }, turn);
    expect(stale.isError).toBe(true);
    expect(stale.text).toContain("read revision 2");
    expect(hub.flows.get(flow.id)?.latestRevision).toBe(2);
  });
});

it("keeps an unlink that arrives before its first copy across retries", () => {
  const source = { id: "paired", name: "Laptop" };
  const queue = createPeerQueue(hub.database, () => [source.id]);
  const sync = createPeerFlows(hub.database, clock, hub.flows, queue, () => [source], () => []);
  const flow = randomUUID();
  const copy = { kind: "flow-copy", flow, definition: { title: "Report", graph: graph() }, project: null, generation: 1, revision: 1, seen: 0 } as const;
  const deliver = (payload: Extract<PeerPayload, { kind: "flow-copy" | "flow-unlink" }>, id = randomUUID()) =>
    queue.receive(source, { id, payload }, () => sync.receive(source, payload));
  deliver({ kind: "flow-unlink", flow, generation: 1 });
  deliver(copy);
  expect(hub.flows.get(flow)).toBeUndefined();
  const receipt = randomUUID();
  deliver({ ...copy, generation: 2 }, receipt);
  deliver({ ...copy, generation: 2 }, receipt);
  deliver({ kind: "flow-unlink", flow, generation: 1 });
  expect(hub.flows.get(flow)).toMatchObject({ latestRevision: 1, sync: { enabled: true } });
});
