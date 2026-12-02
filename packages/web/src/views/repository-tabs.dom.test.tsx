import { text } from "@super-agent2/catalog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type ProjectItem, RepositoryTabs } from "./ProjectTabs.js";
import { ProjectSelect } from "./ProjectSelect.js";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const pinned: ProjectItem[] = [{ id: "org/one", label: "org/one", pinned: true }, { id: "org/two", label: "org/two", pinned: true }];
const tabs = () => [...host.querySelectorAll<HTMLElement>(".repository-tab")];
const menuItems = (selector: string) => [...document.body.querySelectorAll<HTMLElement>(`[role="menu"] ${selector}`)];

it("selects with a click, reorders by dragging or with Alt and the arrow keys, and keeps All and Daily first", async () => {
  const select = vi.fn();
  const order = vi.fn(async () => true);
  await act(async () => root.render(<RepositoryTabs projects={pinned} summary={() => undefined} selected={undefined} select={select} pin={async () => true} order={order} />));
  const buttons = tabs();
  expect(buttons.map((button) => button.textContent)).toEqual([text("workbench.all"), text("conversation.daily"), "org/one", "org/two"]);
  buttons[2]!.setPointerCapture = vi.fn();
  await act(async () => {
    buttons[2]!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, button: 0, clientX: 100 }));
    buttons[2]!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, clientX: 100 }));
    buttons[2]!.click();
  });
  expect(select).toHaveBeenCalledWith("org/one");
  select.mockClear();
  await act(async () => {
    buttons[2]!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 2, button: 0, clientX: 100 }));
    buttons[2]!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 2, clientX: 400 }));
  });
  expect(tabs().map((button) => button.textContent)).toEqual([text("workbench.all"), text("conversation.daily"), "org/two", "org/one"]);
  await act(async () => {
    buttons[2]!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 2, clientX: 400 }));
    buttons[2]!.click();
  });
  expect(select).not.toHaveBeenCalled();
  expect(order).toHaveBeenCalledWith(["org/two", "org/one"]);
  order.mockClear();
  await act(async () => buttons[0]!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, altKey: true, key: "ArrowRight" })));
  expect(order).not.toHaveBeenCalled();
  await act(async () => buttons[3]!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, altKey: true, key: "ArrowLeft" })));
  expect(order).toHaveBeenCalledWith(["org/two", "org/one"]);
  await act(async () => buttons[1]!.click());
  expect(select).toHaveBeenLastCalledWith(null);
});

it("starts touch reordering only after a long press", async () => {
  vi.useFakeTimers();
  const order = vi.fn(async () => true);
  await act(async () => root.render(<RepositoryTabs projects={pinned} summary={() => undefined} selected={undefined} select={() => undefined} pin={async () => true} order={order} />));
  const button = tabs()[2]!;
  button.setPointerCapture = vi.fn();
  await act(async () => {
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", pointerId: 1, clientX: 100 }));
    button.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "touch", pointerId: 1, clientX: 120 }));
    vi.advanceTimersByTime(500);
    button.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", pointerId: 1, clientX: 400 }));
  });
  expect(order).not.toHaveBeenCalled();
  await act(async () => {
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", pointerId: 2, clientX: 100 }));
    vi.advanceTimersByTime(500);
    button.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "touch", pointerId: 2, clientX: 400 }));
    button.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", pointerId: 2, clientX: 400 }));
  });
  expect(order).toHaveBeenCalledWith(["org/two", "org/one"]);
});

it.each([true, false])("pins, unpins and opens project creation with reduced motion set to %s", async (reducedMotion) => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reducedMotion && query === "(prefers-reduced-motion: reduce)" }));
  const pin = vi.fn(async () => true);
  const select = vi.fn();
  const opened: string[] = [];
  const projects: ProjectItem[] = [...pinned, { id: "org/closed", label: "Closed", pinned: false }, { id: "local:garden", label: "Garden", pinned: false, local: true }];
  await act(async () => root.render(<RepositoryTabs projects={projects} summary={() => undefined} selected="org/one" select={select} pin={pin} order={async () => true}
    creations={[{ key: "repository", label: text("flows.newRepository"), open: () => opened.push("repository") }, { key: "local", label: text("flows.newLocal"), open: () => opened.push("local") }]} />));
  const add = host.querySelector<HTMLButtonElement>(".project-add")!;
  await act(async () => add.click());
  expect(menuItems(".project-add-option").map((item) => item.textContent)).toEqual(["Closed", "Garden"]);
  expect(menuItems(".project-add-create").map((item) => item.textContent)).toEqual([text("flows.newRepository"), text("flows.newLocal")]);
  await act(async () => menuItems(".project-add-option")[0]!.click());
  expect(pin).toHaveBeenCalledWith("org/closed", true);
  expect(select).toHaveBeenCalledWith("org/closed");
  expect(add.getAttribute("aria-expanded")).toBe("false");
  await act(async () => add.click());
  await act(async () => menuItems(".project-add-create")[1]!.click());
  expect(opened).toEqual(["local"]);
  expect(document.body.querySelectorAll('[role="menu"]')).toHaveLength(0);
  const closingMenu = document.body.querySelector(".project-add-menu");
  if (reducedMotion) {
    expect(closingMenu).toBeNull();
  } else {
    expect(closingMenu?.hasAttribute("inert")).toBe(true);
    expect(closingMenu?.getAttribute("aria-hidden")).toBe("true");
  }
  const close = host.querySelector<HTMLElement>('[data-repository="org/one"] .repository-tab-close')!;
  await act(async () => {
    close.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    close.click();
  });
  expect(pin).toHaveBeenCalledWith("org/one", false);
  expect(select).toHaveBeenLastCalledWith(undefined);
  await act(async () => host.querySelector<HTMLElement>('[data-repository="org/two"]')!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Delete" })));
  expect(pin).toHaveBeenCalledWith("org/two", false);
});

it("lists All, Daily and pinned repositories first in the dropdown and searches a long list", async () => {
  const select = vi.fn();
  const many: ProjectItem[] = [{ id: "org/late", label: "Late", pinned: false }, ...pinned, ...Array.from({ length: 6 }, (_, index) => ({ id: `org/extra-${index}`, label: `Extra ${index}`, pinned: false }))];
  await act(async () => root.render(<ProjectSelect projects={many} selected="org/two" select={select} />));
  const trigger = host.querySelector<HTMLButtonElement>(".project-select")!;
  expect(trigger.getAttribute("aria-label")).toBe(text("projects.current", { project: "org/two" }));
  await act(async () => trigger.click());
  const options = () => menuItems('[role="menuitemradio"]').map((item) => item.textContent);
  expect(options().slice(0, 5)).toEqual([text("workbench.all"), text("conversation.daily"), "org/one", "org/two", "Late"]);
  expect(menuItems('[aria-checked="true"]').map((item) => item.textContent)).toEqual(["org/two"]);
  const search = document.body.querySelector<HTMLInputElement>("[data-menu-search]")!;
  expect(document.activeElement).toBe(search);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "extra 4");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(options()).toEqual(["Extra 4"]);
  await act(async () => search.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })));
  expect(select).toHaveBeenCalledWith("org/extra-4");
});
