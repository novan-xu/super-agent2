import { text } from "@super-agent2/catalog";
import { defaultPushCategorySettings, type PageRoute, type SettingsSnapshot } from "@super-agent2/protocol";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdsUnsentWork } from "../hub/shell-update.js";
import { settingsSnapshot } from "../live/fixtures.js";
import type { PushPhase } from "../live/push.js";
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
    updatePrograms: vi.fn(async () => ({ machines: [] })),
    setProgramAutoUpdate: vi.fn(async () => true),
    setMachineStorage: vi.fn(async () => true),
    setMachineAllowance: vi.fn(async () => true),
    setMachineLoad: vi.fn(async () => true),
    setTodoReminders: vi.fn(async () => true),
    setPushCategories: vi.fn(async () => true),
    setHiddenLevels: vi.fn(async () => true),
    setTickTickSync: vi.fn(async () => true),
    setBrainDefault: vi.fn(async () => true),
    setOrder: vi.fn(async () => true),
    setAccount: vi.fn(async () => true),
    setPinned: vi.fn(async () => true),
    setAlias: vi.fn(async () => true),
    setContributor: vi.fn(async (): Promise<"saved" | "busy" | "failed"> => "saved"),
    setTable: vi.fn(async () => "saved" as const),
    setAppearance: vi.fn(),
    clearCache: vi.fn(async () => true),
    notify: vi.fn(),
    ...overrides,
  };
}

function Harness({ start, settings, actions, phone = false, push, togglePush }: {
  readonly start: PageRoute; readonly settings: SettingsSnapshot; readonly actions: SettingsActions; readonly phone?: boolean;
  readonly push?: PushPhase | undefined; readonly togglePush?: (() => void) | undefined;
}) {
  const [route, setRoute] = useState(start);
  const section = route.view === "settings" && "section" in route ? route.section : null;
  const detail = route.view === "settings" && "detail" in route ? route.detail : undefined;
  return <SettingsView phone={phone} section={section} detail={detail} settings={settings} tickets={[]} sectionCounts={{ memory: 2 }}
    appearance={{ theme: "system", accent: "orange", chatFont: "standard" }} actions={actions} memory={null} now={at}
    navigate={(next) => { routes.push(next); setRoute(next); }} push={push} togglePush={togglePush} />;
}

async function show(start: PageRoute, settings: SettingsSnapshot, actions = actionsWith(), phone = false, push?: PushPhase, togglePush?: () => void) {
  await act(async () => root.render(<Harness start={start} settings={settings} actions={actions} phone={phone} push={push} togglePush={togglePush} />));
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

it("turns off allowance reading for the selected machine", async () => {
  const actions = await show({ view: "settings", section: "machines", detail: "mac" }, settingsSnapshot({ machines: [machine] }));
  const off = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === text("machine.allowance.off"));
  await act(async () => off!.click());
  expect(actions.setMachineAllowance).toHaveBeenCalledWith("mac", { mode: "off" });
});

it("updates all machines or one, and quits an open app only after confirmation", async () => {
  const report = {
    hostname: "mac", platform: "darwin" as const, release: "1", arch: "arm64", user: "owner", slots: { total: 1, free: 1 }, programs: [], allowances: [],
    programUpdates: { state: "idle" as const, requested: null, finished: null, at: null, entries: [
      { kind: "cli" as const, program: "codex" as const, name: "Codex", version: "1.0.0", available: "1.1.0", state: "failed" as const, reason: "npm failed", route: "npm", at },
      { kind: "app" as const, program: "claude" as const, name: "Claude", version: "1.3.2", available: "1.3.4", state: "waiting" as const, reason: null, route: "Homebrew cask claude", open: true, at },
    ] },
  };
  const old = { ...machine, name: "old", report: { ...report, programUpdates: undefined } };
  const settings = settingsSnapshot({ machines: [{ ...machine, report }, old, { ...machine, name: "away", online: false }] });
  const updatePrograms = vi.fn(async () => ({ machines: [{ name: "mac", status: "sent" as const }, { name: "old", status: "outdated" as const }, { name: "away", status: "offline" as const }] }));
  const actions = await show({ view: "settings", section: "machines" }, settings, actionsWith({ updatePrograms }));
  const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label);
  expect(host.querySelector(".machine-list .z-badge-variant-destructive-light")?.textContent).toBe(text("machine.update.badge.failed"));
  await act(async () => button(text("machine.updateAll"))!.click());
  expect(updatePrograms).toHaveBeenCalledWith({});
  expect(actions.notify).toHaveBeenCalledWith([
    text("machine.update.sent", { names: "mac" }), text("machine.update.offline", { names: "away" }), text("machine.update.outdated", { names: "old" }),
  ].join("；"), "success");
  const reopen = async (detail: string) => {
    await act(async () => root.unmount());
    root = createRoot(host);
    await show({ view: "settings", section: "machines", detail }, settings, actions);
  };
  await reopen("mac");
  expect(host.querySelector(".machine-updates")?.textContent).toContain("npm failed");
  await act(async () => button(text("machine.update"))!.click());
  expect(updatePrograms).toHaveBeenLastCalledWith({ machine: "mac" });
  await act(async () => button(text("machine.update.quit"))!.click());
  expect(updatePrograms).toHaveBeenCalledTimes(2);
  await act(async () => button(text("machine.update.quitConfirm"))!.click());
  expect(updatePrograms).toHaveBeenLastCalledWith({ machine: "mac", quit: ["claude"] });
  await reopen("old");
  expect(button(text("machine.update"))?.disabled).toBe(true);
  expect(host.querySelector(".machine-updates")?.textContent).toContain(text("machine.update.outdatedHelp"));
});

