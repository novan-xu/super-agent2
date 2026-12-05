import type { FlowGraph, FlowPosition } from "@super-agent2/protocol";
import { nodeHeight, nodeWidth, portPoint } from "./flow-editor.js";

type Axis = "x" | "y";
type Bounds = Record<Axis, readonly [number, number]>;
export type SnapGuide = { x1: number; y1: number; x2: number; y2: number };
type Match = { correction: number; guides: SnapGuide[] };

export function snapDrag(graph: FlowGraph, positions: ReadonlyMap<string, FlowPosition>, heights: ReadonlyMap<string, number>, selected: readonly string[], delta: FlowPosition, scale: number) {
  const moving = new Set(selected);
  const bounds: Bounds = { x: [Infinity, -Infinity], y: [Infinity, -Infinity] };
  const stationary: Bounds[] = [];
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const node of graph.nodes) {
    const position = positions.get(node.id)!;
    const width = nodeWidth(node);
    const height = heights.get(node.id) ?? nodeHeight(node);
    if (moving.has(node.id)) {
      const x = position.x + delta.x;
      const y = position.y + delta.y;
      bounds.x = [Math.min(bounds.x[0], x), Math.max(bounds.x[1], x + width)];
      bounds.y = [Math.min(bounds.y[0], y), Math.max(bounds.y[1], y + height)];
    } else {
      stationary.push({ x: [position.x, position.x + width], y: [position.y, position.y + height] });
    }
  }

  const matches: Partial<Record<Axis, Match>> = {};
  const consider = (axis: Axis, correction: number, guides: SnapGuide[]) => {
    const distance = Math.abs(correction);
    if (distance <= 6 / scale && distance < Math.abs(matches[axis]?.correction ?? Infinity)) matches[axis] = { correction, guides };
  };
  for (const edge of graph.edges) {
    const movesFrom = moving.has(edge.from.node);
    if (movesFrom === moving.has(edge.to.node)) continue;
    const source = nodes.get(edge.from.node);
    const target = nodes.get(edge.to.node);
    if (!source || !target) continue;
    const from = portPoint(source, positions.get(source.id)!, "output", edge.from.port);
    const to = portPoint(target, positions.get(target.id)!, "input", edge.to.port);
    if (!from || !to) continue;
    const anchor = movesFrom ? to : from;
    const dragged = movesFrom ? from : to;
    consider("y", anchor.y - dragged.y - delta.y, [{ x1: dragged.x + delta.x, y1: anchor.y, x2: anchor.x, y2: anchor.y }]);
  }
  for (const axis of ["x", "y"] as const) {
    const cross = axis === "x" ? "y" : "x";
    const [start, end] = bounds[axis];
    const [low, high] = bounds[cross];
    let before = -Infinity;
    let after = Infinity;
    const line = (a: number, b: number, c: number, d: number): SnapGuide => axis === "x"
      ? { x1: a, y1: b, x2: c, y2: d } : { x1: b, y1: a, x2: d, y2: c };
    for (const neighbour of stationary) {
      const [near, far] = neighbour[cross];
      if (Math.max(low - far, near - high) > 160 / scale) continue;
      const [first, last] = neighbour[axis];
      for (const target of [first, last, (first + last) / 2]) {
        for (const point of [start, end, (start + end) / 2]) {
          if (Math.abs(target - point) <= 6 / scale) consider(axis, target - point, [line(target, Math.min(near, low), target, Math.max(far, high))]);
        }
      }
      if (near <= high && far >= low) {
        if (last <= start) before = Math.max(before, last);
        if (first >= end) after = Math.min(after, first);
      }
    }
    if (Number.isFinite(before) && Number.isFinite(after)) {
      const correction = ((after - end) - (start - before)) / 2;
      const middle = (low + high) / 2;
      consider(axis, correction, [line(before, middle, start + correction, middle), line(end + correction, middle, after, middle)]);
    }
  }
  return {
    delta: { x: delta.x + (matches.x?.correction ?? 0), y: delta.y + (matches.y?.correction ?? 0) },
    guides: [...matches.x?.guides ?? [], ...matches.y?.guides ?? []],
  };
}
