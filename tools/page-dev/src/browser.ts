import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { pagePath, type PageRoute } from "@super-agent2/protocol";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { chromiumExecutable } from "./chromium.js";
import { layoutProblems, type LayoutTargets } from "./layout-check.js";
import type { LayoutFixture } from "./layout-fixture.js";

const viewports = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } } as const;
type Width = keyof typeof viewports;

interface View {
  readonly route: PageRoute | ((fixture: LayoutFixture) => PageRoute);
  readonly ready: string | ((width: Width) => string);
  readonly targets: LayoutTargets;
  readonly phone?: LayoutTargets;
  readonly desktop?: LayoutTargets;
  prepare?(page: Page, width: Width, fixture: LayoutFixture): Promise<void>;
  after?(page: Page, fixture: LayoutFixture): Promise<void>;
}

const composer = {
  composer: ".composer",
  "message field": ".composer textarea",
  "send button": ".composer button[type=submit]",
};
const conversation = { ...composer, "conversation tabs": ".conv-tabs", "conversation links": ".conv-tabs a", "owner bubbles": ".chat-message.msg--me .msg-text", "brain bubbles": ".chat-message.msg--brain .msg-text", "wide image": ".att-image img", "code block": ".msg-text pre", "table": ".msg-text table" };
const workbench = { "repository tabs": ".wb-tabs", "repository tab strip": ".wb-tabs-scroll", "open repository": ".wb-add" };
const canvas = { "workbench canvas": ".wb-canvas", "workbench toolbar": ".wb-toolbar", "workbench actions": ".wb-toolbar button", "ticket cards": ".wb-card" };
const flowTabs = { "project tabs": ".wb-tabs", "project tab strip": ".wb-tabs-scroll", "open project": ".wb-add", "active project tab": ".wb-tab.is-active .wb-tab-select" };
const flowPanes = { "flow list": ".flows-list", "flow items": ".flows-item", "flow header": ".flows-head" };
const settingsMenu = { "settings menu": ".set-nav", "settings links": ".set-nav .nav-btn" };
const todoTargets = { "to-do views": ".todo-views a", "quick add": ".todo-content .todo-quick", "to-do rows": ".todo-row", "list management": ".todo-list-manage" };

async function loadImages(images: Locator): Promise<void> {
  await images.evaluateAll((elements) => Promise.all(elements.map(async (element) => {
    if (!(element instanceof HTMLImageElement)) return;
    element.loading = "eager";
    await element.decode();
  })));
}

async function checkPhoneRepositoryTabs(page: Page): Promise<void> {
  const buttons = page.locator(".wb-tab-select");
  if (await buttons.count() < 7) throw new Error("Repository tab fixture needs at least five pinned repositories");
  for (const index of [6, 1, 0]) {
    await buttons.nth(index).evaluate((button: HTMLButtonElement) => button.click());
    await page.waitForFunction((selected) => document.querySelectorAll('.wb-tab-select')[selected]?.getAttribute('aria-pressed') === 'true', index);
    const problem = await page.evaluate(() => {
      const strip = document.querySelector<HTMLElement>(".wb-tabs-scroll")!;
      const active = strip.querySelector<HTMLElement>(".wb-tab.is-active")!;
      const label = active.querySelector<HTMLElement>(".od-truncate")!;
      const bounds = strip.getBoundingClientRect();
      const tab = active.getBoundingClientRect();
      if (tab.left < bounds.left - 1 || tab.right > bounds.right + 1) return "Active repository tab is outside the strip";
      if (label.clientWidth < 80 || getComputedStyle(label).display === "none") return "Active repository label is too narrow";
      if ([...strip.querySelectorAll(".wb-tab")].some((item) => item.querySelector(".dot") === null)) return "Repository tab is missing its state dot";
      return "";
    });
    if (problem !== "") throw new Error(problem);
  }
}

async function checkRepositoryMenu(page: Page): Promise<void> {
  const problem = await page.evaluate(() => {
    const list = document.querySelector<HTMLElement>(".wb-repo-options")!;
    const options = [...list.querySelectorAll<HTMLElement>(".wb-repo-option")];
    if (options.length < 30) return `Repository menu fixture needs 30 options, found ${options.length}`;
    if (options.some((option) => option.getBoundingClientRect().height < 24)) return "Repository menu options are squashed below their line height";
    if (list.scrollHeight <= list.clientHeight) return "Repository menu options do not scroll inside their bounded list";
    return "";
  });
  if (problem !== "") throw new Error(problem);
}

async function checkFlowPanes(page: Page, width: Width): Promise<void> {
  const problem = await page.evaluate((phone) => {
    const shown = (selector: string) => document.querySelector(selector)?.getClientRects().length !== 0;
    for (const selector of [".flows-list", ".flows-list .flows-item"]) if (!shown(selector)) return `${selector} is hidden`;
    if (phone) {
      if (document.querySelector(".flows-chat") !== null) return "The conversation pane is present without a selected flow";
      if (!shown(".flows-readonly")) return "The read-only note is hidden on a phone";
      return "";
    }
    if (!shown(".flows-canvas-empty")) return "The canvas empty state is hidden";
    if (document.querySelector(".flows-chat") !== null) return "The conversation pane is present without a selected flow";
    const boxes = [".flows-list", ".flows-canvas"].map((selector) => document.querySelector(selector)!.getBoundingClientRect());
    if (boxes.some((box, index) => index > 0 && box.left < boxes[index - 1]!.right - 1)) return "The flow panes overlap";
    return "";
  }, width === "phone");
  if (problem !== "") throw new Error(problem);
}