it("shows the runner's fixed reasons in Chinese and keeps the output of commands as it is", async () => {
  const entry = { kind: "cli" as const, version: "1.0.0", available: null, at };
  const report = {
    hostname: "mac", platform: "darwin" as const, release: "1", arch: "arm64", user: "owner", slots: { total: 1, free: 1 }, programs: [], allowances: [],
    programUpdates: { state: "idle" as const, requested: null, finished: null, at: null, entries: [
      { ...entry, program: "claude" as const, name: "Claude Code", state: "unsupported" as const, route: null,
        reason: "Android runners do not update programs; update them in Termux", reasonParts: [{ code: "android" as const }] },
      { ...entry, program: "codex" as const, name: "Codex", state: "failed" as const, route: "npm",
        reason: "npm ERR! network; the previous version was kept", reasonParts: [{ code: "previousKept" as const }, { raw: "npm ERR! network" }] },
      { ...entry, program: "dsh" as const, name: "dsh", state: "failed" as const, route: "in-app updater",
        reason: "Could not check for an update: The update feed answered HTTP 500", reasonParts: [{ code: "checkFailed" as const }, { code: "feedHttp" as const, values: { status: "500" } }] },
      { ...entry, program: "antigravity" as const, name: "Antigravity CLI", state: "failed" as const, route: null, reason: "a reason from an older runner" },
    ] },
  };
  await show({ view: "settings", section: "machines", detail: "mac" }, settingsSnapshot({ machines: [{ ...machine, report }] }));
  const shown = host.querySelector(".machine-updates")!.textContent!;
  expect(shown).toContain("安卓执行器不更新程序，请在 Termux 里更新");
  expect(shown).toContain("npm ERR! network；已保留原版本");
  expect(shown).toContain("无法检查更新：更新地址返回 HTTP 500");
  expect(shown).toContain(text("machine.update.route", { route: text("machine.update.route.inApp") }));
  expect(shown).toContain("a reason from an older runner");
  expect(shown).not.toContain("Android runners");
  expect(shown).not.toContain("previous version was kept");
});

