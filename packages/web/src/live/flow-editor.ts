import {
  type FlowDefinition,
  type FlowEdge,
  type FlowEndpoint,
  type FlowGraph,
  type FlowInputPort,
  type FlowNode,
  type FlowNodeKind,
  type FlowOutputPort,
  type FlowPosition,
  compatiblePortKinds,
  flowInputs,
  flowOrder,
  flowOutputs,
  flowPaletteKinds,
} from "@super-agent2/protocol";

export type FlowSelection = { readonly node: string } | { readonly nodes: readonly string[] } | { readonly edge: number } | null;

export interface FlowEditor {
  readonly draft: FlowDefinition;
  readonly past: readonly FlowDefinition[];
  readonly future: readonly FlowDefinition[];
  readonly selected: FlowSelection;
  readonly dirty: boolean;
}

export type FlowEditAction =
  | { readonly type: "load"; readonly definition: FlowDefinition; readonly restored?: boolean }
  | { readonly type: "add"; readonly kind: FlowPaletteKind; readonly title: string; readonly position?: FlowPosition }
  | { readonly type: "insert"; readonly node: FlowNode; readonly center: FlowPosition }
  | { readonly type: "drag"; readonly node: string; readonly position: FlowPosition }
  | { readonly type: "update"; readonly node: string; readonly value: FlowNode; readonly renamedPort?: { side: "input" | "output"; from: string; to: string } }
  | { readonly type: "remove"; readonly node: string }
  | { readonly type: "connect"; readonly mode?: "add" | "remove" | "replace"; readonly from: FlowEndpoint; readonly to: FlowEndpoint }
  | { readonly type: "relay"; readonly id: string; readonly edge: number; readonly center: FlowPosition; readonly title: string }
  | { readonly type: "disconnect"; readonly edge: number }
  | { readonly type: "describe"; readonly title: string; readonly description: string }
  | { readonly type: "workstream"; readonly workstream: string | undefined }
  | { readonly type: "select"; readonly selected: FlowSelection }
  | { readonly type: "delete" }
  | { readonly type: "undo" }
  | { readonly type: "redo" };

export const relaySize = 20;
export const headerHeight = 30;
export const portHeight = 26;

export function nodeText(node: FlowNode): string {
  if (node.kind === "agent") return node.prompt;
  if (node.kind === "script" || node.kind === "check") return node.command;
  if (node.kind === "approval") return node.summary;
  if (node.kind === "input" && node.source.type === "owner") return node.source.ask;
  return node.description ?? "";
}

export function withNodeText(node: FlowNode, value: string): FlowNode {
  if (node.kind === "agent") return { ...node, prompt: value };
  if (node.kind === "script" || node.kind === "check") return { ...node, command: value };
  if (node.kind === "approval") return { ...node, summary: value };
  if (node.kind === "input" && node.source.type === "owner") return { ...node, source: { ...node.source, ask: value } };
  return { ...node, description: value };
}

export function nodeWidth(node: FlowNode): number {
  if (node.kind === "relay") return relaySize;
  const longest = nodeText(node).split("\n").reduce((longest, line) => Math.max(longest, line.length), 0);
  const parameters = node.kind === "input" && node.source.type === "parameters";
  const sides = (flowInputs(node).length ? 68 : 24) + (flowOutputs(node).length ? 68 : 24);
  return Math.min(440, Math.max(parameters ? 340 : 224, sides + longest * 7 + 20));
}

const columnGap = 72;
const rowGap = 32;
const historyLimit = 100;

export function editorOf(definition: FlowDefinition): FlowEditor {
  return { draft: definition, past: [], future: [], selected: null, dirty: false };
}

export function nodeHeight(node: FlowNode): number {
  if (node.kind === "relay") return relaySize;
  const lines = nodeText(node).split("\n").reduce((count, line) => count + Math.max(1, Math.ceil(line.length / 36)), 0);
  const hint = node.kind === "trigger" && node.trigger.type === "folder" ? 40 : 0;
  return headerHeight + Math.max((Math.max(flowInputs(node).length, flowOutputs(node).length) + 1) * portHeight, lines * 18 + 12 + hint) + 30;
}