async function checkCanvasColumns(page: Page, width: Width): Promise<void> {
  const problem = await page.evaluate((phone) => {
    const grids = [...document.querySelectorAll<HTMLElement>(".wb-grid")];
    const single = grids.find((grid) => grid.children.length === 1);
    const multiple = grids.find((grid) => grid.children.length > 1);
    if (single === undefined || multiple === undefined) return "Canvas fixture needs single and multiple chain sections";
    const one = single.firstElementChild!.getBoundingClientRect();
    const first = multiple.children[0]!.getBoundingClientRect();
    const second = multiple.children[1]!.getBoundingClientRect();
    if (Math.abs(one.width - first.width) > 1 || Math.abs(one.left - first.left) > 1) return "Canvas columns are not aligned across sections";
    if (phone ? Math.abs(first.left - second.left) > 1 : second.left <= first.right) return "Canvas chains do not flow in the expected columns";
    return "";
  }, width === "phone");
  if (problem !== "") throw new Error(problem);
}

async function checkCanvasGraphs(page: Page, graphs: LayoutFixture["graphs"]): Promise<void> {
  const problem = await page.evaluate((chains) => {
    const close = (a: number, b: number) => Math.abs(a - b) < 1;
    for (const [index, ids] of chains.entries()) {
      const chain = document.querySelector(`.wb-slot[data-ticket="${ids[0]}"]`)?.closest(".wb-chain");
      const slots = Array.from(chain?.querySelectorAll<HTMLElement>(".wb-slot") ?? []);
      if (slots.map((slot) => Number(slot.dataset.ticket)).join() !== ids.join()) return "Graph rows do not share one chain in dependency order";
      const cards = slots.map((slot) => slot.querySelector(".wb-card")!.getBoundingClientRect());
      const gutters = slots.map((slot) => slot.querySelector(".wb-gutter")?.getBoundingClientRect());
      const dots = slots.map((slot) => slot.querySelector(".wb-rail-dot")?.getBoundingClientRect().left);
      if (cards.some((card) => !close(card.left, cards[0]!.left) || !close(card.right, cards[0]!.right))) return "Graph cards are not aligned";
      if (gutters.some((gutter, row) => gutter === undefined || !close(gutter.right, cards[row]!.left)
        || (row < slots.length - 1 && !close(gutter.bottom, cards[row + 1]!.top)))) return "Graph gutters do not reach the next row or align with the cards";
      if (dots.includes(undefined) || new Set(dots).size !== 2) return "Graph dots do not occupy two lanes";
      if (chain?.querySelectorAll(".wb-lane-clearance").length !== (index === 0 ? 2 : 1)) return "Graph is missing a fork or merge arc";
    }
    return "";
  }, graphs);
  if (problem !== "") throw new Error(problem);
}

