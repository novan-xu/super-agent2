import { text } from "@super-agent2/catalog";
import type { PageRoute, SettingsSnapshot } from "@super-agent2/protocol";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { settingsSnapshot } from "../live/fixtures.js";
import { type SettingsActions, SettingsView } from "./SettingsView.js";

const at = Date.UTC(2026, 11, 2);
const machine = { name: "mac", online: true, createdAt: at, lastSeenAt: at, report: null };

let host: HTMLDivElement;
let root: Root;
let routes: PageRoute[];

function actionsWith(overrides: Partial<SettingsActions> = {}): SettingsActions {
  return {
    addMachine: vi.fn(async () => undefined),
    revokeMachine: vi.fn(async () => undefined),
    setMachineStorage: vi.fn(async () => true),
    setMachineLoad: vi.fn(async () => true),
    setTodoReminders: vi.fn(async () => true),
    setTickTickSync: vi.fn(async () => true),
    setOrder: vi.fn(async () => true),
    setAccount: vi.fn(async () => true),
    setPinned: vi.fn(async () => true),
    setAlias: vi.fn(async () => true),
    setTable: vi.fn(async () => "saved" as const),
    setAppearance: vi.fn(),
    notify: vi.fn(),
    ...overrides,
  };
}

function Harness({ start, settings, actions, phone = false }: { readonly start: PageRoute; readonly settings: SettingsSnapshot; readonly actions: SettingsActions; readonly phone?: boolean }) {
  const [route, setRoute] = useState(start);
  const section = route.view === "settings" && "section" in route ? route.section : null;
  const detail = route.view === "settings" && "detail" in route ? route.detail : undefined;
  return <SettingsView phone={phone} section={section} detail={detail} settings={settings} tickets={[]} sectionCounts={{ memory: 2 }}
    appearance={{ theme: "system", accent: "orange", chatFont: "standard" }} actions={actions} memory={null} now={at}
    navigate={(next) => { routes.push(next); setRoute(next); }} />;
}

async function show(start: PageRoute, settings: SettingsSnapshot, actions = actionsWith(), phone = false) {
  await act(async () => root.render(<Harness start={start} settings={settings} actions={actions} phone={phone} />));
  return actions;
}

