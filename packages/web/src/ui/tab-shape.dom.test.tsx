import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TabShape, TRAILING_EDGE_DELAY } from "./TabShape.js";

let host: HTMLDivElement;
let root: Root;
let instantWhenMeasured: boolean[];

const boxes: Record<string, { left: number; right: number; top: number; bottom: number }> = {
  row: { left: 10, right: 310, top: 20, bottom: 60 },
  a: { left: 14, right: 74, top: 24, bottom: 56 },
  b: { left: 78, right: 158, top: 24, bottom: 56 },
  c: { left: 162, right: 222, top: 24, bottom: 56 },
};

const rect = (box: { left: number; right: number; top: number; bottom: number }) => ({ ...box, x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top, toJSON: () => box }) as DOMRect;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", undefined);
  instantWhenMeasured = [];
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get(this: HTMLElement) { return this.classList.contains("tab-shape") ? this.parentElement : null; } });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("tab-shape-row") ? 300 : 0; });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("tab-shape-row") ? 300 : 0; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("tab-shape")) {
      instantWhenMeasured.push(this.hasAttribute("data-instant"));
      return rect({ left: 0, right: 0, top: 0, bottom: 0 });
    }
    const key = this.classList.contains("tab-shape-row") ? "row" : this.dataset["key"] ?? "";
    return rect(boxes[key] ?? { left: 0, right: 0, top: 0, bottom: 0 });
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "offsetParent");
});

function Row({ selected }: { readonly selected: string | null }) {
  return <div className="tab-shape-row">
    {["a", "b", "c"].map((key) => <button key={key} type="button" className="tab" data-key={key} aria-selected={key === selected}>{key}</button>)}
    <TabShape selected='.tab[aria-selected="true"]' sized=".tab" />
  </div>;
}

const shape = () => host.querySelector<HTMLElement>(".tab-shape")!;
const placement = () => ({ left: shape().style.getPropertyValue("--tab-shape-left"), right: shape().style.getPropertyValue("--tab-shape-right"), top: shape().style.getPropertyValue("--tab-shape-top"), height: shape().style.getPropertyValue("--tab-shape-height") });
const delays = () => [shape().style.getPropertyValue("--tab-shape-start-delay"), shape().style.getPropertyValue("--tab-shape-end-delay")];

async function frame() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
}

it("stays hidden while no tab is selected", async () => {
  await act(async () => root.render(<Row selected={null} />));
  expect(shape().hasAttribute("data-hidden")).toBe(true);
  expect(shape().getAttribute("aria-hidden")).toBe("true");
});

it("sits behind the selected tab and reaches down to the bottom of the row", async () => {
  await act(async () => root.render(<Row selected="b" />));
  expect(shape().hasAttribute("data-hidden")).toBe(false);
  expect(placement()).toEqual({ left: "68px", right: "152px", top: "4px", height: "36px" });
});

it("appears in place without sliding the first time", async () => {
  await act(async () => root.render(<Row selected="a" />));
  expect(instantWhenMeasured).toEqual([true]);
  expect(shape().hasAttribute("data-instant")).toBe(false);
});

it("lets the trailing edge follow a moment later in the direction of travel", async () => {
  await act(async () => root.render(<Row selected="a" />));
  await act(async () => root.render(<Row selected="c" />));
  await frame();
  expect(placement().left).toBe("152px");
  expect(delays()).toEqual([TRAILING_EDGE_DELAY, "0ms"]);
  await act(async () => root.render(<Row selected="b" />));
  await frame();
  expect(placement().left).toBe("68px");
  expect(delays()).toEqual(["0ms", TRAILING_EDGE_DELAY]);
});

it("hides again when the selection goes away", async () => {
  await act(async () => root.render(<Row selected="b" />));
  await act(async () => root.render(<Row selected={null} />));
  await frame();
  expect(shape().hasAttribute("data-hidden")).toBe(true);
});