const views = {
  code: {
    route: { view: "conversations", conversation: null, scope: { kind: "code" } },
    ready: ".msg-text table",
    targets: conversation,
    phone: { "topic list button": ".conv-pick" },
    desktop: { "repository selector": ".conv-repository", "topic list links": ".rail .rail-item" },
  },
  daily: {
    route: { view: "conversations", conversation: null, scope: { kind: "daily" } },
    ready: ".msg-text table",
    targets: conversation,
  },
  "pane-layout": {
    route: (fixture) => ({ view: "conversations", conversation: fixture.codeTopic }),
    ready: (width) => width === "desktop" ? ".workspace-pane:nth-child(2) .timeline" : ".conv-main .msg-text table",
    targets: composer,
    desktop: { "layout controls": ".workspace-mode", "panes": ".workspace-pane", "pane tabs": ".workspace-tab", "split divider": ".workspace-divider" },
    prepare: async (page, width, fixture) => {
      if (width === "phone") return;
      await page.getByRole("button", { name: "双页", exact: true }).click();
      await page.locator(".workspace-pane").nth(1).locator(".workspace-tabs").click();
      await page.waitForURL("**/");
      await page.goto(new URL(pagePath({ view: "ticket", ticket: fixture.ticket }), page.url()).href);
      await page.locator(".workspace-pane").nth(0).locator(".msg-text table").first().waitFor();
    },
  },
  "workbench-canvas": {
    route: { view: "workbench" },
    ready: ".wb-card",
    targets: { ...workbench, ...canvas, "graph gutters": ".wb-gutter" },
    phone: { "workbench pane tabs": ".wb-mobile-tabs button" },
    desktop: composer,
    prepare: async (page, width) => {
      await page.locator(".wb-tab-close").first().waitFor({ state: "attached" });
      if (width === "desktop") await page.locator(".wb-panel .msg-text table").first().waitFor();
    },
  },
  "repository-menu": {
    route: { view: "workbench" },
    ready: ".wb-repo-option",
    targets: { ...workbench, "repository menu": ".wb-repo-menu", "repository filter": ".wb-repo-menu .field", "repository options": ".wb-repo-option" },
    prepare: async (page) => {
      await page.locator(".wb-add").click();
      await page.locator(".wb-repo-option").first().waitFor();
    },
  },
  "workbench-conversation": {
    route: { view: "workbench" },
    ready: ".wb-panel .msg-text table",
    targets: { ...workbench, ...composer, "workbench conversation": ".wb-panel", "code block": ".wb-panel .msg-text pre", table: ".wb-panel .msg-text table" },
    phone: { "workbench pane tabs": ".wb-mobile-tabs button" },
    desktop: canvas,
    prepare: async (page, width) => {
      await page.locator(".wb-tab-close").first().waitFor({ state: "attached" });
      if (width === "phone") await page.locator(".wb-mobile-tabs button").nth(1).click();
    },
  },
  flows: {
    route: { view: "flows" },
    ready: ".flows-list .flows-item",
    targets: { ...flowTabs, ...flowPanes },
    phone: { "read-only note": ".flows-readonly" },
    desktop: { "canvas pane": ".flows-canvas", "canvas empty state": ".flows-canvas-empty" },
    prepare: async (page) => {
      await page.locator(".wb-tab-select[aria-label='温室控制']").waitFor();
      await page.locator(".wb-tab-select[aria-label='温室控制']").click();
      await page.locator(".flows-head .chip--mono").waitFor();
    },
  },
  "flows-empty": {
    route: { view: "flows" },
    ready: ".flows-canvas-empty, .flows-list .empty",
    targets: { ...flowTabs, "flow list": ".flows-list" },
  },
  "flows-canvas": {
    route: { view: "flows" },
    ready: (width: Width) => width === "phone" ? ".flows-steps .flows-step" : ".flow-node",
    targets: { ...flowTabs, "flow header": ".flows-head", "selected flow": ".flows-item[aria-current='true']", "approval card": ".flows-approval", "approval actions": ".flows-approval .btn", "flow runs": ".flows-run" },
    phone: { "read-only steps": ".flows-step", "read-only note": ".flows-readonly" },
    desktop: {
      "canvas toolbar": ".flows-toolbar", "node palette": ".flows-add", "canvas actions": ".flows-actions .btn", "revision state": ".flows-status .chip",
      "trigger node": ".flow-node[data-node='start']", "input nodes": ".flow-node[data-node='logs'], .flow-node[data-node='limits']",
      "revision history": ".flows-revision", "side switch": ".flows-side button", "flow conversation": ".flows-topic .composer",
    },
    prepare: async (page) => {
      await page.locator(".wb-tab-select[aria-label='温室控制']").waitFor();
      await page.locator(".wb-tab-select[aria-label='温室控制']").click();
      await page.locator(".flows-item", { hasText: "温室巡检周报" }).click();
      await page.locator(".flows-item[aria-current='true']").waitFor();
    },
  },
  "flows-proposals": {
    route: { view: "flows" },
    ready: ".flows-proposals .flows-proposal",
    targets: { ...flowTabs, "selected flow": ".flows-item[aria-current='true']", "proposal cards": ".flows-proposal", "proposal actions": ".flows-proposal .card-actions .btn", "proposal text": ".flows-proposal-body" },
    phone: { "read-only note": ".flows-readonly" },
    desktop: { "canvas toolbar": ".flows-toolbar", "consolidation entry": ".flows-new-distil" },
    prepare: async (page) => {
      await page.locator(".wb-tab-select[aria-label='温室控制']").waitFor();
      await page.locator(".wb-tab-select[aria-label='温室控制']").click();
      await page.locator(".flows-item", { has: page.locator("strong", { hasText: /^整理$/ }) }).click();
      await page.locator(".flows-item[aria-current='true']").waitFor();
    },
  },
  "flows-modules": {
    route: { view: "flows" },
    ready: (width: Width) => width === "phone" ? ".flows-steps .flows-step" : ".flows-module-pin",
    targets: { ...flowTabs, "selected flow": ".flows-item[aria-current='true']" },
    phone: { "read-only steps": ".flows-step", "read-only note": ".flows-readonly" },
    desktop: { "module palette": ".flows-add--module", "module refresh": ".flows-module-refresh", "module pin": ".flows-module-pin", "upgrade differences": ".flows-module-diff", "upgrade button": ".flows-module-upgrade-button" },
    prepare: async (page, width) => {
      await page.locator(".wb-tab-select[aria-label='温室控制']").waitFor();
      await page.locator(".wb-tab-select[aria-label='温室控制']").click();
      await page.locator(".flows-item", { hasText: "房间清单" }).click();
      await page.locator(".flows-item[aria-current='true']").waitFor();
      if (width === "desktop") await page.locator(".flow-node[data-node='table'] .flow-node-head").click();
    },
  },
  "flows-folder-trigger": {
    route: { view: "flows" },
    ready: (width: Width) => width === "phone" ? ".flows-steps .flows-step" : ".flows-inspector input[name='trigger-pattern']",
    targets: { ...flowTabs, "selected flow": ".flows-item[aria-current='true']", "trigger chips": ".flows-trigger" },
    phone: { "read-only steps": ".flows-step", "read-only note": ".flows-readonly" },
    desktop: { "trigger node": ".flow-node[data-node='arrived']", "folder fields": ".flows-inspector .field" },
    prepare: async (page, width) => {
      await page.locator(".wb-tab-select[aria-label='温室控制']").waitFor();
      await page.locator(".wb-tab-select[aria-label='温室控制']").click();
      await page.locator(".flows-item", { hasText: "图纸到达" }).click();
      await page.locator(".flows-item[aria-current='true']").waitFor();
      if (width === "desktop") await page.locator(".flow-node[data-node='arrived'] .flow-node-head").click();
    },
  },
  "flows-triggers": {
    route: { view: "schedules" },
    ready: ".flows-filter[aria-pressed='true']",
    targets: { "project tabs": ".wb-tabs", "flow list": ".flows-list", "flow items": ".flows-item", "trigger chips": ".flows-trigger", "trigger filter": ".flows-filter" },
    desktop: { "new flow": ".flows-new" },
    prepare: async (page) => {
      await page.waitForURL((url) => url.pathname === "/flows" && url.searchParams.get("filter") === "triggers");
      await page.locator(".flows-item .flows-trigger").first().waitFor();
    },
  },
  "flows-menu": {
    route: { view: "flows" },
    ready: ".wb-repo-options .wb-repo-option",
    targets: { ...flowTabs, "project menu": ".wb-repo-menu", "project filter": ".wb-repo-menu .field", "project options": ".wb-repo-option", "creation entries": ".wb-repo-create" },
    prepare: async (page) => {
      await page.locator(".wb-add").click();
      await page.locator(".wb-repo-options .wb-repo-option").first().waitFor();
      await page.locator(".wb-repo-create").first().waitFor();
    },
  },
  "flows-new-repository": {
    route: { view: "flows" },
    ready: ".flows-dialog[open] .flows-form",
    targets: { "repository form": ".flows-dialog[open]", "form fields": ".flows-dialog[open] .field", "form actions": ".flows-dialog[open] .card-actions button" },
    prepare: async (page) => {
      await page.locator(".wb-add").click();
      await page.locator(".wb-repo-create").first().click();
      await page.locator(".flows-dialog[open] .flows-form").waitFor();
      await page.locator(".flows-dialog[open] .seg button").nth(1).click();
    },
  },
  "flows-new-local": {
    route: { view: "flows" },
    ready: ".flows-dialog[open] .flows-form",
    targets: { "local project form": ".flows-dialog[open]", "form fields": ".flows-dialog[open] .field", "scaffold choice": ".flows-dialog[open] input[type=checkbox]", "form actions": ".flows-dialog[open] .card-actions button" },
    prepare: async (page) => {
      await page.locator(".wb-add").click();
      await page.locator(".wb-repo-create").nth(1).click();
      await page.locator(".flows-dialog[open] .flows-form").waitFor();
      await page.locator(".flows-dialog[open] input[name=name]").fill("牡丹园");
      await page.locator(".flows-dialog[open] input[name=path]").fill("V:/Garden/Peony");
    },
  },
  ticket: {
    route: ({ ticket }) => ({ view: "ticket", ticket }),
    ready: ".timeline",
    targets: { "ticket title": ".dhead h2", "ticket timeline": ".timeline", "back link": ".dhead .back", "ticket actions": ".panel-actions button", "timeline navigation": ".ticket-jump button" },
    phone: { "ticket panel toggle": ".panel-toggle" },
  },
  transfer: {
    route: { view: "transfer" },
    ready: ".msg-files .chip",
    targets: { ...composer, "conversation tabs": ".conv-tabs", "transfer attachment": ".msg-files .chip" },
    phone: { "recent files button": ".conv-pick" },
    desktop: { "recent file links": ".rail .rail-item" },
    after: async (page, { previewName }) => {
      await page.locator(".stream").getByText(previewName, { exact: true }).click();
      const preview = page.frameLocator(".fv-html");
      await preview.locator("h1").waitFor();
      await loadImages(preview.locator("img"));
    },
  },
  settings: {
    route: { view: "settings" },
    ready: (width) => width === "phone" ? ".set-nav" : ".load-fields",
    targets: settingsMenu,
    desktop: { "machine load settings": ".load-fields input" },
  },
  repositories: {
    route: { view: "settings", section: "repositories" },
    ready: ".set-body .rows",
    prepare: async (page) => {
      await page.locator(".repository-tabs, .repository-group-toggle").first().waitFor();
      const oldPinned = page.locator(".repository-tabs button:first-child");
      if (await oldPinned.count()) await oldPinned.evaluate((button: HTMLButtonElement) => button.click());
    },
    targets: { "repository rows": ".set-body .rows" },
    phone: { "settings back link": ".set-back" },
    desktop: settingsMenu,
  },
  appearance: {
    route: { view: "settings", section: "appearance" },
    ready: ".accents",
    targets: { "accent choices": ".accents" },
    phone: { "settings back link": ".set-back" },
    desktop: settingsMenu,
  },
  machines: {
    route: { view: "settings", section: "machines" },
    ready: ".mcard",
    targets: { "machine load indicator": ".mcard .chip--warn", "load thresholds": ".load-fields input" },
    phone: { "settings back link": ".set-back" },
    desktop: settingsMenu,
  },
  models: {
    route: { view: "settings", section: "models" },
    ready: ".set-body select",
    targets: { "model selectors": ".set-body select", "model actions": ".srow-ctl button" },
    phone: { "settings back link": ".set-back" },
    desktop: settingsMenu,
  },
  memory: {
    route: { view: "settings", section: "memory" },
    ready: ".mrow-text",
    targets: { "memory text": ".mrow-text", "memory actions": ".mrow-actions button", "add memory": ".top button" },
    phone: { "settings back link": ".set-back" },
    desktop: settingsMenu,
  },
  todos: {
    route: { view: "todos" },
    ready: ".todo-row",
    targets: { ...todoTargets, "overdue marker": ".todo-meta .chip", "hand-off": ".todo-topic .btn", "source topic": ".todo-source-topic" },
    phone: { "list picker": ".todo-list-picker" },
    desktop: { "list links": ".todo-list-links a" },
  },
  "todos-planned": {
    route: { view: "todos", selection: "planned" },
    ready: ".todo-group h3",
    targets: { ...todoTargets, "day groups": ".todo-group h3" },
  },
  "todos-lists": {
    route: { view: "todos" },
    ready: ".todo-dialog[open] .todo-managed-lists li",
    targets: { "list manager": ".todo-dialog[open]", "new list": ".todo-dialog .todo-quick", "list actions": ".todo-list-actions button" },
    prepare: async (page) => { await page.locator(".todo-list-manage").click(); },
  },
  "todo-detail": {
    route: ({ todoDetail }) => ({ view: "todos", todo: todoDetail }),
    ready: ".todo-row",
    targets: { "to-do detail": ".todo-content", "to-do row": ".todo-row", "to-do actions": ".todo-topic .btn, .todo-check", "source topic": ".todo-source-topic" },
  },
  "todo-reminders": {
    route: { view: "settings", section: "todo-reminders" },
    ready: ".todo-reminder-settings input[type=time]",
    targets: { "reminder switch": ".todo-reminder-settings .switch", "summary time": ".todo-reminder-settings input[type=time]", "save summary time": ".todo-reminder-settings button[type=submit]" },
    phone: { "settings back link": ".set-back" },
    desktop: settingsMenu,
  },
  connections: {
    route: { view: "settings", section: "connections" },
    ready: ".set-body .srow",
    targets: { "TickTick sync switch": ".ticktick-sync .switch" },
    phone: { "settings back link": ".set-back" },
    desktop: settingsMenu,
  },
  remote: {
    route: { view: "remote" },
    ready: ".remote-peer a",
    targets: { "peer cards": ".remote-peer", "connection status": ".remote-state", "open peer": ".remote-peer a" },
  },
  "remote-conversation": {
    route: { view: "remote" },
    ready: ".msg-text table",
    targets: { ...conversation, "return to NAS": ".remote-return" },
    prepare: async (page) => {
      await page.locator(".remote-peer a").click();
      await page.waitForURL("**/remote/studio-laptop/");
    },
  },
  history: {
    route: { view: "settings", section: "history" },
    ready: ".lrow",
    targets: { "history search": "input[type=search]", "history rows": ".lrow" },
    phone: { "settings back link": ".set-back" },
    desktop: settingsMenu,
  },
} as const satisfies Record<string, View>;

