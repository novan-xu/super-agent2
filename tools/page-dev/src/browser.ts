import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { pagePath, type AllowanceReport, type HubFeatures, type PageRoute, settingsSections } from "@super-agent2/protocol";
import { chromium, type Browser, type Locator, type Page, type WebSocketRoute } from "playwright";
import { chromiumExecutable } from "./chromium.js";
import { layoutProblems, type LayoutTargets } from "./layout-check.js";
import type { LayoutFixture } from "./layout-fixture.js";
import { prepareVoiceFixture } from "./voice-fixture.js";

const viewports = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } } as const;
type Width = keyof typeof viewports;
const phoneTabs = ["/todos", "/tickets", "/code", "/daily", "/transfer", "/more"];

interface View {
  readonly route: PageRoute | ((fixture: LayoutFixture) => PageRoute);
  readonly ready: string | ((width: Width) => string);
  readonly targets: LayoutTargets;
  readonly phone?: LayoutTargets;
  readonly desktop?: LayoutTargets;
  prepare?(page: Page, width: Width, fixture: LayoutFixture): Promise<void>;
  after?(page: Page, width: Width, fixture: LayoutFixture): Promise<void>;
}

const composer = {
  composer: ".composer",
  "message field": ".composer textarea",
  "send button": ".composer button[type=submit]",
};
const conversation = { ...composer, "conversation toolbar": ".conv-toolbar, .conversation-header", "owner bubbles": ".chat-message.msg--me .msg-text", "brain bubbles": ".chat-message.msg--brain .msg-text", "wide image": ".att-image img", "code block": ".msg-text pre", "table": ".msg-text table" };
const canvas = { "workbench canvas": ".wb-canvas", "workbench toolbar": ".wb-toolbar", "workbench actions": ".wb-toolbar button", "ticket cards": ".wb-card" };
const flowTabs = { "project tabs": ".wb-tabs", "project tab strip": ".wb-tabs-scroll", "open project": ".wb-add", "active project tab": ".wb-tab.is-active .wb-tab-select" };
const flowPanes = { "flow list": ".flows-list", "flow items": ".flows-item", "flow header": ".flows-head" };
const settingsMenu = { "settings menu": ".settings-page-nav", "settings links": ".settings-modal-nav-item", "close settings": ".settings-page-close" };
const settingsBack = { "settings back link": ".top-back" };
const todoTargets = { "to-do views": ".todo-views a", "quick add": ".todo-content .todo-quick", "to-do rows": ".todo-row", "list management": ".todo-list-manage" };

async function showFile(page: Page, width: Width, opener: Locator, kind: "html" | "image" | "text", layout = "双页"): Promise<void> {
  page.setDefaultTimeout(12_000);
  if (width === "desktop" && !await page.locator(".ticket-popup[open]").isVisible()) await page.getByRole("button", { name: layout, exact: true }).click();
  await opener.click();
  if (kind === "html") {
    const preview = page.frameLocator(".fv-html");
    await preview.locator("h1").waitFor();
    await loadImages(preview.locator("img"));
  } else {
    const target = page.locator(`.fv-${kind}`);
    await target.waitFor();
    if (kind === "image") await loadImages(target);
  }
}

async function openAggregateOnPhone(page: Page, width: Width): Promise<void> {
  if (width !== "phone") return;
  const aggregate = page.locator(".topic-stream-link:visible");
  await page.locator(".topic-stream-link:visible, .conv-main .composer:visible").first().waitFor();
  if (await aggregate.isVisible()) await aggregate.click();
}

