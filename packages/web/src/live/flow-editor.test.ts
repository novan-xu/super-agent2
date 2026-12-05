import { checkFlowDefinition, type FlowDefinition, flowPaletteKinds, flowProblems } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { compatibleOutputs, editFlow, editorOf, type FlowEditAction, type FlowEditor, headerHeight, layoutOf, nodeWidth, portHeight, portPoint } from "./flow-editor.js";

const empty: FlowDefinition = { title: "Flow", graph: { nodes: [], edges: [] } };
const run = (state: FlowEditor, ...actions: FlowEditAction[]) => actions.reduce(editFlow, state);

describe("the flow editor", () => {
  it("adds a node of every kind with unique ids and selects it", () => {
    const state = run(editorOf(empty), ...flowPaletteKinds.map((kind) => ({ type: "add", kind, title: kind }) as const), { type: "add", kind: "agent", title: "second" });
    expect(state.draft.graph.nodes.map((node) => node.id)).toEqual(["trigger-1", "input-1", "agent-1", "script-1", "check-1", "approval-1", "output-1", "agent-2"]);
    expect(state.selected).toEqual({ node: "agent-2" });
    expect(state.dirty).toBe(true);
    expect(new Set(state.draft.graph.nodes.map((node) => node.position?.y)).size).toBe(8);
    expect(checkFlowDefinition(state.draft).problems.every((problem) => problem.rule !== "schema")).toBe(true);
  });

  it("connects an output to an input, replacing the input's earlier edge, and refuses unknown ports", () => {
    let state = run(editorOf(empty), { type: "add", kind: "input", title: "A" }, { type: "add", kind: "input", title: "B" }, { type: "add", kind: "agent", title: "Agent" });
    const agent = state.draft.graph.nodes.find((node) => node.id === "agent-1")!;
    state = run(state, { type: "update", node: "agent-1", value: { ...agent, inputs: [{ name: "file", kind: "file" }] } as never });
    state = run(state, { type: "connect", from: { node: "input-1", port: "file" }, to: { node: "agent-1", port: "file" } });
    expect(state.selected).toEqual({ edge: 0 });
    state = run(state, { type: "connect", from: { node: "input-2", port: "file" }, to: { node: "agent-1", port: "file" } });
    expect(state.draft.graph.edges).toEqual([{ from: { node: "input-2", port: "file" }, to: { node: "agent-1", port: "file" } }]);
    expect(run(state, { type: "connect", from: { node: "input-1", port: "missing" }, to: { node: "agent-1", port: "file" } })).toBe(state);
    expect(run(state, { type: "connect", from: { node: "agent-1", port: "result" }, to: { node: "agent-1", port: "file" } })).toBe(state);
    const firstWire = { type: "connect", from: { node: "input-1", port: "file" }, to: { node: "agent-1", port: "file" } } as const;
    expect(run(state, { ...firstWire, mode: "add" })).toBe(state);
    expect(run(state, { ...firstWire, mode: "remove" })).toBe(state);
    const disconnected = run(state, { ...firstWire, from: { node: "input-2", port: "file" }, mode: "remove" });
    expect(disconnected.draft.graph.edges).toEqual([]);
    expect(run(disconnected, { ...firstWire, mode: "add" }).draft.graph.edges).toEqual([{ from: firstWire.from, to: firstWire.to }]);
    expect(compatibleOutputs(state.draft.graph, "agent-1", { name: "file", kind: "file" })).toEqual([{ node: "input-1", port: "file" }, { node: "input-2", port: "file" }]);
    expect(compatibleOutputs(state.draft.graph, "agent-1", { name: "notes", kind: "text" })).toEqual([]);
  });

  it("splits a wire at the pointer with its JSON schema and reconnects only a single destination", () => {
    const port = { name: "report", kind: "json", schema: { type: "object" } } as const;
    const wire = { from: { node: "source", port: "report" }, to: { node: "one", port: "data" } };
    const draft: FlowDefinition = { title: "Flow", graph: {
      nodes: [
        { id: "source", title: "Start", kind: "trigger", trigger: { type: "manual" }, outputs: [port] },
        ...["one", "two"].map((id) => ({ id, title: id, kind: "output" as const, destination: { type: "topic" as const }, inputs: [{ name: "data", kind: "json" as const, required: false }] })),
      ], edges: [wire],
    } };
    const split = editFlow(editorOf(draft), { type: "relay", id: "relay-1", edge: 0, center: { x: 60.75, y: 40.25 }, title: "Relay" });
    expect(split.draft.graph.nodes.at(-1)).toMatchObject({ kind: "relay", port, position: { x: 50.75, y: 30.25 } });
    expect(checkFlowDefinition(split.draft, { runnable: true }).ok).toBe(true);
    expect(layoutOf(split.draft.graph).get("one")).toEqual(layoutOf(draft.graph).get("one"));
    expect(editFlow(split, { type: "undo" }).draft).toEqual(draft);
    expect(editFlow(split, { type: "delete" }).draft).toEqual(draft);
    const chained = editFlow(split, { type: "relay", id: "relay-2", edge: 1, center: { x: 90, y: 40 }, title: "Relay" });
    expect(run(chained, { type: "select", selected: { nodes: ["relay-1", "relay-2"] } }, { type: "delete" }).draft).toEqual(draft);
    const fan = editFlow(split, { type: "connect", from: { node: "relay-1", port: "report" }, to: { node: "two", port: "data" } });
    expect(fan.draft.graph.edges).toHaveLength(3);
    expect(checkFlowDefinition(fan.draft, { runnable: true }).ok).toBe(true);
    expect(editFlow(fan, { type: "remove", node: "relay-1" }).draft.graph.edges).toEqual([]);
  });

  it("renames a node's edges with it and drops edges to ports that no longer exist", () => {
    let state = run(editorOf(empty), { type: "add", kind: "input", title: "A" }, { type: "add", kind: "output", title: "Out" });
    const output = state.draft.graph.nodes[1]!;
    state = run(state, { type: "update", node: "output-1", value: { ...output, inputs: [{ name: "file", kind: "file" }] } as never });
    state = run(state, { type: "connect", from: { node: "input-1", port: "file" }, to: { node: "output-1", port: "file" } });
    const input = state.draft.graph.nodes[0]!;
    state = run(state, { type: "update", node: "input-1", value: { ...input, id: "source" } });
    expect(state.draft.graph.edges[0]?.from).toEqual({ node: "source", port: "file" });
    expect(state.selected).toEqual({ node: "source" });
    const renamed = state.draft.graph.nodes[0]!;
    state = run(state, { type: "update", node: "source", value: { ...renamed, outputs: [{ name: "other", kind: "file" }] } as never });
    expect(state.draft.graph.edges).toEqual([]);
  });

  it("removes a node with its edges, and deletes the selection", () => {
    let state = run(editorOf(empty), { type: "add", kind: "input", title: "A" }, { type: "add", kind: "output", title: "Out" });
    const output = state.draft.graph.nodes[1]!;
    state = run(state, { type: "update", node: "output-1", value: { ...output, inputs: [{ name: "file", kind: "file" }] } as never },
      { type: "connect", from: { node: "input-1", port: "file" }, to: { node: "output-1", port: "file" } });
    expect(run(state, { type: "delete" }).draft.graph.edges).toEqual([]);
    const removed = run(state, { type: "select", selected: { node: "input-1" } }, { type: "delete" });
    expect(removed.draft.graph.nodes.map((node) => node.id)).toEqual(["output-1"]);
    expect(removed.draft.graph.edges).toEqual([]);
    expect(removed.selected).toBeNull();
  });

  it("binds the flow to a workstream and keeps the binding through later edits", () => {
    const bound = run(editorOf(empty), { type: "workstream", workstream: "eps" }, { type: "describe", title: "Renamed", description: "About" }, { type: "add", kind: "trigger", title: "Start" });
    expect(bound.draft).toMatchObject({ title: "Renamed", workstream: "eps" });
    expect(run(bound, { type: "workstream", workstream: undefined }).draft.workstream).toBeUndefined();
    expect(run(bound, { type: "undo" }, { type: "undo" }, { type: "undo" }).draft.workstream).toBeUndefined();
  });

  it("undoes content changes without undoing a drag", () => {
    let state = run(editorOf(empty), { type: "add", kind: "trigger", title: "Start" }, { type: "describe", title: "Renamed", description: "About" });
    state = run(state, { type: "drag", node: "trigger-1", position: { x: 50.4, y: 60 } }, { type: "drag", node: "trigger-1", position: { x: 300.6, y: 90 } });
    expect(state.draft.graph.nodes[0]?.position).toEqual({ x: 301, y: 90 });
    expect(state.draft.description).toBe("About");
    const undone = run(state, { type: "undo" });
    expect(undone.draft.graph.nodes[0]?.position).toEqual({ x: 301, y: 90 });
    expect(undone.draft.title).toBe(empty.title);
    const twice = run(undone, { type: "undo" });
    expect(twice.draft).toEqual(empty);
    expect(run(twice, { type: "undo" })).toBe(twice);
    const redone = run(twice, { type: "redo" }, { type: "redo" });
    expect(redone.draft).toEqual(state.draft);
    expect(run(redone, { type: "add", kind: "input", title: "In" }).future).toEqual([]);
  });

  it("keeps a layout-only drag clean and out of history", () => {
    const initial = run(editorOf(empty), { type: "add", kind: "trigger", title: "Start" });
    const clean = editorOf(initial.draft);
    const moved = run(clean, { type: "drag", node: "trigger-1", position: { x: 200, y: 100 } });
    expect(moved.dirty).toBe(false);
    expect(moved.past).toEqual([]);
    expect(moved.draft.graph.nodes[0]?.position).toEqual({ x: 200, y: 100 });
  });

  it("loads a definition as a clean editor", () => {
    const state = run(editorOf(empty), { type: "add", kind: "trigger", title: "Start" }, { type: "load", definition: empty });
    expect(state).toEqual({ draft: empty, past: [], future: [], selected: null, dirty: false });
  });

  it("lays out nodes without positions in columns by depth and finds port points", () => {
    const definition: FlowDefinition = {
      title: "Flow",
      graph: {
        nodes: [
          { id: "a", kind: "input", title: "A", source: { type: "project-path", path: "inputs/a" }, outputs: [{ name: "a", kind: "file" }, { name: "b", kind: "text" }] },
          { id: "b", kind: "output", title: "B", destination: { type: "topic" }, inputs: [{ name: "a", kind: "file" }] },
          { id: "c", kind: "trigger", title: "C", trigger: { type: "manual" }, position: { x: 500, y: 10 } },
        ],
        edges: [{ from: { node: "a", port: "a" }, to: { node: "b", port: "a" } }],
      },
    };
    expect(flowProblems(definition.graph)).toEqual([]);
    const layout = layoutOf(definition.graph);
    expect(layout.get("a")).toEqual({ x: 24, y: 24 });
    expect(layout.get("b")).toEqual({ x: 24 + nodeWidth(definition.graph.nodes[0]!) + 72, y: 24 });
    expect(layout.get("c")).toEqual({ x: 500, y: 10 });
    expect(portPoint(definition.graph.nodes[0]!, layout.get("a")!, "output", "b")).toEqual({ x: 24 + nodeWidth(definition.graph.nodes[0]!), y: 24 + headerHeight + 1.5 * portHeight });
    expect(portPoint(definition.graph.nodes[1]!, layout.get("b")!, "input", "a")).toEqual({ x: 24 + nodeWidth(definition.graph.nodes[0]!) + 72, y: 24 + headerHeight + portHeight / 2 });
    expect(portPoint(definition.graph.nodes[1]!, layout.get("b")!, "output", "a")).toBeUndefined();
  });
});