type ViewName = keyof typeof views;
type Mode = { readonly kind: "check" } | { readonly kind: "screenshot"; readonly out: string; readonly theme: "light" | "dark" };

async function checkMobileShell(browser: Browser, url: string, fixture: LayoutFixture): Promise<void> {
  for (const viewport of [{ width: 390, height: 844 }, { width: 375, height: 667 }]) {
    const page = await browser.newPage({ viewport, isMobile: true, hasTouch: true });
    try {
      await page.goto(url + pagePath({ view: "ticket", ticket: fixture.ticket }));
      await page.locator(".timeline").waitFor();
      const result = await page.evaluate(() => {
        const pane = document.querySelector<HTMLElement>(".main")!;
        const target = document.querySelector<HTMLElement>(".timeline")!;
        target.scrollIntoView({ block: "end" });
        window.scrollTo(0, 300);
        return { height: document.scrollingElement!.scrollHeight, viewport: innerHeight, scroll: scrollY, bottom: document.querySelector(".tabbar")!.getBoundingClientRect().bottom, top: document.querySelector(".top")!.getBoundingClientRect().top, pane: pane.clientHeight };
      });
      if (result.height !== result.viewport || result.scroll !== 0 || Math.abs(result.bottom - result.viewport) > 1 || result.top !== 0 || result.pane === 0) throw new Error(`Mobile shell escaped viewport at ${viewport.width}px: ${JSON.stringify(result)}`);
    } finally {
      await page.close();
    }
  }
}