async function loadImages(images: Locator): Promise<void> {
  await images.evaluateAll((elements) => Promise.all(elements.map(async (element) => {
    if (!(element instanceof HTMLImageElement)) return;
    element.loading = "eager";
    await element.decode();
  })));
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

async function checkFlowCanvas(page: Page): Promise<void> {
  const canvas = page.locator(".flows-board");
  const list = page.locator(".flows-list");
  const side = page.locator(".flows-chat");
  const fits = page.locator(".flow-fit");
  const zoom = page.locator(".flow-hud-zoom output");
  await canvas.locator('.flow-node[data-node="analyze"] .flow-node-note').filter({ hasText: "已汇总温湿度记录并生成图表。" }).waitFor();
  await fits.click();
  const overview = Number.parseInt(await zoom.textContent() ?? "", 10);
  if (await list.isVisible() || await side.isVisible()) throw new Error("Opening a flow did not give the canvas the workspace");
  const before = await canvas.boundingBox();
  await page.locator(".flow-zoom-in").click();
  await page.waitForFunction((previous) => Number.parseInt(document.querySelector(".flow-hud-zoom output")?.textContent ?? "", 10) > previous, overview);
  const enlarged = Number.parseInt(await zoom.textContent() ?? "", 10);
  await fits.click();
  await page.waitForFunction((previous) => {
    const value = Number.parseInt(document.querySelector(".flow-hud-zoom output")?.textContent ?? "", 10);
    const viewport = document.querySelector(".flow-viewport")?.getBoundingClientRect();
    const nodes = [...document.querySelectorAll(".flow-node")];
    return value < previous && viewport !== undefined && nodes.length > 0 && nodes.every((node) => {
      const box = node.getBoundingClientRect();
      return box.left >= viewport.left && box.right <= viewport.right && box.top >= viewport.top && box.bottom <= viewport.bottom;
    });
  }, enlarged);
  const flow = page.locator(".flows-switcher");
  if (!(await flow.locator("option").allTextContents()).includes("温室巡检周报")) throw new Error("The canvas has no flow selector");

  const source = canvas.locator('.flow-handle[data-node="analyze"][data-side="output"][data-port="summary"]');
  const incompatible = canvas.locator('.flow-handle[data-node="render"][data-side="input"][data-port="report"]');
  const compatible = canvas.locator('.flow-handle[data-node="review"][data-side="input"][data-port="summary"]');
  const edges = canvas.locator(".flow-edge");
  const edgeCount = await edges.count();
  await source.hover();
  await page.mouse.down();
  await compatible.and(canvas.locator("[data-target]")).waitFor();
  if (await incompatible.getAttribute("data-dim") !== "true") throw new Error("Incompatible ports are not dimmed");
  const rejected = await incompatible.boundingBox();
  if (rejected === null) throw new Error("An incompatible port disappeared");
  await page.mouse.move(rejected.x + rejected.width / 2, rejected.y + rejected.height / 2);
  await page.mouse.up();
  if (await edges.count() !== edgeCount || await canvas.locator(".flow-edge.has-problem").count() !== 0) throw new Error("An incompatible drag changed the graph");

  await page.locator(".flows-toggle-list").click();
  await list.locator(".flows-approval").waitFor();
  await list.locator(".flows-revision").first().waitFor();
  await page.locator('.flows-side button[aria-label="流程对话"]').click();
  await side.locator(".flows-topic .composer").waitFor();
  if (before === null || (await canvas.boundingBox())!.width >= before.width) throw new Error("The side panels did not open beside the canvas");
  await page.locator('.flows-side button[aria-label="流程对话"]').click();
  await page.locator(".flows-toggle-list").click();
  await side.waitFor({ state: "hidden" });
  await list.waitFor({ state: "hidden" });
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

function boardTab(scope: Page | Locator, repository: string | null | undefined): Locator {
  const key = repository === undefined ? "all" : repository === null ? "daily" : `repo:${repository.toLowerCase()}`;
  return scope.locator(`.wb-tabs [role="tab"][data-key="${key}"]`);
}

async function pickBoard(scope: Page | Locator, repository: string | null | undefined): Promise<void> {
  const tab = boardTab(scope, repository);
  await tab.click();
  await scope.locator(`.wb-tabs [role="tab"][aria-selected="true"][data-key="${await tab.getAttribute("data-key")}"]`).waitFor();
}

async function showLinkedWorkbench(page: Page): Promise<void> {
  await pickBoard(page, "demo/garden-notes");
  await page.locator(".conv .composer").waitFor();
  const collapse = page.locator(".conv").getByRole("button", { name: "收起话题列表" });
  if (await collapse.isVisible()) await collapse.click();
}

async function showBoardCard(page: Page, selector: string): Promise<void> {
  const card = page.locator(selector).first();
  await card.waitFor();
  await card.evaluate((element) => element.scrollIntoView({ block: "start", inline: "nearest" }));
}

const views = {
  code: {
    route: { view: "home" },
    ready: ".msg-text table",
    targets: conversation,
    desktop: { "default ticket board": ".workspace-pane:nth-child(2) .wb-canvas", "topic filters": ".topic-browser .sidebar-filter-button" },
    prepare: openAggregateOnPhone,
  },
  daily: {
    route: { view: "conversations", conversation: null, scope: { kind: "daily" } },
    ready: ".msg-text table",
    targets: conversation,
    prepare: openAggregateOnPhone,
  },
  topics: {
    route: { view: "code", conversation: null },
    ready: ".topic-row-link, .topic-picker-list .rail-item",
    targets: { "topic search": ".topic-search input", "topic row": ".topic-row-link", "topic list tabs": '.topic-list-tabs [role="tab"]', "topic filters": ".topic-browser .sidebar-filter-button", "all messages": ".topic-stream-link" },
    prepare: async (page) => {
      await page.locator(".topic-browser:visible, .conv-pick:visible").first().waitFor();
      if (!await page.locator(".topic-browser").isVisible()) await page.locator(".conv-pick").click();
    },
  },
  "pane-layout": {
    route: (fixture) => ({ view: "conversations", conversation: fixture.codeTopic }),
    ready: ".conv-main .msg-text table",
    targets: composer,
    desktop: { "layout controls": ".workspace-mode", "panes": ".workspace-pane", "pane tabs": ".workspace-tab", "split divider": ".workspace-divider", "connection status": ".side .rail-status" },
    prepare: async (page, width) => {
      if (width === "phone") return;
      await page.getByRole("button", { name: "双页", exact: true }).click();
      await page.locator('.side a[href="/todos"]').click();
      await page.locator('.side a[href="/tickets"]').click();
      await page.locator(".wb-card").first().waitFor();
    },
  },
  "linked-panes": {
    route: { view: "home" },
    ready: (width) => width === "desktop" ? ".ticket-popup[open] .timeline" : ".timeline",
    targets: {},
    phone: { "ticket timeline": ".timeline", "ticket back": ".dhead a.back" },
    desktop: { "project links": ".workspace-link", "linked conversation": ".workspace-pane:first-child .conv", "linked title": '.conversation-header .agent-threads-tab[aria-selected="true"]',
      "selected card": ".wb-card[data-selected=true]", "ticket popup": ".ticket-popup[open]", "ticket close": ".ticket-popup-close" },
    prepare: async (page, width, fixture) => {
      if (width === "phone") await page.goto(new URL("/tickets", page.url()).href);
      await page.locator(`.wb-slot[data-ticket="${fixture.ticket}"] .wb-card`).click();
      if (width === "desktop") await page.locator(".workspace-pane").nth(0).locator(".msg-text table").first().waitFor();
    },
  },
  "workbench-canvas": {
    route: { view: "tickets" },
    ready: ".wb-card",
    targets: { ...canvas, "project tabs": ".wb-tabs", "phase legend": ".wb-phase-key", "graph gutters": ".wb-gutter" },
  },
  "workbench-portrait": {
    route: { view: "home" },
    ready: ".wb-card",
    targets: canvas,
    desktop: { "portrait panes": ".workspace-grid[data-layout=rowsTwo]", "linked conversation": ".conv", "pane divider": ".workspace-divider--rows" },
    prepare: async (page, width) => {
      if (width === "phone") {
        await page.locator('.tabbar a[href="/tickets"]').click();
        return;
      }
      await page.getByRole("button", { name: "上下双", exact: true }).click();
      const canvas = page.locator(".wb-canvas");
      const conversation = page.locator(".conv");
      await showLinkedWorkbench(page);
      const [board, chat] = await Promise.all([canvas.boundingBox(), conversation.boundingBox()]);
      if (board === null || chat === null || board.y >= chat.y) throw new Error("Portrait workbench must precede the linked conversation");
    },
  },
  "workbench-start": {
    route: { view: "tickets" },
    ready: ".wb-dialog[open] .wcard-where",
    targets: { "start dialog": ".wb-dialog[open]", "start options": ".wb-dialog select", "start actions": ".wb-dialog .card-actions button" },
    prepare: async (page, _width, fixture) => {
      await page.locator(`.wb-slot[data-ticket="${fixture.startCard}"] .wb-card--pending`).click();
    },
  },
  "workbench-hold": {
    route: { view: "tickets" },
    ready: '[data-card^="hold:"]',
    targets: { "held command": '[data-card^="hold:"]', "hold actions": '[data-card^="hold:"] .card-actions' },
    prepare: (page) => showBoardCard(page, '[data-card^="hold:"]'),
  },
  "workbench-stuck": {
    route: { view: "tickets" },
    ready: '.wb-holds [data-card^="stuck:"]',
    targets: { "stuck card": '.wb-holds [data-card^="stuck:"]', "guidance input": '.wb-holds [data-card^="stuck:"] textarea' },
    prepare: (page) => showBoardCard(page, '.wb-holds [data-card^="stuck:"]'),
  },
  "workbench-question": {
    route: { view: "tickets", repository: "demo/garden-notes" },
    ready: ".wb-question .question-card",
    targets: { "waiting question": ".wb-question .question-card", "question options": ".wb-question .question-prompt-option" },
    prepare: (page) => showBoardCard(page, ".wb-question"),
  },
  "withdrawn-question": {
    route: (fixture) => ({ view: "conversations", conversation: fixture.codeTopic }),
    ready: ".question-card--withdrawn",
    targets: { ...composer, "withdrawn question": ".question-card--withdrawn", "withdrawal reason": ".question-card--withdrawn [role=status]" },
    prepare: (page) => showBoardCard(page, ".question-card--withdrawn"),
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
      await page.locator(".flows-head .badge-mono").waitFor();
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
    targets: { ...flowTabs, "flow header": ".flows-head" },
    phone: { "read-only steps": ".flows-step", "read-only note": ".flows-readonly", "approval card": ".flows-approval", "approval actions": ".flows-approval .ui-button", "flow runs": ".flows-run" },
    desktop: {
      "canvas toolbar": ".flows-toolbar", "node palette": ".flows-add", "canvas actions": ".flows-actions .ui-button", "revision state": ".flows-status .z-badge",
      "trigger node": ".flow-node[data-node='start']", "input nodes": ".flow-node[data-node='logs'], .flow-node[data-node='limits']",
      "flow switcher": ".flows-switcher", "side switches": ".flows-side button", "canvas zoom": ".flow-hud-zoom", "fit view": ".flow-fit",
    },
    prepare: async (page) => {
      await page.locator(".wb-tab-select[aria-label='温室控制']").waitFor();
      await page.locator(".wb-tab-select[aria-label='温室控制']").click();
      await page.locator(".flows-item", { hasText: "温室巡检周报" }).click();
      await page.locator(".flows-item[aria-current='true']").waitFor({ state: "attached" });
    },
  },
  "flows-proposals": {
    route: { view: "flows" },
    ready: ".flows-proposals .flows-proposal",
    targets: { ...flowTabs, "selected flow": ".flows-item[aria-current='true']", "proposal cards": ".flows-proposal", "proposal actions": ".flows-proposal .card-actions .ui-button", "proposal text": ".flows-proposal-body" },
    phone: { "read-only note": ".flows-readonly" },
    desktop: { "canvas toolbar": ".flows-toolbar", "consolidation entry": ".flows-new-distil" },
    prepare: async (page, width) => {
      await page.locator(".wb-tab-select[aria-label='温室控制']").waitFor();
      await page.locator(".wb-tab-select[aria-label='温室控制']").click();
      await page.locator(".flows-item", { has: page.locator("strong", { hasText: /^整理$/ }) }).click();
      await page.locator(".flows-item[aria-current='true']").waitFor({ state: "attached" });
      if (width === "desktop") {
        await page.locator(".flows-toolbar").waitFor();
        const list = page.locator(".flows-toggle-list");
        if (await list.isVisible()) await list.click();
      }
    },
  },
  "flows-modules": {
    route: { view: "flows" },
    ready: (width: Width) => width === "phone" ? ".flows-steps .flows-step" : ".flows-module-pin",
    targets: flowTabs,
    phone: { "selected flow": ".flows-item[aria-current='true']", "read-only steps": ".flows-step", "read-only note": ".flows-readonly" },
    desktop: { "module palette": ".flows-add--module", "module refresh": ".flows-module-refresh", "module pin": ".flows-module-pin", "upgrade differences": ".flows-module-diff", "upgrade button": ".flows-module-upgrade-button" },
    prepare: async (page, width) => {
      await page.locator(".wb-tab-select[aria-label='温室控制']").waitFor();
      await page.locator(".wb-tab-select[aria-label='温室控制']").click();
      await page.locator(".flows-item", { hasText: "房间清单" }).click();
      await page.locator(".flows-item[aria-current='true']").waitFor({ state: "attached" });
      if (width === "desktop") {
        await page.locator(".flow-node[data-node='table'] .flow-node-head").click();
        const modules = page.locator(".flows-module-menu summary");
        if (await modules.isVisible()) await modules.click();
      }
    },
  },
  "flows-folder-trigger": {
    route: { view: "flows" },
    ready: (width: Width) => width === "phone" ? ".flows-steps .flows-step" : ".flows-inspector input[name='trigger-pattern']",
    targets: flowTabs,
    phone: { "selected flow": ".flows-item[aria-current='true']", "read-only steps": ".flows-step", "read-only note": ".flows-readonly", "trigger chips": ".flows-trigger" },
    desktop: { "trigger node": ".flow-node[data-node='arrived']", "folder fields": ".flows-inspector :is(.ui-input, .ui-textarea, .ui-native-select)" },
    prepare: async (page, width) => {
      await page.locator(".wb-tab-select[aria-label='温室控制']").waitFor();
      await page.locator(".wb-tab-select[aria-label='温室控制']").click();
      await page.locator(".flows-item", { hasText: "图纸到达" }).click();
      await page.locator(".flows-item[aria-current='true']").waitFor({ state: "attached" });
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
    targets: { ...flowTabs, "project menu": ".wb-repo-menu", "project filter": ".wb-repo-menu :is(.ui-input, .ui-textarea, .ui-native-select)", "project options": ".wb-repo-option", "creation entries": ".wb-repo-create" },
    prepare: async (page) => {
      await page.locator(".wb-add").click();
      await page.locator(".wb-repo-options .wb-repo-option").first().waitFor();
      await page.locator(".wb-repo-create").first().waitFor();
    },
  },
  "flows-new-repository": {
    route: { view: "flows" },
    ready: ".flows-dialog[open] .flows-form",
    targets: { "repository form": ".flows-dialog[open]", "form fields": ".flows-dialog[open] :is(.ui-input, .ui-textarea, .ui-native-select)", "form actions": ".flows-dialog[open] .card-actions button" },
    prepare: async (page) => {
      await page.locator(".wb-add").click();
      await page.locator(".wb-repo-create").first().click();
      await page.locator(".flows-dialog[open] .flows-form").waitFor();
      await page.locator(".flows-dialog[open] .ui-sliding-tabs-trigger").nth(1).click();
    },
  },
  "flows-new-local": {
    route: { view: "flows" },
    ready: ".flows-dialog[open] .flows-form",
    targets: { "local project form": ".flows-dialog[open]", "form fields": ".flows-dialog[open] :is(.ui-input, .ui-textarea, .ui-native-select)", "scaffold choice": ".flows-dialog[open] input[type=checkbox]", "form actions": ".flows-dialog[open] .card-actions button" },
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
    targets: { "ticket title": ".dhead h2", "ticket timeline": ".timeline", "ticket actions": ".panel-actions button" },
    phone: { "ticket panel toggle": ".panel-toggle", "back link": ".dhead .back" },
    desktop: { "ticket popup": ".ticket-popup[open]", "ticket close": ".ticket-popup-close", "timeline navigation": ".ticket-jump button" },
  },
  "code-preview": {
    route: ({ codeTopic }) => ({ view: "code", conversation: codeTopic }),
    ready: ".msg-files .z-badge",
    targets: {},
    after: (page, width, { deliveredPreview }) => showFile(page, width, page.locator(".stream .msg-files a[download]").filter({ hasText: deliveredPreview.html }), "html"),
  },
  "daily-preview": {
    route: { view: "daily", conversation: null },
    ready: ".msg-files .z-badge",
    targets: {},
    prepare: openAggregateOnPhone,
    after: (page, width, { deliveredPreview }) => showFile(page, width, page.locator(".stream .msg-files a[download]").filter({ hasText: deliveredPreview.image }), "image"),
  },
  "ticket-preview": {
    route: ({ ticket }) => ({ view: "ticket", ticket }),
    ready: ".timeline",
    targets: {},
    after: (page, width, { deliveredPreview }) => showFile(page, width, page.locator(".timeline .msg-files a[download]").filter({ hasText: deliveredPreview.notes }), "text"),
  },
  transfer: {
    route: { view: "transfer" },
    ready: ".msg-files .z-badge",
    targets: { ...composer, "transfer attachment": ".msg-files .z-badge" },
    phone: { "recent files button": ".conv-pick" },
    desktop: { "recent file links": ".rail .rail-item" },
    after: (page, width, { previewName }) => showFile(page, width, page.locator(".stream").getByText(previewName, { exact: true }), "html", "三页"),
  },
  settings: {
    route: { view: "settings" },
    ready: (width) => width === "phone" ? ".more-nav" : ".machine-load input",
    targets: {},
    phone: { "other menu": ".more-nav" },
    desktop: { ...settingsMenu, "machine load settings": ".machine-load input" },
  },
  more: {
    route: { view: "more" },
    ready: ".more-nav",
    targets: { "other menu": ".more-nav", "navigation links": ".more-nav .settings-link", "status and quota": ".more-status" },
  },
  repositories: {
    route: { view: "settings", section: "repositories" },
    ready: ".settings-page .integrations-hub-row",
    prepare: async (page) => {
      await page.locator(".repository-tabs, .repository-group-toggle").first().waitFor();
      const oldPinned = page.locator(".repository-tabs button:first-child");
      if (await oldPinned.count()) await oldPinned.evaluate((button: HTMLButtonElement) => button.click());
    },
    targets: { "repository rows": ".settings-modal-card .integrations-hub-row" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  appearance: {
    route: { view: "settings", section: "appearance" },
    ready: ".logo-color-grid",
    targets: { "accent choices": ".logo-color-grid", "appearance rows": ".appearance-settings .settings-modal-row" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  machines: {
    route: { view: "settings", section: "machines" },
    ready: ".machine-list .integrations-hub-row",
    targets: { "machine load indicator": ".machine-list .z-badge-variant-warning-light", "load thresholds": ".machine-load input" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  "machine-detail": {
    route: { view: "settings", section: "machines", detail: "mac-mini" },
    ready: ".settings-wide-input",
    prepare: async (page) => {
      const folder = page.locator(".settings-wide-input").first();
      await folder.fill(`${await folder.inputValue()}-next`);
      await page.locator(".settings-modal-save-dock[data-open=true]").waitFor();
    },
    targets: { "machine status": ".settings-modal-card", "storage paths": ".settings-wide-input", "revoke machine": ".ui-button-variant-destructive-ghost", "save bar": ".settings-modal-save-bar", "save actions": ".settings-modal-save-actions button" },
    phone: settingsBack,
    desktop: { ...settingsMenu, "settings crumb": ".settings-page-path .page-header-parent" },
  },
  "engine-table": {
    route: { view: "settings", section: "models", detail: "claude" },
    ready: ".model-select",
    targets: { "model selectors": ".model-select", "difficulty rows": ".settings-modal-card .settings-modal-row" },
    phone: settingsBack,
    desktop: { ...settingsMenu, "settings crumb": ".settings-page-path .page-header-parent" },
  },
  models: {
    route: { view: "settings", section: "models" },
    ready: ".settings-page .integrations-hub-row",
    targets: { "model order": ".settings-modal-card[role=list]", "engine links": ".settings-modal-card .integrations-hub-row" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  usage: {
    route: { view: "settings", section: "usage" },
    ready: ".settings-table",
    targets: { "usage tables": ".settings-table-scroll" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  voice: {
    route: ({ codeTopic }) => ({ view: "code", conversation: codeTopic }),
    ready: ".voice-summary",
    targets: { "call dialog": ".voice-dialog[open]", "voice transcript": ".voice-transcript", "call actions": ".voice-actions button", "call review": ".voice-summary" },
    prepare: async (page) => { await page.locator(".voice-control button:enabled").first().click(); },
  },
  memory: {
    route: { view: "settings", section: "memory" },
    ready: ".mrow-text",
    targets: { "memory text": ".mrow-text", "memory actions": ".mrow-actions button", "add memory": ":is(.top, .settings-page-actions) button" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  todos: {
    route: { view: "todos" },
    ready: ".todo-row",
    targets: { ...todoTargets, "overdue marker": ".todo-meta .z-badge", "hand-off": ".todo-topic .ui-button", "source topic": ".todo-source-topic" },
    phone: { "list picker": ".todo-list-picker" },
    desktop: { "list links": ".todo-list-links a" },
  },
  "todos-pane": {
    route: { view: "todos" },
    ready: ".todo-row",
    targets: { ...todoTargets, "hand-off": ".todo-topic .ui-button", "source topic": ".todo-source-topic" },
    desktop: { "panes": ".workspace-pane" },
    prepare: async (page, width) => {
      if (width === "phone") return;
      await page.locator(".todo-row").first().waitFor();
      await page.getByRole("button", { name: "三页", exact: true }).click();
    },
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
    targets: { "to-do popup": ".todo-popup[open]", "to-do title": ".todo-popup input[name=title]", "to-do actions": ".todo-editor-actions button" },
    prepare: async (page) => { await page.locator(".todo-title").click(); },
  },
  "todo-reminders": {
    route: { view: "settings", section: "todo-reminders" },
    ready: ".todo-reminder-settings input[type=time]",
    targets: { "reminder switch": ".todo-reminder-settings .ui-switch", "summary time": ".todo-reminder-settings input[type=time]" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  connections: {
    route: { view: "settings", section: "connections" },
    ready: ".settings-page .ui-settings-section",
    targets: { "TickTick sync switch": ".ui-switch-field .ui-switch", "connection rows": ".settings-modal-card > .ui-item" },
    phone: settingsBack,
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
    prepare: async (page, width) => {
      await page.locator(".remote-peer a").click();
      await page.waitForURL("**/remote/studio-laptop/");
      await openAggregateOnPhone(page, width);
    },
  },
  history: {
    route: { view: "settings", section: "history" },
    ready: ".lrow",
    targets: { "history search": "input[type=search]", "history rows": ".lrow" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
} as const satisfies Record<string, View>;

type ViewName = keyof typeof views;
type FileViewName = "code-preview" | "daily-preview" | "ticket-preview" | "transfer";
type Mode = { readonly kind: "check" } | { readonly kind: "screenshot"; readonly out: string; readonly theme: "light" | "dark"; readonly desktopWidth: number | undefined; readonly desktopHeight: number | undefined };

async function prepareAllowanceScreenshot(page: Page): Promise<void> {
  const readAt = Date.UTC(2026, 11, 2, 12);
  const resetsAt = Date.UTC(2026, 11, 2, 16);
  const weekReset = Date.UTC(2026, 11, 6, 12);
  const allowance: AllowanceReport = {
    subscriptions: [
      { program: "codex", state: "available", remainingPercent: 24, readAt, resetsAt: weekReset, machine: "mini", windows: [
        { name: "primary", durationMinutes: 300, usedPercent: 32, resetsAt },
        { name: "secondary", durationMinutes: 10080, usedPercent: 76, resetsAt: weekReset },
      ] },
      { program: "claude", state: "available", remainingPercent: 8, readAt, resetsAt, machine: "mini", windows: [
        { name: "session", usedPercent: 92, resetsAt },
        { name: "weekly_all", usedPercent: 36, resetsAt: weekReset },
      ] },
    ],
    balance: { program: "dsh", state: "low", available: true, readAt, machine: "mini", problem: null, wallets: [{ currency: "CNY", total: 19.80, granted: 0, toppedUp: 19.80 }] },
    openaiCost: { state: "available", amount: 5.25, currency: "USD", readAt, budget: 20 },
    unavailable: [{ program: "antigravity", reason: "Unavailable in the sample", since: readAt, until: null, given: true }],
  };
  await page.routeWebSocket("**/ws", (route) => {
    route.connectToServer().onMessage((message) => {
      if (typeof message !== "string") return route.send(message);
      const event = JSON.parse(message);
      if (event.type === "allowance") return route.send(JSON.stringify({ type: "allowance", allowance }));
      if (event.type === "settings") {
        const features: HubFeatures = { ...event.settings.features, workerPrograms: ["codex", "claude", "antigravity", "dsh"] };
        return route.send(JSON.stringify({ ...event, settings: { ...event.settings, features } }));
      }
      route.send(message);
    });
  });
}

async function checkBrainBubbles(page: Page, narrow: boolean): Promise<string[]> {
  return page.evaluate((narrow) => {
    const issues: string[] = [];
    const bubbles = [...document.querySelectorAll(".stream .chat-message.msg--brain > .msg-text")];
    if (bubbles.length === 0) return ["Brain bubbles are missing"];
    for (const bubble of bubbles) {
      const style = getComputedStyle(bubble);
      let background = "";
      for (let parent = bubble.parentElement; parent !== null; parent = parent.parentElement) {
        background = getComputedStyle(parent).backgroundColor;
        if (background !== "rgba(0, 0, 0, 0)") break;
      }
      if (style.backgroundColor === background || style.backgroundColor === "rgba(0, 0, 0, 0)") {
        issues.push("Brain bubble has the same background as its pane");
        break;
      }
    }
    if (narrow) {
      for (const selector of ["pre", "table"]) {
        const blocks = bubbles.flatMap((bubble) => [...bubble.querySelectorAll(selector)]);
        if (!blocks.some((block) => block.scrollWidth > block.clientWidth && getComputedStyle(block).overflowX === "auto")) {
          issues.push(`Wide brain ${selector} cannot scroll inside its bubble`);
        }
      }
    }
    return issues;
  }, narrow);
}

async function checkMobileShell(browser: Browser, url: string, fixture: LayoutFixture): Promise<void> {
  for (const viewport of [{ width: 390, height: 844 }, { width: 375, height: 667 }]) {
    const page = await browser.newPage({ viewport, isMobile: true, hasTouch: true });
    try {
      await page.goto(url + pagePath({ view: "ticket", ticket: fixture.ticket }));
      await page.locator(".timeline").waitFor();
      const nav = await page.locator(".tabbar a").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
      if (nav.join("|") !== phoneTabs.join("|")) throw new Error(`Unexpected phone navigation at ${viewport.width}px: ${nav.join(", ")}`);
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

async function checkPhoneNavigation(page: Page, fixture: LayoutFixture): Promise<void> {
  page.setDefaultTimeout(12_000);
  const tabs = page.locator(".tabbar a");
  const labels = await tabs.locator(":scope > span:nth-child(2)").allTextContents();
  if (labels.join("|") !== "待办|工单|代码|日常|传输|其他" || await page.locator(".workspace-pane, .workspace-mode").count() !== 0) {
    throw new Error("Phone navigation does not show the six tabs by themselves");
  }
  const paths = await page.locator(".more-nav a").evaluateAll((links) => links.map((link) => link.getAttribute("href")).sort());
  const expected = ["/flows", "/remote", ...settingsSections.map((section) => `/settings/${section}`)].sort();
  if (paths.join("|") !== expected.join("|")) throw new Error("The Other page is missing settings or secondary destinations");
  await page.locator(".more-allowance summary").click();
  await page.locator(".more-allowance .allowance-panel").waitFor();
  await page.locator(".more-status .hub-card").waitFor();

  for (const path of phoneTabs) {
    await page.locator(`.tabbar a[href="${path}"]`).click();
    await page.waitForURL((url) => url.pathname === path);
    await page.locator(`.tabbar a[href="${path}"][aria-current="page"]`).waitFor();
    const problems = await checkLayout(page, "phone", { "bottom navigation": ".tabbar" });
    if (problems.length > 0) throw new Error(`${path}: ${problems.join(", ")}`);
  }

  for (const path of expected) {
    await page.locator(`.more-nav a[href="${path}"]`).click();
    await page.waitForURL((url) => url.pathname === path);
    await page.locator('.tabbar a[href="/more"][aria-current="page"]').waitFor();
    const problems = await checkLayout(page, "phone", { "back to Other": ".top-back" });
    if (problems.length > 0) throw new Error(`${path}: ${problems.join(", ")}`);
    await page.locator(".top-back").click();
    await page.waitForURL((url) => url.pathname === "/more");
  }

  await page.locator('.tabbar a[href="/tickets"]').click();
  const canvas = page.locator(".wb-canvas");
  await pickBoard(page, "demo/garden-notes");
  const filtered = pagePath({ view: "tickets", repository: "demo/garden-notes" });
  await page.waitForURL(`**${filtered}`);
  const ticket = canvas.locator(`.wb-slot[data-ticket="${fixture.ticket}"] .wb-card`);
  await ticket.click();
  await page.waitForURL(`**/tickets/${fixture.ticket}`);
  await page.locator(".dhead .back").click();
  await page.waitForURL(`**${filtered}`);
  if (await boardTab(page, "demo/garden-notes").getAttribute("aria-selected") !== "true") throw new Error("Returning from a ticket lost the board filter");
  await page.goForward();
  await page.waitForURL(`**/tickets/${fixture.ticket}`);
  await page.goBack();
  await page.waitForURL(`**${filtered}`);

  await page.goto(new URL("/settings/appearance", page.url()).href);
  await page.locator(".top-back").click();
  await page.waitForURL((url) => url.pathname === "/more");
  await page.goto(new URL(pagePath({ view: "settings", section: "machines" }), page.url()).href);
  await page.locator('.integrations-hub-row a[href="/settings/machines?detail=mac-mini"]').click();
  await page.waitForURL((url) => url.search === "?detail=mac-mini");
  if (await page.locator(".top-title h1").textContent() !== "mac-mini") throw new Error("The phone header does not name the open machine");
  await page.locator(".top-back").click();
  await page.waitForURL((url) => url.pathname === "/settings/machines" && url.search === "");
  await page.locator(".top-back").click();
  await page.waitForURL((url) => url.pathname === "/more");
}

async function checkDesktopWorkspace(page: Page, fixture: LayoutFixture): Promise<void> {
  const panes = page.locator(".workspace-pane");
  const tabs = (index: number) => panes.nth(index).locator(".workspace-tabs").getByRole("tab");
  const mode = (label: string) => page.getByRole("button", { name: label, exact: true });
  const nav = (link: string) => page.locator(`.side a[href="${link}"]`);
  const ticketPath = pagePath({ view: "ticket", ticket: fixture.ticket });
  const tabPaths = (index: number) => tabs(index).evaluateAll((elements) => elements.map((element) => element.getAttribute("href")));
  const expectPaths = async (index: number, expected: readonly string[]) => {
    const actual = await tabPaths(index);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Expected pane ${index + 1} tabs ${expected.join(", ")}, got ${actual.join(", ")}`);
  };
  page.setDefaultTimeout(12_000);
  const initialCode = (await tabs(0).first().getAttribute("href"))!;
  const boardPath = (await panes.nth(1).locator('.workspace-tabs [role="tab"][aria-selected="true"]').getAttribute("href"))!;
  const popup = page.locator(".ticket-popup[open]");
  const openTicket = async () => {
    await panes.nth(0).locator(`.stream a[href="${ticketPath}"]`).first().click();
    await page.waitForURL(`**${ticketPath}`);
    await popup.locator(".timeline").waitFor();
    await expectPaths(0, [initialCode]);
    await expectPaths(1, ["/tickets", "/todos"]);
  };
  await openTicket();
  const popupBounds = await popup.boundingBox();
  const paneBounds = await panes.first().boundingBox();
  if (popupBounds === null || paneBounds === null || popupBounds.width <= paneBounds.width) throw new Error("Ticket popup is constrained to its source pane");
  await page.reload();
  await popup.locator(".timeline").waitFor();
  await popup.getByRole("button", { name: "关闭工单详情" }).click();
  await popup.waitFor({ state: "hidden" });
  await page.goForward();
  await popup.locator(".timeline").waitFor();
  await page.keyboard.press("Escape");
  await popup.waitFor({ state: "hidden" });
  await openTicket();
  await page.mouse.click(8, 8);
  await popup.waitFor({ state: "hidden" });
  await openTicket();
  await page.goBack();
  await popup.waitFor({ state: "hidden" });
  await expectPaths(0, [initialCode]);
  await expectPaths(1, ["/tickets", "/todos"]);

  await nav("/settings").click();
  await page.locator(".settings-page").waitFor();
  if (await panes.first().isVisible() || await mode("双页").isVisible()) throw new Error("Settings is inside the workspace");
  await page.goBack();
  await panes.first().waitFor();
  await nav("/settings").click();
  await page.getByRole("link", { name: "关闭设置" }).click();
  await expectPaths(0, [initialCode]);
  await expectPaths(1, ["/tickets", "/todos"]);

  await nav("/daily").click();
  await nav("/code").click();
  await expectPaths(0, [initialCode, "/daily"]);
  await nav("/tickets").click();
  await page.waitForURL(`**${boardPath}`);

  for (const [label, count, direction] of [
    ["单页", 1, "vertical"], ["三页", 3, "vertical"], ["上下双", 2, "horizontal"], ["上下三", 3, "horizontal"], ["双页", 2, "vertical"],
  ] as const) {
    await mode(label).click();
    const dividers = page.getByRole("separator", { name: "调整分栏大小" });
    if (await panes.count() !== count || await dividers.count() !== count - 1
      || count > 1 && await dividers.first().getAttribute("aria-orientation") !== direction) {
      throw new Error(`Wrong pane count or divider direction for ${label}`);
    }
    if (count === 1) await expectPaths(0, [initialCode, "/daily", "/tickets", "/todos"]);
    else {
      await expectPaths(0, [initialCode, "/daily"]);
      await expectPaths(1, count === 2 ? ["/tickets", "/todos"] : ["/tickets"]);
      if (count === 3) await expectPaths(2, ["/todos"]);
    }
    if (direction === "horizontal") {
      const positions = await panes.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().top));
      if (positions.some((top, index) => index > 0 && positions[index - 1]! <= top)) throw new Error("Row panes are not ordered from bottom to top");
    }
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
  await tabs(1).first().waitFor();
  await expectPaths(1, ["/tickets", "/todos"]);
  await page.waitForFunction((value) => document.querySelector(".workspace-divider")?.getAttribute("aria-valuenow") === value, String(ratio));
  await divider.dblclick();
  if (await divider.getAttribute("aria-valuenow") !== "50") throw new Error("Double-click did not reset pane sizes");

  const tabWrappers = (index: number) => panes.nth(index).locator(".workspace-tabs > .workspace-tab");
  const dragBefore = async (source: Locator, target: Locator) => {
    const data = await page.evaluateHandle(() => new DataTransfer());
    try {
      const clientX = await target.evaluate((tab) => tab.getBoundingClientRect().left + 4);
      await source.getByRole("tab").dispatchEvent("dragstart", { dataTransfer: data });
      await target.dispatchEvent("dragover", { dataTransfer: data, clientX });
      await target.locator("a").dispatchEvent("drop", { dataTransfer: data, clientX });
    } finally {
      await data.dispose();
    }
  };
  await dragBefore(tabWrappers(1).last(), tabWrappers(1).first());
  await expectPaths(1, ["/todos", "/tickets"]);
  await dragBefore(tabWrappers(1).first(), tabWrappers(0).first());
  await expectPaths(0, ["/todos", initialCode, "/daily"]);
  await page.reload();
  await nav("/tickets").click();
  await nav("/todos").click();
  await expectPaths(0, ["/todos", initialCode, "/daily"]);
  await mode("单页").click();
  await mode("三页").click();
  await expectPaths(0, [initialCode, "/daily"]);
  await expectPaths(1, ["/tickets"]);
  await expectPaths(2, ["/todos"]);
  await tabWrappers(2).first().getByRole("button").click();
  const launcher = panes.nth(2).locator(".workspace-launcher");
  await launcher.waitFor();
  if (await launcher.locator('a[href="/settings"], a[href="/remote"]').count() !== 0) throw new Error("The launcher offers pages outside the workspace");
  await page.getByLabel("布局选项", { exact: true }).click();
  await page.getByRole("button", { name: "恢复默认布局", exact: true }).click();
  await expectPaths(0, ["/code"]);
  await expectPaths(1, ["/tickets"]);
  await page.waitForURL("**/code");
  await checkWorkspaceAppearance(page);
}

async function checkWorkspaceAppearance(page: Page): Promise<void> {
  const nav = (path: string) => page.locator(`.side a[href="${path}"]`);
  await nav("/daily").click();
  await nav("/code").click();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction((theme) => document.documentElement.dataset["theme"] === theme, colorScheme);
    for (const width of [1440, 1280, 1024, 768]) {
      await page.setViewportSize({ width, height: 900 });
      for (const label of ["单页", "双页", "上下双", "三页"]) {
        await page.getByRole("button", { name: label, exact: true }).click();
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const problems = await page.evaluate(() => {
          const issues: string[] = [];
          const rail = document.querySelector(".side")!.getBoundingClientRect();
          const status = document.querySelector(".rail-status")?.getBoundingClientRect();
          const tools = document.querySelector(".workspace-tools")!.getBoundingClientRect();
          if (rail.width !== 52 || status === undefined || status.right > rail.right || status.top < innerHeight / 2
            || rail.right > tools.left || document.querySelector(".conv-toolbar .brain-chip")) issues.push("Rail or connection status is misplaced");
          for (const conversation of document.querySelectorAll(".conv--topics:not([data-panel=closed])")) {
            if (conversation.getBoundingClientRect().width <= 581) continue;
            const list = conversation.querySelector(".topic-browser")!.getBoundingClientRect();
            const sheet = conversation.querySelector(".conv-main")!.getBoundingClientRect();
            if (list.width === 0 || list.right > sheet.left + 1 || Math.abs(list.top - sheet.top) > 1) {
              issues.push("Topic browser and conversation are not side by side");
            }
          }
          for (const pane of document.querySelectorAll(".workspace-pane:has(.workspace-tab)")) {
            const tab = pane.querySelector(".workspace-tab.is-active")!.getBoundingClientRect();
            const sheet = pane.querySelector(".workspace-content")!;
            const pill = pane.querySelector(".workspace-tabs-fill");
            const fill = pill?.getBoundingClientRect();
            if (pill === null || fill === undefined || getComputedStyle(pill).backgroundColor === "rgba(0, 0, 0, 0)"
              || getComputedStyle(pill).borderRadius !== "8px"
              || [fill.left - tab.left, fill.right - tab.right, fill.top - tab.top, fill.bottom - tab.bottom].some((gap) => Math.abs(gap) > 1)
              || tab.bottom >= sheet.getBoundingClientRect().top
              || pane.querySelector(".workspace-tab .dot")) issues.push("Active tab is missing its rounded selection above the sheet");
            for (const inactive of pane.querySelectorAll(".workspace-tab:not(.is-active)")) {
              if (inactive.matches(":hover, :focus-within")) continue;
              const style = getComputedStyle(inactive);
              const hasDivider = inactive.previousElementSibling === null || getComputedStyle(inactive, "::before").width === "1px";
              if (style.backgroundColor !== "rgba(0, 0, 0, 0)" || !hasDivider) issues.push("Inactive tab has an unexpected fill or is missing a divider");
            }
          }
          if (document.documentElement.scrollWidth > innerWidth) issues.push("Workspace overflows narrow desktop");
          return issues;
        });
        if (problems.length !== 0) throw new Error(problems.join("\n"));
      }
    }
  }
}

async function checkWorkspaceStatus(browser: Browser, url: string): Promise<void> {
  const page = await browser.newPage({ viewport: viewports.desktop });
  page.setDefaultTimeout(12_000);
  try {
    let socket: WebSocketRoute | undefined;
    await page.routeWebSocket("**/ws", (route) => { socket = route; });
    await page.goto(url + "/code");
    const status = page.locator(".side .rail-status");
    await status.locator('[title="hub 在线"] .dot--ok').waitFor();
    socket!.send(JSON.stringify({ type: "brain", brain: { linked: true, model: "layout-check-model" } }));
    const brain = status.getByRole("button", { name: "大脑 layout-check-model", exact: true });
    await brain.locator(".dot--ok").waitFor();
    await brain.focus();
    await page.keyboard.press("Enter");
    await status.locator(".rail-popover-content:popover-open").getByText("layout-check-model", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await status.locator(":popover-open").waitFor({ state: "hidden" });
    if (!await brain.evaluate((element) => element === document.activeElement)) throw new Error("Focus left the brain status control");
    const rings = page.locator(".side .allowance-rings");
    const ring = rings.getByRole("button").first();
    const card = rings.locator(".rail-popover-content:popover-open");
    await ring.hover();
    await card.locator(".allowance-window").first().waitFor();
    const [triggerBounds, cardBounds] = await Promise.all([ring.boundingBox(), card.boundingBox()]);
    if (triggerBounds === null || cardBounds === null || cardBounds.x < triggerBounds.x + triggerBounds.width
      || Math.abs(cardBounds.y + cardBounds.height - triggerBounds.y - triggerBounds.height) > 1) {
      throw new Error("Allowance details do not align with the right and bottom edges of the ring control");
    }
    const popoverProblems = await checkLayout(page, "desktop", { "allowance detail": ".rail-popover-content:popover-open" });
    if (popoverProblems.length > 0) throw new Error(popoverProblems.join("\n"));
    await card.hover();
    await page.locator(".rail-brand").hover();
    await card.waitFor({ state: "hidden" });
    await ring.focus();
    await page.keyboard.press("Enter");
    await card.waitFor();
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "hidden" });
    await ring.click();
    await card.waitFor();
    await page.locator(".rail-brand").click();
    await card.waitFor({ state: "hidden" });
    socket!.send(JSON.stringify({ type: "brain", brain: { linked: false, model: null } }));
    await status.locator('[title="大脑 未连接"] .dot--bad').waitFor();
    await socket!.close();
    await status.locator('[title="hub 正在重新连接"] .dot--warn').waitFor();
  } finally {
    await page.close();
  }
}

async function checkTopicBrowser(page: Page, width: Width, fixture: LayoutFixture): Promise<void> {
  page.setDefaultTimeout(12_000);
  const list = page.locator(".topic-browser");
  const from = page.url();
  const row = list.locator(`.topic-row-link[href*="/${fixture.codeTopic}"]`);
  const field = list.getByRole("searchbox");
  await row.locator(".topic-waiting").waitFor();
  await row.locator(".topic-unread").waitFor();
  await field.fill("温室维护工具");
  await row.click();
  await page.waitForURL((route) => route.pathname.endsWith("/" + fixture.codeTopic));
  await page.locator(".stream .msg-text").first().waitFor();
  if (width === "phone") {
    await list.waitFor({ state: "hidden" });
    await page.locator(".topic-list-back").click();
    await page.waitForURL(from);
    await list.waitFor();
  } else {
    await list.getByRole("button", { name: "收起话题列表" }).click();
    await list.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "显示话题列表" }).click();
    await list.waitFor();
  }
  if (await field.inputValue() !== "温室维护工具") throw new Error("Opening a topic lost the list search");
  await row.locator(".topic-unread").waitFor({ state: "detached" });
  await list.getByRole("tab", { name: /^未读/ }).click();
  await row.waitFor({ state: "detached" });
  await list.getByRole("tab", { name: "全部", exact: true }).click();
  await row.waitFor();
  await list.getByRole("button", { name: "新话题", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新话题", exact: true });
  await dialog.getByRole("textbox").fill("查看苗圃记录");
  await dialog.getByRole("button", { name: "新话题", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.locator('.conv-title, .conversation-header .agent-threads-tab[aria-selected="true"]').filter({ hasText: "查看苗圃记录" }).waitFor();
}

async function checkLinkedWorkspace(page: Page, fixture: LayoutFixture): Promise<void> {
  page.setDefaultTimeout(10_000);
  const code = page.locator(".workspace-pane").nth(0);
  const board = page.locator(".workspace-pane").nth(1);
  const pickCode = async (repository: string) => {
    await code.locator(".topic-browser .sidebar-filter-button").click();
    await page.getByRole("menuitem", { name: "仓库", exact: true }).click();
    const menu = page.getByRole("menu", { name: "仓库", exact: true });
    await menu.locator(`[role="menuitemradio"][data-value="${repository}"]`).click();
    await menu.waitFor({ state: "detached" });
  };
  const codeLink = code.locator(".workspace-link");
  const boardLink = board.locator(".workspace-link");
  const active = (pane: Locator) => pane.locator('.workspace-tabs [role="tab"][aria-selected="true"]');
  const garden = "demo/garden-notes";
  const plants = "demo/plant-log";
  const other = "demo/empty-project-for-pane-links";
  const gardenTopic = pagePath({ view: "code", repository: garden, conversation: fixture.codeTopic });
  const wantedTicket = pagePath({ view: "ticket", ticket: fixture.ticket });
  const path = async (pane: Locator, expected: string) => {
    const actual = await active(pane).getAttribute("href");
    if (actual !== expected) throw new Error(`Expected linked page ${expected}, got ${actual}`);
  };
  const codeTopic = async (repository: string) => {
    const href = await active(code).getAttribute("href");
    const route = new URL(href ?? "/", page.url());
    if (href === null || !route.pathname.startsWith("/code/") || route.searchParams.get("repository") !== repository) {
      throw new Error(`Expected a topic for ${repository}, got ${href}`);
    }
    return href;
  };
  const boardProject = (repository: string | null) => path(board, pagePath({ view: "tickets", repository }));
  await path(code, gardenTopic);
  await path(board, "/tickets");
  const links = await code.locator(".workspace-tabs").getByRole("tab").evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("href")));
  if (links.join("|") !== gardenTopic) throw new Error("Ticket details created a tab or replaced the linked page");
  await page.waitForURL(`**${wantedTicket}`);
  await page.keyboard.press("Escape");
  await page.locator(".ticket-popup").waitFor({ state: "hidden" });
  if (await boardLink.getAttribute("aria-pressed") !== "true" || await codeLink.getAttribute("aria-pressed") !== "true") throw new Error("Default pane links are off");

  await pickBoard(board, plants);
  await codeTopic(plants);
  await pickBoard(board, undefined);
  if (await code.locator(".topic-browser .sidebar-filter-button-active").count() !== 0) throw new Error("The linked conversation did not follow All");
  await pickCode(garden);
  await boardProject(garden);
  await boardLink.click();
  await pickCode(plants);
  await boardProject(garden);
  await boardLink.click();
  const restoredTopic = await codeTopic(garden);

  await codeLink.click();
  await pickBoard(board, null);
  await path(code, restoredTopic);
  await page.reload();
  await board.locator(".wb-tabs").waitFor();
  await boardProject(null);
  await path(code, restoredTopic);
  if (await codeLink.getAttribute("aria-pressed") !== "false" || await boardLink.getAttribute("aria-pressed") !== "true") throw new Error("Pane links did not survive reload");

  await codeLink.click();
  await boardProject(garden);
  await pickBoard(board, null);
  if (!(await active(code).getAttribute("href"))?.match(/^\/daily(?:\/|$)/)) throw new Error("Linked conversation did not follow Daily");
  await board.locator(".wb-add").click();
  await board.locator(".wb-repo-menu input").fill(other);
  await board.locator(`.wb-repo-option[title="${other}"]`).click();
  const picker = code.locator('.conv[data-panel="open"] .topic-browser');
  await picker.waitFor();
  await path(code, pagePath({ view: "code", repository: other, conversation: null }));
  await picker.getByRole("button", { name: "收起话题列表", exact: true }).click();
  await board.getByRole("button", { name: `取消置顶 ${other}`, exact: true }).click();
  await boardTab(board, other).waitFor({ state: "detached" });
}

async function checkLegacyScheduleProposals(browser: Browser, url: string, fixture: LayoutFixture): Promise<void> {
  for (const [index, width] of (["desktop", "phone"] as const).entries()) {
    const page = await browser.newPage({ viewport: viewports[width], serviceWorkers: "block", isMobile: width === "phone", hasTouch: width === "phone" });
    try {
      const path = pagePath({ view: "schedules", proposal: fixture.legacyScheduleProposals[index]! });
      await page.goto(url + path);
      await page.waitForURL((address) => address.pathname === "/flows" && address.searchParams.has("flow"));
      const selector = width === "phone" ? ".flows-schedule-confirm" : ".flows-confirm";
      const confirm = page.locator(selector);
      const flow = new URL(page.url()).searchParams.get("flow");
      await confirm.waitFor();
      const layout = await checkLayout(page, width, { "confirm scheduled proposal": selector });
      if (layout.length > 0) throw new Error(layout.join("\n"));
      const [response] = await Promise.all([
        page.waitForResponse((answer) => answer.request().method() === "POST"
          && new URL(answer.url()).pathname === `/api/flows/${flow}/revisions/1/confirm`),
        confirm.click(),
      ]);
      if (!response.ok()) throw new Error(`Could not confirm migrated schedule on ${width}`);
      await confirm.waitFor({ state: "hidden" });
    } finally {
      await page.close();
    }
  }
}

async function checkWorkbenchPins(page: Page): Promise<void> {
  const tabs = page.locator(".wb-tabs");
  const repository = "demo/catalog-repository-01";
  await tabs.locator(".wb-add").click();
  await tabs.locator(".wb-repo-menu input").fill(repository);
  await tabs.getByRole("button", { name: "catalog-repository-01", exact: true }).click();
  await page.waitForURL(`**/tickets?repository=${encodeURIComponent(repository)}`);
  const selected = tabs.locator(`[data-repository="${repository}"] .wb-tab-select`);
  if (await selected.getAttribute("aria-selected") !== "true") throw new Error("Pinning did not select the project");
  await tabs.getByRole("button", { name: `取消置顶 ${repository}` }).click();
  await page.waitForURL("**/tickets");
  await selected.waitFor({ state: "detached" });
}

async function checkTicketFilter(page: Page, fixture: LayoutFixture): Promise<void> {
  await pickBoard(page, "demo/garden-notes");
  await page.waitForURL((url) => url.pathname === "/tickets" && url.searchParams.get("repository") === "demo/garden-notes");
  await page.locator(`.wb-slot[data-ticket="${fixture.ticket}"] .wb-card`).waitFor();
  if (await page.locator(`.wb-slot[data-ticket="${fixture.graphs[1]![0]}"] .wb-card`).count() !== 0) throw new Error("Ticket filter retained another repository");
  await pickBoard(page, null);
  await page.waitForURL("**/tickets?scope=daily");
  if (await page.locator(`.wb-slot[data-ticket="${fixture.ticket}"] .wb-card`).count() !== 0) throw new Error("Daily retained a repository ticket");
  await pickBoard(page, undefined);
  await page.waitForURL("**/tickets");
}

function checkLayout(page: Page, width: Width, targets: LayoutTargets): Promise<string[]> {
  return page.evaluate(layoutProblems, { width: viewports[width].width, targets });
}

async function checkFilePreview(page: Page, width: Width, name: FileViewName, fixture: LayoutFixture): Promise<void> {
  const source = name === "ticket-preview" ? ".timeline" : ".stream";
  const viewer = page.locator(".fv");
  if (width === "phone") {
    const full = await viewer.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return bounds.top === 0 && bounds.left === 0 && bounds.width === innerWidth && bounds.height === innerHeight
        && document.documentElement.scrollWidth === innerWidth;
    });
    if (!full || await page.locator(".tabbar").isVisible()) throw new Error("Phone preview did not fill the viewport");
    await viewer.locator(".fv-close").click();
    await viewer.waitFor({ state: "hidden" });
    await page.locator(source).waitFor();
    if (name === "transfer") {
      await page.goForward();
      await viewer.waitFor();
      await page.goBack();
      await viewer.waitFor({ state: "hidden" });
    }
    return;
  }

  const panes = page.locator(".workspace-pane");
  const previewPane = panes.nth(name === "transfer" ? 2 : 1);
  const sourcePane = panes.nth(name === "transfer" ? 1 : 0);
  const previewTabs = previewPane.locator('a[role="tab"][href*="#file="]');
  await previewPane.locator(".fv").waitFor();
  if ((name !== "ticket-preview" && !await sourcePane.locator(source).isVisible()) || await sourcePane.locator(".fv").count() > 0
    || await previewTabs.getAttribute("aria-selected") !== "true") throw new Error("Preview did not leave its source visible in the neighboring pane");

  if (name === "ticket-preview") {
    if (await page.locator(".ticket-popup").isVisible()) throw new Error("Ticket popup covers its file preview");
    await page.goBack();
    await page.locator(".ticket-popup[open] .timeline").waitFor();
    await page.goForward();
    await viewer.locator(".fv-text").waitFor();
  }
  if (name === "code-preview") {
    const opener = panes.first().locator(source).locator(".msg-files a[download]").filter({ hasText: fixture.deliveredPreview.html });
    await opener.click();
    if (await previewTabs.count() !== 1) throw new Error("Opening the same file created another tab");
    await viewer.locator(".fv-toggle").click();
    await viewer.locator(".fv-text").filter({ hasText: /<!doctype html>/ }).waitFor();
    await viewer.locator(".fv-next").click();
    await viewer.locator(".fv-image").waitFor();
    await viewer.locator(".fv-next").click();
    await viewer.locator(".fv-text").filter({ hasText: /本周温室维护记录/ }).waitFor();
    await page.reload();
    await viewer.locator(".fv-text").filter({ hasText: /本周温室维护记录/ }).waitFor();
    await viewer.locator(".fv-prev").click();
    await viewer.locator(".fv-image").waitFor();
  }
  if (name === "transfer") {
    const initial = await viewer.boundingBox();
    if (initial === null) throw new Error("Preview has no pane bounds");
    await page.getByRole("separator").last().press("ArrowLeft");
    await page.waitForFunction((before) => (document.querySelector(".fv")?.getBoundingClientRect().width ?? 0) > before, initial.width);
    const stored = await page.evaluate(() => localStorage.getItem("desktop.workspace"));
    const [popup] = await Promise.all([page.waitForEvent("popup"), viewer.locator(".fv-external").click()]);
    try {
      await popup.locator(".fv--fullscreen .fv-header").waitFor({ timeout: 12_000 });
      await popup.frameLocator(".fv-html").locator("h1").waitFor({ timeout: 12_000 });
      if (await popup.locator(".workspace-pane").count() !== 0) throw new Error("New browser tab did not open a standalone preview");
    } finally {
      await popup.close();
    }
    if (await page.evaluate(() => localStorage.getItem("desktop.workspace")) !== stored) throw new Error("Standalone preview changed the saved workspace");
    await page.getByRole("button", { name: "单页", exact: true }).click();
    await page.locator('.workspace-tab:has(a[href*="#file="]) .workspace-tab-close').click();
    await page.locator(".stream").getByText(fixture.previewName, { exact: true }).click();
    await panes.first().locator(".fv").waitFor();
    if (await panes.count() !== 1 || await panes.first().locator(".workspace-tabs").getByRole("tab").count() !== 2) throw new Error("Single-pane preview displaced the source tab");
  }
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
  const form = page.locator(".machine-load");
  const cpu = form.locator('input[type="number"]').first();
  const save = page.locator(".settings-modal-save-dock[data-open=true] .settings-modal-save-actions button").last();
  await cpu.fill("49");
  await save.waitFor();
  if (await save.isEnabled()) throw new Error("The load threshold form allows a pause threshold below its resume threshold");
  if (await form.locator(".ui-field-error").count() !== 1) throw new Error("The load threshold form does not explain an invalid pair inline");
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
  const viewport = mode.kind !== "screenshot" || phone ? viewports[width]
    : name === "workbench-portrait" ? { width: mode.desktopWidth ?? 900, height: mode.desktopHeight ?? 1180 }
      : { width: mode.desktopWidth ?? viewports.desktop.width, height: mode.desktopHeight ?? viewports.desktop.height };
  const page = await browser.newPage({
    viewport, colorScheme: mode.kind === "screenshot" ? mode.theme : "light", reducedMotion: "reduce", locale: "zh-CN", timezoneId: "UTC",
    isMobile: phone, hasTouch: phone, deviceScaleFactor: 1, serviceWorkers: "block",
  });
  page.setDefaultTimeout(mode.kind === "screenshot" || name.startsWith("workbench-") || name.startsWith("flows") || name === "voice" || name === "usage" ? 20_000 : 0);
  const pageError = new Promise<never>((_, reject) => {
    page.on("pageerror", reject);
    page.on("crash", () => reject(new Error("Chromium page crashed")));
  });
  const openView = async () => {
    if (name === "voice") await prepareVoiceFixture(page);
    if (mode.kind === "screenshot" && (name === "usage" || name === "more")) await prepareAllowanceScreenshot(page);
    if (name === "flows-empty") await page.route("**/api/flows", async (route) => {
      if (route.request().method() === "GET") await route.fulfill({ json: { flows: [] } });
      else await route.continue();
    });
    const view: View = views[name];
    const linkedWorkbench = mode.kind === "screenshot" && !phone && name === "workbench-canvas";
    const route = linkedWorkbench ? { view: "home" } as const : typeof view.route === "function" ? view.route(fixture) : view.route;
    const response = await page.goto(url + pagePath(route), { waitUntil: "domcontentloaded" });
    if (response?.ok() !== true) throw new Error(`Could not load ${pagePath(route)} (HTTP ${response?.status() ?? "unknown"})`);
    if (linkedWorkbench) await showLinkedWorkbench(page);
    await view.prepare?.(page, width, fixture);
    const ready = typeof view.ready === "function" ? view.ready(width) : view.ready;
    await page.locator(ready).first().waitFor();
    await loadImages(page.locator(".att-image img"));
    await page.evaluate(async () => { await document.fonts.ready; });
    if (mode.kind === "check" && phone && (name === "code" || name === "daily")) await checkConversationStream(page);
    if (mode.kind === "check" && phone && name === "code") {
      const message = page.locator(".stream .msg-text").first();
      const composer = page.locator(".composer textarea").first();
      const sizes = async () => Promise.all([message, composer].map((item) => item.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))));
      const baseline = await sizes();
      await page.evaluate(() => {
        localStorage.setItem("superagent2.chatFontScale", "extraLarge");
        window.dispatchEvent(new Event("superagent2-appearance"));
      });
      await Promise.all([message, composer].map((item) => item.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
      })));
      const enlarged = await sizes();
      if (enlarged.some((size, index) => Math.abs(size / baseline[index]! - 1.25) > 0.01)) throw new Error("Conversation font size did not update");
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) throw new Error(`Conversation overflows at ${width}px`);
      }
      await page.reload({ waitUntil: "domcontentloaded" });
      await message.waitFor();
      if (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--chat-font-scale")) !== "1.25") throw new Error("Conversation font size did not survive reload");
      await page.evaluate(() => {
        localStorage.removeItem("superagent2.chatFontScale");
        window.dispatchEvent(new Event("superagent2-appearance"));
      });
      await page.setViewportSize(viewports.phone);
    }
    if (mode.kind === "check" && name === "workbench-canvas") {
      await checkCanvasColumns(page, width);
      await checkCanvasGraphs(page, fixture.graphs);
      await checkTicketFilter(page, fixture);
      if (!phone) await checkWorkbenchPins(page);
    }
    if (mode.kind === "check" && name === "flows-menu") await checkRepositoryMenu(page);
    if (mode.kind === "check" && name === "flows") await checkFlowPanes(page, width);
    if (mode.kind === "check" && name === "flows-canvas" && !phone) {
      await page.locator(".flow-hud-zoom output").waitFor();
      await checkFlowCanvas(page);
    }
    const targets = { [phone ? "bottom navigation" : "page rail"]: phone ? ".tabbar" : ".side", ...view.targets, ...view[width] };
    const issues = mode.kind === "check" ? await checkLayout(page, width, targets) : [];
    const checkBubbles = name === "code" || name === "daily";
    if (mode.kind === "check" && checkBubbles) issues.push(...await checkBrainBubbles(page, phone));
    if (mode.kind === "check" && checkBubbles && !phone) {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForFunction(() => document.documentElement.dataset["theme"] === "dark");
      issues.push(...(await checkBrainBubbles(page, false)).map((issue) => `dark: ${issue}`));
      await page.emulateMedia({ colorScheme: "light" });
    }
    if (mode.kind === "check" && phone) {
      for (const [pixels, theme] of [[320, "light"], [320, "dark"], [390, "dark"]] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.setViewportSize({ width: pixels, height: viewport.height });
        await page.waitForFunction((value) => document.documentElement.dataset["theme"] === value, theme);
        const narrowIssues = await page.evaluate(layoutProblems, { width: pixels, targets: { "bottom navigation": ".tabbar" } });
        if (checkBubbles) narrowIssues.push(...await checkBrainBubbles(page, true));
        issues.push(...narrowIssues.map((issue) => `${theme}, ${pixels}px: ${issue}`));
      }
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize(viewport);
    }
    if (mode.kind === "check" && name === "todo-detail" && issues.length === 0) {
      const popup = page.locator(".todo-popup[open]");
      const title = page.locator(".todo-title");
      const input = popup.locator("input[name=title]");
      const original = await input.inputValue();
      if (await page.locator(".todo-row .todo-editor").count() !== 0) throw new Error("To-do editor expanded inside the row");
      await input.fill("Unsaved change");
      await page.keyboard.press("Escape");
      await popup.waitFor({ state: "hidden" });
      if (!await title.evaluate((element) => element === document.activeElement)) throw new Error("Focus did not return to the to-do");
      await title.click();
      if (await input.inputValue() !== original) throw new Error("Escape saved the change");
      await popup.locator(".ticket-popup-close").click();
      await popup.waitFor({ state: "hidden" });
      await title.click();
      await popup.click({ position: { x: 1, y: 1 }, force: true });
      await popup.waitFor({ state: "hidden" });
      await title.click();
      await input.fill(original + " updated");
      await popup.locator("button[type=submit]").click();
      await popup.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: original + " updated", exact: true }).waitFor();
      await title.click();
      await input.fill(original);
      await popup.locator("button[type=submit]").click();
      await popup.waitFor({ state: "hidden" });
    }
    if (mode.kind === "check" && name === "pane-layout" && issues.length === 0) {
      if (phone && await page.locator(".workspace-pane, .workspace-mode").count() !== 0) issues.push("Desktop panes or layout controls exist on phone");
      if (!phone) await checkDesktopWorkspace(page, fixture);
    }
    if (mode.kind === "check" && name === "topics" && issues.length === 0) await checkTopicBrowser(page, width, fixture);
    if (mode.kind === "check" && name === "linked-panes" && issues.length === 0) {
      if (phone && await page.locator(".workspace-link").count() !== 0) issues.push("Pane links are visible on phone");
      if (!phone) await checkLinkedWorkspace(page, fixture);
    }
    if (mode.kind === "check" && phone && name === "more" && issues.length === 0) await checkPhoneNavigation(page, fixture);
    if (mode.kind === "check" && name === "machines" && width === "desktop" && issues.length === 0) await checkLoadSettings(page);
    if (view.after !== undefined && issues.length === 0) {
      await view.after(page, width, fixture);
      if (mode.kind === "check") issues.push(...await checkLayout(page, width, {
        "file preview": ".fv-body",
        "preview filename": ".fv-header strong",
        "preview actions": ".fv-header button, .fv-header a",
      }));
      if (mode.kind === "check" && issues.length === 0) await checkFilePreview(page, width, name as FileViewName, fixture);
    }
    if (mode.kind === "check" && name === "workbench-hold" && issues.length === 0) {
      const command = page.locator('[data-card^="hold:"]');
      if (!(await command.textContent())?.includes("触发依据")) issues.push("Hold card is missing the evidence");
      if (!phone) {
        await command.getByRole("button", { name: "拒绝", exact: true }).click();
        await command.waitFor({ state: "detached" });
      }
    }
    if (mode.kind === "check" && name === "workbench-start" && issues.length === 0) {
      await checkStartActions(page, ".wb-dialog[open] .start-actions");
      const dialog = page.locator(".wb-dialog[open]");
      const options = await dialog.locator("select option:checked").allTextContents();
      if (!options.includes("指定 mac-mini") || !options.includes("指定 Claude Code")) {
        issues.push("Start card is missing the pinned machine or engine label");
      }
      if (!(await dialog.locator(".wb-start-plan").textContent())?.includes("发布复核后的巡检记录")) {
        issues.push("Start card is missing a later dependent ticket");
      }
    }
    if (mode.kind === "check" && name === "workbench-question" && issues.length === 0 && !phone) {
      const question = page.locator(".wb-question");
      await question.getByRole("radio", { name: "归档记录" }).check();
      await question.getByRole("button", { name: "提交" }).click();
      await page.locator(".question-card--replied").getByText("已回答").waitFor();
    }
    if (mode.kind === "check" && name === "code") {
      const chain = page.locator(".conversation-chains").first();
      await chain.scrollIntoViewIfNeeded();
      await checkStartActions(page, ".conversation-chains .conversation-chain-row .start-actions");
    }
    if (mode.kind === "check") {
      if (issues.length > 0) throw new Error(issues.join("\n"));
      process.stdout.write(`Layout passed for ${name} at ${width} (${viewports[width].width}px)\n`);
    } else {
      if (name === "ticket") await page.locator(".dhead").evaluate((element) => element.scrollIntoView({ block: "start" }));
      if (name === "machines" && phone) await page.locator(".machine-list").first().evaluate((card) => card.scrollIntoView({ block: "start" }));
      if (name === "usage" || name === "more") {
        const allowance = page.locator(".more-allowance");
        if (await allowance.count() !== 0) {
          await allowance.locator("summary").click();
          await allowance.getByText(/¥19\.80/).waitFor();
          if (name === "more") await allowance.scrollIntoViewIfNeeded();
        }
        if (name === "usage" && !phone) {
          const ring = page.locator(".allowance-rings").getByRole("button", { name: /GPT .*\d+%/ });
          if (await page.locator(".rail-popover--allowance").count() > 0) await ring.hover();
          else await ring.click();
          await page.locator(".allowance-rings .rail-popover-content:popover-open").waitFor();
        }
      }
      if (name === "daily" || name === "code") {
        const owner = page.locator(".stream .chat-message.msg--me").filter({ hasText: "请核对这份记录。" }).first();
        await owner.evaluate((entry) => {
          const stream = entry.closest(".stream")!;
          stream.scrollTop += entry.getBoundingClientRect().top - stream.getBoundingClientRect().top - 24;
        });
      }
      if (name === "remote-conversation" || name === "pane-layout") {
        const delivery = page.locator(".stream .delivery").first();
        await delivery.evaluate((entry) => {
          const stream = entry.closest(".stream")!;
          const box = entry.getBoundingClientRect();
          const view = stream.getBoundingClientRect();
          stream.scrollTop += box.top + box.height / 2 - (view.top + view.height / 2);
        });
      }
      const file = join(mode.out, `${name}-${width}.png`);
      await page.screenshot({ path: file, animations: "disabled" });
      process.stdout.write(`Saved ${file}\n`);
    }
  };
  try {
    await Promise.race([openView(), pageError]);
  } catch (error) {
    throw new Error(`${name} at ${width} (${viewport.width}px)\n${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await page.context().close();
  }
}

function markWorking(message: string, topic: string): string {
  if (!message.includes(topic)) return message;
  let data: unknown;
  try {
    data = JSON.parse(message);
  } catch {
    return message;
  }
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (record["id"] === topic && (record["state"] === "idle" || record["state"] === "working")) record["state"] = "working";
    Object.values(record).forEach(visit);
  };
  visit(data);
  return JSON.stringify(data);
}

function headerRowProblems(): string[] {
  const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
  const edges = (box: DOMRect) => `${box.top.toFixed(1)}–${box.bottom.toFixed(1)}`;
  const problems: string[] = [];
  const panes = [...document.querySelectorAll(".workspace-pane")].filter(visible);
  const bars = panes.map((pane) => pane.querySelector(".workspace-pane-bar")!.getBoundingClientRect());
  bars.forEach((bar, index) => {
    if (Math.abs(bar.top - bars[0]!.top) > 0.5 || Math.abs(bar.bottom - bars[0]!.bottom) > 0.5) problems.push(`pane ${index + 1} tab row spans ${edges(bar)}, pane 1 spans ${edges(bars[0]!)}`);
  });
  const headers = ".sidebar-topbar, .conversation-header, .top--workbench, .conv--transfer .conv-bar, .fv-header";
  const rows = panes.flatMap((pane, index) => {
    const found = [...pane.querySelectorAll(`.workspace-content :is(${headers})`)].filter(visible);
    if (found.length === 0) problems.push(`pane ${index + 1} has no header row`);
    return found.map((element) => ({ pane: index + 1, name: element.classList[0] ?? element.tagName, box: element.getBoundingClientRect() }));
  });
  const first = rows[0];
  for (const row of rows) {
    if (first === undefined) break;
    if (Math.abs(row.box.top - first.box.top) > 0.5 || Math.abs(row.box.bottom - first.box.bottom) > 0.5) {
      problems.push(`pane ${row.pane} ${row.name} spans ${edges(row.box)}, pane ${first.pane} ${first.name} spans ${edges(first.box)}`);
    }
  }
  return problems;
}

function topicRowProblems(): string[] {
  const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
  const problems: string[] = [];
  const parts = [".agent-row-avatar", ".agent-row-name strong", ".agent-role-badge", ".agent-row-time", ".agent-row-wait-chip", ".agent-row-preview"];
  for (const list of document.querySelectorAll(".topic-browser-scroll")) {
    if (!visible(list)) continue;
    const view = list.getBoundingClientRect();
    for (const item of list.querySelectorAll(".topic-row")) {
      const row = item.querySelector(".agent-row")!.getBoundingClientRect();
      if (row.bottom <= view.top || row.top >= view.bottom) continue;
      const title = item.querySelector("strong")?.textContent ?? "";
      const boxes = parts.flatMap((selector) => [...item.querySelectorAll(selector)].filter((element) => visible(element) && (selector !== ".agent-row-preview" || element.textContent !== "")).map((element) => ({ selector, element, box: element.getBoundingClientRect() })));
      for (const { selector, box } of boxes) {
        if (box.width <= 0 || box.height <= 0 || box.left < row.left - 0.5 || box.right > row.right + 0.5 || box.top < row.top - 0.5 || box.bottom > row.bottom + 0.5) problems.push(`${title}: ${selector} (${box.left.toFixed(1)}–${box.right.toFixed(1)} × ${box.top.toFixed(1)}–${box.bottom.toFixed(1)}) is clipped by its row (${row.left.toFixed(1)}–${row.right.toFixed(1)} × ${row.top.toFixed(1)}–${row.bottom.toFixed(1)})`);
      }
      boxes.forEach((a, index) => boxes.slice(index + 1).forEach((b) => {
        const overlapX = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
        const overlapY = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
        if (overlapX > 0.5 && overlapY > 0.5 && !a.element.contains(b.element) && !b.element.contains(a.element)) problems.push(`${title}: ${a.selector} overlaps ${b.selector}`);
      }));
      const preview = item.querySelector<HTMLElement>(".agent-row-preview");
      const copy = item.querySelector(".agent-row-copy")?.getBoundingClientRect();
      if (preview !== null && copy !== undefined && (preview.scrollLeft !== 0 || preview.getBoundingClientRect().left < copy.left - 0.5 || preview.firstElementChild !== null)) problems.push(`${title}: the preview does not start at the start of its line`);
    }
  }
  return problems;
}

function composerProblems(): string[] {
  const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
  const problems: string[] = [];
  for (const composer of document.querySelectorAll(".workspace-pane .composer")) {
    if (!visible(composer)) continue;
    const box = composer.getBoundingClientRect();
    for (const control of composer.querySelectorAll("button, label, select, textarea, .att-item")) {
      if (!visible(control) || control.closest(".sr-only") !== null) continue;
      const part = control.getBoundingClientRect();
      if (part.width === 0) continue;
      if (part.left < box.left - 0.5 || part.right > box.right + 0.5 || part.top < box.top - 0.5 || part.bottom > box.bottom + 0.5) {
        problems.push(`${control.getAttribute("aria-label") ?? control.textContent?.trim() ?? control.tagName} leaves the composer (${part.left.toFixed(1)}–${part.right.toFixed(1)} in ${box.left.toFixed(1)}–${box.right.toFixed(1)})`);
      }
    }
  }
  return problems;
}

const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

function boardToolbarProblems(): string[] {
  const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
  const problems: string[] = [];
  for (const toolbar of [...document.querySelectorAll(".wb-toolbar")].filter(visible)) {
    const bar = toolbar.getBoundingClientRect();
    const controls = [...toolbar.querySelectorAll(".wb-toolbar-actions > :is(.ui-button, .switch-label, .push-note)")].filter(visible).map((element) => ({ name: element.textContent?.trim() || element.className, box: element.getBoundingClientRect() }));
    const legend = toolbar.querySelector(".wb-phase-key");
    const parts = legend === null || !visible(legend) ? controls : [...controls, { name: "legend", box: legend.getBoundingClientRect() }];
    if (controls.length === 0) problems.push("the board toolbar has no controls");
    for (const control of controls) {
      if (Math.abs(control.box.height - controls[0]!.box.height) > 0.5) problems.push(`board control ${control.name} is ${control.box.height.toFixed(1)}px tall, ${controls[0]!.name} is ${controls[0]!.box.height.toFixed(1)}px`);
    }
    const middle = (box: DOMRect) => box.top + box.height / 2;
    const lines = new Set(parts.map((part) => Math.round(middle(part.box))));
    if (bar.width > 480 && [...lines].some((line) => Math.abs(line - middle(parts[0]!.box)) > 1)) problems.push(`board toolbar parts do not share one line: ${parts.map((part) => `${part.name} ${middle(part.box).toFixed(1)}`).join(", ")}`);
    for (const part of parts) {
      if (part.box.left < bar.left - 0.5 || part.box.right > bar.right + 0.5 || part.box.top < bar.top - 0.5 || part.box.bottom > bar.bottom + 0.5) problems.push(`board control ${part.name} leaves the toolbar`);
    }
  }
  return problems;
}

function panePageProblems(index: number): string[] {
  const visible = (element: Element | null): element is Element => element !== null && element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
  const box = (element: Element) => element.getBoundingClientRect();
  const inside = (inner: DOMRect, outer: DOMRect) => inner.left >= outer.left - 1 && inner.right <= outer.right + 1 && inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
  const overlap = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  const label = (element: Element) => (element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 24) || element.className;
  const pane = document.querySelectorAll(".workspace-pane")[index]!;
  const area = box(pane.querySelector(".workspace-content") ?? pane);
  const problems: string[] = [];
  const separate = (name: string, elements: readonly Element[]) => {
    elements.forEach((first, at) => elements.slice(at + 1).forEach((second) => {
      if (overlap(box(first), box(second))) problems.push(`${name}: ${label(first)} overlaps ${label(second)}`);
    }));
  };
  const todos = pane.querySelector(".todos-page");
  if (visible(todos)) {
    if (todos.scrollWidth > todos.clientWidth + 1) problems.push("待办 overflows its pane");
    const sidebar = todos.querySelector(".todo-sidebar");
    const content = todos.querySelector(".todo-content");
    if (sidebar !== null && content !== null && overlap(box(sidebar), box(content))) problems.push("待办 navigation overlaps the list");
    const nav = [...todos.querySelectorAll(".todo-views a, .todo-list-links a, .todo-list-picker, .todo-list-manage")].filter(visible);
    separate("待办 navigation", nav);
    for (const item of nav) if (!inside(box(item), area)) problems.push(`待办 ${label(item)} leaves the pane`);
    const heading = todos.querySelector(".todo-heading");
    if (visible(todos.querySelector(".todo-list-picker")) && visible(heading) && heading.getAttribute("data-detail") !== "true" && box(heading).width > 1) problems.push("待办 repeats the selected view as a heading");
    for (const row of todos.querySelectorAll(".todo-row")) {
      const parts = [...row.querySelectorAll(":scope > .todo-check, :scope > .todo-copy, :scope > .todo-topic, :scope > .todo-grip")].filter(visible);
      separate("待办 row", parts);
      for (const part of parts) if (!inside(box(part), box(row))) problems.push(`待办 row part ${label(part)} leaves its row`);
      const check = row.querySelector(".todo-check");
      const title = row.querySelector(".todo-title");
      if (check !== null && title !== null && box(title).left - box(check).right > 16) problems.push(`待办 row leaves a ${(box(title).left - box(check).right).toFixed(0)}px gutter before the title`);
    }
  }
  const flows = pane.querySelector(".flows");
  if (visible(flows)) {
    if (flows.scrollWidth > flows.clientWidth + 1) problems.push("流程 overflows its pane");
    const head = flows.querySelector(".flows-head");
    if (visible(head)) {
      if (head.childElementCount === 0) problems.push("流程 shows an empty header band");
      const controls = [...head.querySelectorAll(".flows-toolbar > :not(.flows-actions, .flows-side), .flows-actions > *, .flows-side > *")].filter(visible);
      separate("流程 toolbar", controls);
      for (const control of controls) if (!inside(box(control), box(head)) || !inside(box(control), area)) problems.push(`流程 toolbar control ${label(control)} leaves its toolbar`);
    }
    const board = flows.querySelector(".flows-board");
    const column = flows.querySelector(".flows-canvas");
    if (visible(board) && visible(column)) {
      const huds = [...flows.querySelectorAll(".flow-hud, .flows-canvas > .flows-status")].filter(visible);
      separate("流程 canvas toolbars", huds);
      for (const hud of huds) {
        if (!inside(box(hud), box(column))) problems.push(`流程 canvas toolbar ${label(hud)} leaves the canvas`);
        for (const control of [...hud.querySelectorAll(":scope > :is(.ui-button, output, .z-badge), :scope > .flows-palette > .ui-button, :scope > details > summary")].filter(visible)) if (!inside(box(control), box(hud))) problems.push(`流程 control ${label(control)} leaves its canvas toolbar`);
      }
      for (const node of flows.querySelectorAll(".flow-node")) {
        const card = node.querySelector(".flow-node-card");
        for (const part of [...node.querySelectorAll(".flow-node-head, .flow-node-kind, .flow-node-content, .flow-node-note, .flow-node-run, .flow-port-name")].filter(visible)) {
          const limit = part.classList.contains("flow-node-head") ? node : card!;
          let clipped = !inside(box(part), box(limit));
          for (let parent = part.parentElement; parent !== null && parent !== limit && !clipped; parent = parent.parentElement) {
            if (getComputedStyle(parent).overflow !== "visible" && !inside(box(part), box(parent))) clipped = true;
          }
          if (clipped) problems.push(`流程 node ${node.getAttribute("data-node")} clips ${label(part)}`);
        }
      }
    }
  }
  return problems;
}

async function checkPanePages(browser: Browser, url: string): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: "light", reducedMotion: "reduce", locale: "zh-CN", timezoneId: "UTC", deviceScaleFactor: 1, serviceWorkers: "block" });
  page.setDefaultTimeout(15_000);
  const panes = page.locator(".workspace-pane");
  const layout = (label: string) => page.getByRole("button", { name: label, exact: true }).click();
  const settle = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const problems: string[] = [];
  try {
    await page.goto(url + pagePath({ view: "todos" }));
    await page.locator(".todo-row").first().waitFor();
    await layout("三页");
    for (let index = 0; index < 3; index += 1) {
      const launcher = panes.nth(index).locator(".workspace-launcher");
      if (await launcher.isVisible()) await launcher.getByRole("link", { name: "流程", exact: true }).click();
    }
    const flowPane = panes.filter({ has: page.locator(".flows") }).first();
    await flowPane.locator(".wb-tab-select[aria-label='温室控制']").click();
    await flowPane.locator(".flows-item", { hasText: "温室巡检周报" }).click();
    await flowPane.locator(".flow-node").first().waitFor();
    for (const width of [1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      for (const label of ["三页", "双页", "单页"]) {
        await layout(label);
        for (let index = 0; index < await panes.count(); index += 1) {
          const pane = panes.nth(index);
          if (!await pane.isVisible()) continue;
          for (const tab of await pane.locator(".workspace-tabs [role='tab']").filter({ hasText: /^(待办|流程)$/ }).all()) {
            await tab.click();
            await pane.locator(".todo-row, .flow-node").first().waitFor();
            await settle();
            const paneWidth = (await pane.boundingBox())!.width.toFixed(0);
            problems.push(...(await page.evaluate(panePageProblems, index)).map((problem) => `${width}px ${label}, ${paneWidth}px pane: ${problem}`));
          }
        }
      }
    }
  } finally {
    await page.close();
  }
  if (problems.length > 0) throw new Error(`Pane pages:\n${[...new Set(problems)].join("\n")}`);
}

async function checkShellRows(browser: Browser, url: string, fixture: LayoutFixture): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: "light", reducedMotion: "reduce", locale: "zh-CN", timezoneId: "UTC", deviceScaleFactor: 1, serviceWorkers: "block" });
  page.setDefaultTimeout(15_000);
  const topic = fixture.codeTopic;
  await page.routeWebSocket("**/ws", (route) => {
    const server = route.connectToServer();
    route.onMessage((message) => server.send(message));
    server.onMessage((message) => route.send(typeof message === "string" ? markWorking(message, topic) : message));
  });
  await page.route("**/api/**", async (route) => {
    const response = await route.fetch();
    const type = response.headers()["content-type"] ?? "";
    if (!type.includes("json")) return route.fulfill({ response });
    return route.fulfill({ response, body: markWorking(await response.text(), topic) });
  });
  const problems: string[] = [];
  const panes = page.locator(".workspace-pane");
  const layout = (label: string) => page.getByRole("button", { name: label, exact: true }).click();
  const launch = async (index: number, label: string, ready: string) => {
    const pane = panes.nth(index);
    const launcher = pane.locator(".workspace-launcher");
    if (await launcher.isVisible()) await launcher.getByRole("button", { name: label, exact: true }).or(launcher.getByRole("link", { name: label, exact: true })).click();
    await pane.locator(ready).first().waitFor();
  };
  try {
    await page.goto(url + pagePath({ view: "conversations", conversation: topic }));
    await page.locator(".conv-main .composer").first().waitFor();
    await layout("三页");
    await launch(1, "工单", ".top--workbench");
    await launch(2, "传输", ".conv--transfer .conv-bar");
    for (const width of [1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      for (const label of ["三页", "双页", "单页"]) {
        await layout(label);
        if (label === "单页") await panes.first().locator('.workspace-tab [role="tab"]', { hasText: "代码" }).click();
        await panes.first().locator(".conversation-header").waitFor();
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        problems.push(...(await page.evaluate(headerRowProblems)).map((problem) => `${width}px ${label}: ${problem}`));
        problems.push(...(await page.evaluate(boardToolbarProblems)).map((problem) => `${width}px ${label}: ${problem}`));
        problems.push(...(await page.evaluate(topicRowProblems)).map((problem) => `${width}px ${label}: ${problem}`));
        const switchers = await page.evaluate(() => [...document.querySelectorAll("nav, [role=tablist], .workspace-content div")].filter((element) => element.getClientRects().length > 0
          && ["代码", "日常"].every((label) => [...element.querySelectorAll(":scope > a, :scope > button, :scope > [role=tab]")].some((item) => item.textContent?.trim() === label))).length);
        if (switchers > 0) problems.push(`${width}px ${label}: a second 代码/日常 switcher is visible`);
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await layout("双页");
    const divider = page.locator(".workspace-divider").first();
    const handle = (await divider.boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(0, handle.y + handle.height / 2, { steps: 8 });
    await page.mouse.up();
    const code = panes.first();
    const paneWidth = (await code.boundingBox())!.width;
    if (paneWidth > 245) problems.push(`The narrowest split pane is ${paneWidth.toFixed(1)}px wide`);
    const composer = code.locator(".conv-main .composer");
    await composer.locator(".composer-stop").waitFor();
    problems.push(...(await page.evaluate(composerProblems)).map((problem) => `${paneWidth.toFixed(0)}px pane, stop shown: ${problem}`));
    await composer.locator('input[type="file"]').setInputFiles([
      { name: "greenhouse-north.png", mimeType: "image/png", buffer: tinyPng },
      { name: "greenhouse-south.png", mimeType: "image/png", buffer: tinyPng },
    ]);
    await composer.locator(".att-item").nth(1).waitFor();
    await composer.locator(".composer-send").waitFor();
    problems.push(...(await page.evaluate(composerProblems)).map((problem) => `${paneWidth.toFixed(0)}px pane, two attachments: ${problem}`));
    const header = code.locator(".conversation-header");
    const headerBox = (await header.boundingBox())!;
    for (const part of await header.locator(".agent-threads-header > *, .conversation-header-actions > *").all()) {
      const box = await part.boundingBox();
      if (box !== null && box.x + box.width > headerBox.x + headerBox.width + 0.5) problems.push(`A header control leaves the ${paneWidth.toFixed(0)}px conversation header`);
    }
  } finally {
    await page.close();
  }
  if (problems.length > 0) throw new Error(`Shell rows:\n${problems.join("\n")}`);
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
    if (mode.kind === "check") {
      await checkMobileShell(browser, url, fixture);
      await checkWorkspaceStatus(browser, url);
    }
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
    if (mode.kind === "check") {
      await checkLegacyScheduleProposals(browser, url, fixture);
      process.stdout.write("Legacy schedule proposals confirmed at both widths\n");
      await checkShellRows(browser, url, fixture);
      process.stdout.write("Header rows, topic rows, the board toolbar and the narrow composer passed at 1280px and 1920px\n");
      await checkPanePages(browser, url);
      process.stdout.write("待办 and 流程 passed in every split-pane width at 1280px and 1920px\n");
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
  options: { view: { type: "string", multiple: true }, width: { type: "string" }, out: { type: "string" }, theme: { type: "string" }, "desktop-width": { type: "string" }, "desktop-height": { type: "string" }, "page-dir": { type: "string" }, "minimal-integrations": { type: "boolean" }, "remote-fixture": { type: "boolean" }, help: { type: "boolean" } },
});
const names = Object.keys(views) as ViewName[];
const widths = Object.keys(viewports) as Width[];
const usage = [
  "pnpm layout [--view <name>] [--page-dir <built page dir>]",
  `pnpm screenshot --view <${names.join("|")}> [--width phone|desktop] [--desktop-width <pixels>] [--desktop-height <pixels>] [--out <dir>] [--theme light|dark] [--page-dir <built page dir>] [--minimal-integrations] [--remote-fixture]`,
].join("\n");
const [command] = positionals;
const desktopWidth = values["desktop-width"] === undefined ? undefined : Number(values["desktop-width"]);
const desktopHeight = values["desktop-height"] === undefined ? undefined : Number(values["desktop-height"]);
if (values.help) {
  process.stdout.write(`${usage}\n`);
} else if (command === "check" && positionals.length === 1 && Object.keys(values).every((option) => option === "page-dir" || option === "view") && (values.view ?? []).every((view) => names.includes(view as ViewName))) {
  await run(values.view === undefined ? names : values.view as ViewName[], widths, { kind: "check" }, values["page-dir"]);
} else if (command === "screenshot" && positionals.length === 1 && values.view !== undefined && values.view.every((view) => names.includes(view as ViewName)) && (values.width === undefined || widths.includes(values.width as Width)) && (values.theme === undefined || values.theme === "light" || values.theme === "dark") && (desktopWidth === undefined || Number.isSafeInteger(desktopWidth) && desktopWidth >= 768) && (desktopHeight === undefined || Number.isSafeInteger(desktopHeight) && desktopHeight > 0)) {
  const out = resolve(values.out || process.env.SUPERAGENT2_ARTIFACTS_DIR || ".");
  await mkdir(out, { recursive: true });
  await run(values.view as ViewName[], values.width === undefined ? widths : [values.width as Width], { kind: "screenshot", out, theme: values.theme === "dark" ? "dark" : "light", desktopWidth, desktopHeight }, values["page-dir"], values["minimal-integrations"], values["remote-fixture"]);
} else {
  process.stderr.write(`${usage}\n`);
  process.exitCode = 1;
}
