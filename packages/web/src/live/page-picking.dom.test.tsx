import { afterEach, expect, it, vi } from "vitest";
import { elementDescription, elementPick, elementSelector, pickedElement, regionPick, screenBox } from "./page-picking.js";

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

it("describes the semantic target and locates it uniquely after a sibling is added", () => {
  document.body.innerHTML = '<main><button aria-label="Next"><span></span></button><article id="one"><p>First</p><p>Second</p></article><article><p>Other</p></article></main>';
  const button = pickedElement(document.querySelector("span")!);
  expect(elementDescription(button)).toEqual({ tag: "button", label: "Next", description: "按钮 · Next" });
  expect(elementSelector(button)).toBe('button[aria-label="Next"]');
  const second = document.querySelectorAll("p")[1]!;
  const selector = elementSelector(second);
  document.body.prepend(document.createElement("p"));
  expect(document.querySelectorAll(selector)).toHaveLength(1);
  expect(document.querySelector(selector)).toBe(second);
});

it("includes scroll offsets in saved boxes and maps a saved region back into view", () => {
  const frame = document.createElement("iframe");
  frame.srcdoc = '<section style="overflow-y:auto"><h1>Care plan</h1></section>';
  document.body.append(frame);
  const doc = frame.contentDocument!;
  const container = doc.querySelector("section")!, heading = doc.querySelector("h1")!;
  Object.defineProperty(doc.defaultView!, "scrollY", { configurable: true, value: 180 });
  Object.defineProperties(container, { scrollTop: { configurable: true, writable: true, value: 75 }, scrollHeight: { value: 460 }, clientHeight: { value: 160 } });
  vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 70, 390, 600));
  vi.spyOn(heading, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 40, 120, 24));
  vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 160));
  vi.spyOn(doc.documentElement, "clientWidth", "get").mockReturnValue(390);
  vi.spyOn(doc.documentElement, "clientHeight", "get").mockReturnValue(600);
  const surface = { doc, frame, name: "plan.html", url: new URL("/plan", location.href).href };
  const pick = elementPick(heading, surface);
  expect(pick).toMatchObject({ name: "plan.html", url: surface.url });
  expect(pick.mark).toMatchObject({ tag: "h1", label: "Care plan", box: { x: 20, y: 295, w: 120, h: 24 } });
  const region = regionPick(heading, surface, { x: 70, y: 100 }, { x: 30, y: 55 });
  expect(region.mark).toMatchObject({ kind: "region", box: { x: 30, y: 310, w: 40, h: 45 } });
  container.scrollTop += 20;
  expect(screenBox(region)).toEqual({ x: 70, y: 105, w: 40, h: 45 });
});