async function checkDesktopWorkspace(page: Page, fixture: LayoutFixture): Promise<void> {
  const panes = page.locator(".workspace-pane");
  const tabs = (index: number) => panes.nth(index).getByRole("tab");
  const mode = (label: string) => page.getByRole("button", { name: label, exact: true });
  const nav = (link: string) => page.locator(`.side a[href="${link}"]`);
  const ticketPath = pagePath({ view: "ticket", ticket: fixture.ticket });
  const tabPaths = (index: number) => tabs(index).evaluateAll((elements) => elements.map((element) => element.getAttribute("href")));
  const expectPaths = async (index: number, expected: readonly string[]) => {
    const actual = await tabPaths(index);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Unexpected pane ${index + 1} tabs: ${actual.join(", ")}`);
  };
  const issueTab = tabs(1).first();
  const issueCode = await panes.nth(1).locator(".dhead .chip--mono").first().textContent();
  const issueTitle = await panes.nth(1).locator(".dhead h2").textContent();
  await page.waitForFunction(([code, title]) => document.title.includes(`${code} ${title}`), [issueCode, issueTitle]);
  const codePath = pagePath({ view: "conversations", conversation: fixture.codeTopic });
  await panes.nth(0).locator(`.stream a[href="${ticketPath}"]`).first().click();
  await page.waitForURL(`**${ticketPath}`);
  await expectPaths(0, [codePath, ticketPath]);
  await expectPaths(1, [ticketPath]);
  await panes.nth(0).locator(".workspace-tab").last().getByRole("button").click();
  await issueTab.click();
  await nav("/settings").click();
  await nav("/todos").click();
  await nav("/settings").click();
  await expectPaths(1, [ticketPath, "/settings", "/todos"]);
  await page.goBack();
  await page.waitForURL("**/todos");
  await page.goForward();
  await page.waitForURL("**/settings");

  for (const [label, count, direction] of [
    ["三页", 3, "vertical"], ["上下双", 2, "horizontal"], ["上下三", 3, "horizontal"], ["双页", 2, "vertical"],
  ] as const) {
    await mode(label).click();
    if (await panes.count() !== count || await page.getByRole("separator", { name: "调整分栏大小" }).count() !== count - 1
        || await page.getByRole("separator", { name: "调整分栏大小" }).first().getAttribute("aria-orientation") !== direction) {
      throw new Error(`Wrong pane count or divider direction for ${label}`);
    }
    await expectPaths(1, [ticketPath, "/settings", "/todos"]);
  }

  const divider = page.getByRole("separator", { name: "调整分栏大小", exact: true });
  const bounds = await divider.boundingBox();
  if (bounds === null) throw new Error("Workspace divider is hidden");
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 96, y, { steps: 3 });
  await page.mouse.up();
  const ratio = Number(await divider.getAttribute("aria-valuenow"));
  if (!(ratio < 47 && ratio > 0)) throw new Error(`Workspace divider did not resize, now ${ratio}%`);
  await page.reload();
  await issueTab.waitFor();
  await expectPaths(1, [ticketPath, "/settings", "/todos"]);
  await page.waitForFunction((value) => document.querySelector(".workspace-divider")?.getAttribute("aria-valuenow") === value, String(ratio));
  await divider.dblclick();
  if (await divider.getAttribute("aria-valuenow") !== "50") throw new Error("Double-click did not reset pane sizes");

  const tabWrappers = (index: number) => panes.nth(index).locator(".workspace-tab");
  const dragBefore = async (source: Locator, target: Locator) => {
    const from = await source.boundingBox();
    const to = await target.boundingBox();
    if (from === null || to === null) throw new Error("Both tabs must be visible to drag");
    const center = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
    const before = { x: to.x + 4, y: to.y + to.height / 2 };
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.mouse.move(center.x, center.y + 12, { steps: 3 });
    await page.mouse.move(before.x, before.y, { steps: 8 });
    await page.mouse.move(before.x + 1, before.y);
    await page.mouse.up();
  };
  await dragBefore(tabWrappers(1).last(), tabWrappers(1).first());
  await expectPaths(1, ["/todos", ticketPath, "/settings"]);
  await dragBefore(tabWrappers(1).first(), tabWrappers(0).first());
  await expectPaths(0, ["/todos", codePath]);
  await expectPaths(1, [ticketPath, "/settings"]);
  await mode("单页").click();
  await expectPaths(0, ["/todos", codePath, ticketPath, "/settings"]);
  if (await panes.count() !== 1) throw new Error("Single page layout did not combine the tabs");
  await panes.nth(0).locator(".workspace-tab").first().getByRole("button").click();
  await expectPaths(0, [codePath, ticketPath, "/settings"]);
  await page.getByLabel("布局选项", { exact: true }).click();
  await page.getByRole("button", { name: "恢复默认布局", exact: true }).click();
  await expectPaths(0, ["/"]);
  await page.waitForURL("**/");
}

function checkLayout(page: Page, width: Width, targets: LayoutTargets): Promise<string[]> {
  return page.evaluate(layoutProblems, { width: viewports[width].width, targets });
}

async function checkStartActions(page: Page, selector: string): Promise<void> {
  const row = page.locator(selector).first();
  const check = async (labels: readonly string[]) => {
    const result = await row.evaluate((element, expected) => {
      const buttons = [...element.querySelectorAll("button")];
      if (buttons.map((button) => button.textContent?.trim()).join("|") !== expected.join("|")) return "Unexpected start action buttons";
      const bounds = element.getBoundingClientRect();
      const rects = buttons.map((button) => button.getBoundingClientRect());
      if (rects.some((rect) => rect.left < bounds.left - 1 || rect.right > bounds.right + 1 || rect.left < 0 || rect.right > innerWidth)) return "Start actions overflow their row or viewport";
      if (rects.some((rect) => Math.abs((rect.top + rect.bottom) / 2 - (rects[0]!.top + rects[0]!.bottom) / 2) > 1)) return "Start actions are not on one line";
      return "";
    }, labels);
    if (result !== "") throw new Error(result);
  };
  await check(["放弃", "开始"]);
  await row.getByRole("button", { name: "放弃", exact: true }).click();
  await check(["放弃", "取消"]);
  await row.getByRole("button", { name: "取消", exact: true }).click();
  await check(["放弃", "开始"]);
}

async function checkConversationStream(page: Page): Promise<void> {
  const problems: string[] = [];
  for (const width of [390, 375]) {
    await page.setViewportSize({ width, height: 844 });
    const issues = await page.locator(".stream").evaluate((stream) => {
      const issues: string[] = [];
      const left = stream.getBoundingClientRect().left + stream.clientLeft;
      const right = left + stream.clientWidth;
      if (stream.scrollWidth > stream.clientWidth) issues.push(`.stream scrollWidth ${stream.scrollWidth} > clientWidth ${stream.clientWidth}`);
      for (const element of stream.querySelectorAll("*")) {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || (box.left >= left - 0.5 && box.right <= right + 0.5)) continue;
        const localScroller = element.parentElement?.closest(".msg-text pre, .msg-text table");
        if (localScroller && ["auto", "scroll"].includes(getComputedStyle(localScroller).overflowX)
          && !element.closest('[popover], dialog[open]') && ["static", "relative"].includes(getComputedStyle(element).position)) continue;
        const path = [];
        for (let node: Element | null = element; node && node !== stream; node = node.parentElement) {
          path.unshift(node.localName + [...node.classList].map((name) => `.${CSS.escape(name)}`).join(""));
          if (node.id) {
            path[0] = `#${CSS.escape(node.id)}`;
            break;
          }
        }
        issues.push(`${path.join(" > ")} spans ${box.left.toFixed(1)}..${box.right.toFixed(1)} outside .stream ${left}..${right}`);
      }
      const required = [
        ".day", ".msg--me .topic-label", ".sent-quote", ".chat-meta button[aria-haspopup]", ".chat-actions button", ".att-image img",
        ".msg-text pre", ".msg-text table", ".msg-text li code", ".msg-text li a", ".sysline--note", ".delivery .msg-files",
        ".msg--brain .msg-who a.message-quote", ".conversation-chains .start-actions", ".question-card", ".brain-status", ".sysline-reason",
      ];
      for (const selector of required) {
        if (!stream.querySelector(selector)) issues.push(`Stream fixture is missing ${selector}`);
      }
      const row = document.createElement("div");
      row.style.width = "200%";
      row.textContent = "Oversized conversation item";
      stream.querySelector(".stream-inner")!.append(row);
      try {
        stream.scrollLeft = 100;
        if (stream.scrollWidth > stream.clientWidth || stream.scrollLeft !== 0) issues.push("An oversized row can widen the conversation stream");
      } finally {
        row.remove();
        stream.scrollLeft = 0;
      }
      return issues;
    });
    problems.push(...issues.map((issue) => `${width}px: ${issue}`));
    if (!issues.length) {
      for (const button of await page.locator(".stream .chat-actions button, .stream .chat-meta button").all()) {
        await button.click({ trial: true });
      }
    }
  }
  if (problems.length) throw new Error(problems.join("\n"));
  await page.setViewportSize(viewports.phone);
}

