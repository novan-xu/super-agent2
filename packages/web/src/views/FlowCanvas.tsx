import { text } from "@super-agent2/catalog";
import { type FlowDiff, type FlowEdge, type FlowEndpoint, type FlowGraph, type FlowNode, type FlowPortKind, type FlowProblem, type FlowRun, compatiblePortKinds, flowEdgeKey, flowInputs, flowOutputs } from "@super-agent2/protocol";
import { type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type FlowEditAction, type FlowSelection, boundedPosition, boxNodes, nodeSelection, selectedNodes, nodeText, withNodeText, headerHeight, layoutOf, nodeHeight, nodeWidth, portHeight, portPoint } from "../live/flow-editor.js";
import { snapDrag, type SnapGuide } from "../live/flow-snap.js";
import { FlowPorts } from "./FlowPorts.js";
import { FlowParameters } from "./FlowParameters.js";
import { NodeSettings, type FlowModuleTools } from "./FlowNodeSettings.js";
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
  readonly modules?: FlowModuleTools | undefined;
  readonly flowId: string;
}

const initialCamera: Camera = { x: 0, y: 0, scale: 1 };
const zoomStep = 1.2;
const flowNodeIcons: Record<Exclude<FlowNode["kind"], "relay">, IconName> = {
  trigger: "calendar", input: "doc", agent: "chat", script: "terminal", check: "check", approval: "todos", module: "repo", output: "ext",
};
const hudBand = 72;
const portKey = ({ node, port }: FlowEndpoint) => `${node}:${port}`;

function curve(a: Point, b: Point): string {
  const bend = Math.max(40, Math.abs(b.x - a.x) / 2);
  return `M ${a.x} ${a.y} C ${a.x + bend} ${a.y}, ${b.x - bend} ${b.y}, ${b.x} ${b.y}`;
}

