import { describe, expect, it } from "vitest";
import {
  flowSources,
  flowWorkerMachines,
  workPath,
  scheduleDefinition,
  scheduleOfDefinition,
  isBrainFlow,
  applyFlowPatch,
  checkFlowDefinition,
  flowDiff,
  pagePath,
  pageRoute,
  FlowDefinition,
  FlowExport,
  FlowGraph,
  FlowNode,
  flowOrder,
  flowProblems,
  type FlowRule,
  flowRules,
  ServerMessage,
} from "./index.js";

function sampleGraph(): FlowGraph {
  return {
    nodes: [
      { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } },
      { id: "brief", kind: "input", title: "Brief", source: { type: "project-path", path: "inputs/brief.md" }, outputs: [{ name: "brief", kind: "file" }] },
      { id: "params", kind: "input", title: "Parameters", source: { type: "parameters", schema: { type: "object" }, value: { floors: 3 } }, outputs: [{ name: "params", kind: "json", schema: { type: "object" } }] },
      {
        id: "design", kind: "agent", title: "Design", prompt: "Draft the massing.",
        inputs: [{ name: "brief", kind: "file" }, { name: "params", kind: "json" }, { name: "notes", kind: "text", required: false }],
        outputs: [{ name: "model", kind: "file" }, { name: "renders", kind: "images" }, { name: "report", kind: "text" }],
        tools: ["MCP_Rhino"], separateSession: false,
      },
      { id: "export", kind: "script", title: "Export", command: "node tools/export.mjs", parameters: { FORMAT: "3dm" }, inputs: [{ name: "model", kind: "file" }], outputs: [{ name: "package", kind: "folder" }] },
      { id: "verify", kind: "check", title: "Verify", command: "node tools/verify.mjs", pass: { exitCode: 0 }, inputs: [{ name: "package", kind: "folder" }], outputs: [{ name: "package", kind: "folder" }] },
      { id: "review", kind: "approval", title: "Review", summary: "Check the renders.", images: "renders", inputs: [{ name: "renders", kind: "images" }, { name: "report", kind: "text" }], outputs: [{ name: "report", kind: "text" }] },
      { id: "deliver", kind: "output", title: "Deliver", destination: { type: "project-path", path: "deliverables/package" }, inputs: [{ name: "package", kind: "folder" }] },
      { id: "tell", kind: "output", title: "Tell", destination: { type: "topic" }, inputs: [{ name: "report", kind: "text" }] },
    ],
    edges: [
      { from: { node: "brief", port: "brief" }, to: { node: "design", port: "brief" } },
      { from: { node: "params", port: "params" }, to: { node: "design", port: "params" } },
      { from: { node: "design", port: "model" }, to: { node: "export", port: "model" } },
      { from: { node: "export", port: "package" }, to: { node: "verify", port: "package" } },
      { from: { node: "verify", port: "package" }, to: { node: "deliver", port: "package" } },
      { from: { node: "design", port: "renders" }, to: { node: "review", port: "renders" } },
      { from: { node: "design", port: "report" }, to: { node: "review", port: "report" } },
      { from: { node: "review", port: "report" }, to: { node: "tell", port: "report" } },
    ],
  };
}

const rulesOf = (graph: FlowGraph, runnable = true): FlowRule[] => flowProblems(graph, { runnable }).map((problem) => problem.rule);
const edit = (change: (graph: FlowGraph) => void): FlowGraph => {
  const graph = structuredClone(sampleGraph());
  change(graph);
  return graph;
};
const node = (graph: FlowGraph, id: string) => graph.nodes.find((item) => item.id === id)!;

