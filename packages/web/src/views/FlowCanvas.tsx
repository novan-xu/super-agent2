import { text } from "@super-agent2/catalog";
import { type FlowDiff, type FlowEndpoint, type FlowGraph, type FlowNode, type FlowPortKind, type FlowProblem, type FlowRun, flowEdgeKey, flowInputs, flowOutputs } from "@super-agent2/protocol";
import { type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type FlowEditAction, type FlowSelection, boundedPosition, boxNodes, nodeSelection, selectedNodes, headerHeight, layoutOf, nodeHeight, nodeWidth, portHeight, portPoint } from "../live/flow-editor.js";
import { FlowNodeSearch } from "./FlowNodeSearch.js";
import type { NodeChoice } from "../live/flow-palette.js";
import { triggerCondition } from "../live/flow-trigger.js";
import { Icon, type IconName } from "../parts/icons.js";

type Point = { readonly x: number; readonly y: number };
type Camera = Point & { readonly scale: number };
type ViewSize = { readonly width: number; readonly height: number };
type Gesture = { readonly pointer: number } & (
  | { readonly kind: "node"; readonly nodes: readonly string[]; readonly start: Point }
  | { readonly kind: "edge"; readonly from: FlowEndpoint; readonly portKind: FlowPortKind }
  | { readonly kind: "box"; readonly start: Point }
  | { readonly kind: "pan"; readonly start: Point; readonly camera: Camera }
);

export interface FlowCanvasProps {
  readonly readOnly: boolean;
  readonly choices: readonly NodeChoice[];
  readonly graph: FlowGraph;
  readonly selected: FlowSelection;
  readonly problems: readonly FlowProblem[];
  readonly diff: FlowDiff | null;
  readonly run?: FlowRun | undefined;
  readonly unrunEdges?: ReadonlySet<string>;
  readonly flows: readonly { readonly id: string; readonly title: string }[];
  readonly saveLayout: (node: string, position: Point) => void;
  readonly dispatch: (action: FlowEditAction) => void;
  readonly tools?: ReactNode;
  readonly inspector?: ReactNode;
}

const initialCamera: Camera = { x: 0, y: 0, scale: 1 };
const zoomStep = 1.2;
const portIcon: Record<FlowPortKind, IconName> = { file: "doc", folder: "folder", json: "braces", text: "text", images: "picture" };
const flowNodeIcons: Record<FlowNode["kind"], IconName> = {
  trigger: "calendar", input: "doc", agent: "chat", script: "terminal", check: "check", approval: "todos", module: "repo", output: "ext",
};
const labelHeight = 24;
const hudBand = 72;
const cardPadding = 8;
const portKey = ({ node, port }: FlowEndpoint) => `${node}:${port}`;

function curve(a: Point, b: Point): string {
  const bend = Math.max(40, Math.abs(b.x - a.x) / 2);
  return `M ${a.x} ${a.y} C ${a.x + bend} ${a.y}, ${b.x - bend} ${b.y}, ${b.x} ${b.y}`;
}

function previewOf(node: FlowNode, flows: FlowCanvasProps["flows"]): string {
  switch (node.kind) {
    case "trigger": return triggerCondition(node.trigger, flows);
    case "input": {
      const source = node.source;
      if (source.type === "project-path") return source.path;
      if (source.type === "project-source") return source.name;
      if (source.type === "owner") return source.ask;
      if (source.type === "live-document") return source.application;
      return text(`flows.source.${source.type}`);
    }
    case "agent": return node.prompt.split(/\r?\n/u, 1)[0]!;
    case "script":
    case "check": return node.command.split(/\r?\n/u, 1)[0]!;
    case "approval": return node.summary;
    case "module": return `${node.module.id} · ${node.module.version}`;
    case "output": {
      const destination = node.destination;
      if (destination.type === "project-path") return destination.path;
      return text(`flows.destination.${destination.type}`);
    }
  }
}

function Ports({ node, side, connected, pending }: {
  readonly node: FlowNode;
  readonly side: "input" | "output";
  readonly connected: ReadonlySet<string>;
  readonly pending: Extract<Gesture, { kind: "edge" }> | null;
}) {
  const ports = side === "input" ? flowInputs(node) : flowOutputs(node);
  return <ul className={`flow-ports flow-ports--${side}`}>
    {ports.map((port) => {
      const key = portKey({ node: node.id, port: port.name });
      const target = pending !== null && side === "input" && pending.from.node !== node.id && pending.portKind === port.kind;
      const origin = pending !== null && side === "output" && portKey(pending.from) === key;
      const label = `${port.name} · ${text(`flows.port.${port.kind}`)}`;
      return <li key={port.name} className="flow-port" title={label}>
        <span className={`flow-handle flow-handle--${port.kind}`} data-node={node.id} data-port={port.name} data-side={side} data-kind={port.kind}
          data-target={target || undefined} data-origin={origin || undefined} data-connected={connected.has(key) || undefined} data-dim={pending !== null && !target && !origin || undefined}>
          <Icon name={portIcon[port.kind]} />
        </span>
        <span className="flow-port-name">{port.name}</span>
      </li>;
    })}
  </ul>;
}