export function layoutOf(graph: FlowGraph, measured?: ReadonlyMap<string, number>): ReadonlyMap<string, FlowPosition> {
  const { order, cyclic } = flowOrder(graph);
  const relays = new Set(graph.nodes.filter((node) => node.kind === "relay").map((node) => node.id));
  const depth = new Map<string, number>();
  for (const id of [...order, ...cyclic]) {
    const incoming = graph.edges.filter((edge) => edge.to.node === id).map((edge) => depth.get(edge.from.node) ?? -1);
    depth.set(id, Math.max(0, Math.max(-1, ...incoming) + (relays.has(id) ? 0 : 1)));
  }
  const widths: number[] = [];
  for (const node of graph.nodes) {
    const column = depth.get(node.id) ?? 0;
    widths[column] = Math.max(widths[column] ?? 0, nodeWidth(node));
  }
  const columns: number[] = [24];
  for (const width of widths) columns.push(columns.at(-1)! + width + columnGap);
  const heights = new Map<number, number>();
  const positions = new Map<string, FlowPosition>();
  for (const node of graph.nodes) {
    if (positions.has(node.id)) continue;
    if (node.position !== undefined) {
      positions.set(node.id, node.position);
      continue;
    }
    const column = depth.get(node.id) ?? 0;
    const y = heights.get(column) ?? 24;
    positions.set(node.id, { x: columns[column]!, y });
    heights.set(column, y + (measured?.get(node.id) ?? nodeHeight(node)) + rowGap);
  }
  return positions;
}

export function selectedNodes(selection: FlowSelection): readonly string[] {
  if (selection === null || "edge" in selection) return [];
  return "node" in selection ? [selection.node] : selection.nodes;
}

export function nodeSelection(nodes: readonly string[]): FlowSelection {
  if (nodes.length === 0) return null;
  return nodes.length === 1 ? { node: nodes[0]! } : { nodes };
}

export function boxNodes(graph: FlowGraph, positions: ReadonlyMap<string, FlowPosition>, start: FlowPosition, end: FlowPosition, measured?: ReadonlyMap<string, number>): string[] {
  const top = Math.min(start.y, end.y);
  const bottom = Math.max(start.y, end.y);
  return graph.nodes.filter((node) => {
    const { x, y } = positions.get(node.id)!;
    const right = x + nodeWidth(node);
    const foot = y + (measured?.get(node.id) ?? nodeHeight(node));
    return start.x <= end.x
      ? x >= start.x && right <= end.x && y >= top && foot <= bottom
      : right >= end.x && x <= start.x && foot >= top && y <= bottom;
  }).map((node) => node.id);
}

function boundCoordinate(value: number): number {
  return Math.max(-100_000, Math.min(100_000, value));
}

export function boundedPosition(x: number, y: number): FlowPosition {
  return { x: boundCoordinate(Math.round(x)), y: boundCoordinate(Math.round(y)) };
}

export function portPoint(node: FlowNode, position: FlowPosition, side: "input" | "output", port: string): { readonly x: number; readonly y: number } | undefined {
  const ports: readonly { readonly name: string }[] = side === "input" ? flowInputs(node) : flowOutputs(node);
  const index = ports.findIndex((item) => item.name === port);
  if (index < 0) return undefined;
  return { x: position.x + (side === "input" ? 0 : nodeWidth(node)), y: position.y + (node.kind === "relay" ? relaySize / 2 : headerHeight + index * portHeight + portHeight / 2) };
}

function uniqueId(graph: FlowGraph, kind: FlowNodeKind): string {
  for (let index = 1; ; index++) {
    const id = `${kind}-${index}`;
    if (!graph.nodes.some((node) => node.id === id)) return id;
  }
}

export type FlowPaletteKind = (typeof flowPaletteKinds)[number];

export function newNode(kind: FlowPaletteKind, id: string, position: FlowPosition, title: string): FlowNode {
  const base = { id, title, position };
  switch (kind) {
    case "trigger": return { ...base, kind, trigger: { type: "manual" } };
    case "input": return { ...base, kind, source: { type: "project-path", path: "01_inputs/file" }, outputs: [{ name: "file", kind: "file" }] };
    case "agent": return { ...base, kind, prompt: "Describe the work for this step.", inputs: [], outputs: [{ name: "result", kind: "text" }] };
    case "script": return { ...base, kind, command: "node workstream/00_rules/tools/step.mjs", inputs: [], outputs: [] };
    case "check": return { ...base, kind, command: "node workstream/00_rules/checks/check.mjs", pass: { exitCode: 0 }, inputs: [] };
    case "approval": return { ...base, kind, summary: "Review before continuing.", inputs: [] };
    case "output": return { ...base, kind, destination: { type: "topic" }, inputs: [{ name: "result", kind: "text" }] };
  }
}