describe("flow schemas", () => {
  it("accepts only positive whole minutes that fit a command timer", () => {
    for (const step of sampleGraph().nodes.filter((node) => node.kind === "script" || node.kind === "check")) {
      expect(FlowNode.parse({ ...step, timeoutMinutes: 90 })).toMatchObject({ timeoutMinutes: 90 });
      for (const timeoutMinutes of [-1, 0, 0.5, 36_000]) expect(FlowNode.safeParse({ ...step, timeoutMinutes }).success).toBe(false);
    }
  });

  it("uses one port contract on both sides of a relay and requires a typed, connected input to run", () => {
    const relay = { id: "junction", kind: "relay", title: "Relay", port: { name: "site", kind: "file" } } as const;
    const graph = sampleGraph();
    graph.nodes.push(relay);
    const source = graph.edges[0]!;
    graph.edges.splice(0, 1, { from: source.from, to: { node: relay.id, port: "site" } }, { from: { node: relay.id, port: "site" }, to: source.to });
    expect(checkFlowDefinition({ title: "Flow", graph }, { runnable: true }).ok).toBe(true);
    expect(FlowNode.safeParse({ ...relay, outputs: [{ name: "site", kind: "folder" }] }).success).toBe(false);
    graph.edges.shift();
    expect(rulesOf(graph)).toContain("missing-input");
    graph.nodes[graph.nodes.length - 1] = { ...relay, port: { name: "site", kind: "untyped" } };
    expect(checkFlowDefinition({ title: "Flow", graph }, { sketch: true }).ok).toBe(true);
    expect(checkFlowDefinition({ title: "Flow", graph }, { runnable: true }).ok).toBe(false);
  });

  it("accepts every node kind with several inputs and outputs per node", () => {
    const graph = FlowGraph.parse(sampleGraph());
    expect(new Set(graph.nodes.map((item) => item.kind))).toEqual(new Set(["trigger", "input", "agent", "script", "check", "approval", "output"]));
    expect(flowProblems(graph, { runnable: true })).toEqual([]);
    expect(checkFlowDefinition({ title: "Massing", graph }).ok).toBe(true);
  });

  it("accepts each trigger, input source and output destination", () => {
    for (const trigger of [{ type: "manual" }, { type: "cron", cron: "0 9 * * 1-5" }, { type: "once", at: 1_900_000_000_000 }, { type: "service", source: "ci" }]) {
      expect(FlowNode.safeParse({ id: "t", kind: "trigger", title: "T", trigger }).success, JSON.stringify(trigger)).toBe(true);
    }
    for (const source of [
      { type: "project-path", path: "inputs/site" },
      { type: "parameters", schema: { type: "object" } },
      { type: "owner", ask: "Upload the survey.", attachment: true },
      { type: "live-document", application: "rhino" },
    ]) {
      expect(FlowNode.safeParse({ id: "i", kind: "input", title: "I", source, outputs: [] }).success, JSON.stringify(source)).toBe(true);
    }
    for (const destination of [
      { type: "project-path", path: "deliverables/a.pdf" }, { type: "transfer" }, { type: "topic" },
      { type: "mail-draft", to: "someone@example.com", subject: "Report" }, { type: "issue", repository: "owner/name", title: "Follow up" },
    ]) {
      expect(FlowNode.safeParse({ id: "o", kind: "output", title: "O", destination, inputs: [] }).success, JSON.stringify(destination)).toBe(true);
    }
  });

  it("refuses unknown kinds, bad identifiers, unsafe paths and stray fields", () => {
    const bad: unknown[] = [
      { id: "x", kind: "branch", title: "X" },
      { id: "Bad Id", kind: "trigger", title: "X", trigger: { type: "manual" } },
      { id: "x", kind: "trigger", title: "X", trigger: { type: "cron", cron: "every day" } },
      { id: "x", kind: "input", title: "X", source: { type: "project-path", path: "../secret" }, outputs: [] },
      { id: "x", kind: "input", title: "X", source: { type: "project-path", path: "C:\\data" }, outputs: [] },
      { id: "x", kind: "input", title: "X", source: { type: "project-path", path: "../etc/passwd" }, outputs: [] },
      { id: "x", kind: "agent", title: "X", prompt: "", inputs: [], outputs: [] },
      { id: "x", kind: "agent", title: "X", prompt: "Go", inputs: [{ name: "Bad-Name", kind: "file" }], outputs: [] },
      { id: "x", kind: "agent", title: "X", prompt: "Go", inputs: [], outputs: [{ name: "a", kind: "video" }] },
      { id: "x", kind: "output", title: "X", destination: { type: "topic" }, inputs: [], outputs: [] },
      { id: "x", kind: "trigger", title: "X", trigger: { type: "manual" }, inputs: [] },
    ];
    for (const value of bad) expect(FlowNode.safeParse(value).success, JSON.stringify(value)).toBe(false);
    const refused = checkFlowDefinition({ title: "", graph: { nodes: [], edges: [] } });
    expect(refused.ok).toBe(false);
    expect(refused.problems[0]).toMatchObject({ rule: "schema", path: "title" });
  });

  it("round-trips an export file", () => {
    const file = { format: "super-agent2/flow", version: 1, flow: { title: "Massing", graph: sampleGraph() } };
    expect(FlowExport.parse(JSON.parse(JSON.stringify(file)))).toEqual(file);
    expect(FlowExport.safeParse({ ...file, version: 2 }).success).toBe(false);
    expect(FlowDefinition.safeParse({ title: "x", graph: { nodes: [], edges: [] }, extra: 1 }).success).toBe(false);
  });

  it("carries flow changes on the live channel", () => {
    expect(ServerMessage.parse({ type: "flows.changed", flow: "00000000-0000-4000-8000-000000000000", project: "local:rhino" }).type).toBe("flows.changed");
  });
});

