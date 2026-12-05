import type { FlowGraph } from "@super-agent2/protocol";
import { expect, it } from "vitest";
import { layoutOf } from "./flow-editor.js";
import { snapDrag } from "./flow-snap.js";

const port = { name: "value", kind: "text" } as const;
const graph: FlowGraph = {
  nodes: [
    { id: "left", kind: "trigger", title: "Start", trigger: { type: "manual" }, outputs: [port], position: { x: 0, y: 0 } },
    { id: "relay", kind: "relay", title: "Relay", port, position: { x: 260, y: 10 } },
    { id: "right", kind: "output", title: "End", destination: { type: "topic" }, inputs: [port], position: { x: 350, y: 0 } },
  ],
  edges: [{ from: { node: "left", port: "value" }, to: { node: "relay", port: "value" } }],
};

it("aligns a connected port horizontally within six screen pixels at any zoom", () => {
  const snap = (y: number, scale: number) => snapDrag(graph, layoutOf(graph), new Map(), ["relay"], { x: 0, y }, scale);
  expect(snap(18, 1)).toMatchObject({ delta: { y: 23 }, guides: [{ x1: 260, y1: 43, x2: 224, y2: 43 }] });
  expect(snap(18, 2).delta.y).toBe(18);
  expect(snap(13, 0.5).delta.y).toBe(23);
});

it("aligns bounds and equal gaps without snapping a selection to itself", () => {
  const snap = (ids: string[], x: number, y: number) => snapDrag(graph, layoutOf(graph), new Map(), ids, { x, y }, 1);
  expect(snap(["relay"], 14, 0).delta.x).toBe(17);
  expect(snap(["relay"], -35, -8).delta).toEqual({ x: -36, y: -10 });
  expect(snap(["left", "relay", "right"], 4, 3)).toEqual({ delta: { x: 4, y: 3 }, guides: [] });
});