it("shows automatic updates with their switches, the open-app choice and each machine's last check", async () => {
  const updated = { from: "2.41.1", to: "2.43.0", at, automatic: true };
  const programUpdates = (automatic?: { disabled: boolean; battery: boolean; at: number | null; changes: { kind: "app"; program: "antigravity"; name: string; from: string; to: string; at: number }[] }) => ({
    state: "idle" as const, requested: null, finished: null, at: null, ...(automatic === undefined ? {} : { automatic }),
    entries: [{ kind: "app" as const, program: "antigravity" as const, name: "Antigravity", version: "2.43.0", available: "2.43.0", state: "current" as const, reason: null, route: null, at, updated }],
  });
  const report = { hostname: "mac", platform: "darwin" as const, release: "1", arch: "arm64", user: "owner", slots: { total: 1, free: 1 }, programs: [], allowances: [] };
  const change = { kind: "app" as const, program: "antigravity" as const, name: "Antigravity", from: "2.41.1", to: "2.43.0", at };
  const settings = settingsSnapshot({
    programAutoUpdate: { cli: true, apps: true, openApps: "idle", idleMinutes: 45 },
    machines: [
      { ...machine, report: { ...report, programUpdates: programUpdates({ disabled: false, battery: false, at, changes: [change] }) } },
      { ...machine, name: "laptop", report: { ...report, programUpdates: programUpdates({ disabled: false, battery: true, at, changes: [] }) } },
      { ...machine, name: "off", report: { ...report, programUpdates: programUpdates({ disabled: true, battery: false, at: null, changes: [] }) } },
      { ...machine, name: "old", report: { ...report, programUpdates: programUpdates() } },
      { ...machine, name: "phone", system: "android" as const, report: { ...report, platform: "android" as const } },
    ],
  });
  const actions = await show({ view: "settings", section: "machines" }, settings);
  const section = host.querySelector<HTMLElement>(".machine-auto")!;
  const notes = [...section.querySelectorAll(".machine-auto-last")].map((row) => row.textContent);
  expect(notes).toHaveLength(4);
  expect(notes[0]).toContain("Antigravity 2.41.1 → 2.43.0");
  expect(notes[1]).toContain(text("machine.auto.battery"));
  expect(notes[2]).toContain("SUPERAGENT2_PROGRAM_AUTO_UPDATE=0");
  expect(notes[3]).toContain(text("machine.auto.outdated"));
  const [cli, apps] = section.querySelectorAll<HTMLInputElement>('input[role="switch"]');
  await act(async () => cli!.click());
  expect(actions.setProgramAutoUpdate).toHaveBeenLastCalledWith({ cli: false });
  await act(async () => apps!.click());
  expect(actions.setProgramAutoUpdate).toHaveBeenLastCalledWith({ apps: false });
  const select = section.querySelector<HTMLSelectElement>("select")!;
  expect(select.value).toBe("45");
  const choose = async (value: string) => act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await choose("60");
  expect(actions.setProgramAutoUpdate).toHaveBeenLastCalledWith({ openApps: "idle", idleMinutes: 60 });
  await choose("wait");
  expect(actions.setProgramAutoUpdate).toHaveBeenLastCalledWith({ openApps: "wait" });
  await act(async () => root.unmount());
  root = createRoot(host);
  await show({ view: "settings", section: "machines", detail: "mac" }, settings, actions);
  expect(host.querySelector(".machine-updates")?.textContent).toContain(`2.41.1 → 2.43.0 · ${text("machine.update.by.automatic")} · `);
});