describe("flow validation rules", () => {
  it("names every rule in the closed list", () => {
    expect([...flowRules]).toEqual([
      "schema", "duplicate-node", "duplicate-port", "unknown-node", "unknown-port", "port-kind", "port-schema",
      "input-fed-twice", "missing-input", "gate-passthrough", "cycle", "no-trigger", "brain-flow", "module", "workstream", "source", "worker-machines",
    ]);
  });

  it("collects worker agent, script and module machines and ignores the brain's machine", () => {
    const graph: FlowGraph = {
      nodes: [
        { id: "brain", kind: "agent", title: "Brain", prompt: "Summarize.", executor: "brain", machine: "brain-host", inputs: [], outputs: [] },
        { id: "worker", kind: "agent", title: "Worker", prompt: "Draft.", machine: "mac-mini", inputs: [], outputs: [] },
        { id: "script", kind: "script", title: "Script", command: "node draft.mjs", machine: "mac-mini", inputs: [], outputs: [] },
        { id: "module", kind: "module", title: "Module", module: { library: "owner/library", id: "render", version: "1.0.0", commit: "a".repeat(40) }, machine: "render-pc", inputs: [], outputs: [] },
      ],
      edges: [],
    };
    expect(flowWorkerMachines(graph)).toEqual(["mac-mini", "render-pc"]);
  });

  it("refuses a duplicate node id", () => {
    expect(rulesOf(edit((graph) => { graph.nodes.push({ ...node(graph, "tell") } as FlowNode); }))).toContain("duplicate-node");
  });

  it("refuses two ports with the same name on one side", () => {
    expect(rulesOf(edit((graph) => {
      const design = node(graph, "design");
      if (design.kind === "agent") design.outputs.push({ name: "model", kind: "file" });
    }))).toEqual(["duplicate-port"]);
  });

  it("refuses an edge to a missing node", () => {
    const problems = flowProblems(edit((graph) => { graph.edges.push({ from: { node: "ghost", port: "x" }, to: { node: "tell", port: "report" } }); }));
    expect(problems.map((problem) => problem.rule)).toContain("unknown-node");
    expect(problems.find((problem) => problem.rule === "unknown-node")).toMatchObject({ node: "ghost", edge: 8 });
  });

  it("refuses an edge from an input port or to an output port", () => {
    expect(rulesOf(edit((graph) => { graph.edges.push({ from: { node: "design", port: "brief" }, to: { node: "export", port: "model" } }); })))
      .toEqual(expect.arrayContaining(["unknown-port"]));
    expect(rulesOf(edit((graph) => { graph.edges[0] = { from: { node: "brief", port: "brief" }, to: { node: "design", port: "model" } }; })))
      .toEqual(expect.arrayContaining(["unknown-port", "missing-input"]));
  });

  it("refuses an approval that previews a port that is not an image-set input", () => {
    expect(rulesOf(edit((graph) => {
      const review = node(graph, "review");
      if (review.kind === "approval") review.images = "report";
    }))).toEqual(["unknown-port"]);
  });

  it("refuses ports of different kinds", () => {
    const problems = flowProblems(edit((graph) => { graph.edges[0] = { from: { node: "params", port: "params" }, to: { node: "design", port: "brief" } }; }));
    expect(problems.map((problem) => problem.rule)).toEqual(["port-kind"]);
    expect(problems[0]?.message).toContain("json output to a file input");
  });

  it("refuses a schema on a port that is not JSON", () => {
    expect(rulesOf(edit((graph) => {
      const tell = node(graph, "tell");
      if (tell.kind === "output") tell.inputs[0] = { name: "report", kind: "text", schema: { type: "string" } };
    }))).toEqual(["port-schema"]);
  });

  it("refuses an input fed by two edges but lets one output feed many inputs", () => {
    expect(rulesOf(edit((graph) => { graph.edges.push({ ...graph.edges[0]! }); }))).toEqual(["input-fed-twice"]);
    expect(rulesOf(edit((graph) => {
      graph.nodes.push({ id: "archive", kind: "output", title: "Archive", destination: { type: "transfer" }, inputs: [{ name: "package", kind: "folder" }] });
      graph.edges.push({ from: { node: "verify", port: "package" }, to: { node: "archive", port: "package" } });
    }))).toEqual([]);
  });

  it("refuses a required input with no edge and no default", () => {
    const problems = flowProblems(edit((graph) => { graph.edges.splice(1, 1); }), { runnable: true });
    expect(problems).toEqual([expect.objectContaining({ rule: "missing-input", node: "design", port: "params" })]);
    expect(rulesOf(edit((graph) => {
      graph.edges.splice(1, 1);
      const design = node(graph, "design");
      if (design.kind === "agent") design.inputs[1] = { name: "params", kind: "json", default: { floors: 2 } };
    }))).toEqual([]);
  });

  it("refuses a gate output that does not pass an input through", () => {
    expect(rulesOf(edit((graph) => {
      const verify = node(graph, "verify");
      if (verify.kind === "check") verify.outputs = [{ name: "package", kind: "file" }];
    }))).toEqual(expect.arrayContaining(["gate-passthrough"]));
    expect(rulesOf(edit((graph) => {
      const review = node(graph, "review");
      if (review.kind === "approval") review.outputs = [{ name: "summary", kind: "text" }];
    }))).toEqual(expect.arrayContaining(["gate-passthrough"]));
  });

  it("refuses a cycle and names its nodes", () => {
    const graph = edit((value) => {
      const design = node(value, "design");
      if (design.kind === "agent") design.inputs[2] = { name: "notes", kind: "text", required: false };
      value.edges.push({ from: { node: "review", port: "report" }, to: { node: "design", port: "notes" } });
    });
    const problems = flowProblems(graph);
    expect(problems.map((problem) => problem.rule)).toEqual(["cycle"]);
    expect(problems[0]?.message).toContain("design");
    expect(flowOrder(graph).cyclic).toEqual(expect.arrayContaining(["design", "review", "tell", "export", "verify", "deliver"]));
  });

  it("needs a trigger only for a runnable flow", () => {
    const graph = edit((value) => { value.nodes.splice(0, 1); });
    expect(rulesOf(graph, false)).toEqual([]);
    expect(rulesOf(graph, true)).toEqual(["no-trigger"]);
  });

  it("orders nodes by their edges and keeps the listed order between independent nodes", () => {
    expect(flowOrder(sampleGraph())).toEqual({
      order: ["start", "brief", "params", "design", "export", "verify", "review", "deliver", "tell"],
      cyclic: [],
    });
  });
});