async function frame() {
  await act(async () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const saveBar = () => host.querySelector<HTMLElement>(".settings-modal-footer .settings-modal-save-dock");
const barButton = (label: string) => [...saveBar()!.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label)!;
const heading = () => host.querySelector(".settings-page-heading, .page-header-title")?.textContent;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  routes = [];
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("groups the sections in the side navigation and marks the open one", async () => {
  await show({ view: "settings", section: "models" }, settingsSnapshot({ machines: [machine] }));
  const nav = host.querySelector<HTMLElement>('.settings-page-nav nav[aria-label="设置分区"]')!;
  expect(host.querySelector(".settings-page-title")?.textContent).toBe(text("navigation.settings"));
  expect([...nav.querySelectorAll(".settings-modal-nav-heading")].map((item) => item.textContent)).toEqual(["执行", "连接与设备", "个人"]);
  const current = nav.querySelectorAll('[aria-current="page"]');
  expect([...current].map((item) => item.getAttribute("href"))).toEqual(["/settings/models"]);
  expect(current[0]?.hasAttribute("data-selected")).toBe(true);
  expect(nav.querySelector('a[href="/settings/machines"] .settings-nav-count')?.textContent).toBe("1/1");
  expect(nav.querySelector('a[href="/settings/memory"] .settings-nav-count.is-hot')?.textContent).toBe("2");
  expect(heading()).toBe(text("settings.section.models"));
  expect(host.querySelector(".settings-page-description")?.textContent).toBe(text("settings.about.models"));
  await act(async () => nav.querySelector<HTMLAnchorElement>('a[href="/settings/appearance"]')!.click());
  expect(routes).toEqual([{ view: "settings", section: "appearance" }]);
  expect(nav.querySelector('[aria-current="page"]')?.getAttribute("href")).toBe("/settings/appearance");
  expect(heading()).toBe(text("settings.section.appearance"));
});

it("opens a machine as a sub-page and returns to the list from the crumb", async () => {
  await show({ view: "settings", section: "machines" }, settingsSnapshot({ machines: [machine] }));
  expect(host.querySelector(".settings-page-path")).toBeNull();
  const row = host.querySelector<HTMLAnchorElement>('.integrations-hub-row a[href="/settings/machines?detail=mac"]')!;
  expect(row.getAttribute("aria-label")).toBe("打开 mac");
  await act(async () => row.click());
  expect(routes.at(-1)).toEqual({ view: "settings", section: "machines", detail: "mac" });
  const path = host.querySelector(".settings-page-path")!;
  expect(path.querySelector(".page-header-parent")?.textContent).toBe(text("settings.section.machines"));
  expect(path.querySelector(".page-header-title")?.textContent).toBe("mac");
  expect(host.querySelector(".settings-page-heading")).toBeNull();
  expect(host.querySelector(".settings-modal-page")?.getAttribute("aria-labelledby")).toBe(path.querySelector("h2")?.id);
  expect(host.querySelector('.settings-modal-nav [aria-current="page"]')?.getAttribute("href")).toBe("/settings/machines");
  await act(async () => path.querySelector<HTMLAnchorElement>(".page-header-parent")!.click());
  expect(routes.at(-1)).toEqual({ view: "settings", section: "machines" });
  expect(host.querySelector(".settings-page-path")).toBeNull();
  expect(heading()).toBe(text("settings.section.machines"));
});

it("keeps the phone page to its content with the title for the header", async () => {
  await show({ view: "settings", section: "machines", detail: "mac" }, settingsSnapshot({ machines: [machine] }), actionsWith(), true);
  expect(host.querySelector(".settings-page")?.getAttribute("data-layout")).toBe("phone");
  expect(host.querySelector(".settings-page-nav")).toBeNull();
  expect(host.querySelector(".settings-page-path")).toBeNull();
  expect(host.querySelector(".settings-page-heading-row")?.classList.contains("sr-only")).toBe(true);
  expect(heading()).toBe("mac");
});

it("collects threshold edits in the save bar, resets them, flags an invalid pair and saves", async () => {
  let resolve: (saved: boolean) => void = () => undefined;
  const actions = await show({ view: "settings", section: "machines" }, settingsSnapshot({ machines: [machine] }), actionsWith({
    setMachineLoad: vi.fn(() => new Promise<boolean>((done) => { resolve = done; })),
  }));
  const input = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const pauseCpu = `${text("machine.loadPause")} · ${text("machine.loadCpu")}`;
  const resumeCpu = `${text("machine.loadResume")} · ${text("machine.loadCpu")}`;
  expect(saveBar()).toBeNull();
  await type(input(pauseCpu), "80");
  await frame();
  expect(saveBar()?.getAttribute("data-open")).toBe("true");
  expect(saveBar()?.querySelector(".settings-modal-save-bar")?.getAttribute("aria-label")).toBe(text("settings.unsaved"));
  await act(async () => barButton(text("settings.reset")).click());
  expect(input(pauseCpu).value).toBe("70");
  expect(saveBar()?.getAttribute("data-open")).toBe("false");
  await type(input(resumeCpu), "95");
  await frame();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(text("machine.loadInvalid"));
  expect(barButton(text("settings.save")).disabled).toBe(true);
  await type(input(resumeCpu), "40");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(async () => barButton(text("settings.save")).click());
  expect(actions.setMachineLoad).toHaveBeenCalledWith(expect.objectContaining({ cpuHigh: 70, cpuLow: 40 }));
  expect(barButton(text("settings.save")).getAttribute("aria-busy")).toBe("true");
  await act(async () => resolve(true));
  expect(actions.notify).toHaveBeenCalledWith(text("settings.saved"), "success");
});

it("applies a switch at once without the save bar", async () => {
  const actions = await show({ view: "settings", section: "todo-reminders" }, settingsSnapshot({
    todoReminders: { enabled: false, summaryTime: "08:00", timeZone: "Asia/Shanghai" },
  }));
  await act(async () => host.querySelector<HTMLInputElement>('.ui-switch-field input[role="switch"]')!.click());
  expect(actions.setTodoReminders).toHaveBeenCalledWith({ enabled: true });
  await frame();
  expect(saveBar()).toBeNull();
});