function renameEdges(edges: readonly FlowEdge[], from: string, to: string): FlowEdge[] {
  if (from === to) return [...edges];
  const rename = (endpoint: FlowEndpoint) => endpoint.node === from ? { ...endpoint, node: to } : endpoint;
  return edges.map((edge) => ({ from: rename(edge.from), to: rename(edge.to) }));
}

function keepValidEdges(nodes: readonly FlowNode[], edges: readonly FlowEdge[]): FlowEdge[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return edges.filter((edge) => {
    const from = byId.get(edge.from.node);
    const to = byId.get(edge.to.node);
    return from !== undefined && to !== undefined
      && flowOutputs(from).some((port) => port.name === edge.from.port)
      && flowInputs(to).some((port) => port.name === edge.to.port);
  });
}

function change(state: FlowEditor, graph: FlowGraph, selected: FlowSelection = state.selected, title = state.draft.title, description = state.draft.description, workstream = state.draft.workstream): FlowEditor {
  const draft: FlowDefinition = { title, ...(description === undefined || description === "" ? {} : { description }), ...(workstream === undefined ? {} : { workstream }), graph };
  return { draft, past: [...state.past, state.draft].slice(-historyLimit), future: [], selected, dirty: true };
}

export function compatibleOutputs(graph: FlowGraph, target: string, port: FlowInputPort): readonly FlowEndpoint[] {
  return graph.nodes.filter((node) => node.id !== target).flatMap((node) =>
    flowOutputs(node).filter((output: FlowOutputPort) => compatiblePortKinds(output.kind, port.kind)).map((output) => ({ node: node.id, port: output.name })));
}