describe("flow patches, diffs and links", () => {
  const definition = { title: "Massing", graph: sampleGraph() };
  const extra: FlowNode = { id: "archive", kind: "output", title: "Archive", destination: { type: "transfer" }, inputs: [{ name: "package", kind: "folder" }] };
  const archiveEdge = { from: { node: "verify", port: "package" }, to: { node: "archive", port: "package" } };

  it("adds, replaces and removes nodes and edges, dropping the edges of removed nodes", () => {
    const patched = applyFlowPatch(definition, {
      title: "Massing 2",
      addNodes: [extra],
      addEdges: [archiveEdge],
      replaceNodes: [{ id: "tell", kind: "output", title: "Tell the topic", destination: { type: "topic" }, inputs: [{ name: "report", kind: "text" }] }],
      removeNodes: ["deliver"],
    });
    if (!patched.ok) throw new Error(JSON.stringify(patched.problems));
    expect(patched.definition.title).toBe("Massing 2");
    expect(patched.definition.graph.nodes.map((item) => item.id)).toEqual(["start", "brief", "params", "design", "export", "verify", "review", "tell", "archive"]);
    expect(patched.definition.graph.edges.some((edge) => edge.to.node === "deliver")).toBe(false);
    expect(flowProblems(patched.definition.graph, { runnable: true })).toEqual([]);
    expect(flowDiff(definition.graph, patched.definition.graph)).toEqual({
      added: ["archive"], removed: ["deliver"], changed: ["tell"], addedEdges: [archiveEdge],
      removedEdges: [{ from: { node: "verify", port: "package" }, to: { node: "deliver", port: "package" } }],
    });
  });

  it("refuses a patch that names missing nodes or edges or adds an existing node", () => {
    const refused = applyFlowPatch(definition, { addNodes: [{ ...extra, id: "tell" }], removeNodes: ["ghost"], replaceNodes: [{ ...extra, id: "nowhere" }], removeEdges: [archiveEdge] });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.problems.map((problem) => problem.rule)).toEqual(["unknown-node", "unknown-node", "duplicate-node", "unknown-node"]);
  });

  it("treats a moved node as unchanged", () => {
    const moved = structuredClone(definition.graph);
    moved.nodes[0] = { ...moved.nodes[0]!, position: { x: 400, y: 20 } };
    expect(flowDiff(definition.graph, moved)).toEqual({ added: [], removed: [], changed: [], addedEdges: [], removedEdges: [] });
    expect(flowDiff(undefined, moved).added).toHaveLength(9);
  });

  it("links to a flow on the 流程 page", () => {
    const flow = "00000000-0000-4000-8000-000000000000";
    expect(pagePath({ view: "flows", flow })).toBe(`/flows?flow=${flow}`);
    expect(pageRoute("/flows", `?flow=${flow}`)).toEqual({ view: "flows", flow });
    expect(pageRoute("/flows", "?flow=nope")).toEqual({ view: "flows" });
  });
});