export function FlowCanvas({ readOnly, choices, graph, selected, problems, diff, run, unrunEdges, dispatch, saveLayout, flows, tools, modules, flowId }: FlowCanvasProps) {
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
  const lastDrag = useRef<Point | null>(null);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [moving, setMoving] = useState<ReadonlyMap<string, Point> | null>(null);
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(new Map());
  const insertion = useRef<Point | null>(null);
  const ids = graph.nodes.map((node) => node.id).join(" ");
  useLayoutEffect(() => {
    const nodes = surface.current?.querySelectorAll<HTMLElement>(".flow-node");
    if (!nodes) return;
    const center = insertion.current;
    insertion.current = null;
    const added = nodes[nodes.length - 1];
    if (center && added?.offsetHeight) dispatch({ type: "drag", node: added.dataset.node!, position: boundedPosition(center.x - added.offsetWidth / 2, center.y - added.offsetHeight / 2) });
    if (typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const next = new Map<string, number>();
      for (const element of nodes) if (element.offsetHeight > 0) next.set(element.dataset.node!, element.offsetHeight);
      setHeights((previous) => next.size === previous.size && [...next].every(([id, h]) => previous.get(id) === h) ? previous : next);
    };
    const observer = new ResizeObserver(measure);
    for (const node of nodes) observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [ids]);
  const positions = useMemo(() => layoutOf(graph, heights), [graph, heights]);
  const availableFlows = useMemo(() => flows.filter((item) => item.id !== flowId), [flows, flowId]);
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
    const right = Math.max(...graph.nodes.map((node) => positions.get(node.id)!.x + nodeWidth(node)));
    const bottom = Math.max(...graph.nodes.map((node) => positions.get(node.id)!.y + (heights.get(node.id) ?? nodeHeight(node))));
    const paddedWidth = Math.max(1, size.width - 72);
    const paddedHeight = Math.max(1, size.height - hudBand * 2);
    const scale = Math.min(1, paddedWidth / (right - left), paddedHeight / (bottom - top));
    return { x: (size.width - (left + right) * scale) / 2, y: (size.height - (top + bottom) * scale) / 2, scale };
  }, [graph.nodes, positions, size, heights]);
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
    if (!readOnly && event.button === 0 && node && target.closest("input, textarea, select, label, button:not(.flow-node-head)")) {
      fitted.current = false;
      if (!selectedIds.includes(node.dataset.node!)) dispatch({ type: "select", selected: { node: node.dataset.node! } });
      return;
    }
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

  const dragAt = (current: Extract<Gesture, { kind: "node" }>, point: Point, free: boolean) => {
    const raw = { x: (point.x - current.start.x) / camera.scale, y: (point.y - current.start.y) / camera.scale };
    const { delta, guides } = free ? { delta: raw, guides: [] } : snapDrag(graph, positions, heights, current.nodes, raw, camera.scale);
    const moved = new Map<string, Point>();
    for (const id of current.nodes) {
      const position = positions.get(id);
      if (position) moved.set(id, boundedPosition(position.x + delta.x, position.y + delta.y));
    }
    return { moved, guides };
  };

  const showDrag = (point: Point, free: boolean) => {
    if (gesture.current?.kind !== "node") return;
    lastDrag.current = point;
    const result = dragAt(gesture.current, point, free);
    setMoving(result.moved);
    setGuides(result.guides);
  };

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
      showDrag(point, event.altKey);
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
    setGuides([]);
    lastDrag.current = null;
    setBox(null);
    if (event.type !== "pointerup" || readOnly) return;
    const point = screen(event);
    if (current.kind === "box") {
      const hits = Math.hypot(point.x - current.start.x, point.y - current.start.y) <= 3 ? [] : boxNodes(graph, positions, world(current.start), world(point), heights);
      const ids = event.ctrlKey || event.metaKey ? selectedIds.filter((id) => !hits.includes(id))
        : event.shiftKey ? [...new Set([...selectedIds, ...hits])] : hits;
      dispatch({ type: "select", selected: nodeSelection(ids) });
    } else if (current.kind === "node") {
      if (Math.hypot(point.x - current.start.x, point.y - current.start.y) <= 3 && moving === null) return;
      for (const [node, position] of dragAt(current, point, event.altKey).moved) {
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
  const edgePreview = (edge: FlowEdge) => {
    const source = byId.get(edge.from.node);
    const target = byId.get(edge.to.node);
    const output = source && flowOutputs(source).find((port) => port.name === edge.from.port);
    const input = target && flowInputs(target).find((port) => port.name === edge.to.port);
    const value = run?.nodes[edge.from.node] && !unrunEdges?.has(flowEdgeKey(edge)) ? run?.outputs?.[edge.from.node]?.[edge.from.port] : undefined;
    return [`${edge.from.port} (${output ? text(`flows.port.${output.kind}`) : "?"}) → ${edge.to.port} (${input ? text(`flows.port.${input.kind}`) : "?"})`, value].filter(Boolean).join("\n");
  };
  const pendingStart = pending === null ? undefined : endpoint(pending.from, "output");

  return <div className="flows-board">
    <div className="flow-viewport" ref={viewport} data-panning={panning || undefined} tabIndex={0} aria-label={text("flows.canvas")}
      onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onContextMenu={(event) => event.preventDefault()}
      onDoubleClick={(event) => {
        if (!readOnly && blankPress.current && (event.target === viewport.current || event.target === surface.current)) openSearch(screen(event));
      }}
      onKeyUp={(event) => { if (event.key === "Alt" && lastDrag.current) showDrag(lastDrag.current, false); }}
      onKeyDown={(event) => {
        if (event.key === "Alt" && lastDrag.current) { event.preventDefault(); showDrag(lastDrag.current, true); return; }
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
              <title>{edgePreview(edge)}</title>
              <path className="flow-edge-hit" d={line} onDoubleClick={(event) => {
                if (readOnly) return;
                event.stopPropagation();
                fitted.current = false;
                const matrix = event.currentTarget.getScreenCTM();
                if (!matrix) return;
                const center = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
                const id = `relay-${crypto.getRandomValues(new Uint32Array(2)).join("-")}`;
                dispatch({ type: "relay", id, edge: index, center, title: text("flows.node.relay") });
              }} onClick={() => { if (!readOnly) { viewport.current?.focus({ preventScroll: true }); dispatch({ type: "select", selected: { edge: index } }); } }} />
              <path className="flow-edge-line" d={line} />
            </g>;
          })}
          {guides.map((guide, index) => <line key={index} className="flow-snap-guide" {...guide} />)}
          {pending !== null && pendingStart !== undefined ? <path className="flow-edge-line flow-edge--pending" d={curve(pendingStart, pending)} /> : null}
        </svg>
        {graph.nodes.map((node) => {
          const position = shownPosition(node.id);
          const isSelected = !readOnly && selectedIds.includes(node.id);
          const status = run?.nodes[node.id];
          const note = run?.notes[node.id];
          const primary = nodeText(node);
          const placeholder = node.kind === "trigger" ? triggerCondition(node.trigger, flows) : text("flows.field.description");
          const title = [node.title, ...problems.filter((item) => item.node === node.id).map((item) => item.message)].join("\n");
          const update = (value: FlowNode) => dispatch({ type: "update", node: node.id, value });
          const portProps = { node, graph, readOnly, pending, dispatch };
          const classes = ["flow-node", `flow-node--${node.kind}`, isSelected ? "is-selected" : "", troubled.has(node.id) ? "has-problem" : "", added.has(node.id) ? "is-added" : "", changed.has(node.id) ? "is-changed" : "", status === undefined ? "" : `run-${status}`].filter(Boolean).join(" ");
          if (node.kind === "relay") {
            const incoming = graph.edges.find((edge) => edge.to.node === node.id);
            const label = incoming ? edgePreview(incoming) : `${node.port.name} (${text(`flows.port.${node.port.kind}`)})`;
            return <div key={node.id} className={classes} data-node={node.id} title={label}
              style={{ left: position.x, top: position.y, width: nodeWidth(node), height: nodeHeight(node) }}>
              <button className="flow-node-head flow-relay-dot" type="button" aria-label={label} aria-pressed={isSelected} disabled={readOnly}
                onClick={(event) => { if (event.detail === 0) dispatch({ type: "select", selected: { node: node.id } }); }} />
              {(["input", "output"] as const).map((side) => <span key={side} className={`flow-handle flow-handle--${node.port.kind}`}
                data-node={node.id} data-port={node.port.name} data-kind={node.port.kind} data-side={side}
                data-target={side === "input" && pending && pending.from.node !== node.id && compatiblePortKinds(pending.portKind, node.port.kind) || undefined} />)}
            </div>;
          }
          return <div key={node.id} className={classes} data-node={node.id} title={title}
            style={{ left: position.x, top: position.y, width: nodeWidth(node), "--flow-header": `${headerHeight}px`, "--flow-port-height": `${portHeight}px` } as CSSProperties}>
            <div className="flow-node-card">
              <button type="button" className="flow-node-head" disabled={readOnly} aria-pressed={isSelected} aria-label={node.title}
                onClick={(event) => { if (!readOnly && event.detail === 0) dispatch({ type: "select", selected: { node: node.id } }); }}>
                <Icon name={flowNodeIcons[node.kind]} />
                <span className="flow-node-kind">{text(node.kind === "trigger" ? `flows.trigger.type.${node.trigger.type}` : node.kind === "output" && node.destination.type === "lark" ? "flows.destination.lark" : `flows.node.${node.kind}`)}</span>
                {status && <span className="flow-node-run">{text(`flows.run.node.${status}`)}</span>}
              </button>
              <div className="flow-node-body">
                <FlowPorts side="input" connected={connected.input} {...portProps} />
                <div className="flow-node-copy">
                  {node.kind === "input" && node.source.type === "parameters"
                    ? <FlowParameters source={node.source} readOnly={readOnly} change={(source) => {
                      const previous = node.source;
                      const outputs = node.outputs.map((port) => port.kind === "json" && previous.type === "parameters" && port.schema && JSON.stringify(port.schema) === JSON.stringify(previous.schema)
                        ? { ...port, schema: source.schema } : port);
                      update({ ...node, source, outputs });
                    }} />
                    : readOnly ? <span className="flow-node-content">{primary || placeholder}</span>
                      : <textarea rows={1} className="flow-node-content" value={primary} placeholder={placeholder} aria-label={text("flows.field.content")}
                        onChange={(event) => update(withNodeText(node, event.target.value))}
                        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); event.currentTarget.blur(); viewport.current?.focus(); } }} />}
                  {node.description && node.description !== primary && <span className="flow-node-description">{node.description}</span>}
                  {node.kind === "trigger" && node.trigger.type === "folder" && <span className="flow-node-description">{text("flows.trigger.folderReplace")}</span>}
                </div>
                <FlowPorts side="output" connected={connected.output} {...portProps} />
              </div>
              {status && note ? <span className="flow-node-note" title={note}>{note}</span> : null}
              <NodeSettings node={node} update={update} selected={isSelected} readOnly={readOnly} modules={modules} flows={availableFlows} />
            </div>
          </div>;
        })}
      </div>
    </div>
    {box === null ? null : <div className="flow-selection-box" data-crossing={box.end.x < box.start.x || undefined} style={{
      left: Math.min(box.start.x, box.end.x), top: Math.min(box.start.y, box.end.y), width: Math.abs(box.end.x - box.start.x), height: Math.abs(box.end.y - box.start.y),
    }} />}
    {search === null || readOnly ? null : <FlowNodeSearch at={search.screen} choices={choices} close={closeSearch} choose={(node) => {
      insertion.current = search.world;
      dispatch({ type: "insert", node, center: search.world });
      closeSearch();
    }} />}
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
