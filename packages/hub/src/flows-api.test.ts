import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FlowDetail, FlowExport, FlowGraph, FlowList, FlowProblem, FlowRevision } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storeTopic } from "./conversations.js";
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
    expect(copied.topic).not.toBe(flow.topic);
    expect(copied.revisions[0]).toMatchObject({ origin: "import", basedOn: null, state: "pending" });
    expect(hub.conversations.get(copied.topic!)?.repository).toBeNull();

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

describe("flow topics and brain tools", () => {
  const agentStep = { id: "summarize", kind: "agent", title: "Summarize", prompt: "Summarize the model.", inputs: [{ name: "model", kind: "file" }], outputs: [{ name: "summary", kind: "text" }] };
  const summaryEdge = { from: { node: "design", port: "model" }, to: { node: "summarize", port: "model" } };

  it("gives each flow a topic in its project", async () => {
    const flow = await create();
    expect(flow.topic).not.toBeNull();
    const topic = hub.conversations.get(flow.topic!);
    expect(topic).toMatchObject({ title: "Massing", repository: "local:rhino" });
    expect(hub.flows.forTopic(flow.topic!)?.id).toBe(flow.id);
  });

  it("restores an archived flow topic when its editor is opened", async () => {
    const flow = await create();
    expect(hub.conversations.archive(flow.topic!).ok).toBe(true);
    expect((await call("POST", `/api/flows/${flow.id}/open`, {})).status).toBe(200);
    expect(hub.conversations.get(flow.topic!)?.topicState).toBe("active");
  });

  it("gives flows from the same topic distinct conversations and backfills old flows on startup", async () => {
    const first = await create();
    const second = hub.flows.create("local:rhino", { title: "Another", graph: graph() }, "brain", first.topic!);
    expect(second.topic).not.toBe(first.topic);
    const legacy = await create();
    hub.database.connection.prepare("UPDATE flows SET topic = NULL WHERE id = ?").run(legacy.id);
    await hub.close();
    hub = await startTestHub({ config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock, workTicker: () => () => undefined });
    const listed = hub.flows.list();
    expect(listed).toHaveLength(3);
    expect(new Set(listed.map((flow) => flow.topic)).size).toBe(3);
    for (const flow of listed) expect(hub.conversations.get(flow.topic!)?.repository).toBe(flow.project);
  });

  it("reads the flow of its own topic and lists the flows of a project topic", async () => {
    const flow = await create();
    const dailyFlow = hub.flows.create(null, { title: "Daily", graph: graph() });
    const brain = attachBrain(hub);
    const own = await requestBrainTool(hub, "read_flow", {}, startToolTurn(brain, flow.topic!));
    expect(own.isError, own.text).toBe(false);
    const read = JSON.parse(own.text) as { flow: FlowDetail; latest: FlowRevision; link: string };
    expect(read.flow.id).toBe(flow.id);
    expect(read.latest).toMatchObject({ revision: 1, state: "pending" });
    expect(read.latest.definition.graph).toEqual(graph());
    expect(read.link).toBe(`/flows?flow=${flow.id}`);
    const projectTopic = storeTopic(hub.database, clock.now(), "Rhino", { repository: "local:rhino" });
    const listed = JSON.parse((await requestBrainTool(hub, "read_flow", {}, startToolTurn(brain, projectTopic))).text) as FlowList;
    expect(listed.flows.map((item) => item.id)).toEqual([flow.id]);
    const dailyTopic = hub.conversations.create().id;
    for (const [topic, args] of [[dailyTopic, {}], [projectTopic, { all: true }], [flow.topic!, { all: true }]] as const) {
      const result = await requestBrainTool(hub, "read_flow", args, startToolTurn(brain, topic));
      expect(result.isError, result.text).toBe(false);
      const all = JSON.parse(result.text) as FlowList;
      expect(all.flows.map((item) => item.id)).toEqual([flow.id, dailyFlow.id]);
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

    const fromFlowTopic = await requestBrainTool(hub, "read_flow", {}, startToolTurn(brain, flow.topic!));
    expect(fromFlowTopic.isError, fromFlowTopic.text).toBe(false);
    expect(JSON.parse(fromFlowTopic.text)).toMatchObject({
      flow: { id: flow.id, confirmedRevision: 1, latestRevision: 2, pending: 1 },
      latest: { revision: 2, origin: "brain", basedOn: 1, state: "pending", definition: { ...definition, title: "Revised routine" } },
    });
  });

  it("proposes a patch as a pending brain revision that only the owner confirms", async () => {
    const flow = await create();
    const brain = attachBrain(hub);
    const result = await requestBrainTool(hub, "propose_flow_revision", { basedOn: 1, patch: { addNodes: [agentStep], addEdges: [summaryEdge] } }, startToolTurn(brain, flow.topic!));
    expect(result.isError, result.text).toBe(false);
    expect(result.text).toContain(`[流程](/flows?flow=${flow.id})`);
    const detail = hub.flows.get(flow.id)!;
    expect(detail.revisions[1]).toMatchObject({ revision: 2, origin: "brain", basedOn: 1, state: "pending" });
    expect(detail.confirmedRevision).toBeNull();
    expect(hub.flows.revision(flow.id, 2)?.definition.graph.nodes.map((node) => node.id)).toContain("summarize");
    const tools = await requestBrainTool(hub, "confirm_flow_revision", { flow: flow.id, revision: 2 }, startToolTurn(brain, flow.topic!));
    expect(tools.isError).toBe(true);
    expect((await call("POST", `/api/flows/${flow.id}/revisions/2/confirm`, {})).status).toBe(200);
  });

  it("refuses invalid proposals with the failing rule and stale or ambiguous ones", async () => {
    const flow = await create();
    const brain = attachBrain(hub);
    const turn = startToolTurn(brain, flow.topic!);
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