describe("scheduled flows", () => {
  const fields = { title: "清理空间", instruction: "Check free space.", machine: "mac-mini", repository: "owner/repo", recurrence: { cron: "0 3 * * 0" } };

  it("turns a schedule into a flow whose one step the brain runs, and back", () => {
    const definition = scheduleDefinition(fields);
    expect(isBrainFlow(definition.graph)).toBe(true);
    expect(checkFlowDefinition(definition, { runnable: true }).ok).toBe(true);
    expect(definition.graph.nodes.find((node) => node.id === "when")).toMatchObject({ title: fields.recurrence.cron });
    expect(definition.graph.nodes.find((node) => node.id === "topic")).toMatchObject({ title: "流程对话" });
    expect(scheduleDefinition({ ...fields, recurrence: { at: 1_900_000_000_000 } }).graph.nodes.find((node) => node.id === "when")).toMatchObject({ title: "一次性触发" });
    expect(scheduleOfDefinition(definition, "owner/repo")).toEqual(fields);
    expect(scheduleOfDefinition(definition, "local:rhino")).toEqual({ title: fields.title, instruction: fields.instruction, machine: "mac-mini", recurrence: fields.recurrence });
    for (const recurrence of [{ at: 1_900_000_000_000 }, { trigger: "loom" }]) {
      expect(scheduleOfDefinition(scheduleDefinition({ ...fields, recurrence }), null)).toMatchObject({ recurrence });
    }
    expect(scheduleOfDefinition({ title: "x", graph: sampleGraph() }, null)).toBeUndefined();
  });

  it("refuses a brain step with other steps, other outputs or without a timed trigger", () => {
    const definition = scheduleDefinition(fields);
    const graph = scheduleDefinition({ ...fields, lark: { channel: "briefing" } }).graph;
    expect(rulesOf(graph, true)).toEqual([]);
    const only = { nodes: graph.nodes.filter((node) => node.kind !== "output" || node.id === "lark"), edges: graph.edges.slice(1) };
    expect(rulesOf(only, true)).toEqual([]);
    expect(rulesOf({ ...only, edges: [] }, true)).toContain("brain-flow");
    expect(rulesOf({ ...graph, nodes: [...graph.nodes, { ...graph.nodes.at(-1)!, id: "again" }] }, true)).toContain("brain-flow");
    const manual = { ...definition.graph, nodes: definition.graph.nodes.map((node) => node.kind === "trigger" ? { ...node, trigger: { type: "manual" as const } } : node) };
    expect(rulesOf(manual, false)).toEqual([]);
    expect(rulesOf(manual, true)).toEqual(["brain-flow"]);
    const extra = { ...definition.graph, nodes: [...definition.graph.nodes, { id: "pack", kind: "script" as const, title: "Pack", command: "pack", inputs: [], outputs: [] }] };
    expect(rulesOf(extra, false)).toEqual(["brain-flow"]);
    const mail = { ...definition.graph, nodes: definition.graph.nodes.map((node) => node.kind === "output" ? { ...node, destination: { type: "transfer" as const } } : node) };
    expect(rulesOf(mail, false)).toEqual(["brain-flow"]);
  });
});

