import { text } from "@super-agent2/catalog";
import { type FlowDiff, type FlowEndpoint, type FlowGraph, type FlowNode, type FlowNodeState, type FlowProblem, flowEdgeKey, flowInputs, flowOutputs } from "@super-agent2/protocol";
import { type PointerEvent as ReactPointerEvent, useMemo, useRef, useState } from "react";
import { triggerCondition } from "../live/flow-trigger.js";
import { type FlowEditAction, type FlowSelection, headerHeight, layoutOf, nodeHeight, nodeWidth, portHeight, portPoint } from "../live/flow-editor.js";

export interface FlowCanvasProps {
  readonly graph: FlowGraph;
  readonly selected: FlowSelection;
  readonly problems: readonly FlowProblem[];
  readonly diff: FlowDiff | null;
  readonly runStates?: Readonly<Record<string, FlowNodeState>> | undefined;
  readonly flows: readonly { readonly id: string; readonly title: string }[];
  readonly saveLayout: (node: string, position: { x: number; y: number }) => void;
  readonly dispatch: (action: FlowEditAction) => void;
}

interface Pending {
  readonly from: FlowEndpoint;
  readonly x: number;
  readonly y: number;
}

function curve(a: { readonly x: number; readonly y: number }, b: { readonly x: number; readonly y: number }): string {
  const bend = Math.max(40, Math.abs(b.x - a.x) / 2);
  return `M ${a.x} ${a.y} C ${a.x + bend} ${a.y}, ${b.x - bend} ${b.y}, ${b.x} ${b.y}`;
}

function Ports({ node, side }: { readonly node: FlowNode; readonly side: "input" | "output" }) {
  const ports = side === "input" ? flowInputs(node) : flowOutputs(node);
  return <ul className={`flow-ports flow-ports--${side}`}>
    {ports.map((port) => <li key={port.name} className="flow-port" title={text(`flows.port.${port.kind}`)}>
      <span className={`flow-handle flow-handle--${port.kind}`} data-node={node.id} data-port={port.name} data-side={side} />
      <span className="flow-port-name">{port.name}</span>
    </li>)}
  </ul>;
}