it("saves cleanup switches immediately and validates the threshold with the desktop storage draft", async () => {
  const route = { view: "settings", section: "machines", detail: "mac" } as const;
  const storage = { projectsDir: "/Projects" };
  const actions = await show(route, settingsSnapshot({ machines: [{ ...machine, system: "macos", storage }] }));
  const input = host.querySelector<HTMLInputElement>(".cleanup-threshold")!;
  expect(input.value).toBe("30");
  await type(input, "0");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  await type(input, "50");
  await frame();
  await act(async () => host.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  expect(actions.setMachineStorage).toHaveBeenCalledWith("mac", { ...storage, cleanupEnabled: false });
  await act(async () => barButton(text("settings.save")).click());
  expect(actions.setMachineStorage).toHaveBeenLastCalledWith("mac", { ...storage, cleanupGiB: 50 });
  await show(route, settingsSnapshot({ machines: [{ ...machine, system: "android" }] }));
  expect(host.querySelector(".cleanup-threshold")).toBeNull();
});

it("adds, validates, edits and clears a checkout without changing other machine folders", async () => {
  const route = { view: "settings", section: "machines", detail: "mac" } as const;
  const location = { repository: "owner/project", path: "/dev/project" };
  const repositories = [{ repository: location.repository, account: "novan-xu" as const, chosen: true, pinned: false }];
  const storage = { projectsDir: "/Projects", artifactsDir: "/nas" };
  const actions = await show(route, settingsSnapshot({ repositories, machines: [{ ...machine, storage }] }));
  const picker = host.querySelector<HTMLSelectElement>("select.settings-wide-input")!;
  await act(async () => {
    picker.value = location.repository;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await frame();
  expect(picker.disabled).toBe(true);
  expect(barButton(text("settings.save")).disabled).toBe(true);
  const path = () => host.querySelector<HTMLInputElement>("input.settings-wide-input[required]")!;
  await type(path(), ` ${location.path} `);
  await act(async () => barButton(text("settings.save")).click());
  expect(actions.setMachineStorage).toHaveBeenCalledWith("mac", { ...storage, repositoryLocations: [location] });
  const report = {
    hostname: "mac", platform: "darwin" as const, release: "1", arch: "arm64", user: "owner",
    slots: { total: 1, free: 1 }, programs: [], allowances: [],
    storage: { projectsDir: { path: "/Projects" }, artifactsDir: { path: "/nas" }, repositoryLocations: [{ ...location, problem: "wrong-origin" as const, origin: "owner/other" }] },
  };
  await show(route, settingsSnapshot({ repositories, machines: [{ ...machine, report, storage: { ...storage, repositoryLocations: [location] } }] }), actions);
  expect(path().getAttribute("aria-invalid")).toBe("true");
  expect(host.textContent).toContain(`owner/other ≠ ${location.repository}`);
  await type(path(), "/fixed");
  expect(host.textContent).not.toContain(`owner/other ≠ ${location.repository}`);
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${text("flows.setting.remove", { label: location.repository })}"]`)!.click());
  await frame();
  await act(async () => barButton(text("settings.save")).click());
  expect(actions.setMachineStorage).toHaveBeenLastCalledWith("mac", { ...storage, repositoryLocations: [] });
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

const notifications = (overrides: Partial<SettingsSnapshot> = {}) => settingsSnapshot({
  todoReminders: { enabled: false, summaryTime: "08:00", timeZone: "Asia/Shanghai" },
  pushCategories: { ...defaultPushCategorySettings, tickets: false },
  devices: [{ id: "a1b2c3", service: "apple", createdAt: at }],
  ...overrides,
});
const switchNamed = (label: string) => [...host.querySelectorAll<HTMLElement>(".ui-switch-field")]
  .find((field) => field.querySelector(".ui-switch-label")?.textContent === label)?.querySelector<HTMLInputElement>('input[role="switch"]') ?? null;

it("applies a switch at once without the save bar", async () => {
  const actions = await show({ view: "settings", section: "notifications" }, notifications());
  await act(async () => switchNamed(text("push.category.todos"))!.click());
  expect(actions.setTodoReminders).toHaveBeenCalledWith({ enabled: true });
  await frame();
  expect(saveBar()).toBeNull();
});

it("switches contributor mode of a repository and says why when a running ticket blocks it", async () => {
  const repository = "org/island";
  const settings = settingsSnapshot({ repositories: [{ repository, account: "novan-xu", chosen: false, pinned: true }] });
  const setContributor = vi.fn(async (): Promise<"saved" | "busy" | "failed"> => "busy");
  const actions = await show({ view: "settings", section: "repositories", detail: repository }, settings, actionsWith({ setContributor }));
  const control = switchNamed(text("repositories.contributorTitle"))!;
  expect(control.checked).toBe(false);
  expect(host.textContent).toContain(text("repositories.contributorHelp"));
  await act(async () => control.click());
  expect(setContributor).toHaveBeenCalledWith(repository, true);
  expect(actions.notify).toHaveBeenCalledWith(text("repositories.contributorBusy"), "error");
  await show({ view: "settings", section: "repositories", detail: repository }, settingsSnapshot({ repositories: [{ repository, account: "novan-xu", chosen: false, pinned: true, contributor: true }] }));
  const on = switchNamed(text("repositories.contributorTitle"))!;
  expect(on.checked).toBe(true);
});

it("lists this device, every push category, the to-do summary time and the subscribed devices under 通知", async () => {
  const toggle = vi.fn();
  const actions = await show({ view: "settings", section: "notifications" }, notifications(), actionsWith(), false, "off", toggle);
  expect([...host.querySelectorAll(".ui-switch-field .ui-switch-label")].map((label) => label.textContent)).toEqual([
    text("push.device"), text("push.category.waiting"), text("push.category.questions"), text("push.category.tickets"), text("push.category.schedules"),
    text("push.category.lightTasks"), text("push.category.system"), text("push.category.inbox"), text("push.category.todos"),
  ]);
  expect(switchNamed(text("push.category.waiting"))!.checked).toBe(true);
  expect(switchNamed(text("push.category.tickets"))!.checked).toBe(false);
  expect(host.querySelector<HTMLInputElement>('input[type="time"]')!.value).toBe("08:00");
  expect(host.textContent).toContain(text("connections.devices"));
  expect(host.textContent).toContain(text("device.apple"));
  await act(async () => switchNamed(text("push.category.tickets"))!.click());
  expect(actions.setPushCategories).toHaveBeenCalledWith({ tickets: true });
  await act(async () => switchNamed(text("push.device"))!.click());
  expect(toggle).toHaveBeenCalledOnce();
});

it("shows the device switch only where push can work, and says what to do when it cannot", async () => {
  for (const phase of ["checking", "hidden"] as const) {
    await show({ view: "settings", section: "notifications" }, notifications(), actionsWith(), false, phase);
    expect(switchNamed(text("push.device"))).toBeNull();
  }
  await show({ view: "settings", section: "notifications" }, notifications(), actionsWith(), false, "on");
  expect(switchNamed(text("push.device"))!.checked).toBe(true);
  await show({ view: "settings", section: "notifications" }, notifications(), actionsWith(), false, "blocked");
  expect(switchNamed(text("push.device"))!.disabled).toBe(true);
  expect(host.textContent).toContain(text("push.blocked"));
  await show({ view: "settings", section: "notifications" }, notifications(), actionsWith(), false, "install");
  expect(switchNamed(text("push.device"))).toBeNull();
  expect(host.textContent).toContain(text("push.install"));
});

it("opens a subscribed device from 通知 and no longer lists devices under 连接", async () => {
  await show({ view: "settings", section: "notifications", detail: "device:a1b2c3" }, notifications());
  expect(host.textContent).toContain("a1b2c3");
  await show({ view: "settings", section: "connections" }, notifications());
  expect(host.textContent).not.toContain(text("connections.devices"));
});

it("changes only the brain default from the provider's advertised choices", async () => {
  const actions = actionsWith();
  await show({ view: "settings", section: "models" }, settingsSnapshot({
    brain: { linked: true, order: ["gpt"], providers: [{
      provider: "gpt", model: "gpt-6.3-astra", effort: "high", available: true, until: null,
      models: [{ id: "gpt-6.3-astra", efforts: ["high", "ultra"] }, { id: "new", efforts: [] }],
    }] },
  }), actions);
  const select = host.querySelector<HTMLSelectElement>(".brain-default")!;
  expect(select.options).toHaveLength(3);
  await act(async () => {
    select.selectedIndex = 2;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(actions.setBrainDefault).toHaveBeenCalledWith({ provider: "gpt", model: "new", effort: "" });
  expect(actions.setTable).not.toHaveBeenCalled();
});

it("shows the levels each provider reports and applies a change to the visible ones at once", async () => {
  const actions = actionsWith();
  await show({ view: "settings", section: "models" }, settingsSnapshot({
    brain: { linked: true, order: ["gpt", "claude"], providers: [
      { provider: "gpt", model: "gpt-6.3-astra", effort: "high", available: true, until: null, models: [{ id: "gpt-6.3-astra", efforts: ["low", "high", "xhigh", "max", "ultra", "persistent"] }] },
      { provider: "claude", model: "claude-opus-5-6", effort: "high", available: true, until: null, models: [{ id: "claude-opus-5-6", efforts: ["low", "high", "xhigh", "max"] }] },
    ] },
    hiddenLevels: { gpt: ["max", "persistent"], claude: [], deepseek: [] },
  }), actions);
  const groups = [...host.querySelectorAll(".model-levels")];
  expect(groups.map((group) => [...group.querySelectorAll(".ui-switch-label")].map((label) => label.textContent))).toEqual([
    ["Low", "High", "Extra High", "Max", "Ultra", "Persistent"],
    ["Low", "High", "Extra", "Max"],
  ]);
  expect(groups[0]!.querySelectorAll<HTMLInputElement>('input[role="switch"]')[3]!.checked).toBe(false);
  await act(async () => groups[0]!.querySelectorAll<HTMLInputElement>('input[role="switch"]')[3]!.click());
  expect(actions.setHiddenLevels).toHaveBeenCalledWith({ provider: "gpt", hidden: ["persistent"] });
  await act(async () => groups[1]!.querySelectorAll<HTMLInputElement>('input[role="switch"]')[3]!.click());
  expect(actions.setHiddenLevels).toHaveBeenLastCalledWith({ provider: "claude", hidden: ["max"] });
});

it("holds back an automatic reload while a command that is shown once is on the page", async () => {
  const added = { name: "laptop", command: "install --token once", system: "macos" as const };
  const actions = actionsWith({ addMachine: vi.fn(async () => added) });
  await show({ view: "settings", section: "machines", detail: "+new" }, settingsSnapshot(), actions);
  const name = host.querySelector<HTMLInputElement>("form input:not([type=radio])")!;
  await type(name, "laptop");
  await act(async () => host.querySelector("form")!.requestSubmit());
  expect(host.textContent).toContain(added.command);
  name.remove();
  expect(holdsUnsentWork(document)).toBe(true);
});