describe("flows bound to workstreams", () => {
  it("accepts workspace paths with a project-root prefix, source inputs and folder triggers on sources", () => {
    expect(FlowNode.safeParse({ id: "grid", kind: "input", title: "Grid", source: { type: "project-path", path: "/shared/grid.json" }, outputs: [] }).success).toBe(true);
    expect(FlowNode.safeParse({ id: "grid", kind: "input", title: "Grid", source: { type: "project-path", path: "//server/share" }, outputs: [] }).success).toBe(false);
    expect(FlowNode.safeParse({ id: "model", kind: "input", title: "Model", source: { type: "project-source", name: "wireframe" }, outputs: [] }).success).toBe(true);
    expect(FlowNode.safeParse({ id: "when", kind: "trigger", title: "When", trigger: { type: "folder", path: ".", source: "shop-dwgs", pattern: "*.dwg", items: "files" } }).success).toBe(true);
    expect(workPath("P:/met", "P:/met/01_EPS", "deliverables/a.txt")).toEqual({ base: "P:/met/01_EPS", parts: ["deliverables", "a.txt"] });
    expect(workPath("P:/met", "P:/met/01_EPS", "/inputs/a.txt")).toEqual({ base: "P:/met", parts: ["inputs", "a.txt"] });
    expect(workPath("P:/met", undefined, "inputs/a.txt")).toEqual({ base: "P:/met", parts: ["inputs", "a.txt"] });
    const graph = { nodes: [
      { id: "model", kind: "input" as const, title: "Model", source: { type: "project-source" as const, name: "wireframe" }, outputs: [] },
      { id: "when", kind: "trigger" as const, title: "When", trigger: { type: "folder" as const, path: ".", source: "shop-dwgs", pattern: "*", items: "files" as const } },
    ], edges: [] };
    expect(flowSources({ graph })).toEqual(["wireframe", "shop-dwgs"]);
    expect(applyFlowPatch({ title: "T", graph }, { workstream: "eps" })).toMatchObject({ ok: true, definition: { workstream: "eps" } });
  });
});

it("requires the write-back material itself to pass through an approval", () => {
  const port = { name: "files", kind: "folder" } as const;
  const graph: FlowGraph = {
    nodes: [
      { id: "input", title: "Drawings", kind: "input", source: { type: "project-path", path: "runs/drawings" }, outputs: [port] },
      { id: "review", title: "Review drawings", kind: "approval", summary: "Review the originals.", inputs: [port], outputs: [port] },
      { id: "replace", title: "Update drawings", kind: "output", destination: { type: "source-write-back", name: "drawings" }, inputs: [port] },
    ],
    edges: [
      { from: { node: "input", port: "files" }, to: { node: "review", port: "files" } },
      { from: { node: "review", port: "files" }, to: { node: "replace", port: "files" } },
    ],
  };
  expect(flowProblems(graph)).toEqual([]);
  expect(flowSources({ graph })).toEqual(["drawings"]);
  graph.edges[1]!.from.node = "input";
  expect(flowProblems(graph)).toEqual([expect.objectContaining({ node: "replace", rule: "gate-passthrough" })]);
});

it("accepts only a single required text input and a short optional title for Lark", () => {
  const graph = sampleGraph();
  const output = graph.nodes.find((node) => node.id === "tell");
  if (output?.kind !== "output") throw new Error("Missing output");
  output.destination = { type: "lark", title: "Report" };
  expect(checkFlowDefinition({ title: "Report", graph }, { runnable: true }).ok).toBe(true);
  for (const destination of [{ type: "lark", title: "x".repeat(201) }, { type: "lark", recipient: "other" }, { type: "lark", channel: "unknown" }]) {
    expect(FlowNode.safeParse({ ...output, destination }).success).toBe(false);
  }
  output.inputs = [{ name: "report", kind: "file" }];
  expect(flowProblems(graph)).toContainEqual(expect.objectContaining({ node: "tell", message: expect.stringContaining("required text") }));
});