export function FlowCanvas({ graph, selected, problems, diff, runStates, dispatch, saveLayout, flows }: FlowCanvasProps) {
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<{ readonly node: string; readonly dx: number; readonly dy: number; readonly pointer: number } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const positions = useMemo(() => layoutOf(graph), [graph]);
  const byId = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph]);
  const troubled = new Set(problems.flatMap((problem) => problem.node === undefined ? [] : [problem.node]));
  const troubledEdges = new Set(problems.flatMap((problem) => problem.edge === undefined ? [] : [problem.edge]));
  const added = new Set(diff?.added ?? []);
  const changed = new Set(diff?.changed ?? []);
  const addedEdges = new Set((diff?.addedEdges ?? []).map(flowEdgeKey));
  const width = Math.max(640, ...graph.nodes.map((node) => (positions.get(node.id)?.x ?? 0) + nodeWidth + 48));
  const height = Math.max(420, ...graph.nodes.map((node) => (positions.get(node.id)?.y ?? 0) + nodeHeight(node) + 48));

  const local = (event: { readonly clientX: number; readonly clientY: number }) => {
    const box = surface.current?.getBoundingClientRect();
    return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
  };

  const pressedSurface = useRef(true);

  const startNode = (event: ReactPointerEvent, node: FlowNode) => {
    const target = event.target as HTMLElement;
    if (target.closest(".flow-handle") !== null || event.button !== 0) return;
    dispatch({ type: "select", selected: { node: node.id } });
    const position = positions.get(node.id) ?? { x: 0, y: 0 };
    const point = local(event);
    drag.current = { node: node.id, dx: point.x - position.x, dy: point.y - position.y, pointer: event.pointerId };
    surface.current?.setPointerCapture?.(event.pointerId);
  };

  const startEdge = (event: ReactPointerEvent) => {
    const handle = (event.target as HTMLElement).closest<HTMLElement>(".flow-handle");
    if (handle === null || handle.dataset.side !== "output") return;
    event.stopPropagation();
    const point = local(event);
    setPending({ from: { node: handle.dataset.node!, port: handle.dataset.port! }, ...point });
    surface.current?.setPointerCapture?.(event.pointerId);
  };

  const move = (event: ReactPointerEvent) => {
    const point = local(event);
    if (drag.current !== null) {
      dispatch({ type: "drag", node: drag.current.node, position: { x: Math.max(0, point.x - drag.current.dx), y: Math.max(0, point.y - drag.current.dy) } });
    } else if (pending !== null) {
      setPending({ ...pending, ...point });
    }
  };

  const finish = (event: ReactPointerEvent) => {
    if (drag.current !== null) {
      const point = local(event);
      const position = { x: Math.round(Math.max(0, point.x - drag.current.dx)), y: Math.round(Math.max(0, point.y - drag.current.dy)) };
      if (event.type === "pointerup") {
        dispatch({ type: "drag", node: drag.current.node, position });
        saveLayout(drag.current.node, position);
      }
    }
    drag.current = null;
    if (pending === null) return;
    const target = document.elementFromPoint?.(event.clientX, event.clientY)?.closest<HTMLElement>(".flow-handle");
    if (target?.dataset.side === "input") dispatch({ type: "connect", from: pending.from, to: { node: target.dataset.node!, port: target.dataset.port! } });
    setPending(null);
  };

  const pendingStart = pending === null ? undefined : (() => {
    const node = byId.get(pending.from.node);
    const position = positions.get(pending.from.node);
    return node === undefined || position === undefined ? undefined : portPoint(node, position, "output", pending.from.port);
  })();

  return <div className="flow-surface" ref={surface} style={{ width, height }}
    onPointerDown={(event) => { pressedSurface.current = event.target === surface.current; startEdge(event); }} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish}
    onClick={(event) => { if (event.target === surface.current && pressedSurface.current) dispatch({ type: "select", selected: null }); }}>
    <svg className="flow-edges" width={width} height={height} aria-hidden="true">
      {graph.edges.map((edge, index) => {
        const from = byId.get(edge.from.node);
        const to = byId.get(edge.to.node);
        const a = from === undefined ? undefined : portPoint(from, positions.get(from.id)!, "output", edge.from.port);
        const b = to === undefined ? undefined : portPoint(to, positions.get(to.id)!, "input", edge.to.port);
        if (a === undefined || b === undefined) return null;
        const isSelected = selected !== null && "edge" in selected && selected.edge === index;
        const classes = ["flow-edge", troubledEdges.has(index) ? "has-problem" : "", addedEdges.has(flowEdgeKey(edge)) ? "is-added" : "", isSelected ? "is-selected" : ""].filter(Boolean).join(" ");
        return <g key={`${flowEdgeKey(edge)}-${index}`} className={classes} data-edge={index}>
          <path className="flow-edge-hit" d={curve(a, b)} onClick={(event) => { event.stopPropagation(); dispatch({ type: "select", selected: { edge: index } }); }} />
          <path className="flow-edge-line" d={curve(a, b)} />
        </g>;
      })}
      {pending !== null && pendingStart !== undefined ? <path className="flow-edge-line flow-edge--pending" d={curve(pendingStart, pending)} /> : null}
    </svg>
    {graph.nodes.map((node) => {
      const position = positions.get(node.id)!;
      const isSelected = selected !== null && "node" in selected && selected.node === node.id;
      const classes = ["flow-node", `flow-node--${node.kind}`, isSelected ? "is-selected" : "", troubled.has(node.id) ? "has-problem" : "", added.has(node.id) ? "is-added" : "", changed.has(node.id) ? "is-changed" : "", runStates?.[node.id] === undefined ? "" : `run-${runStates[node.id]}`].filter(Boolean).join(" ");
      return <div key={node.id} className={classes} data-node={node.id} style={{ left: position.x, top: position.y, width: nodeWidth, minHeight: nodeHeight(node) }}
        onPointerDown={(event) => startNode(event, node)}>
        <button type="button" className="flow-node-head" style={{ height: headerHeight(node) }} aria-pressed={isSelected}
          onClick={(event) => { event.stopPropagation(); dispatch({ type: "select", selected: { node: node.id } }); }}>
          {node.kind === "trigger" ? <span className="flow-trigger-label" title={triggerCondition(node.trigger, flows)}>
            <span className="flow-node-kind">{text(`flows.trigger.type.${node.trigger.type}`)}</span>
            <span className="flow-node-title od-truncate">{triggerCondition(node.trigger, flows)}</span>
          </span> : <><span className="flow-node-kind">{text(`flows.node.${node.kind}`)}</span>
            <span className="flow-node-title od-truncate">{node.title}</span></>}
          {runStates?.[node.id] === undefined ? null : <span className="flow-node-run">{text(`flows.run.node.${runStates[node.id]!}`)}</span>}
        </button>
        <div className="flow-node-ports" style={{ gridAutoRows: portHeight }}>
          <Ports node={node} side="input" />
          <Ports node={node} side="output" />
        </div>
      </div>;
    })}
  </div>;
}