async function checkLoadSettings(page: Page): Promise<void> {
  const form = page.locator(".load-settings");
  const cpu = form.locator('input[type="number"]').first();
  const save = form.locator('button[type="submit"]');
  await cpu.fill("49");
  if (await save.isEnabled()) throw new Error("The load threshold form allows a pause threshold below its resume threshold");
  await cpu.fill("75");
  const [response] = await Promise.all([
    page.waitForResponse((result) => result.url().endsWith("/api/settings/machine-load") && result.request().method() === "PUT", { timeout: 5000 }),
    save.click({ timeout: 5000 }),
  ]);
  if (!response.ok()) throw new Error(`Saving load thresholds returned HTTP ${response.status()}`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await cpu.waitFor({ timeout: 5000 });
  if (await cpu.inputValue() !== "75") throw new Error("The saved load threshold was lost on reload");
}

async function visit(browser: Browser, url: string, fixture: LayoutFixture, name: ViewName, width: Width, mode: Mode): Promise<void> {
  const phone = width === "phone";
  const page = await browser.newPage({
    viewport: viewports[width], colorScheme: mode.kind === "screenshot" ? mode.theme : "light", reducedMotion: "reduce", locale: "zh-CN", timezoneId: "UTC",
    isMobile: phone, hasTouch: phone, deviceScaleFactor: 1, serviceWorkers: "block",
  });
  page.setDefaultTimeout(0);
  const pageError = new Promise<never>((_, reject) => {
    page.on("pageerror", reject);
    page.on("crash", () => reject(new Error("Chromium page crashed")));
  });
  const openView = async () => {
    if (name === "flows-empty") await page.route("**/api/flows", async (route) => {
      if (route.request().method() === "GET") await route.fulfill({ json: { flows: [] } });
      else await route.continue();
    });
    const view: View = views[name];
    const route = typeof view.route === "function" ? view.route(fixture) : view.route;
    const response = await page.goto(url + pagePath(route), { waitUntil: "domcontentloaded" });
    if (response?.ok() !== true) throw new Error(`Could not load ${pagePath(route)} (HTTP ${response?.status() ?? "unknown"})`);
    await view.prepare?.(page, width, fixture);
    const ready = typeof view.ready === "function" ? view.ready(width) : view.ready;
    await page.locator(ready).first().waitFor();
    await loadImages(page.locator(".att-image img"));
    await page.evaluate(async () => { await document.fonts.ready; });
    if (mode.kind === "check" && phone && (name === "code" || name === "daily" || name === "workbench-conversation")) await checkConversationStream(page);
    if (mode.kind === "check" && name === "workbench-canvas") {
      await checkCanvasColumns(page, width);
      await checkCanvasGraphs(page, fixture.graphs);
      if (phone) await checkPhoneRepositoryTabs(page);
    }
    if (mode.kind === "check" && (name === "repository-menu" || name === "flows-menu")) await checkRepositoryMenu(page);
    if (mode.kind === "check" && name === "flows") await checkFlowPanes(page, width);
    const targets = { [phone ? "bottom navigation" : "sidebar"]: phone ? ".tabbar" : ".side", ...view.targets, ...view[width] };
    const issues = mode.kind === "check" ? await checkLayout(page, width, targets) : [];
    if (mode.kind === "check" && name === "pane-layout" && issues.length === 0) {
      if (phone && await page.locator(".workspace-pane, .workspace-mode").count() !== 0) issues.push("Desktop panes or layout controls exist on phone");
      if (!phone) await checkDesktopWorkspace(page, fixture);
    }
    if (mode.kind === "check" && name === "machines" && width === "desktop" && issues.length === 0) await checkLoadSettings(page);
    if (view.after !== undefined && issues.length === 0) {
      await view.after(page, fixture);
      if (mode.kind === "check") issues.push(...await checkLayout(page, width, {
        "HTML preview": ".fv-html",
        "preview filename": ".fv-header strong",
        "preview actions": ".fv-header button, .fv-header a",
      }));
    }
    if (mode.kind === "check" && name === "workbench-canvas" && issues.length === 0) {
      await page.locator(`.wb-slot[data-ticket="${fixture.startCard}"] .wb-card--pending`).click();
      const dialog = page.locator(".wb-dialog[open]");
      await dialog.locator(".wcard-where").waitFor();
      if (mode.kind === "check") {
        await checkStartActions(page, ".wb-dialog[open] .start-actions");
        const options = await dialog.locator("select option:checked").allTextContents();
        if (!options.includes("指定 mac-mini") || !options.includes("指定 Claude Code")) {
          issues.push("Start card is missing the pinned machine or engine label");
        }
        issues.push(...await checkLayout(page, width, {
          "start card": ".wb-dialog[open]",
          "start choices": ".wb-dialog select",
          "start button": ".wb-dialog .card-actions button",
        }));
      }
    }
    if (mode.kind === "check" && name === "workbench-conversation") {
      const chain = page.locator(".conversation-chains").first();
      await chain.scrollIntoViewIfNeeded();
      await checkStartActions(page, ".conversation-chains .conversation-chain-row .start-actions");
    }
    if (mode.kind === "check") {
      if (issues.length > 0) throw new Error(issues.join("\n"));
      process.stdout.write(`Layout passed for ${name} at ${width} (${viewports[width].width}px)\n`);
    } else {
      if (name === "appearance") await page.locator("#accent-title").evaluate((element) => element.scrollIntoView({ block: "start" }));
      if (name === "ticket" && phone) await page.locator(".panel-toggle").click();
      if (name === "machines" && phone) await page.locator(".mcard").first().evaluate((card) => card.scrollIntoView({ block: "start" }));
      if (name === "daily" || name === "code" || name === "workbench-conversation" || name === "remote-conversation" || name === "pane-layout") {
        const delivery = page.locator(".stream .delivery").first();
        await delivery.evaluate((entry) => entry.scrollIntoView({ block: "center", inline: "nearest" }));
      }
      const file = join(mode.out, `${name}-${width}.png`);
      await page.screenshot({ path: file, animations: "disabled" });
      process.stdout.write(`Saved ${file}\n`);
    }
  };
  try {
    await Promise.race([openView(), pageError]);
  } catch (error) {
    throw new Error(`${name} at ${width} (${viewports[width].width}px)\n${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await page.context().close();
  }
}

async function run(names: readonly ViewName[], widths: readonly Width[], mode: Mode, pageDir?: string, minimalIntegrations = false, remoteFixture = false): Promise<void> {
  const executablePath = chromiumExecutable();
  const scratch = resolve(process.env.SUPERAGENT2_ARTIFACTS_DIR || tmpdir());
  await mkdir(scratch, { recursive: true });
  const data = await mkdtemp(join(scratch, "page-layout-"));
  const push = names.includes("connections") || names.includes("todo-reminders") || (!minimalIntegrations && names.includes("settings"));
  const child = fork(fileURLToPath(new URL("cli.js", import.meta.url)), [
    "--port", "0", "--data", data, "--brain", "none", "--push", push ? "generated" : "none", "--layout-fixture",
    ...(names.includes("connections") ? ["--ticktick-fixture"] : []),
    ...(minimalIntegrations ? ["--minimal-integrations", "--cloudflare", "none"] : []),
    ...(remoteFixture || names.some((name) => name === "remote" || name === "remote-conversation") ? ["--remote-fixture"] : []),
    ...(pageDir === undefined ? [] : ["--page-dir", resolve(pageDir)]),
  ], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  const stopped = exited.then(([code, signal]) => { throw new Error(`Page harness exited (${signal ?? code})`); });
  const ready = once(child, "message").then(([message]) => message as { url: string; fixture: LayoutFixture });
  let browser: Browser | undefined;
  try {
    const { url, fixture } = await Promise.race([ready, stopped]);
    browser = await chromium.launch({ executablePath, timeout: 0 });
    if (mode.kind === "check") await checkMobileShell(browser, url, fixture);
    const failures: string[] = [];
    for (const name of names) {
      for (const width of widths) {
        if (mode.kind === "check") process.stdout.write(`Checking ${name} at ${width} (${viewports[width].width}px)\n`);
        try {
          await Promise.race([visit(browser, url, fixture, name, width, mode), stopped]);
        } catch (error) {
          failures.push(error instanceof Error ? error.message : String(error));
        }
      }
    }
    if (failures.length > 0) throw new Error(failures.join("\n\n"));
  } finally {
    try {
      await browser?.close();
    } finally {
      if (child.connected) child.disconnect();
      await exited.catch(() => undefined);
      await rm(data, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { view: { type: "string" }, width: { type: "string" }, out: { type: "string" }, theme: { type: "string" }, "page-dir": { type: "string" }, "minimal-integrations": { type: "boolean" }, "remote-fixture": { type: "boolean" }, help: { type: "boolean" } },
});
const names = Object.keys(views) as ViewName[];
const widths = Object.keys(viewports) as Width[];
const usage = [
  "pnpm layout [--page-dir <built page dir>]",
  `pnpm screenshot --view <${names.join("|")}> [--width phone|desktop] [--out <dir>] [--theme light|dark] [--page-dir <built page dir>] [--minimal-integrations] [--remote-fixture]`,
].join("\n");
const [command] = positionals;
if (values.help) {
  process.stdout.write(`${usage}\n`);
} else if (command === "check" && positionals.length === 1 && Object.keys(values).every((option) => option === "page-dir")) {
  await run(names, widths, { kind: "check" }, values["page-dir"]);
} else if (command === "screenshot" && positionals.length === 1 && names.includes(values.view as ViewName) && (values.width === undefined || widths.includes(values.width as Width)) && (values.theme === undefined || values.theme === "light" || values.theme === "dark")) {
  const out = resolve(values.out || process.env.SUPERAGENT2_ARTIFACTS_DIR || ".");
  await mkdir(out, { recursive: true });
  await run([values.view as ViewName], values.width === undefined ? widths : [values.width as Width], { kind: "screenshot", out, theme: values.theme === "dark" ? "dark" : "light" }, values["page-dir"], values["minimal-integrations"], values["remote-fixture"]);
} else {
  process.stderr.write(`${usage}\n`);
  process.exitCode = 1;
}