export function FlowCanvas({ readOnly, choices, graph, selected, problems, diff, run, unrunEdges, dispatch, saveLayout, flows, tools, inspector }: FlowCanvasProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const blankPress = useRef(true);
  const touches = useRef(new Map<number, Point>());
  const [search, setSearch] = useState<{ screen: Point; world: Point } | null>(null);
  const [box, setBox] = useState<{ start: Point; end: Point } | null>(null);
  const selectedIds = selectedNodes(selected);
  const fitted = useRef(true);
  const [camera, setCamera] = useState(initialCamera);
  const [size, setSize] = useState<ViewSize>({ width: 0, height: 0 });
  const [pending, setPending] = useState<(Extract<Gesture, { kind: "edge" }> & Point) | null>(null);
  const [panning, setPanning] = useState(false);
  const [moving, setMoving] = useState<ReadonlyMap<string, Point> | null>(null);
  const positions = useMemo(() => layoutOf(graph), [graph]);
  const byId = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph]);
  const troubled = new Set(problems.flatMap((problem) => problem.node === undefined ? [] : [problem.node]));
  const troubledEdges = new Set(problems.flatMap((problem) => problem.edge === undefined ? [] : [problem.edge]));
  const added = new Set(diff?.added ?? []);
  const changed = new Set(diff?.changed ?? []);
  const addedEdges = new Set((diff?.addedEdges ?? []).map(flowEdgeKey));
  const connected = useMemo(() => ({
    input: new Set(graph.edges.map((edge) => portKey(edge.to))),
    output: new Set(graph.edges.map((edge) => portKey(edge.from))),
  }), [graph.edges]);
  const fit = useMemo((): Camera => {
    if (graph.nodes.length === 0 || size.width === 0 || size.height === 0) return initialCamera;
    const left = Math.min(...graph.nodes.map((node) => positions.get(node.id)!.x));
    const top = Math.min(...graph.nodes.map((node) => positions.get(node.id)!.y));
    const right = Math.max(...graph.nodes.map((node) => positions.get(node.id)!.x + nodeWidth));
    const bottom = Math.max(...graph.nodes.map((node) => positions.get(node.id)!.y + nodeHeight(node)));
    const paddedWidth = Math.max(1, size.width - 72);
    const paddedHeight = Math.max(1, size.height - hudBand * 2);
    const scale = Math.min(1, paddedWidth / (right - left), paddedHeight / (bottom - top));
    return { x: (size.width - (left + right) * scale) / 2, y: (size.height - (top + bottom) * scale) / 2, scale };
  }, [graph.nodes, positions, size]);
  const minScale = Math.min(0.25, fit.scale);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (element === null) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (fitted.current && gesture.current === null) setCamera(fit);
  }, [fit]);

  const zoom = useCallback((factor: number, anchor: Point) => {
    fitted.current = false;
    setCamera((before) => {
      const scale = Math.max(minScale, Math.min(2, before.scale * factor));
      const amount = scale / before.scale;
      return { x: anchor.x - (anchor.x - before.x) * amount, y: anchor.y - (anchor.y - before.y) * amount, scale };
    });
  }, [minScale]);
  const fitView = () => { fitted.current = true; setCamera(fit); };
  const zoomFromCenter = (factor: number) => zoom(factor, { x: size.width / 2, y: (size.height - 56) / 2 });

  useEffect(() => {
    const element = viewport.current;
    if (element === null) return;
    const wheel = (event: WheelEvent) => {
      if (gesture.current !== null) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      zoom(Math.exp(Math.max(-0.18, Math.min(0.18, -event.deltaY * 0.006))), { x: event.clientX - rect.left, y: event.clientY - rect.top });
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [zoom]);

  const screen = (event: { clientX: number; clientY: number }): Point => {
    const box = viewport.current?.getBoundingClientRect();
    return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
  };
  const world = (point: Point): Point => ({ x: (point.x - camera.x) / camera.scale, y: (point.y - camera.y) / camera.scale });

  const openSearch = (point: Point) => {
    fitted.current = false;
    dispatch({ type: "select", selected: null });
    setSearch({ screen: point, world: world(point) });
  };
  const closeSearch = useCallback(() => { setSearch(null); viewport.current?.focus({ preventScroll: true }); }, []);

  const start = (event: ReactPointerEvent) => {
    const point = screen(event);
    if (event.pointerType === "touch") {
      if (touches.current.size >= 2 || gesture.current !== null) return;
      touches.current.set(event.pointerId, point);
      viewport.current?.setPointerCapture?.(event.pointerId);
      return;
    }
    if (event.button > 2 || gesture.current !== null || touches.current.size > 0) return;
    const target = event.target as Element;
    const handle = target.closest<HTMLElement>(".flow-handle");
    const node = target.closest<HTMLElement>(".flow-node");
    blankPress.current = target === surface.current || target === viewport.current;
    if (readOnly || event.button === 1 || event.button === 2) {
      gesture.current = { kind: "pan", pointer: event.pointerId, start: point, camera };
    } else if (blankPress.current) {
      gesture.current = { kind: "box", pointer: event.pointerId, start: point };
    } else if (handle?.dataset.side === "output") {
      const edge = { kind: "edge", from: { node: handle.dataset.node!, port: handle.dataset.port! }, portKind: handle.dataset.kind as FlowPortKind, pointer: event.pointerId } as const;
      gesture.current = edge;
      setPending({ ...edge, ...world(point) });
    } else if (handle === null && node !== null) {
      const id = node.dataset.node!;
      const nodes = selectedIds.includes(id) ? selectedIds : [id];
      if (!selectedIds.includes(id)) dispatch({ type: "select", selected: { node: id } });
      gesture.current = { kind: "node", nodes, pointer: event.pointerId, start: point };
    } else return;
    event.preventDefault();
    viewport.current?.focus({ preventScroll: true });
    viewport.current?.setPointerCapture?.(event.pointerId);
  };

  const movedNodes = (current: Extract<Gesture, { kind: "node" }>, point: Point) =>
    new Map(current.nodes.map((id) => {
      const position = positions.get(id)!;
      return [id, boundedPosition(position.x + (point.x - current.start.x) / camera.scale, position.y + (point.y - current.start.y) / camera.scale)];
    }));

  const moveTouch = (pointer: number, point: Point) => {
    const previous = touches.current.get(pointer)!;
    const other = [...touches.current].find(([id]) => id !== pointer)?.[1];
    touches.current.set(pointer, point);
    fitted.current = false;
    setCamera((before) => {
      if (!other) return { ...before, x: before.x + point.x - previous.x, y: before.y + point.y - previous.y };
      const distance = Math.max(1, Math.hypot(previous.x - other.x, previous.y - other.y));
      const scale = Math.max(minScale, Math.min(2, before.scale * Math.hypot(point.x - other.x, point.y - other.y) / distance));
      const ratio = scale / before.scale;
      return {
        x: (other.x + point.x) / 2 - ((other.x + previous.x) / 2 - before.x) * ratio,
        y: (other.y + point.y) / 2 - ((other.y + previous.y) / 2 - before.y) * ratio,
        scale,
      };
    });
  };
  const move = (event: ReactPointerEvent) => {
    const point = screen(event);
    if (touches.current.has(event.pointerId)) { moveTouch(event.pointerId, point); return; }
    const current = gesture.current;
    if (current === null || current.pointer !== event.pointerId) return;
    if (current.kind === "edge") { setPending({ ...current, ...world(point) }); return; }
    if (Math.hypot(point.x - current.start.x, point.y - current.start.y) <= 3 && !moving && !box && !panning) return;
    if (current.kind === "box") {
      setBox({ start: current.start, end: point });
    } else if (current.kind === "node") {
      fitted.current = false;
      setMoving(movedNodes(current, point));
    } else {
      fitted.current = false;
      setPanning(true);
      setCamera({ ...current.camera, x: current.camera.x + point.x - current.start.x, y: current.camera.y + point.y - current.start.y });
    }
  };

  const finish = (event: ReactPointerEvent) => {
    if (touches.current.delete(event.pointerId)) return;
    const current = gesture.current;
    if (current === null || current.pointer !== event.pointerId) return;
    gesture.current = null;
    setPanning(false);
    setPending(null);
    setMoving(null);
    setBox(null);
    if (event.type !== "pointerup" || readOnly) return;
    const point = screen(event);
    if (current.kind === "box") {
      const hits = Math.hypot(point.x - current.start.x, point.y - current.start.y) <= 3 ? [] : boxNodes(graph, positions, world(current.start), world(point));
      const ids = event.ctrlKey || event.metaKey ? selectedIds.filter((id) => !hits.includes(id))
        : event.shiftKey ? [...new Set([...selectedIds, ...hits])] : hits;
      dispatch({ type: "select", selected: nodeSelection(ids) });
    } else if (current.kind === "node") {
      if (Math.hypot(point.x - current.start.x, point.y - current.start.y) <= 3 && moving === null) return;
      for (const [node, position] of movedNodes(current, point)) {
        dispatch({ type: "drag", node, position });
        saveLayout(node, position);
      }
    } else if (current.kind === "edge") {
      const target = document.elementFromPoint?.(event.clientX, event.clientY)?.closest<HTMLElement>(".flow-handle[data-target]");
      if (target) dispatch({ type: "connect", from: current.from, to: { node: target.dataset.node!, port: target.dataset.port! },
        mode: event.ctrlKey || event.metaKey ? "remove" : event.shiftKey ? "add" : "replace" });
    }
  };

  const shownPosition = (node: string) => moving?.get(node) ?? positions.get(node)!;
  const endpoint = (end: FlowEndpoint, side: "input" | "output") => {
    const node = byId.get(end.node);
    return node === undefined ? undefined : portPoint(node, shownPosition(node.id), side, end.port);
  };
  const pendingStart = pending === null ? undefined : endpoint(pending.from, "output");

  const anchor = selected !== null && "node" in selected && positions.has(selected.node) ? shownPosition(selected.node) : undefined;
  const panelWidth = Math.max(0, Math.min(320, size.width - 16));
  const nodeX = anchor === undefined ? size.width : camera.x + anchor.x * camera.scale;
  const right = nodeX + nodeWidth * camera.scale + 8;
  const panelX = Math.max(8, Math.min(size.width - panelWidth - 8, right + panelWidth + 8 <= size.width ? right : nodeX - panelWidth - 8));
  const panelY = anchor === undefined ? 0 : camera.y + anchor.y * camera.scale;

  return <div className="flows-board">
    <div className="flow-viewport" ref={viewport} data-panning={panning || undefined} tabIndex={0} aria-label={text("flows.canvas")}
      onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onContextMenu={(event) => event.preventDefault()}
      onDoubleClick={(event) => {
        if (!readOnly && blankPress.current && (event.target === viewport.current || event.target === surface.current)) openSearch(screen(event));
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey) return;
        if (event.key === "0") fitView();
        else if (event.key === "+" || event.key === "=") zoomFromCenter(zoomStep);
        else if (event.key === "-") zoomFromCenter(1 / zoomStep);
        else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
          fitted.current = false;
          const dx = event.key === "ArrowLeft" ? 64 : event.key === "ArrowRight" ? -64 : 0;
          const dy = event.key === "ArrowUp" ? 64 : event.key === "ArrowDown" ? -64 : 0;
          setCamera((before) => ({ ...before, x: before.x + dx, y: before.y + dy }));
        } else return;
        event.preventDefault();
      }}>
      <div className="flow-surface" ref={surface} style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` }}>
        <svg className="flow-edges" width={1} height={1} aria-hidden="true">
          {graph.edges.map((edge, index) => {
            const a = endpoint(edge.from, "output");
            const b = endpoint(edge.to, "input");
            if (a === undefined || b === undefined) return null;
            const isSelected = selected !== null && "edge" in selected && selected.edge === index;
            const fromState = run?.nodes[edge.from.node];
            const toState = run?.nodes[edge.to.node];
            const done = !unrunEdges?.has(flowEdgeKey(edge)) && (fromState === "done" || fromState === "approved") && (toState === "done" || toState === "approved");
            const classes = ["flow-edge", troubledEdges.has(index) ? "has-problem" : "", addedEdges.has(flowEdgeKey(edge)) ? "is-added" : "", isSelected ? "is-selected" : "", done ? "is-done" : ""].filter(Boolean).join(" ");
            const line = curve(a, b);
            return <g key={`${flowEdgeKey(edge)}-${index}`} className={classes} data-edge={index}>
              <path className="flow-edge-hit" d={line} onClick={() => { if (!readOnly) { viewport.current?.focus(); dispatch({ type: "select", selected: { edge: index } }); } }} />
              <path className="flow-edge-line" d={line} />
            </g>;
          })}
          {pending !== null && pendingStart !== undefined ? <path className="flow-edge-line flow-edge--pending" d={curve(pendingStart, pending)} /> : null}
        </svg>
        {graph.nodes.map((node) => {
          const position = shownPosition(node.id);
          const isSelected = !readOnly && selectedIds.includes(node.id);
          const status = run?.nodes[node.id];
          const note = run?.notes[node.id];
          const preview = previewOf(node, flows);
          const machine = node.kind === "agent" && node.executor === "brain" ? text("flows.executor.brain")
            : "machine" in node ? node.machine : undefined;
          const classes = ["flow-node", `flow-node--${node.kind}`, isSelected ? "is-selected" : "", troubled.has(node.id) ? "has-problem" : "", added.has(node.id) ? "is-added" : "", changed.has(node.id) ? "is-changed" : "", status === undefined ? "" : `run-${status}`].filter(Boolean).join(" ");
          return <div key={node.id} className={classes} data-node={node.id} style={{ left: position.x, top: position.y, width: nodeWidth, minHeight: nodeHeight(node) }}>
            <button type="button" className="flow-node-head" disabled={readOnly} aria-pressed={isSelected} title={node.title}
              onClick={(event) => { if (!readOnly && event.detail === 0) dispatch({ type: "select", selected: { node: node.id } }); }}>
              <Icon name={flowNodeIcons[node.kind]} />
              <span className="flow-node-title ui-text-truncate">{node.title}</span>
            </button>
            <div className="flow-node-card">
              <div className="flow-node-preview" style={{ height: headerHeight - labelHeight - cardPadding * 2 }}>
                <div className={node.kind === "trigger" ? "flow-trigger-label" : "flow-node-context"}>
                  <span className="flow-node-kind">{text(node.kind === "trigger" ? `flows.trigger.type.${node.trigger.type}` : `flows.node.${node.kind}`)}</span>
                  <span className="flow-node-content" title={preview}>{preview}</span>
                </div>
                {status === undefined ? (machine === undefined ? null : <div className="flow-node-result"><span className="flow-node-note" title={machine}>{machine}</span></div>) : <div className="flow-node-result">
                  <span className="flow-node-run">{text(`flows.run.node.${status}`)}</span>
                  {note ? <span className="flow-node-note" title={note}>{note}</span> : null}
                </div>}
              </div>
              <div className="flow-node-ports" style={{ "--flow-port-height": `${portHeight}px` } as CSSProperties}>
                <Ports node={node} side="input" connected={connected.input} pending={pending} />
                <Ports node={node} side="output" connected={connected.output} pending={pending} />
              </div>
            </div>
          </div>;
        })}
      </div>
    </div>
    {box === null ? null : <div className="flow-selection-box" data-crossing={box.end.x < box.start.x || undefined} style={{
      left: Math.min(box.start.x, box.end.x), top: Math.min(box.start.y, box.end.y), width: Math.abs(box.end.x - box.start.x), height: Math.abs(box.end.y - box.start.y),
    }} />}
    {search === null || readOnly ? null : <FlowNodeSearch at={search.screen} choices={choices} close={closeSearch} choose={(node) => {
      dispatch({ type: "insert", node, center: search.world });
      closeSearch();
    }} />}
    {readOnly || inspector == null ? null : <aside className="flow-inspector-overlay" aria-label={text("flows.inspector")}
      style={{ left: panelX, width: panelWidth, "--node-y": `${panelY}px` } as CSSProperties}>
      <button type="button" className="sidebar-icon-button" aria-label={text("flows.form.close")} onClick={() => dispatch({ type: "select", selected: null })}><Icon name="x" /></button>
      {inspector}
    </aside>}
    <div className="flow-hud flow-hud-zoom" role="group" aria-label={text("flows.zoom")}>
      <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button flow-zoom-out" aria-label={text("flows.zoomOut")} title={text("flows.zoomOut")} disabled={camera.scale <= minScale} onClick={() => zoomFromCenter(1 / zoomStep)}><Icon name="minus" /></button>
      <output>{Math.round(camera.scale * 100)}%</output>
      <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button flow-zoom-in" aria-label={text("flows.zoomIn")} title={text("flows.zoomIn")} disabled={camera.scale >= 2} onClick={() => zoomFromCenter(zoomStep)}><Icon name="plus" /></button>
      <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button flow-fit" aria-label={text("flows.fit")} title={text("flows.fit")} onClick={fitView}><Icon name="fit" /></button>
    </div>
    {readOnly ? null : <div className="flow-hud flow-hud-tools">
      <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-sm flow-search-hint" onClick={() => openSearch({ x: size.width / 2, y: size.height / 2 })}>{text("flows.searchHint")}</button>
      {tools}
    </div>}
  </div>;
}
