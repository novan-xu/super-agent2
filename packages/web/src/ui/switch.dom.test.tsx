import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Switch, SwitchLabel } from "./Switch.js";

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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Owned({ disabled = false, changes }: { readonly disabled?: boolean; readonly changes: boolean[] }) {
  const [checked, setChecked] = useState(false);
  return <Switch aria-label="Sync" checked={checked} disabled={disabled} onChange={(next) => { changes.push(next); setChecked(next); }} />;
}

const input = () => host.querySelector<HTMLInputElement>('input[role="switch"]')!;
const thumb = () => host.querySelector<HTMLElement>(".ui-switch-thumb")!;

it("is a native checkbox announced as a switch that flips on press", async () => {
  const changes: boolean[] = [];
  await act(async () => root.render(<Owned changes={changes} />));
  expect(input().getAttribute("aria-label")).toBe("Sync");
  expect(input().checked).toBe(false);
  await act(async () => input().click());
  expect(changes).toEqual([true]);
  expect(input().checked).toBe(true);
  expect(host.querySelector(".ui-switch")!.hasAttribute("data-checked")).toBe(true);
  await act(async () => input().click());
  expect(changes).toEqual([true, false]);
});

it("ignores presses while disabled", async () => {
  const changes: boolean[] = [];
  await act(async () => root.render(<Owned disabled changes={changes} />));
  expect(input().disabled).toBe(true);
  expect(host.querySelector(".ui-switch")!.hasAttribute("data-disabled")).toBe(true);
  await act(async () => input().click());
  expect(changes).toEqual([]);
});

it("jumps straight to the new side when motion is reduced", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
  await act(async () => root.render(<Owned changes={[]} />));
  expect(thumb().style.getPropertyValue("--ui-switch-position")).toBe("0");
  await act(async () => input().click());
  expect(thumb().style.getPropertyValue("--ui-switch-position")).toBe("1");
});

it("springs the thumb across over a few frames otherwise", async () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  await act(async () => root.render(<Owned changes={[]} />));
  await act(async () => input().click());
  expect(thumb().style.getPropertyValue("--ui-switch-position")).toBe("0");
  act(() => { vi.runAllTimers(); });
  expect(thumb().style.getPropertyValue("--ui-switch-position")).toBe("1");
});

it("names the switch with a visible label", async () => {
  const toggle = vi.fn();
  await act(async () => root.render(<SwitchLabel label="Push" checked={false} disabled={false} toggle={toggle} />));
  const label = host.querySelector<HTMLLabelElement>(".switch-label > label:not(.ui-switch)")!;
  expect(label.getAttribute("for")).toBe(input().id);
  await act(async () => label.click());
  expect(toggle).toHaveBeenCalledTimes(1);
});
