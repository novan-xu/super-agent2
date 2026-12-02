import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SlidingTabs } from "./SlidingTabs.js";

let host: HTMLDivElement;
let root: Root;

const places: Record<string, { left: number; width: number }> = { day: { left: 3, width: 40 }, week: { left: 46, width: 56 }, month: { left: 105, width: 64 } };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) { return places[this.dataset["key"] ?? ""]?.left ?? 0; });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return places[this.dataset["key"] ?? ""]?.width ?? 0; });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Tabs({ mode, changes }: { readonly mode?: "automatic" | "manual"; readonly changes: string[] }) {
  const [value, setValue] = useState("day");
  return <SlidingTabs.Root value={value} activationMode={mode} onChange={(next) => { changes.push(next); setValue(next); }}>
    <SlidingTabs.List aria-label="Range">
      <SlidingTabs.Trigger value="day">Day</SlidingTabs.Trigger>
      <SlidingTabs.Trigger value="week">Week</SlidingTabs.Trigger>
      <SlidingTabs.Trigger value="month">Month</SlidingTabs.Trigger>
    </SlidingTabs.List>
    <SlidingTabs.ContentSlot>
      <SlidingTabs.Content value="day">Today</SlidingTabs.Content>
      <SlidingTabs.Content value="week">This week</SlidingTabs.Content>
      <SlidingTabs.Content value="month">This month</SlidingTabs.Content>
    </SlidingTabs.ContentSlot>
  </SlidingTabs.Root>;
}

const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
const pill = () => host.querySelector<HTMLElement>(".ui-sliding-tabs-pill")!;
const selected = () => tabs().filter((tab) => tab.getAttribute("aria-selected") === "true").map((tab) => tab.textContent);
const shownPanel = () => [...host.querySelectorAll<HTMLElement>('[role="tabpanel"]')].filter((panel) => panel.hasAttribute("data-selected")).map((panel) => panel.textContent);

async function press(key: string) {
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
}

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
}

it("selects a tab on click and shows only its panel", async () => {
  const changes: string[] = [];
  await act(async () => root.render(<Tabs changes={changes} />));
  expect(selected()).toEqual(["Day"]);
  expect(shownPanel()).toEqual(["Today"]);
  await act(async () => tabs()[1]!.click());
  expect(changes).toEqual(["week"]);
  expect(selected()).toEqual(["Week"]);
  expect(shownPanel()).toEqual(["This week"]);
  const hidden = host.querySelector<HTMLElement>(`#${tabs()[0]!.getAttribute("aria-controls")}`)!;
  expect(hidden.getAttribute("aria-hidden")).toBe("true");
  expect(hidden.hasAttribute("inert")).toBe(true);
  await act(async () => tabs()[1]!.click());
  expect(changes).toEqual(["week"]);
});

it("links each tab to its panel and keeps a single tab stop", async () => {
  await act(async () => root.render(<Tabs changes={[]} />));
  expect(host.querySelector('[role="tablist"]')?.getAttribute("aria-orientation")).toBe("horizontal");
  for (const tab of tabs()) {
    const panel = host.querySelector(`#${tab.getAttribute("aria-controls")}`)!;
    expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
  }
  expect(tabs().map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
});

it("moves with the arrow keys, wraps around, and jumps with Home and End", async () => {
  const changes: string[] = [];
  await act(async () => root.render(<Tabs changes={changes} />));
  tabs()[0]!.focus();
  await press("ArrowRight");
  expect(document.activeElement?.textContent).toBe("Week");
  expect(selected()).toEqual(["Week"]);
  await press("End");
  expect(selected()).toEqual(["Month"]);
  await press("ArrowRight");
  expect(selected()).toEqual(["Day"]);
  await press("ArrowLeft");
  expect(selected()).toEqual(["Month"]);
  await press("Home");
  expect(selected()).toEqual(["Day"]);
  expect(changes).toEqual(["week", "month", "day", "month", "day"]);
});

it("only moves focus in manual mode until the tab is pressed", async () => {
  const changes: string[] = [];
  await act(async () => root.render(<Tabs mode="manual" changes={changes} />));
  tabs()[0]!.focus();
  await press("ArrowRight");
  expect(document.activeElement?.textContent).toBe("Week");
  expect(selected()).toEqual(["Day"]);
  await act(async () => (document.activeElement as HTMLButtonElement).click());
  expect(selected()).toEqual(["Week"]);
  expect(changes).toEqual(["week"]);
});

it("places the pill without animating on first paint, then slides it to the next tab", async () => {
  await act(async () => root.render(<Tabs changes={[]} />));
  expect(pill().hasAttribute("data-initializing")).toBe(true);
  expect(pill().style.transform).toBe("translateX(3px)");
  expect(pill().style.width).toBe("40px");
  await settle();
  expect(pill().hasAttribute("data-initializing")).toBe(false);
  await act(async () => tabs()[2]!.click());
  expect(pill().hasAttribute("data-initializing")).toBe(false);
  expect(pill().style.transform).toBe("translateX(105px)");
  expect(pill().style.width).toBe("64px");
});