export function editFlow(state: FlowEditor, action: FlowEditAction): FlowEditor {
  const { graph } = state.draft;
  switch (action.type) {
    case "load":
      return { ...editorOf(action.definition), dirty: action.restored === true };
    case "add": {
      const id = uniqueId(graph, action.kind);
      const lowest = Math.max(0, ...[...layoutOf(graph).entries()].map(([node, position]) => position.y + nodeHeight(graph.nodes.find((item) => item.id === node)!)));
      const position = action.position ?? { x: 24, y: lowest + rowGap };
      const node = newNode(action.kind, id, position, action.title);
      return change(state, { nodes: [...graph.nodes, node], edges: graph.edges }, { node: id });
    }
    case "insert": {
      const position = boundedPosition(action.center.x - nodeWidth(action.node) / 2, action.center.y - nodeHeight(action.node) / 2);
      const node = { ...action.node, id: uniqueId(graph, action.node.kind), position };
      return change(state, { nodes: [...graph.nodes, node], edges: graph.edges }, { node: node.id });
    }
    case "drag": {
      const move = (definition: FlowDefinition): FlowDefinition => ({ ...definition, graph: { ...definition.graph, nodes: definition.graph.nodes.map((node) => node.id === action.node ? { ...node, position: { x: Math.round(action.position.x), y: Math.round(action.position.y) } } : node) } });
      return { ...state, draft: move(state.draft), past: state.past.map(move), future: state.future.map(move) };
    }
    case "update": {
      if (!graph.nodes.some((node) => node.id === action.node)) return state;
      const nodes = graph.nodes.map((node) => node.id === action.node ? action.value : node);
      let wires = renameEdges(graph.edges, action.node, action.value.id);
      const rename = action.renamedPort;
      if (rename) {
        const side = rename.side === "input" ? "to" : "from";
        wires = wires.map((edge) => edge[side].node === action.value.id && edge[side].port === rename.from
          ? { ...edge, [side]: { node: action.value.id, port: rename.to } } : edge);
      }
      const edges = keepValidEdges(nodes, wires);
      return change(state, { nodes, edges }, { node: action.value.id });
    }
    case "remove":
      return editFlow({ ...state, selected: { node: action.node } }, { type: "delete" });
    case "connect": {
      const from = graph.nodes.find((node) => node.id === action.from.node);
      const to = graph.nodes.find((node) => node.id === action.to.node);
      const output = from === undefined ? undefined : flowOutputs(from).find((port) => port.name === action.from.port);
      const input = to === undefined ? undefined : flowInputs(to).find((port) => port.name === action.to.port);
      if (output === undefined || input === undefined || action.from.node === action.to.node) return state;
      const feedsInput = (edge: FlowEdge) => edge.to.node === action.to.node && edge.to.port === action.to.port;
      const existing = graph.edges.findIndex((edge) => feedsInput(edge) && edge.from.node === action.from.node && edge.from.port === action.from.port);
      if (action.mode === "remove") return editFlow(state, { type: "disconnect", edge: existing });
      if (!compatiblePortKinds(output.kind, input.kind) || existing >= 0 || (action.mode === "add" && graph.edges.some(feedsInput))) return state;
      const edges = graph.edges.filter((edge) => !feedsInput(edge));
      edges.push({ from: action.from, to: action.to });
      return change(state, { nodes: graph.nodes, edges }, { edge: edges.length - 1 });
    }
    case "relay": {
      const edge = graph.edges[action.edge];
      if (!edge || graph.nodes.length >= 200 || graph.edges.length >= 1000) return state;
      const source = graph.nodes.find((node) => node.id === edge.from.node);
      const target = graph.nodes.find((node) => node.id === edge.to.node);
      const output = source && flowOutputs(source).find((port) => port.name === edge.from.port);
      const input = target && flowInputs(target).find((port) => port.name === edge.to.port);
      if (!output || !input) return state;
      const kind = output.kind === "untyped" ? input.kind : output.kind;
      const schema = output.schema ?? (input.kind === kind ? input.schema : undefined);
      const port = { ...output, kind, ...(schema && { schema }) };
      const id = action.id;
      if (graph.nodes.some((node) => node.id === id)) return state;
      const position = { x: boundCoordinate(action.center.x - relaySize / 2), y: boundCoordinate(action.center.y - relaySize / 2) };
      const relay = { id, kind: "relay", title: action.title, port, position } as const;
      const end = { node: id, port: port.name };
      const edges = [...graph.edges];
      edges.splice(action.edge, 1, { from: edge.from, to: end }, { from: end, to: edge.to });
      return change(state, { nodes: [...graph.nodes, relay], edges }, { node: id });
    }
    case "disconnect":
      if (graph.edges[action.edge] === undefined) return state;
      return change(state, { nodes: graph.nodes, edges: graph.edges.filter((_, index) => index !== action.edge) }, null);
    case "describe":
      return change(state, graph, state.selected, action.title, action.description);
    case "workstream": {
      const { workstream: _previous, ...rest } = state.draft;
      const draft: FlowDefinition = action.workstream === undefined ? rest : { ...rest, workstream: action.workstream };
      return { draft, past: [...state.past, state.draft].slice(-historyLimit), future: [], selected: state.selected, dirty: true };
    }
    case "select":
      return { ...state, selected: action.selected };
    case "delete": {
      const selected = state.selected;
      if (selected === null) return state;
      if ("edge" in selected) return editFlow(state, { type: "disconnect", edge: selected.edge });
      const removed = new Set(selectedNodes(selected));
      const bypass = new Map<string, FlowEndpoint>();
      for (const node of graph.nodes) {
        if (node.kind !== "relay" || !removed.has(node.id)) continue;
        const incoming = graph.edges.find((edge) => edge.to.node === node.id);
        if (incoming && graph.edges.filter((edge) => edge.from.node === node.id).length === 1) bypass.set(node.id, incoming.from);
      }
      const edges: FlowEdge[] = [];
      for (const edge of graph.edges) {
        if (removed.has(edge.to.node)) continue;
        let from = edge.from;
        const visited = new Set<string>();
        while (bypass.has(from.node) && !visited.has(from.node)) {
          visited.add(from.node);
          from = bypass.get(from.node)!;
        }
        if (!removed.has(from.node)) edges.push({ from, to: edge.to });
      }
      return change(state, { nodes: graph.nodes.filter((node) => !removed.has(node.id)), edges }, null);
    }
    case "undo": {
      const previous = state.past.at(-1);
      if (previous === undefined) return state;
      return { draft: previous, past: state.past.slice(0, -1), future: [state.draft, ...state.future], selected: null, dirty: true };
    }
    case "redo": {
      const next = state.future[0];
      if (next === undefined) return state;
      return { draft: next, past: [...state.past, state.draft], future: state.future.slice(1), selected: null, dirty: true };
    }
  }
}
