import { checkComposers } from "./composer-check.js";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { pagePath, type AllowanceReport, type HubFeatures, type PageRoute, settingsSections, type StreamEntry, type ToolEntry, type Turn } from "@super-agent2/protocol";
import { chromium, errors, type Browser, type ElementHandle, type Locator, type Page, type WebSocketRoute } from "playwright";
import { chromiumExecutable } from "./chromium.js";
import { layoutProblems, type LayoutTargets } from "./layout-check.js";
import { finalReply, interimReply, type LayoutFixture } from "./layout-fixture.js";
import { checkReadStates } from "./read-states-check.js";
import { checkComposerButtonsInside, checkComposerKeyboard, showSimulatedKeyboard } from "./keyboard-fixture.js";

const viewports = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } } as const;
type Width = keyof typeof viewports;
const phoneDestinations = ["/code", "/tickets", "/todos", "/flows", "/more", "/remote", "/settings"];
const phoneMenu = ".phone-menu-button:visible";
const phoneDrawer = ".phone-drawer[open]";

async function openPhoneDrawer(page: Page): Promise<Locator> {
  await page.locator(phoneMenu).click();
  const drawer = page.locator(phoneDrawer);
  await drawer.waitFor();
  return drawer;
}

async function navigateFromDrawer(page: Page, path: string): Promise<void> {
  const drawer = await openPhoneDrawer(page);
  await drawer.locator(`.phone-drawer-nav a[href="${path}"]`).click();
  await drawer.waitFor({ state: "hidden" });
}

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
  "primary button": ".composer .composer-action",
};
const conversation = { ...composer, "conversation toolbar": ".conv-toolbar, .conversation-header", "owner bubbles": ".chat-message.msg--me .msg-text", "brain bubbles": ".chat-message.msg--brain .msg-text", "wide image": ".att-image img", "code block": ".markdown-code .scroll-edges-view:has(> pre)", "table": ".markdown-table .scroll-edges-view:has(> table)" };
const canvas = { "workbench canvas": ".wb-canvas", "workbench toolbar": ".wb-toolbar-bar", "workbench actions": ".wb-toolbar button", "ticket cards": ".wb-card" };
const flowBar = { "project dropdown": ".flows-project", "project HUD": ".flows-project-hud" };
const flowPanes = { "flow list": ".flows-list", "flow items": ".flows-item" };
const settingsMenu = { "settings menu": ".settings-page-nav", "settings links": ".settings-modal-nav-item", "close settings": ".settings-page-close" };
const settingsBack = { "settings back link": ".top-back" };
const todoTargets = { "to-do views": ".todo-views a", "quick add": ".todo-content > .todo-composer .composer-editor-surface", "add button": ".todo-composer .composer-send", "to-do rows": ".todo-row", "list management": ".todo-list-manage" };

const previewTimeout = 20_000;

function closedPage(page: Page, error: unknown): boolean {
  return page.isClosed() || error instanceof Error && /disposed|has been closed/i.test(error.message);
}

async function previewStep<T>(description: string, action: Promise<T>, timeout = previewTimeout): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([action, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${timeout} ms`)), timeout);
    })]);
  } catch (error) {
    throw new Error(`${description}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }
}

async function showFile(page: Page, opener: Locator, kind: "html" | "image" | "text"): Promise<void> {
  await opener.click();
  if (kind === "html") {
    const preview = page.frameLocator(".fv-html");
    await preview.locator("h1").waitFor();
    await loadImages(preview.locator("img:not([hidden])"));
  } else {
    const target = page.locator(`.fv-${kind}`);
    await target.waitFor();
    if (kind === "image") await loadImages(target);
  }
}

async function checkHtmlInteractions(page: Page, width: Width): Promise<void> {
  const preview = page.frameLocator(".fv-html");
  const activate = (target: Locator) => width === "phone" ? target.tap() : target.click();
  if (await preview.locator("body").getAttribute("data-preview-script") !== null) throw new Error("The HTML preview ran an inline script");
  if (await preview.locator("#network-image").evaluate((image: HTMLImageElement) => image.decode().then(() => true, () => false))) {
    throw new Error("The HTML preview loaded a network image");
  }
  await activate(preview.getByText("下午", { exact: true }));
  if (await preview.locator("#afternoon[open]").count() !== 1 || await preview.locator("#morning[open]").count() !== 0
    || !await preview.locator("#schedule-status").isVisible()) throw new Error("The HTML preview did not switch the exclusive details and its CSS state");
  await activate(preview.locator('label[for="north"]'));
  if (!await preview.locator("#north").isChecked()) throw new Error("The HTML preview did not check the radio through its label");
  await activate(preview.getByRole("link", { name: "查看维护记录" }));
  if (!await preview.locator("#maintenance:target").isVisible()) throw new Error("The HTML preview did not navigate to the fragment");
}

async function openAggregateOnPhone(page: Page, width: Width): Promise<void> {
  if (width !== "phone") return;
  const all = page.locator('.repository-row[data-project="all"] .repository-row-link');
  await page.locator(".repository-row-link:visible, .conv-main .composer:visible").first().waitFor();
  if (await all.isVisible()) await all.click();
}

async function drawEntriesOnScreen(page: Page): Promise<void> {
  await page.evaluate(async () => {
    let settled: string | null = null;
    for (let frame = 0; frame < 120; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const shown = [...document.querySelectorAll(".stream-item[data-settled], .work-item[data-sized]")]
        .map((item) => ({ item, box: item.getBoundingClientRect() }))
        .filter(({ box }) => box.height > 0 && box.bottom > 0 && box.top < window.innerHeight);
      const drawn = shown.every(({ item }) => item.firstElementChild?.checkVisibility({ contentVisibilityAuto: true }) !== false);
      const places = JSON.stringify(shown.map(({ box }) => [box.top, box.height]));
      if (drawn && places === settled) return;
      settled = drawn ? places : null;
    }
    throw new Error("The entries on screen did not finish drawing");
  });
}

async function applyAnimations(element: Element): Promise<void> {
  for (let frame = 0; frame < 120 && element.getAnimations({ subtree: true }).length > 0; frame += 1) {
    await Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => undefined)));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

async function drawnFontSizes(page: Page, message: ElementHandle<Element>, composer: ElementHandle<Element>) {
  await drawEntriesOnScreen(page);
  const read = (element: Element) => {
    const box = element.getBoundingClientRect();
    return {
      size: parseFloat(getComputedStyle(element).fontSize),
      top: box.top,
      bottom: box.bottom,
      shown: box.height > 0 && box.bottom > 0 && box.top < window.innerHeight && element.checkVisibility({ contentVisibilityAuto: true }),
    };
  };
  await message.evaluate(applyAnimations);
  await composer.evaluate(applyAnimations);
  return [await message.evaluate(read), await composer.evaluate(read)] as const;
}

async function loadImages(images: Locator): Promise<void> {
  await images.evaluateAll((elements) => Promise.all(elements.map(async (element) => {
    if (!(element instanceof HTMLImageElement)) return;
    element.loading = "eager";
    await element.decode();
  })));
}

async function checkAccentWithoutBootstrap(browser: Browser, url: string, fixture: LayoutFixture): Promise<void> {
  const page = await browser.newPage({ viewport: viewports.phone, isMobile: true, hasTouch: true, colorScheme: "dark", serviceWorkers: "block" });
  try {
    await page.route("**/theme.js?*", (route) => route.abort());
    await page.goto(url + "/settings/appearance");
    await page.getByRole("button", { name: "紫", exact: true }).tap();
    const root = await page.evaluate(() => {
      const element = document.documentElement;
      return [element.dataset.accent, ...[
        "--openbot-accent", "--openbot-accent-hover", "--openbot-accent-text",
        "--openbot-accent-soft", "--openbot-accent-strong", "--openbot-text-on-accent",
      ].map((name) => element.style.getPropertyValue(name))];
    });
    const expected = ["purple", "#a07cf0", "#ab8cf2", "#a07cf0", "rgba(160, 124, 240, 0.16)", "rgba(160, 124, 240, 0.34)", "#000000"];
    if (root.some((value, index) => value !== expected[index])) throw new Error(`Appearance settings did not apply the selected accent and derived tokens with /theme.js blocked: ${root.join(", ")}`);

    const bubble = page.locator(".chat-message.msg--me .msg-text").first();
    const bubbleColor = () => bubble.evaluate((element) => getComputedStyle(element).backgroundColor);
    await page.goto(url + pagePath({ view: "code", conversation: fixture.codeTopic }));
    if (await bubbleColor() !== "rgb(160, 124, 240)") throw new Error("The owner's message did not use the selected accent");
    await page.reload();
    if (await bubbleColor() !== "rgb(160, 124, 240)") throw new Error("The selected accent did not survive reload with /theme.js blocked");
  } finally {
    await page.close();
  }
}

async function checkCachedLaunch(browser: Browser, url: string, fixture: LayoutFixture): Promise<void> {
  const context = await browser.newContext({ viewport: viewports.desktop, serviceWorkers: "block" });
  try {
    const address = url + pagePath({ view: "code", conversation: fixture.codeTopic });
    const online = await context.newPage();
    await online.goto(address);
    await online.locator(".chat-message.msg--me .msg-text").first().waitFor({ state: "attached" });
    const stored = () => online.evaluate(async () => {
      const answered = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const database = await answered(indexedDB.open("super-agent.pages"));
      const keys = await answered(database.transaction("records").objectStore("records").getAllKeys());
      database.close();
      return keys.map(String);
    });
    const deadline = Date.now() + 30_000;
    for (;;) {
      const keys = await stored();
      if (keys.some((key) => key.endsWith("\nlist")) && keys.some((key) => key.endsWith(`/${fixture.codeTopic}`))) break;
      if (Date.now() >= deadline) throw new Error("The topic list and open topic were not cached");
      await online.waitForTimeout(100);
    }
    await online.close();

    const stalled = await context.newPage();
    await stalled.routeWebSocket("**/ws", () => undefined);
    await stalled.route("**/api/**", () => undefined);
    await stalled.goto(address);
    await stalled.locator(".chat-message.msg--me .msg-text").first().waitFor({ state: "attached" });
    await stalled.locator(".topic-picker-button:visible").first().click();
    await stalled.locator(`.topic-picker[open] .topic-row-link[href*="/${fixture.codeTopic}"]`).waitFor();
  } finally {
    await context.close();
  }
}

async function checkStalePage(browser: Browser, url: string, fixture: LayoutFixture): Promise<void> {
  const post = async (path: string, body: unknown): Promise<unknown> => {
    const response = await fetch(url + path, { method: "POST", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`POST ${path} failed with HTTP ${response.status}: ${await response.text()}`);
    return response.json();
  };
  const topic = pagePath({ view: "code", conversation: fixture.codeTopic });
  const open = async (width: Width, path: string) => {
    const page = await browser.newPage({ viewport: viewports[width], isMobile: width === "phone", hasTouch: width === "phone", reducedMotion: "reduce", locale: "zh-CN", serviceWorkers: "block" });
    page.setDefaultTimeout(30_000);
    const link = { silent: false, offline: false, sockets: 0, drop: () => {} };
    await page.routeWebSocket("**/ws", (socket) => {
      link.sockets += 1;
      if (link.offline) return void socket.close();
      const own = link.sockets;
      const passes = () => own > 1 || !link.silent;
      const server = socket.connectToServer();
      link.drop = () => void socket.close();
      socket.onMessage((message) => { if (passes()) server.send(message); });
      server.onMessage((message) => {
        if (passes()) socket.send(message);
      });
    });
    await page.route("**/api/**", (route) => link.offline ? route.abort() : route.fallback());
    await page.goto(url + path);
    await page.evaluate(() => { document.documentElement.dataset["opened"] = "once"; });
    const reloaded = () => page.evaluate(() => document.documentElement.dataset["opened"] !== "once");
    return { page, link, reloaded };
  };
  const notice = (page: Page, kind: string) => page.locator(`.page-notice[data-kind="${kind}"]`);
  const within = async (page: Page, width: Width, targets: LayoutTargets) => {
    const problems = await checkLayout(page, width, targets);
    if (problems.length > 0) throw new Error(`Page notice at ${width}: ${problems.join("; ")}`);
  };
  const editor = (page: Page) => page.locator(".composer textarea:visible").first();

  const replacesSilentConnection = async () => {
    const slept = await open("phone", topic);
    try {
      await slept.page.locator(".chat-message.msg--me .msg-text").first().waitFor();
      slept.link.silent = true;
      await post(`/api/conversations/${fixture.codeTopic}/messages`, { text: "唤醒后的消息", attachments: [] });
      await slept.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await slept.page.locator(".chat-message.msg--me .msg-text", { hasText: "唤醒后的消息" }).waitFor();
      if (slept.link.sockets < 2 || await slept.reloaded()) throw new Error("A silent connection was not replaced in place");
    } finally {
      await slept.page.close();
    }
  };

  const namesExpiredSignIn = async () => {
    for (const width of ["phone", "desktop"] as const) {
      const { page, reloaded } = await open(width, topic);
      try {
        await editor(page).fill("还没写完的草稿");
        await page.route("https://access.example/**", (route) => route.abort());
        await page.route("**/api/**", (route) => route.fulfill({ status: 302, headers: { location: "https://access.example/login" } }));
        await page.locator(".composer-send:visible").first().click();
        await notice(page, "expired").waitFor();
        await within(page, width, { "sign-in button": ".page-notice button", composer: ".composer" });
        if (await editor(page).inputValue() !== "还没写完的草稿" || await reloaded()) throw new Error(`The expired sign-in lost the draft at ${width}`);
        await Promise.all([page.waitForRequest((request) => request.isNavigationRequest() && new URL(request.url()).searchParams.get("sign-in") === "1"), notice(page, "expired").locator("button").click()]);
      } finally {
        await page.close();
      }
    }
  };

  const catchesUpFlows = async () => {
    const definition = (title: string) => ({ title, graph: { nodes: [{ id: "start", kind: "trigger", title: "开始", trigger: { type: "manual" } }], edges: [] } });
    const { flow } = await post("/api/flows", { project: null, definition: definition("断线测试") }) as { flow: { id: string } };
    const missed = await open("desktop", `/flows?flow=${flow.id}`);
    try {
      const revision = (number: number) => missed.page.getByRole("button", { name: `确认修订 ${number}`, exact: true });
      await revision(1).waitFor();
      missed.link.offline = true;
      missed.link.drop();
      await notice(missed.page, "lost").waitFor();
      await within(missed.page, "desktop", { "connection notice": ".page-notice" });
      await post(`/api/flows/${flow.id}/revisions`, { definition: definition("断线期间的修改"), basedOn: 1 });
      if (await revision(2).isVisible()) throw new Error("The disconnected flow page already shows the new revision");
      missed.link.offline = false;
      await missed.page.evaluate(() => window.dispatchEvent(new Event("online")));
      await revision(2).waitFor();
      if (await missed.reloaded()) throw new Error("The flow page reloaded instead of catching up");
    } finally {
      await missed.page.close();
    }
  };

  const keepsTransferPlace = async () => {
    for (let entry = 1; entry <= 105; entry += 1) {
      await post("/api/transfer", { text: `互传记录 ${entry}`, files: [], device: "desktop" });
    }
    const transfer = await open("phone", pagePath({ view: "transfer" }));
    try {
      const { page } = transfer;
      const entries = page.locator(".conv--transfer [data-seq]");
      await entries.nth(49).waitFor();
      await page.locator(".conv--transfer .stream-older").click();
      await entries.nth(99).waitFor();
      const place = () => page.evaluate(() => {
        const stream = document.querySelector(".conv--transfer .stream")!;
        const edge = stream.getBoundingClientRect().top;
        const first = [...stream.querySelectorAll<HTMLElement>("[data-seq]")].find((entry) => entry.getBoundingClientRect().bottom > edge)!;
        return { seq: first.dataset["seq"], top: Math.round(first.getBoundingClientRect().top - edge) };
      });
      await entries.nth(52).evaluate((entry) => entry.scrollIntoView({ block: "start" }));
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const before = await place();
      await post("/api/transfer", { text: "刚到的互传", files: [], device: "desktop" });
      await entries.filter({ hasText: "刚到的互传" }).waitFor({ state: "attached" });
      const after = await place();
      if (await entries.count() !== 101 || after.seq !== before.seq || Math.abs(after.top - before.top) > 1) {
        throw new Error(`A new transfer entry moved the list from ${JSON.stringify(before)} to ${JSON.stringify(after)} with ${await entries.count()} entries`);
      }
    } finally {
      await transfer.page.close();
    }
  };

  const refreshesForNewBuild = async () => {
    const newer = (page: Page) => page.route("**/api/session", (route) => route.fulfill({ json: { build: "0123456789abcdef" } }));
    const connectAgain = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("online")));
    const idle = await open("phone", topic);
    try {
      await editor(idle.page).waitFor();
      await newer(idle.page);
      await Promise.all([idle.page.waitForEvent("load"), connectAgain(idle.page)]);
      await notice(idle.page, "updated").waitFor();
    } finally {
      await idle.page.close();
    }
    for (const width of ["phone", "desktop"] as const) {
      const { page, reloaded } = await open(width, topic);
      try {
        await editor(page).fill("还没写完的草稿");
        await newer(page);
        await connectAgain(page);
        await notice(page, "updated").waitFor();
        await within(page, width, { "refresh button": ".page-notice button", composer: ".composer" });
        if (await reloaded() || await editor(page).inputValue() !== "还没写完的草稿") throw new Error(`A new build interrupted the draft at ${width}`);
        await Promise.all([page.waitForEvent("load"), notice(page, "updated").locator("button").click()]);
        if (await editor(page).inputValue() !== "还没写完的草稿") throw new Error(`The draft did not survive the refresh at ${width}`);
      } finally {
        await page.close();
      }
    }
  };

  await replacesSilentConnection();
  await namesExpiredSignIn();
  await catchesUpFlows();
  await keepsTransferPlace();
  await refreshesForNewBuild();
}

async function checkRepositoryMenu(page: Page): Promise<void> {
  await page.locator(".project-select-menu .project-select-list [role=menuitemradio]").nth(29).waitFor({ timeout: 20_000 }).catch(() => undefined);
  const problem = await page.evaluate(() => {
    const menu = document.querySelector<HTMLElement>(".project-select-menu")!;
    const list = menu.querySelector<HTMLElement>(".project-select-list")!;
    const options = [...list.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    const fixed = [...menu.querySelectorAll<HTMLElement>(':scope > [role="menuitemradio"]')].map((option) => option.textContent);
    if (options.length < 30) return `Repository menu fixture needs 30 options, found ${options.length}`;
    if (fixed.join("|") !== "全部|日常") return `Repository menu does not start with All and Daily: ${fixed.join(", ")}`;
    if (options.some((option) => option.getBoundingClientRect().height < 24)) return "Repository menu options are squashed below their line height";
    if (list.scrollHeight <= list.clientHeight) return "Repository menu options do not scroll inside their bounded list";
    if (document.activeElement !== menu.querySelector("[data-menu-search]")) return "The long repository menu does not focus its search";
    const box = menu.getBoundingClientRect();
    if (box.left < 0 || box.right > innerWidth || box.bottom > innerHeight) return "Repository menu leaves the viewport";
    return "";
  });
  if (problem !== "") throw new Error(problem);
}

async function renderFlowList(scope: Page | Locator): Promise<void> {
  const list = scope.locator(".flows-list");
  await list.locator(".flows-item").first().waitFor({ state: "attached" });
  await list.screenshot();
}

async function checkFlowDraft(page: Page): Promise<void> {
  const field = page.locator('.flow-node[data-node="analyze"] textarea.flow-node-content');
  const original = await field.inputValue();
  const draft = original + " Include the weekly totals.";
  await field.fill(draft);
  await page.locator(".flows-item", { hasText: "苗床浇水提醒" }).click();
  await field.waitFor({ state: "detached" });
  await page.locator(".flows-item", { hasText: "温室巡检周报" }).click();
  const restored = page.locator(".flows-status").getByText("已恢复未保存的草稿");
  await restored.waitFor();
  if (await field.inputValue() !== draft) throw new Error("Switching flows lost the draft");
  await page.reload();
  await restored.waitFor();
  if (await field.inputValue() !== draft) throw new Error("Reloading lost the flow draft");
  await page.locator(".flows-status").getByRole("button", { name: "放弃草稿" }).click();
  await restored.waitFor({ state: "detached" });
  if (await field.inputValue() !== original) throw new Error("Discard did not restore the saved flow");
}

async function checkQuestionDraft(page: Page, url: string, fixture: LayoutFixture): Promise<void> {
  const board = page.url();
  const conversation = url + pagePath({ view: "code", conversation: fixture.codeTopic });
  await page.goto(conversation);
  const card = page.locator(".stream .question-card").filter({ hasText: "下一步核对哪份记录？" });
  const note = "Compare both weeks";
  await card.getByRole("radio", { name: "归档记录" }).check();
  await card.getByRole("textbox").fill(note);
  await page.goto(url + pagePath({ view: "flows" }));
  await page.locator(".flows-list").waitFor();
  await page.goto(conversation);
  const verify = async (target: Locator) => {
    if (await target.getByRole("textbox").inputValue() !== note || !await target.getByRole("radio", { name: "归档记录" }).isChecked()) {
      throw new Error("The question lost its note or selection");
    }
  };
  await verify(card);
  const id = await card.evaluate((element) => element.closest("[data-entry]")?.getAttribute("data-entry"));
  await card.getByRole("link").click();
  const selector = `.wb-question[data-card="question:${id}"]`;
  await page.locator(selector).waitFor();
  await verify(page.locator(selector));
  await page.goto(board);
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
  if (!await list.isVisible() || !await side.isVisible()) throw new Error("The flow list and conversation must remain visible beside the canvas");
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
  await page.locator('.flows-head [role="tab"][aria-selected="true"]').filter({ hasText: "温室巡检周报" }).waitFor();
  const sourceSelector = '.flow-handle[data-node="analyze"][data-side="output"][data-port="summary"]';
  const source = canvas.locator(sourceSelector);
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

  await page.locator(".flows-activity-button").click();
  await page.locator(".flows-activity .flows-approval").waitFor();
  await page.locator(".flows-activity .flows-revision").first().waitFor();
  await page.keyboard.press("Escape");
  await side.locator(".flows-topic .composer").waitFor();
  await canvas.locator('.flow-node[data-node="analyze"] .flow-node-head').click();
  const editor = canvas.locator('.flow-node.is-selected textarea.flow-node-content');
  const original = await editor.inputValue();
  const height = await editor.evaluate((element) => element.clientHeight);
  await editor.fill(Array(12).fill(original).join("\n"));
  if (await editor.evaluate((element) => element.clientHeight) <= height) throw new Error("Editing a multiline prompt did not grow the node");
  const wire = canvas.locator('.flow-edge').filter({ has: page.locator("title", { hasText: "summary" }) }).first().locator(".flow-edge-line");
  const { at, handle } = await wire.evaluate(async (line: SVGPathElement, selector) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const point = line.getPointAtLength(0).matrixTransform(line.getScreenCTM()!);
    const box = line.closest(".flows-board")?.querySelector(selector)?.getBoundingClientRect();
    return { at: { x: point.x, y: point.y }, handle: box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null };
  }, sourceSelector);
  if (!handle || Math.hypot(at.x - handle.x, at.y - handle.y) > 1) throw new Error(`The resized node's wire missed its output handle: ${JSON.stringify({ at, handle })}`);
  await editor.fill(original);
  if (await editor.evaluate((element) => element.clientHeight) !== height) throw new Error("Shortening the prompt did not shrink the node");
  if ((await canvas.boundingBox())!.width !== before!.width) throw new Error("Editing a node resized the canvas");
  await editor.press("Escape");
  const viewport = canvas.locator(".flow-viewport");
  const blank = await viewport.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    for (let y = rect.top + 16; y < rect.bottom; y += 20) {
      for (let x = rect.left + 16; x < rect.right; x += 20) {
        if (document.elementFromPoint(x, y) === element) return { x, y };
      }
    }
    throw new Error("No empty canvas point for placing a node");
  });
  await page.mouse.dblclick(blank.x, blank.y);
  const search = canvas.getByRole("combobox", { name: "添加节点" });
  await search.fill("运行设置");
  await search.press("Enter");
  await canvas.locator(".flow-node.is-selected .flow-parameters").waitFor();
  await viewport.press("Control+z");
  await canvas.locator(".flow-node.is-selected").waitFor({ state: "detached" });
  const onWire = await canvas.locator(".flow-edge-hit").evaluateAll((paths) => {
    for (const wire of paths as SVGPathElement[]) {
      const matrix = wire.getScreenCTM()!;
      for (const fraction of [0.5, 0.35, 0.65]) {
        const spot = wire.getPointAtLength(wire.getTotalLength() * fraction).matrixTransform(matrix);
        if (document.elementFromPoint(spot.x, spot.y) === wire) {
          return { x: spot.x, y: spot.y, edge: wire.parentElement!.getAttribute("data-edge"), edgeCount: paths.length };
        }
      }
    }
    throw new Error("No visible wire to split");
  });
  await page.mouse.dblclick(onWire.x, onWire.y);
  const relay = canvas.locator(".flow-node--relay.is-selected");
  await page.waitForFunction((expected) => {
    const board = document.querySelector(".flows-board");
    return board?.querySelector(".flow-node--relay.is-selected") && board.querySelectorAll(".flow-edge").length === expected;
  }, onWire.edgeCount + 1).catch((error: unknown) => { if (!(error instanceof errors.TimeoutError)) throw error; });
  const { center, edgesAfter, scale } = await canvas.evaluate(async (board) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const dot = board.querySelector(".flow-node--relay.is-selected")?.getBoundingClientRect();
    const surface = board.querySelector(".flow-surface")!;
    return {
      center: dot ? { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 } : null,
      edgesAfter: board.querySelectorAll(".flow-edge").length,
      scale: new DOMMatrixReadOnly(getComputedStyle(surface).transform).a,
    };
  });
  const pointer = { x: onWire.x, y: onWire.y };
  const distance = center && Math.hypot(center.x - pointer.x, center.y - pointer.y);
  if (!center || distance === null || distance > 2 || edgesAfter !== onWire.edgeCount + 1) {
    throw new Error(`The relay did not split the clicked wire at the pointer: ${JSON.stringify({ pointer, center, distance, edgesBefore: onWire.edgeCount, edgesAfter, scale })}`);
  }
  const dot = relay.locator(".flow-relay-dot");
  await dot.hover();
  await page.mouse.down();
  const target = await canvas.locator(`.flow-edge[data-edge="${onWire.edge}"] .flow-edge-line`).evaluate((line: SVGPathElement) => {
    const source = line.getPointAtLength(0);
    const input = line.getPointAtLength(line.getTotalLength());
    const matrix = line.getScreenCTM()!;
    const box = line.closest(".flows-board")!.querySelector(".flow-node--relay.is-selected")!.getBoundingClientRect();
    return { x: box.x + box.width / 2 + 12, y: box.y + box.height / 2 + (source.y - input.y) * matrix.d + 1 };
  });
  await page.mouse.move(target.x, target.y);
  await canvas.locator(".flow-snap-guide").first().waitFor({ state: "attached" });
  await page.keyboard.down("Alt");
  await canvas.locator(".flow-snap-guide").first().waitFor({ state: "detached" });
  await page.keyboard.up("Alt");
  await canvas.locator(".flow-snap-guide").first().waitFor({ state: "attached" });
  await page.mouse.up();
  await viewport.press("Delete");
  await relay.waitFor({ state: "detached" });
  if (await edges.count() !== onWire.edgeCount) throw new Error("Deleting the relay did not restore its wire");
  const project = await page.locator(".flows-project").getAttribute("title");
  const selected = new URL(page.url()).searchParams.get("flow");
  await page.locator('.side a[title="工单"]').click();
  await expectProject(page, undefined);
  await pickProject(page, null);
  await page.locator('.side a[title="流程"]').click();
  await expectProject(page, project, ".flows-project");
  await page.reload();
  await page.locator(".flows-chat .composer").waitFor();
  if (new URL(page.url()).searchParams.get("flow") !== selected) throw new Error("Reload lost the selected flow");
  await expectProject(page, project, ".flows-project");
  await pickProject(page, null, ".flows-project");
  await page.reload();
  await expectProject(page, null, ".flows-project");
  if (new URL(page.url()).searchParams.get("flow") !== selected) throw new Error("Filtering the list closed the selected flow");
  await pickProject(page, undefined, ".flows-project");
  await page.locator('.side a[title="工单"]').click();
  await expectProject(page, null);
  await page.locator('.side a[title="流程"]').click();
  await expectProject(page, undefined, ".flows-project");
  for (const side of ["调整流程列表宽度", "调整对话面板宽度"]) {
    const divider = page.getByRole("separator", { name: side });
    const width = Number(await divider.getAttribute("aria-valuenow"));
    const waitForWidth = (expected: number) => page.waitForFunction(({ side, expected }) => {
      const divider = [...document.querySelectorAll('[role="separator"]')].find((item) => item.getAttribute("aria-label") === side);
      const pane = document.getElementById(divider?.getAttribute("aria-controls") ?? "");
      return pane?.getBoundingClientRect().width === expected;
    }, { side, expected });
    await divider.press("ArrowRight");
    await page.reload();
    await waitForWidth(width + 24);
    await divider.dblclick();
    await waitForWidth(width);
  }
  await checkFlowResize(page);
}

async function checkFlowResize(page: Page): Promise<void> {
  const divider = page.getByRole("separator", { name: "调整对话面板宽度" });
  const listDivider = page.getByRole("separator", { name: "调整流程列表宽度" });
  await divider.hover();
  const handle = (await divider.boundingBox())!;
  const chat = page.locator(".flows-chat");
  const canvas = page.locator(".flows-canvas");
  const waitForChatWidth = (width: number) => page.waitForFunction((expected) => document.querySelector(".flows-chat")?.getBoundingClientRect().width === expected, width);
  const initial = (await chat.boundingBox())!;
  const board = (await canvas.boundingBox())!;
  const target = board.x + board.width - 100;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(handle.x + handle.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(target, y, { steps: 8 });
  const limit = Number(await divider.getAttribute("aria-valuemax"));
  await waitForChatWidth(limit);
  if (limit <= Math.max(480, (await page.locator(".flows").boundingBox())!.width * 0.35)) throw new Error(`The flow conversation drag still stops at ${limit}px`);
  const narrowCanvas = (await canvas.boundingBox())!.width;
  if (narrowCanvas < 320 || narrowCanvas >= 321) throw new Error(`Dragging the flow conversation leaves ${narrowCanvas}px for the canvas`);
  await page.mouse.up();
  await listDivider.press("ArrowRight");
  await waitForChatWidth(limit - 24);
  if ((await canvas.boundingBox())!.width !== narrowCanvas) throw new Error("Widening the flow list must respect the canvas minimum");
  await listDivider.press("ArrowLeft");
  await page.reload();
  await waitForChatWidth(limit);
  await divider.press("Home");
  await waitForChatWidth(200);
  await divider.dblclick();
  await waitForChatWidth(initial.width);
}

async function checkFlowPanes(page: Page, width: Width): Promise<void> {
  if (width === "desktop") await page.locator(".flows-chat .composer").waitFor();
  const problem = await page.evaluate((phone) => {
    const shown = (selector: string) => (document.querySelector(selector)?.getClientRects().length ?? 0) > 0;
    for (const selector of [".flows-list", ".flows-list .flows-item"]) if (!shown(selector)) return `${selector} is hidden`;
    if (phone) {
      if (shown(".flows-chat")) return "Phone mode should show the read-only list";
      if (!shown(".flows-readonly")) return "The read-only note is hidden on a phone";
      return "";
    }
    if (!shown(".flows-canvas-empty")) return "The canvas empty state is hidden";
    if (!shown(".flows-chat .composer")) return "The project conversation is hidden without a selected flow";
    if (shown(".flows-chat .flows-empty")) return "The conversation shows its empty state although the project conversation is open";
    const [list, chat, canvas, tabs, divider] = [".flows-list", ".flows-chat", ".flows-canvas", ".flows-head", ".flows-chat-divider"]
      .map((selector) => document.querySelector(selector)!.getBoundingClientRect());
    if (list!.right > chat!.left + 1 || chat!.right > canvas!.left + 1) return "Flow panes must run left to right in list, conversation, canvas order";
    if (Math.abs(tabs!.left - canvas!.left) > 1 || Math.abs(tabs!.right - canvas!.right) > 1) return "Flow tabs must sit above the canvas";
    if (Math.abs(divider!.left + divider!.width / 2 - chat!.right) > 1) return "The conversation divider must sit on the right edge of the conversation";
    return "";
  }, width === "phone");
  if (problem !== "") throw new Error(problem);
}

async function checkBatches(page: Page, width: Width): Promise<void> {
  const row = page.locator(".batch-row").first();
  const detail = page.locator(".batch-detail");
  if (await row.locator(".batch-meter i").count() !== 7 || await row.locator('[data-filled="true"]').count() !== 2 || !(await row.innerText()).includes("2 / 7")) throw new Error("Expected two of seven issues integrated");
  if (width === "phone") {
    if (await detail.count()) throw new Error("Phone lanes must start collapsed");
    await row.click();
  }
  await detail.waitFor();
  const box = (await detail.boundingBox())!;
  const header = (await row.boundingBox())!;
  if (width === "phone" ? box.y < header.y + header.height - 1 : box.x < header.x + header.width) throw new Error("Batch detail does not follow the selected row");
  if (await detail.locator(".batch-lane").count() !== 4 || await detail.locator(".batch-chip[data-state]").count() !== 7) throw new Error("Missing lanes or issues");
  for (const label of ["等第 2 线", "后加", "卡住", "移至下一批"]) if (!(await detail.innerText()).includes(label)) throw new Error(`Missing batch state ${label}`);
  if (await detail.locator(".batch-lane[data-state=merged] .batch-move").count()) throw new Error("Integrated lanes cannot move");
  await page.locator(".batch-row").nth(1).click();
  if (await detail.locator(".batch-lane").count() === 4) throw new Error("Batch selection did not change");
  if (width === "phone") {
    await page.locator(".batch-row").nth(1).click();
    await detail.waitFor({ state: "detached" });
  }
}

function projectTitle(repository: string | null | undefined): string {
  return repository === undefined ? "全部" : repository === null ? "日常" : repository;
}

async function pickProject(scope: Page | Locator, repository: string | null | undefined, trigger = ".wb-project"): Promise<void> {
  const page = "page" in scope ? scope.page() : scope;
  const value = repository === undefined ? "all" : repository === null ? "daily" : repository;
  await scope.locator(trigger).click();
  const menu = page.locator(".project-select-menu");
  await menu.locator(`[role="menuitemradio"][data-value="${value}"]`).click();
  await menu.waitFor({ state: "detached" });
  await scope.locator(`${trigger}[title="${projectTitle(repository)}"]`).waitFor();
}

async function pickFlowProject(scope: Page | Locator, name: string): Promise<void> {
  const page = "page" in scope ? scope.page() : scope;
  const trigger = scope.locator(".flows-project");
  await trigger.click();
  const menu = page.locator(".project-select-menu");
  await menu.locator('[role="menuitemradio"]').filter({ hasText: name }).first().click();
  await menu.waitFor({ state: "detached" });
  await trigger.filter({ hasText: name }).waitFor();
  await renderFlowList(scope);
}

async function expectProject(scope: Page | Locator, repository: string | null | undefined, trigger = ".wb-project"): Promise<void> {
  const actual = await scope.locator(trigger).getAttribute("title");
  if (actual !== projectTitle(repository)) throw new Error(`Expected the ${trigger} dropdown on ${projectTitle(repository)}, got ${actual}`);
}

function panePages(page: Page): Promise<(string | null)[]> {
  return page.locator(".workspace-pane").evaluateAll((panes) => panes.map((pane) => {
    const content = pane.querySelector(".workspace-content");
    if (content === null) return null;
    const pages = [[".fv", "preview"], [".flows", "flows"], [".conv--transfer", "transfer"], [".wb-canvas", "tickets"], [".todos-page", "todos"], [".conv", "code"]] as const;
    return pages.find(([selector]) => content.querySelector(selector) !== null)?.[1] ?? "other";
  }));
}

async function expectPages(page: Page, expected: readonly (string | null)[]): Promise<void> {
  try {
    await page.waitForFunction((wanted) => {
      const shown = [...document.querySelectorAll(".workspace-pane")].map((pane) => {
        const content = pane.querySelector(".workspace-content");
        if (content === null) return null;
        const pages = [[".fv", "preview"], [".flows", "flows"], [".conv--transfer", "transfer"], [".wb-canvas", "tickets"], [".todos-page", "todos"], [".conv", "code"]] as const;
        return pages.find(([selector]) => content.querySelector(selector) !== null)?.[1] ?? "other";
      });
      return JSON.stringify(shown) === JSON.stringify(wanted);
    }, expected);
  } catch {
    throw new Error(`Expected panes ${JSON.stringify(expected)}, got ${JSON.stringify(await panePages(page))}`);
  }
}

async function expectRail(page: Page, current: string, shown: readonly string[]): Promise<void> {
  const state = await page.locator(".side a").evaluateAll((links) => ({
    current: links.filter((link) => link.getAttribute("aria-current") === "page").map((link) => new URL((link as HTMLAnchorElement).href).pathname),
    shown: links.filter((link) => link.hasAttribute("data-shown")).map((link) => new URL((link as HTMLAnchorElement).href).pathname).sort(),
  }));
  if (state.current.join() !== current || state.shown.join() !== [...shown].sort().join()) throw new Error(`Expected the rail to mark ${current} and show ${shown.join(", ")}, got ${JSON.stringify(state)}`);
}

async function showLinkedWorkbench(page: Page): Promise<void> {
  await pickProject(page, "demo/garden-notes");
  await page.locator(".conv .composer").waitFor();
}

async function showBoardCard(page: Page, selector: string): Promise<void> {
  const card = page.locator(selector).first();
  await card.waitFor({ state: "attached" });
  const key = await card.getAttribute("data-card");
  if (key && !await card.isVisible()) {
    const trigger = page.locator(`.board-need[data-key="${key}"]`);
    const folded = page.locator('.board-toggle[aria-expanded="false"]');
    const deadline = Date.now() + 20_000;
    do {
      if (await folded.count()) await folded.click();
    } while (!await trigger.click({ timeout: 1_000 }).then(() => true, () => false) && Date.now() < deadline);
  }
  await card.waitFor();
  await card.evaluate((element) => element.scrollIntoView({ block: "start", inline: "nearest" }));
}

const flowApproval = '[data-card^="approval:"]:has(.flows-approval-images)';

async function showFlowApproval(page: Page): Promise<void> {
  await showBoardCard(page, flowApproval);
  await loadImages(page.locator(`${flowApproval} .flows-approval-images img`));
  await page.locator(flowApproval).evaluate((card) => card.scrollIntoView({ block: "center" }));
}

async function checkWaitingRows(page: Page, width: Width): Promise<void> {
  const rows = page.locator(".board-need");
  await rows.first().waitFor();
  if (await rows.count() !== 3 || await rows.first().getAttribute("data-kind") !== "hold") throw new Error("The folded list does not start with the held command");
  await page.locator(".board-toggle").click();
  const kinds = await rows.evaluateAll((items) => items.map((item) => item.getAttribute("data-kind")));
  if (kinds.filter((kind) => kind === "approval").length !== 2) throw new Error(`Expected a flow and an adoption approval: ${kinds.join(", ")}`);
  const drawer = width === "phone" ? await openPhoneDrawer(page) : undefined;
  const badge = await page.locator(drawer ? `${phoneDrawer} a[href="/tickets"] .phone-drawer-badge` : '.side a[href="/tickets"] .rail-badge').textContent();
  if (badge !== String(kinds.length)) throw new Error(`The menu shows ${badge} for ${kinds.length} waiting rows`);
  if (drawer) {
    await drawer.locator(".phone-drawer-close").click();
    await drawer.waitFor({ state: "hidden" });
  }
  await page.locator(".board-toggle").click();
}

async function dragSelection(page: Page, width: Width, start: { x: number; y: number }, end: { x: number; y: number }, hold?: Locator) {
  if (width === "phone") {
    const touch = await page.context().newCDPSession(page);
    try {
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
      await hold?.waitFor();
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [end] });
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } finally { await touch.detach(); }
  } else {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 5 });
    await page.mouse.up();
  }
}

async function drawAnnotation(page: Page, width: Width, tool: string, from: [number, number], to: [number, number], note: string) {
  await page.locator(".ann-tools").getByRole("button", { name: tool, exact: true }).click();
  const canvas = page.locator(".ann-photo canvas");
  await canvas.waitFor();
  const rect = (await canvas.boundingBox())!;
  const start = { x: rect.x + from[0] * rect.width, y: rect.y + from[1] * rect.height };
  const end = { x: rect.x + to[0] * rect.width, y: rect.y + to[1] * rect.height };
  await dragSelection(page, width, start, end);
  await page.locator(".ann-note textarea").fill(note);
}

async function showAnnotation(page: Page, width: Width, fixture?: LayoutFixture) {
  await page.locator(".conv-main .msg-text").first().waitFor();
  const image = await page.locator(".conv-main").screenshot();
  await page.locator('.conv-main .composer input[type="file"]').setInputFiles({ name: "conversation.png", mimeType: "image/png", buffer: image });
  await page.locator(".ann-chip:enabled").click();
  await drawAnnotation(page, width, "框", [.08, .05], [.82, .16], "标题和正文之间多留一点空间");
  await page.locator(".ann-note button[type=submit]").click();
  await drawAnnotation(page, width, "箭头", [.28, .8], [.73, .65], "这里的文字再大一点");
  if (fixture) {
    await page.locator(".ann-note button[type=submit]").click();
    await page.locator(".ann-tools .ann-primary").click();
    await page.locator(".ann-dialog").waitFor({ state: "detached" });
    await previewPicks(page, width, fixture);
    await page.locator(".ann-note button[type=submit]").click();
    await page.locator(".pick-tools .ann-primary").click();
    await page.locator(".fv-close:visible, .fv-dismiss:visible").first().click();
    await page.reload();
    await page.locator(".ann-pill").click();
    if (await page.locator(".ann-groups section").count() !== 2 || await page.locator(".ann-row").count() !== 4) {
      throw new Error("The restored tray must include both images and page selections");
    }
  }
}

async function pickTarget(page: Page, width: Width, target: Locator) {
  if (width === "phone") await target.tap();
  else await target.hover();
  await page.locator(".pick-label").waitFor();
  if (width === "phone") await page.locator(".pick-label button").tap();
  else await target.click();
  await page.locator(".pick-overlay .ann-note textarea").waitFor();
}

async function previewPicks(page: Page, width: Width, fixture: LayoutFixture) {
  await showFile(page, page.locator(".stream .msg-files a[download]").filter({ hasText: fixture.deliveredPreview.html }), "html");
  const frame = page.frameLocator(".fv-html");
  await page.locator(".pick-launch").click();
  await pickTarget(page, width, frame.locator("h1"));
  await page.locator(".ann-note textarea").fill("标题字号再大一点");
  await page.locator(".ann-note button[type=submit]").click();
  await pickTarget(page, width, frame.getByRole("link"));
  if (await frame.locator(":target").count()) throw new Error("Picking followed a preview link");
  await page.locator(".ann-note").getByText("取消", { exact: true }).click();
  await page.locator(".pick-tools").getByText("框选区域", { exact: true }).click();
  const rect = (await frame.locator("#maintenance").boundingBox())!;
  const start = { x: rect.x + 8, y: rect.y + 6 };
  await dragSelection(page, width, start, { x: start.x + Math.min(rect.width - 20, 210), y: start.y + 46 });
  await page.locator(".ann-note textarea").fill("这段维护记录需要分行");
}

function modelView(step: "pill" | "effort" | "models", model = "GPT-6.3 Astra"): View {
  return {
    route: { view: "conversations", conversation: null, scope: { kind: "daily" } },
    ready: step === "pill" ? ".brain-pill" : step === "effort" ? ".brain-levels" : ".brain-model-options",
    targets: { ...composer, "brain choice": ".brain-pill", ...(step === "pill" ? {} : { "model popover": ".brain-picker" }) },
    prepare: async (page, width) => {
      await openAggregateOnPhone(page, width);
      await page.locator(".brain-pill").click();
      await page.locator(".brain-model-name").click();
      await page.locator(".brain-model-options button").filter({ hasText: model }).click();
      if (step === "pill") await page.keyboard.press("Escape");
      if (step === "models") await page.locator(".brain-model-name").click();
    },
  };
}

const views = {
  "brain-pill": modelView("pill"),
  "brain-effort": modelView("effort"),
  "brain-effort-claude": modelView("effort", "Opus 5.6"),
  "brain-models": modelView("models"),
  "page-element": {
    route: ({ codeTopic }) => ({ view: "code", conversation: codeTopic }),
    ready: ".pick-label",
    targets: { "element outline": ".pick-outline", "element label": ".pick-label", "picker toolbar": ".pick-tools" },
    prepare: async (page, width, { deliveredPreview }) => {
      await showFile(page, page.locator(".stream .msg-files a[download]").filter({ hasText: deliveredPreview.html }), "html");
      const frame = page.frameLocator(".fv-html");
      await page.locator(".pick-launch").click();
      await pickTarget(page, width, frame.locator("h1"));
      await page.locator(".ann-note textarea").fill("标题字号再大一点");
      await page.locator(".ann-note button[type=submit]").click();
      const next = frame.getByRole("link");
      if (width === "phone") await next.tap();
      else await next.hover();
    },
  },
  "preview-region": {
    route: ({ codeTopic }) => ({ view: "code", conversation: codeTopic }),
    ready: ".pick-overlay .ann-note",
    targets: { "selected heading": ".pick-pin", "region": ".pick-outline", "region note": ".pick-overlay .ann-note" },
    prepare: previewPicks,
  },
  "image-annotation": {
    route: ({ codeTopic }) => ({ view: "code", conversation: codeTopic }),
    ready: ".ann-note textarea",
    targets: { "drawing surface": ".ann-photo canvas", "drawing tools": ".ann-tools", "annotation note": ".ann-note" },
    prepare: (page, width) => showAnnotation(page, width),
  },
  "annotation-tray": {
    route: ({ codeTopic }) => ({ view: "code", conversation: codeTopic }),
    ready: ".ann-sheet .ann-row",
    targets: { "annotation sheet": ".ann-sheet", "annotation rows": ".ann-row" },
    prepare: showAnnotation,
  },
  code: {
    route: { view: "home" },
    ready: ".msg-text table",
    targets: conversation,
    desktop: { "default ticket board": ".workspace-pane:nth-child(2) .wb-canvas", "repository list": ".repository-browser", "repository tabs": ".conversation-header .repository-tabs", "topic picker": ".topic-picker-button" },
    prepare: openAggregateOnPhone,
  },
  daily: {
    route: { view: "conversations", conversation: null, scope: { kind: "daily" } },
    ready: ".msg-text table",
    targets: conversation,
    prepare: openAggregateOnPhone,
  },
  "tool-details": {
    route: ({ longTopic }) => ({ view: "code", conversation: longTopic.id }),
    ready: ".brain-tool-detail pre >> nth=1",
    targets: { composer: ".composer", "message field": ".composer textarea", "tool status": ".brain-tool-toggle", "tool details": ".brain-tool-detail" },
    prepare: showToolDetails,
  },
  "conversation-hold": {
    route: { view: "conversations", conversation: null, scope: { kind: "code" } },
    ready: ".conversation-hold .card-actions",
    targets: { "held command card": ".conversation-hold", "hold actions": ".conversation-hold .card-actions" },
    prepare: async (page, width) => {
      if (width === "phone") await openAggregateOnPhone(page, width);
      await page.locator(".conversation-hold .card-actions").first().evaluate((actions) => actions.scrollIntoView({ block: "center" }));
    },
  },
  "machine-chat": {
    route: { view: "code", conversation: null },
    ready: ".machine-engine",
    targets: { ...composer, "engine switch": ".machine-engine", "machine reply": ".msg--brain .msg-text" },
    prepare: async (page) => {
      await page.locator('.machine-row[data-machine="mac-mini"] a').first().click();
      await page.locator(".machine-engine").waitFor();
      await page.locator(".msg--brain .msg-text").filter({ hasText: "14 GiB" }).first().waitFor();
    },
  },
  "repository-list": {
    route: { view: "code", conversation: null },
    ready: '.repository-row[data-project="repo:demo/garden-notes"] .repository-row-link',
    targets: { "repository search": ".repository-browser .topic-search input", "repository rows": ".repository-row-link", "repository filters": ".repository-browser .sidebar-filter-button",
      "add repository": ".repository-browser .project-add", "list tabs": '.repository-browser .topic-list-tabs [role="tab"]' },
    desktop: { "repository tabs": ".conversation-header .repository-tabs", "topic picker": ".topic-picker-button" },
  },
  topics: {
    route: { view: "code", conversation: null, repository: "demo/garden-notes", stream: true },
    ready: ".topic-picker[open] .topic-row-link",
    targets: { "topic picker": ".topic-picker[open]", "topic search": ".topic-picker[open] .topic-search input", "topic row": ".topic-picker[open] .topic-row-link",
      "topic list tabs": '.topic-picker[open] .topic-list-tabs [role="tab"]', "new topic": ".topic-picker[open] .topic-new" },
    prepare: async (page) => {
      await page.locator(".conv-main .composer:visible").first().waitFor();
      await page.locator(".topic-picker-button:visible").first().click();
    },
  },
  "pane-layout": {
    route: (fixture) => ({ view: "conversations", conversation: fixture.codeTopic }),
    ready: ".conv-main .msg-text table",
    targets: composer,
    desktop: { "canvas tabs": ".preset-header .pane-tabs", "panes": ".workspace-pane", "pane headers": ".workspace-content :is(.conversation-header, .wb-toolbar-bar)",
      "split divider": ".workspace-divider", "connection status": ".side .rail-status" },
    prepare: async (page, width) => {
      if (width === "phone") return;
      await page.locator(".wb-card").first().waitFor();
    },
  },
  "linked-panes": {
    route: { view: "home" },
    ready: (width) => width === "desktop" ? ".ticket-popup[open] .timeline" : ".timeline",
    targets: {},
    phone: { "ticket timeline": ".timeline", "ticket back": ".dhead a.back" },
    desktop: { "linked conversation": ".workspace-pane:first-child .conv", "linked repository": '.conversation-header .repository-tab[aria-selected="true"]',
      "selected card": ".wb-card[data-selected=true]", "ticket popup": ".ticket-popup[open]", "ticket close": ".ticket-popup-close" },
    prepare: async (page, width, fixture) => {
      if (width === "phone") await page.goto(new URL("/tickets", page.url()).href);
      await page.locator(`.wb-slot[data-ticket="${fixture.ticket}"] .wb-card`).click();
      if (width === "desktop") await page.locator(".workspace-pane").nth(0).locator(".topic-picker-button").waitFor();
    },
  },
  "workbench-canvas": {
    route: { view: "tickets" },
    ready: ".wb-card",
    targets: { ...canvas, "project dropdown": ".wb-project", "board actions": ".wb-toolbar-actions", "batch rows": ".batch-row", "owner strip": ".board-need", "local work": ".wb-stream" },
  },
  "workbench-batch": {
    route: { view: "tickets" },
    ready: ".batch-detail",
    targets: { "batch header": ".batch-heading", "lanes": ".batch-lane", "issues": ".batch-chip", "progress": ".batch-meter" },
    prepare: async (page, width) => {
      const row = page.locator(".batch-row").first();
      if (width === "phone") await row.click();
      await page.locator(".batch-detail").waitFor();
      await row.evaluate((element) => element.scrollIntoView({ block: "start" }));
    },
  },
  "workbench-history": {
    route: { view: "tickets" },
    ready: ".board-history[open] .past-batch",
    targets: { "merged batch": ".past-batch", "finished work": ".board-history .wb-card" },
    prepare: async (page) => {
      const history = page.locator(".board-history");
      await history.locator(".past-batch").waitFor({ state: "attached" });
      if (await history.getAttribute("open") !== null) throw new Error("History must start collapsed");
      await page.locator(".wb-toolbar-actions").getByRole("button", { name: "历史" }).click();
      const result = await history.locator(".past-batch").first().innerText();
      if (!/ba12cde9.*已上线[\s\S]*#\d+ 归档灌溉记录/.test(result)) throw new Error(`Incomplete batch history: ${result}`);
    },
  },
  "workbench-portrait": {
    route: { view: "home" },
    ready: ".wb-card",
    targets: canvas,
    desktop: { "portrait panes": ".workspace-grid[data-axis=rows]", "linked conversation": ".conv", "pane divider": ".workspace-divider--rows" },
    prepare: async (page, width) => {
      if (width === "phone") {
        await navigateFromDrawer(page, "/tickets");
        return;
      }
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
      const button = page.locator(`.board-need[data-key="start:${fixture.startCard}"]`);
      await page.locator(".board-need").first().waitFor();
      if (!await button.count()) await page.locator(".board-toggle").click();
      await button.click();
    },
  },
  "workbench-hold": {
    route: { view: "tickets" },
    ready: '[data-card^="hold:"]',
    targets: { "held command": '[data-card^="hold:"]', "hold actions": '[data-card^="hold:"] .card-actions' },
    prepare: async (page) => {
      await page.locator('.board-need[data-kind="approval"]').first().waitFor();
      await showBoardCard(page, '[data-card^="hold:"]');
    },
  },
  "workbench-approval": {
    route: { view: "tickets" },
    ready: flowApproval,
    targets: { "approval rows": '.board-need[data-kind="approval"]', "flow approval": flowApproval, "approval images": `${flowApproval} .flows-approval-images a`, "approval content link": `${flowApproval} .approval-content`, "approval actions": `${flowApproval} .card-actions .ui-button` },
    prepare: showFlowApproval,
  },
  "approval-image": {
    route: { view: "tickets" },
    ready: flowApproval,
    targets: {},
    prepare: showFlowApproval,
    after: (page) => showFile(page, page.locator(`${flowApproval} .flows-approval-images a`).first(), "image"),
  },
  "workbench-stuck": {
    route: { view: "tickets" },
    ready: '.wb-holds [data-card^="stuck:"]',
    targets: { "stuck card": '.wb-holds [data-card^="stuck:"]', "guidance input": '.wb-holds [data-card^="stuck:"] textarea' },
    prepare: (page) => showBoardCard(page, '.wb-holds [data-card^="stuck:"]'),
  },
  "workbench-question": {
    route: { view: "tickets", repository: "demo/garden-notes" },
    ready: ".wb-question:visible .question-card",
    targets: { "waiting question": ".wb-question .question-card", "question options": ".wb-question .question-prompt-option" },
    prepare: (page) => showBoardCard(page, ".wb-question:has(input[type=radio])"),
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
    targets: { ...flowBar, ...flowPanes },
    phone: { "read-only note": ".flows-readonly" },
    desktop: { "canvas pane": ".flows-canvas", "canvas empty state": ".flows-canvas-empty" },
    prepare: renderFlowList,
  },
  "flows-empty": {
    route: { view: "flows" },
    ready: ".flows-list .rail-empty",
    targets: { ...flowBar, "flow list": ".flows-list" },
    desktop: { "flow conversation": ".flows-chat .composer" },
    prepare: async (page, width) => {
      if (width === "desktop") await page.locator(".flows-chat .composer").waitFor();
    },
  },
  "flows-conversation": {
    route: { view: "flows" },
    ready: (width: Width) => width === "phone" ? ".flows-phone-switch .ui-button" : ".flows-chat .composer",
    targets: { "flow conversation": ".flows-chat .composer", "focused flow": ".flows-focus" },
    phone: { "pane switch": ".flows-phone-switch .ui-button" },
    prepare: async (page, width) => {
      await pickFlowProject(page, "温室控制");
      await page.locator(".flows-item", { hasText: "温室巡检周报" }).click();
      await page.locator(".flows-focus", { hasText: "温室巡检周报" }).waitFor({ state: "attached" });
      if (width === "phone") await page.locator(".flows-phone-switch .ui-button", { hasText: "对话" }).click();
      await page.locator(".flows-chat .composer").waitFor();
    },
  },
  "flows-canvas": {
    route: { view: "flows" },
    ready: (width: Width) => width === "phone" ? ".flows-steps .flows-step" : ".flow-node",
    targets: flowBar,
    phone: { "read-only canvas": ".flow-viewport", "read-only steps": ".flows-step", "read-only note": ".flows-readonly", "approval card": ".flows-approval", "approval actions": ".flows-approval .ui-button", "flow runs": ".flows-run" },
    desktop: {
      "canvas toolbar": ".flows-toolbar", "node search": ".flow-search-hint", "canvas actions": ".flows-actions .ui-button", "revision state": ".flows-status .z-badge",
      "trigger node": ".flow-node[data-node='start']", "input nodes": ".flow-node[data-node='logs'], .flow-node[data-node='limits']",
      "flow tab": ".flows-head [role=tab]", "flow conversation": ".flows-chat .composer", "canvas zoom": ".flow-hud-zoom", "fit view": ".flow-fit",
    },
    prepare: async (page, width) => {
      await pickFlowProject(page, "温室控制");
      if (width === "desktop") {
        await page.locator(".flows-item", { hasText: "苗床浇水提醒" }).click();
        await page.locator('.flows-head [role="tab"][aria-selected="true"]').waitFor();
      }
      await page.locator(".flows-item", { hasText: "温室巡检周报" }).click();
      await page.locator(".flows-item[aria-current='true']").waitFor({ state: "attached" });
    },
  },
  "flows-approval": {
    route: { view: "flows" },
    ready: ".flows-approval",
    targets: { "approval card": ".flows-approval", "approval decision": ".flows-approve" },
    prepare: async (page, width) => {
      await pickFlowProject(page, "温室控制");
      await page.locator(".flows-item", { hasText: "温室巡检周报" }).click();
      if (width === "desktop") await page.locator(".flows-activity-button").click();
      await page.locator(".flows-approval").evaluate((card) => card.scrollIntoView({ block: "center" }));
    },
  },
  "flows-proposals": {
    route: { view: "flows" },
    ready: ".flows-proposals .flows-proposal",
    targets: { ...flowBar, "selected flow": ".flows-item[aria-current='true']", "proposal cards": ".flows-proposal", "proposal actions": ".flows-proposal .card-actions .ui-button", "proposal text": ".flows-proposal-body" },
    phone: { "read-only note": ".flows-readonly" },
    desktop: { "canvas toolbar": ".flows-toolbar", "flow details": ".flows-activity-button" },
    prepare: async (page, width) => {
      await pickFlowProject(page, "温室控制");
      await page.locator(".flows-item", { has: page.locator("strong", { hasText: /^整理$/ }) }).click();
      await page.locator(".flows-item[aria-current='true']").waitFor({ state: "attached" });
      if (width === "desktop") {
        await page.locator(".flows-toolbar").waitFor();
        await page.locator(".flows-activity-button").click();
      }
    },
  },
  "flows-modules": {
    route: { view: "flows" },
    ready: (width: Width) => width === "phone" ? ".flows-steps .flows-step" : ".flows-module-pin",
    targets: flowBar,
    phone: { "selected flow": ".flows-item[aria-current='true']", "read-only steps": ".flows-step", "read-only note": ".flows-readonly" },
    desktop: { "library modules": ".flows-library-entry", "module refresh": ".flows-module-refresh", "module pin": ".flows-module-pin", "upgrade differences": ".flows-module-diff", "upgrade button": ".flows-module-upgrade-button" },
    prepare: async (page, width) => {
      await pickFlowProject(page, "温室控制");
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
    ready: (width: Width) => width === "phone" ? ".flows-steps .flows-step" : ".flow-node.is-selected [data-field='trigger-pattern']",
    targets: flowBar,
    phone: { "selected flow": ".flows-item[aria-current='true']", "read-only steps": ".flows-step", "read-only note": ".flows-readonly", "trigger chips": ".flows-trigger" },
    desktop: { "trigger node": ".flow-node[data-node='arrived']", "folder fields": ".flow-node.is-selected [data-field='trigger-path']" },
    prepare: async (page, width) => {
      await pickFlowProject(page, "温室控制");
      await page.locator(".flows-item", { hasText: "图纸到达" }).click();
      await page.locator(".flows-item[aria-current='true']").waitFor({ state: "attached" });
      if (width === "desktop") await page.locator(".flow-node[data-node='arrived'] .flow-node-head").click();
    },
  },
  "flows-triggers": {
    route: { view: "schedules" },
    ready: ".flows-filter[aria-pressed='true']",
    targets: { "project dropdown": ".flows-project", "flow list": ".flows-list", "flow items": ".flows-item", "trigger chips": ".flows-trigger", "trigger filter": ".flows-filter" },
    desktop: { "new flow menu": ".flows-add-menu" },
    prepare: async (page) => {
      await page.waitForURL((url) => url.pathname === "/flows" && url.searchParams.get("filter") === "triggers");
      await renderFlowList(page);
      await page.locator(".flows-item .flows-trigger").first().waitFor();
    },
  },
  "project-menu": {
    route: { view: "flows" },
    ready: ".project-select-menu .project-select-list [role=menuitemradio]",
    targets: { ...flowBar, "project menu": ".project-select-menu", "project search": ".project-select-menu [data-menu-search]", "project options": ".project-select-menu [role=menuitemradio]" },
    prepare: async (page) => {
      await page.locator(".flows-project").click();
    },
  },
  "project-add": {
    route: { view: "code", conversation: null },
    ready: ".project-add-menu .project-add-option",
    targets: { "add menu": ".project-add-menu", "project search": ".project-add-menu [data-menu-search]", "project options": ".project-add-menu .project-add-option", "creation entries": ".project-add-menu .project-add-create" },
    prepare: async (page) => {
      await page.locator(".repository-browser .project-add").click();
      await page.locator(".project-add-menu .project-add-create").first().waitFor();
    },
  },
  "new-repository": {
    route: { view: "code", conversation: null },
    ready: ".flows-dialog[open] .flows-form",
    targets: { "repository form": ".flows-dialog[open]", "form fields": ".flows-dialog[open] :is(.ui-input, .ui-textarea, .ui-native-select)", "form actions": ".flows-dialog[open] .card-actions button" },
    prepare: async (page) => {
      await page.locator(".repository-browser .project-add").click();
      await page.locator(".project-add-menu .project-add-create").first().click();
      await page.locator(".flows-dialog[open] .flows-form").waitFor();
      await expectClosedMenus(page);
      await page.locator(".flows-dialog[open] .ui-sliding-tabs-trigger").nth(1).click();
    },
  },
  "new-local": {
    route: { view: "code", conversation: null },
    ready: ".flows-dialog[open] .flows-form",
    targets: { "local project form": ".flows-dialog[open]", "form fields": ".flows-dialog[open] :is(.ui-input, .ui-textarea, .ui-native-select)", "scaffold choice": ".flows-dialog[open] input[type=checkbox]", "form actions": ".flows-dialog[open] .card-actions button" },
    prepare: async (page) => {
      await page.locator(".repository-browser .project-add").click();
      await page.locator(".project-add-menu .project-add-create").nth(1).click();
      await page.locator(".flows-dialog[open] .flows-form").waitFor();
      await expectClosedMenus(page);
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
  "ticket-approval": {
    route: ({ approval }) => ({ view: "ticket", ticket: approval }),
    ready: ".panel-approval",
    targets: { "ticket title": ".dhead h2", "ticket state": ".meta-row .status", "approval button": ".panel-approval" },
  },
  "ticket-reassign": {
    route: ({ blocked }) => ({ view: "ticket", ticket: blocked }),
    ready: ".timeline",
    targets: { "machine select": ".reassign select[id$=machine]", "engine select": ".reassign select[id$=engine]", "model select": ".reassign select[id$=model]", "effort select": ".reassign select[id$=effort]", "reassign submit": ".reassign button[type=submit]" },
    prepare: async (page) => {
      await page.locator(".panel-actions").getByRole("button", { name: "改派", exact: true }).click();
      await page.locator(".reassign select:enabled").nth(3).waitFor();
    },
  },
  adoption: {
    route: ({ adoption }) => ({ view: "ticket", ticket: adoption }),
    ready: ".adoption-card .card-actions .ui-button",
    targets: { "adoption card": ".adoption-card", "adoption counts": ".adoption-counts", "adoption table": ".adoption-table summary", "adoption actions": ".adoption-card .card-actions .ui-button" },
    prepare: async (page) => {
      await page.locator(".adoption-table summary").click();
      await page.locator(".adoption-card").evaluate((element) => element.scrollIntoView({ block: "start" }));
    },
  },
  "code-preview": {
    route: ({ codeTopic }) => ({ view: "code", conversation: codeTopic }),
    ready: ".stream .msg-files .z-badge:visible",
    targets: {},
    after: (page, width, { deliveredPreview }) => showFile(page, page.locator(".stream .msg-files a[download]").filter({ hasText: deliveredPreview.html }), "html"),
  },
  "daily-preview": {
    route: { view: "daily", conversation: null },
    ready: ".stream .msg-files .z-badge:visible",
    targets: {},
    prepare: openAggregateOnPhone,
    after: async (page, width, { deliveredPreview }) => {
      await settleDiagrams(page);
      await showFile(page, page.locator(".stream .msg-files a[download]").filter({ has: page.getByAltText(deliveredPreview.image, { exact: true }) }), "image");
    },
  },
  "ticket-preview": {
    route: ({ ticket }) => ({ view: "ticket", ticket }),
    ready: ".timeline",
    targets: {},
    after: (page, width, { deliveredPreview }) => showFile(page, page.locator(".timeline .msg-files a[download]").filter({ hasText: deliveredPreview.notes }), "text"),
  },
  transfer: {
    route: { view: "transfer" },
    ready: ".conv--transfer .stream .msg-files a[download]",
    targets: { ...composer, "transfer attachment": ".conv--transfer .stream .msg-files a[download]" },
    phone: { "recent files button": ".conv-pick" },
    desktop: { "file picker": ".conv-pick" },
    after: (page, width, { previewName }) => showFile(page, page.locator(".conv--transfer .stream").getByText(previewName, { exact: true }), "html"),
  },
  "composer-attachments": {
    route: { view: "transfer" },
    ready: '.conv--transfer .composer .composer-attachment[data-kind="file"][data-upload="done"]',
    targets: {
      ...composer,
      "image attachment": '.composer .composer-attachment[data-kind="image"] img',
      "file attachment": '.composer .composer-attachment[data-kind="file"] .composer-attachment-name',
      "remove attachment": ".composer .ui-image-remove-button",
    },
    prepare: async (page) => {
      await page.locator('.conv--transfer .composer input[type="file"]').setInputFiles([
        { name: "greenhouse-north.png", mimeType: "image/png", buffer: await readFile(new URL("../../../packages/web/public/icons/icon-192.png", import.meta.url)) },
        { name: "irrigation-checklist.txt", mimeType: "text/plain", buffer: Buffer.from("North bed: done\nSouth bed: tomorrow\n") },
      ]);
      await page.locator('.conv--transfer .composer .composer-attachment[data-kind="image"]').hover();
    },
  },
  settings: {
    route: { view: "settings" },
    ready: (width) => width === "phone" ? ".more-nav" : ".machine-load input",
    targets: {},
    phone: { "settings index": ".more-nav" },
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
      await page.locator(".settings-page .repository-group-toggle").first().waitFor();
    },
    targets: { "repository rows": ".settings-modal-card .integrations-hub-row" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  "repository-detail": {
    route: { view: "settings", section: "repositories", detail: "demo/community-notices" },
    ready: ".settings-wide-input",
    targets: { "repository settings": ".settings-modal-card", "alias input": ".settings-wide-input", "repository switches": ".settings-modal-card .ui-switch-field" },
    phone: settingsBack,
    desktop: { ...settingsMenu, "settings crumb": ".settings-page-path .page-header-parent" },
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
    targets: { "machine load indicator": ".machine-list .z-badge-variant-warning-light", "load thresholds": ".machine-load input", "update all": ".ui-settings-section-actions button" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  "add-machine": {
    route: { view: "settings", section: "machines", detail: "+new" },
    ready: ".add-machine",
    prepare: async (page) => { await page.getByRole("tab", { name: "Android" }).click(); },
    targets: { "machine name": ".add-machine input", "system selector": ".add-machine [role=tablist]" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  "machine-storage": {
    route: { view: "settings", section: "machines", detail: "mac-mini" },
    ready: ".settings-wide-input",
    prepare: async (page) => {
      const details = page.locator(".cleanup-details summary");
      if (await details.count()) await details.click();
      await page.locator(".settings-wide-input").first().evaluate((field) => field.closest("section")?.scrollIntoView());
    },
    targets: { "storage paths": ".settings-wide-input" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  "machine-updates": {
    route: { view: "settings", section: "machines", detail: "mac-mini" },
    ready: ".machine-updates .settings-modal-row",
    prepare: async (page) => {
      await page.locator(".machine-updates").first().evaluate((section) => {
        if (section instanceof HTMLElement) section.style.scrollMarginTop = "64px";
        section.scrollIntoView({ block: "start" });
      });
    },
    targets: {
      "program updates": ".machine-updates .settings-modal-row",
      "program name": ".machine-updates .ui-item-title > span:first-child",
      "update button": ".machine-updates .ui-settings-section-actions button",
      "quit and update": ".machine-updates .machine-update-actions button",
    },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  "machine-auto-updates": {
    route: { view: "settings", section: "machines" },
    ready: ".machine-auto .settings-modal-row",
    prepare: async (page) => {
      await page.locator(".machine-auto").first().evaluate((section) => {
        if (section instanceof HTMLElement) section.style.scrollMarginTop = "64px";
        section.scrollIntoView({ block: "start" });
      });
    },
    targets: { "automatic update switches": ".machine-auto .ui-switch-field", "open app choice": ".machine-auto select", "last automatic check": ".machine-auto .machine-auto-last" },
    phone: settingsBack,
    desktop: settingsMenu,
  },
  "machine-detail": {
    route: { view: "settings", section: "machines", detail: "android-phone" },
    ready: ".settings-wide-input",
    prepare: async (page) => {
      const folder = page.locator(".settings-wide-input").first();
      const current = await folder.inputValue() || await folder.getAttribute("placeholder");
      await folder.fill(`${current}-next`);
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
    targets: { "model order": ".settings-modal-card[role=list]", "engine links": ".settings-modal-card .integrations-hub-row", "reasoning levels": ".model-levels" },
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
    desktop: { "list picker": ".todo-list-picker" },
  },
  "todos-pane": {
    route: { view: "todos" },
    ready: ".todo-row",
    targets: { ...todoTargets, "hand-off": ".todo-topic .ui-button", "source topic": ".todo-source-topic" },
    desktop: { "panes": ".workspace-pane" },
    prepare: async (page, width) => {
      if (width === "desktop") {
        await page.locator('.repository-row[data-project="repo:demo/garden-notes"]').waitFor();
        await page.locator(".conv-main .stream .msg-text").first().waitFor();
      }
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
  notifications: {
    route: { view: "settings", section: "notifications" },
    ready: ".push-device .ui-switch",
    targets: { "device switch": ".push-device .ui-switch", "category switches": ".push-categories .ui-switch", "summary time": ".push-categories input[type=time]" },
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
type Mode = { readonly kind: "check" } | { readonly kind: "screenshot"; readonly out: string; readonly theme: "light" | "dark"; readonly desktopWidth: number | undefined; readonly desktopHeight: number | undefined; readonly phoneKeyboard: boolean };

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
      { program: "claude", state: "available", remainingPercent: 8, readAt, resetsAt, machine: "mini", update: { state: "stale", reason: "signedOut", machine: "mac-mini" }, windows: [
        { name: "session", usedPercent: 92, resetsAt },
        { name: "weekly_all", usedPercent: 36, resetsAt: weekReset },
      ] },
    ],
    balance: { program: "dsh", state: "low", available: true, readAt, machine: "mini", problem: null, wallets: [{ currency: "CNY", total: 19.80, granted: 0, toppedUp: 19.80 }] },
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

async function settleDiagrams(page: Page) {
  const message = page.locator(".msg-text").filter({ has: page.locator("table") }).first();
  const images = message.locator(".diagram-preview img");
  await message.scrollIntoViewIfNeeded();
  await images.nth(1).waitFor();
  await message.locator(".markdown-code").filter({ hasText: "invalid diagram" }).getByText("无法渲染图表").waitFor();
  await loadImages(images);
  return { message, images };
}

async function checkDiagrams(page: Page) {
  const { message, images } = await settleDiagrams(page);
  await images.evaluateAll(async elements => {
    for (const image of elements as HTMLImageElement[]) {
      await image.decode();
      if (image.width > image.closest(".msg-text")!.clientWidth) throw new Error("Diagram overflows its message");
    }
    if (document.body.dataset["unsafe"] || document.querySelector('.msg-text a[href^="javascript:"]')) throw new Error("Active diagram content");
  });
  await images.first().evaluate((image: HTMLImageElement) => {
    const svg = new DOMParser().parseFromString(decodeURIComponent(image.src.slice(image.src.indexOf(",") + 1)), "image/svg+xml");
    const bounds = svg.querySelector("svg")!.viewBox.baseVal;
    const last = Array.from(svg.querySelectorAll<SVGGElement>(".node")).find(node => node.textContent?.trim() === "Archive")!;
    const position = last.transform.baseVal.consolidate()!.matrix;
    const box = last.querySelector("rect")!;
    const right = position.e + box.x.baseVal.value + box.width.baseVal.value;
    const bottom = position.f + box.y.baseVal.value + box.height.baseVal.value;
    if (right > bounds.x + bounds.width || bottom > bounds.y + bounds.height) throw new Error("Mermaid cropped the last flowchart node");
  });
  const original = await images.first().getAttribute("src");
  const theme = await page.evaluate(() => document.documentElement.dataset["theme"]);
  await page.evaluate(() => { document.documentElement.dataset["theme"] = document.documentElement.dataset["theme"] === "light" ? "dark" : "light"; });
  await page.waitForFunction(src => document.querySelector<HTMLImageElement>(".diagram-preview img")?.src !== src, original);
  await images.first().evaluate(image => (image as HTMLImageElement).decode());
  await page.evaluate(value => { document.documentElement.dataset["theme"] = value; }, theme);
  await images.first().click();
  const dialog = page.locator(".diagram-dialog[open]");
  await dialog.getByText("放大").click();
  if (!await dialog.locator(".fv-body").evaluate(body => body.scrollWidth > body.clientWidth)) throw new Error("Diagram cannot scroll");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
}

async function showToolDetails(page: Page, _width: Width, { longTopic }: LayoutFixture): Promise<void> {
  const tool: ToolEntry = { id: "live-tool", conversation: longTopic.id, seq: 1_000_000, at: Date.now(), kind: "tool", turn: "live", name: "run_command", input: "pnpm test packages/sensors", output: "", state: "running" };
  const turn: Turn = { id: "live", conversation: longTopic.id, provider: "claude", model: "claude-opus-5-5", state: "running", reason: null, startedAt: Date.now(), endedAt: null };
  await page.routeWebSocket("**/ws", (route) => {
    const server = route.connectToServer();
    route.onMessage((message) => {
      const type = typeof message === "string" ? JSON.parse(message).type : null;
      if (type === "topic.read") return;
      if (type === "watch.tool") {
        const output = Array.from({ length: 60 }, (_, index) => `✓ sensor-${index + 1} keeps its calibration ${"value ".repeat(index % 30)}`).join("\n");
        route.send(JSON.stringify({ type: "tool", entry: { ...tool, input: JSON.stringify({ command: tool.input, cwd: "/Users/demo/dev/weather-station" }), output } }));
        return;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const event = typeof message === "string" ? JSON.parse(message) : null;
      const opened = event?.type === "topic.detail" ? event.requested : event?.type === "topic.resumed" ? event.conversation.id : null;
      if (opened !== longTopic.id) return route.send(message);
      route.send(JSON.stringify({ ...event, conversation: { ...event.conversation, state: "working" }, turns: [...event.turns, turn], entries: [...event.entries, { ...tool, summary: true }] }));
    });
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".brain-tool-toggle").click();
}

async function checkLongTopic(page: Page, { longTopic }: LayoutFixture): Promise<void> {
  const stream = page.locator(".conv-main > .stream");
  const settle = () => page.evaluate(async () => {
    for (let frame = 0; frame < 4; frame += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  const count = () => stream.locator("[data-entry]").count();
  await settle();
  const opened = await count();
  if (opened >= longTopic.messages / 2) throw new Error(`Opening a topic of ${longTopic.messages} messages rendered ${opened}`);
  const state = await stream.evaluate((element) => ({
    left: element.scrollHeight - element.clientHeight - element.scrollTop,
    skipped: [...element.querySelectorAll(".stream-item")].filter((item) => item.firstElementChild?.checkVisibility({ contentVisibilityAuto: true }) === false).length,
  }));
  if (state.left > 1) throw new Error(`The topic opened ${state.left}px above its latest message`);
  if (state.skipped < opened / 2) throw new Error(`Only ${state.skipped} of ${opened} entries skip rendering`);
  while (await stream.locator(".stream-older").count() > 0) {
    const loaded = await count();
    const anchor = await stream.evaluate(async (element) => {
      element.scrollTop = element.clientHeight / 2;
      const top = element.getBoundingClientRect().top;
      const held = [...element.querySelectorAll<HTMLElement>("[data-entry]")].find((item) => item.getBoundingClientRect().bottom > top + 40)!;
      return { entry: held.dataset["entry"]!, top: held.getBoundingClientRect().top };
    });
    await page.waitForFunction((loaded) => document.querySelectorAll(".conv-main > .stream [data-entry]").length > loaded, loaded);
    await settle();
    const moved = await stream.evaluate((element, { entry, top }) => element.querySelector(`[data-entry="${entry}"]`)!.getBoundingClientRect().top - top, anchor);
    if (Math.abs(moved) > 1) throw new Error(`Loading older messages moved the visible message by ${moved.toFixed(1)}px`);
  }
  if (await count() !== longTopic.messages) throw new Error(`Paging reached ${await count()} of ${longTopic.messages} messages`);
  await page.goto(new URL(`${pagePath({ view: "code", conversation: longTopic.id })}?entry=${longTopic.early}`, page.url()).href);
  const linked = () => page.waitForFunction((entry) => {
    const element = document.querySelector(".conv-main > .stream");
    const target = element?.querySelector(`[data-entry="${entry}"]`)?.getBoundingClientRect();
    const bounds = element?.getBoundingClientRect();
    return target !== undefined && bounds !== undefined && target.top >= bounds.top && target.bottom <= bounds.bottom;
  }, longTopic.early);
  await linked();
  await page.waitForFunction((entry) => {
    const first = document.querySelector<HTMLElement>(".conv-main > .stream [data-entry]");
    return first !== null && first.dataset["entry"] !== entry;
  }, longTopic.early);
  await settle();
  await linked();
}

async function checkStreamFade(page: Page): Promise<string[]> {
  return page.locator(".conv-main > .stream").first().evaluate(async (stream) => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const range = () => stream.scrollHeight - stream.clientHeight;
    if (range() < 100) return ["The conversation stream is too short to check its edge fade"];
    const saved = stream.scrollTop;
    const issues: string[] = [];
    for (const [where, place] of [["top", () => 0], ["middle", () => range() / 2], ["bottom", range]] as const) {
      stream.scrollTop = place();
      await frame();
      const style = getComputedStyle(stream);
      const found = [style.getPropertyValue("--stream-fade-start"), style.getPropertyValue("--stream-fade-end")];
      const expected = [Math.min(stream.scrollTop, 24), Math.min(range() - stream.scrollTop, 24)];
      if (found.some((value, index) => !value.endsWith("px") || Math.abs(parseFloat(value) - expected[index]!) > 0.5)) {
        issues.push(`The stream fade at the ${where} is ${found.join(" ")}, not ${expected.map((value) => `${value}px`).join(" ")}`);
      }
    }
    stream.scrollTop = saved;
    await frame();
    return issues;
  });
}

async function checkBrainBubbles(page: Page, narrow: boolean): Promise<string[]> {
  return page.evaluate(({ narrow, interimReply, finalReply }) => {
    const issues: string[] = [];
    const bubbles = [...document.querySelectorAll(".stream .chat-message.msg--brain .msg-text")];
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
    for (const inner of document.querySelectorAll(".stream > .stream-inner")) {
      if (inner.getClientRects().length === 0) continue;
      const bodies = [...inner.querySelectorAll(".stream-item .chat-message .msg-text")].filter((body) => body.getClientRects().length > 0);
      const streamGap = parseFloat(getComputedStyle(inner).rowGap);
      if (!(streamGap > 0)) issues.push("The conversation stream must have a positive gap");
      const interim = bodies.find((body) => body.textContent === interimReply);
      const final = bodies.find((body) => body.textContent === finalReply);
      const compact = final?.closest(".stream-item")?.nextElementSibling?.querySelector(".chat-message .msg-text:empty");
      if (!interim || !final || interim.closest(".stream-item")?.nextElementSibling !== final.closest(".stream-item")) {
        issues.push("The interim and final replies from one turn must render as adjacent bubbles");
      } else {
        const gap = final.getBoundingClientRect().top - interim.getBoundingClientRect().bottom;
        if (Math.abs(gap - streamGap) > 0.5) issues.push(`Same-turn bubbles are ${gap.toFixed(1)}px apart; expected ${streamGap}px`);
        if ([interim, final].some((body) => body.scrollHeight > body.clientHeight)) issues.push("A same-turn bubble clips its text vertically");
      }
      if (!final || !compact) {
        issues.push("The fixture needs a same-turn reply that renders without a line box");
      } else {
        const gap = compact.getBoundingClientRect().top - final.getBoundingClientRect().bottom;
        if (Math.abs(gap - streamGap) > 0.5) issues.push(`A compact same-turn bubble is ${gap.toFixed(1)}px from its predecessor; expected ${streamGap}px`);
      }
      for (let index = 1; index < bodies.length; index++) {
        const gap = bodies[index]!.getBoundingClientRect().top - bodies[index - 1]!.getBoundingClientRect().bottom;
        if (gap < streamGap - 0.5) {
          issues.push(`Consecutive bubbles are ${gap.toFixed(1)}px apart; expected at least ${streamGap}px`);
          break;
        }
      }
    }
    if (narrow) {
      for (const selector of ["pre", "table"]) {
        const blocks = bubbles.flatMap((bubble) => [...bubble.querySelectorAll(`.scroll-edges-view:has(> ${selector})`)]);
        if (!blocks.some((block) => block.scrollWidth > block.clientWidth && getComputedStyle(block).overflowX === "auto")) {
          issues.push(`Wide brain ${selector} cannot scroll inside its bubble`);
        }
      }
    }
    return issues;
  }, { narrow, interimReply, finalReply });
}

async function checkMobileShell(browser: Browser, url: string, fixture: LayoutFixture): Promise<void> {
  for (const viewport of [{ width: 390, height: 844 }, { width: 375, height: 667 }]) {
    const page = await browser.newPage({ viewport, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    try {
      await page.goto(url + pagePath({ view: "ticket", ticket: fixture.ticket }));
      await page.locator(".timeline").waitFor();
      const drawer = await openPhoneDrawer(page);
      const nav = await drawer.locator(".phone-drawer-link").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
      if (nav.join("|") !== phoneDestinations.join("|")) throw new Error(`Unexpected phone navigation at ${viewport.width}px: ${nav.join(", ")}`);
      const close = drawer.locator(".phone-drawer-close");
      const last = drawer.locator("button:visible, .phone-drawer-link:visible").last();
      await close.focus();
      await page.keyboard.press("Shift+Tab");
      if (!await last.evaluate((element) => element === document.activeElement)) throw new Error("Drawer focus did not wrap to the last control");
      await page.keyboard.press("Tab");
      if (!await close.evaluate((element) => element === document.activeElement)) throw new Error("Drawer focus did not wrap to the first control");
      const menu = page.locator(phoneMenu);
      await menu.focus();
      if (await menu.evaluate((element) => element === document.activeElement)) throw new Error("Phone background received focus while the drawer was open");
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });
      await page.waitForFunction((selector) => document.activeElement?.matches(selector), ".phone-menu-button");
      await openPhoneDrawer(page);
      await page.mouse.click(viewport.width - 8, viewport.height / 2);
      await drawer.waitFor({ state: "hidden" });
      await openPhoneDrawer(page);
      await drawer.locator(".phone-drawer-panel").evaluate((panel) => {
        const start = new Touch({ identifier: 0, target: panel, clientX: 170, clientY: 100 });
        const end = new Touch({ identifier: 0, target: panel, clientX: 80, clientY: 104 });
        panel.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [start] }));
        panel.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [end] }));
      });
      await drawer.waitFor({ state: "hidden" });
      if (await page.locator(".tabbar").count()) throw new Error("Phone still renders a bottom tab bar");
      const result = await page.evaluate(() => {
        const pane = document.querySelector<HTMLElement>(".main")!;
        const target = document.querySelector<HTMLElement>(".timeline")!;
        target.scrollIntoView({ block: "end" });
        window.scrollTo(0, 300);
        return { height: document.scrollingElement!.scrollHeight, viewport: innerHeight, scroll: scrollY, bottom: pane.getBoundingClientRect().bottom, top: document.querySelector(".top")!.getBoundingClientRect().top, pane: pane.clientHeight };
      });
      if (result.height !== result.viewport || result.scroll !== 0 || Math.abs(result.bottom - result.viewport) > 1 || result.top !== 0 || result.pane === 0) throw new Error(`Mobile shell escaped viewport at ${viewport.width}px: ${JSON.stringify(result)}`);
    } finally {
      await page.close();
    }
  }
}

async function checkPhoneComposer(page: Page): Promise<void> {
  const composer = page.locator(".conv-main form.composer");
  const field = composer.locator("textarea");
  const destination = page.locator(".conv-bar .phone-destination:not(:disabled)");
  await destination.waitFor();
  if (await composer.locator("select").count() || await page.locator(".tabbar").count()) throw new Error("Old phone conversation controls are present");
  const singleRow = async () => {
    await composer.evaluate(applyAnimations);
    const [form, input, attach, send] = await Promise.all([
      composer.boundingBox(), field.boundingBox(), composer.locator(".composer-button").boundingBox(), composer.locator(".composer-action").boundingBox(),
    ]);
    if (!form || !input || !attach || !send || form.height !== 44 || attach.height < 32 || send.height < 32
      || Math.abs(attach.y + attach.height / 2 - input.y - input.height / 2) > 1
      || Math.abs(send.y - attach.y) > 1 || attach.x >= input.x || input.x >= send.x) {
      throw new Error(`The closed phone composer is not a single row (${JSON.stringify({ form, input, attach, send })})`);
    }
    const radii = await composer.evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius];
    });
    if (radii.join(" ") !== "22px 22px 22px 22px") throw new Error(`The single-row composer is not a symmetric pill (${radii.join(" ")})`);
  };
  await singleRow();
  await checkWrappedPhoneDraft(page, composer, field, singleRow);
  await destination.click();
  await page.getByRole("menuitemradio", { name: "新话题" }).click();
  if (await destination.textContent() !== "新话题") throw new Error("Picking a new topic did not change the phone destination");
  await field.fill("First line");
  await singleRow();
  const message = "First line\nSecond line\nThird line";
  await field.fill(message);
  await page.waitForFunction(() => (document.querySelector(".conv-main form.composer")?.getBoundingClientRect().height ?? 0) > 44);
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".conv-main form.composer")!).borderRadius === "22px", undefined, { timeout: 3000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await destination.waitFor();
  if (await destination.textContent() !== "新话题" || await field.inputValue() !== message) throw new Error("The phone draft or its destination did not survive reload");
  await page.route("**/api/stream", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const draft = route.request().postDataJSON() as { id: string; text: string; newTopic?: boolean };
    if (draft.text !== message || draft.newTopic !== true) throw new Error("The phone composer sent the wrong message or destination");
    const reply: StreamEntry = {
      position: 1, topic: { id: "phone-layout", title: "Layout check", repository: null },
      entry: { kind: "owner", conversation: "phone-layout", id: draft.id, text: draft.text, at: 0, seq: 1, taken: false, attachments: [] },
    };
    await route.fulfill({ json: reply });
  });
  await composer.locator(".composer-send").click();
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>(".conv-main form.composer textarea")?.value === "");
  await singleRow();
}

async function checkWrappedPhoneDraft(page: Page, composer: Locator, field: Locator, singleRow: () => Promise<void>): Promise<void> {
  const original = page.viewportSize()!;
  for (const width of [320, 360, 393, 420]) {
    await page.setViewportSize({ width, height: original.height });
    await field.fill("手机端的输入框不应该被模型选择挤成一条窄列，换行以后要占满整个输入区域");
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await composer.evaluate(applyAnimations);
    const problem = await composer.evaluate((form) => {
      const style = getComputedStyle(form);
      const inner = form.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const editor = form.querySelector("textarea")!.getBoundingClientRect();
      if (editor.width < inner - 1) return `the editor is ${editor.width.toFixed(1)}px of ${inner.toFixed(1)}px`;
      const beside = [...form.querySelectorAll(".composer-button, .brain-pill, .composer-action")]
        .filter((control) => control.getClientRects().length > 0 && control.getBoundingClientRect().top < editor.bottom - 0.5);
      return beside.length === 0 ? "" : `${beside.map((control) => control.className).join(", ")} overlaps the editor`;
    });
    if (problem !== "") throw new Error(`A wrapped draft does not fill the phone composer at ${width}px: ${problem}`);
    await field.fill("");
    await singleRow();
  }
  await page.setViewportSize(original);
}

async function checkPhoneNavigation(page: Page, fixture: LayoutFixture): Promise<void> {
  page.setDefaultTimeout(12_000);
  const drawer = await openPhoneDrawer(page);
  const labels = await drawer.locator(".phone-drawer-label").allTextContents();
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  if (labels.join("|") !== "对话|工单|灵感|流程|其他|远程控制|设置" || await page.locator(".workspace-pane, .workspace-mode").count() !== 0) {
    throw new Error("Phone navigation is missing main destinations or shows the desktop workspace");
  }
  const paths = await page.locator(".more-nav a").evaluateAll((links) => links.map((link) => link.getAttribute("href")).sort());
  const expected = ["/flows", "/remote", ...settingsSections.map((section) => `/settings/${section}`)].sort();
  if (paths.join("|") !== expected.join("|")) throw new Error("The Other page is missing settings or secondary destinations");
  await page.locator(".more-allowance summary").click();
  await page.locator(".more-allowance .allowance-panel").waitFor();
  await page.locator(".more-status .hub-card").waitFor();

  for (const path of phoneDestinations) {
    await navigateFromDrawer(page, path);
    await page.waitForURL((url) => url.pathname === path);
    const problems = await checkLayout(page, "phone", { "navigation menu button": ".phone-menu-button" });
    if (problems.length > 0) throw new Error(`${path}: ${problems.join(", ")}`);
  }
  await page.locator('.more-nav a[href="/settings/appearance"]').click();
  await page.waitForURL((url) => url.pathname === "/settings/appearance");
  await page.locator('.top-back[href="/settings"]').click();
  await page.waitForURL((url) => url.pathname === "/settings");
  await navigateFromDrawer(page, "/more");

  for (const path of expected) {
    await page.locator(`.more-nav a[href="${path}"]`).click();
    await page.waitForURL((url) => url.pathname === path);
    const active = path === "/flows" || path === "/remote" ? path : "/settings";
    if (await page.locator(`.phone-drawer-nav a[href="${active}"][aria-current="page"]`).count() !== 1) throw new Error(`Incorrect active destination for ${path}`);
    const problems = await checkLayout(page, "phone", { "back to Other": ".top-back" });
    if (problems.length > 0) throw new Error(`${path}: ${problems.join(", ")}`);
    await page.locator(".top-back").click();
    await page.waitForURL((url) => url.pathname === "/more");
  }

  await navigateFromDrawer(page, "/tickets");
  const canvas = page.locator(".wb-canvas");
  await pickProject(page, "demo/garden-notes");
  const filtered = pagePath({ view: "tickets", repository: "demo/garden-notes" });
  await page.waitForURL(`**${filtered}`);
  const ticket = canvas.locator(`.wb-slot[data-ticket="${fixture.ticket}"] .wb-card`);
  await ticket.click();
  await page.waitForURL(`**/tickets/${fixture.ticket}`);
  await page.locator(".dhead .back").click();
  await page.waitForURL(`**${filtered}`);
  await expectProject(page, "demo/garden-notes");
  await page.goForward();
  await page.waitForURL(`**/tickets/${fixture.ticket}`);
  await page.goBack();
  await page.waitForURL(`**${filtered}`);

  await navigateFromDrawer(page, "/code");
  const garden = page.locator('.repository-row[data-project="repo:demo/garden-notes"] .repository-row-link');
  await garden.click();
  await page.waitForURL((url) => url.pathname === "/code" && url.searchParams.get("repository") === "demo/garden-notes" && url.searchParams.get("stream") === "1");
  await page.locator(".conv-main .composer").waitFor();
  await page.locator(".conv-bar .topic-list-back").click();
  await garden.waitFor();
  if (await page.locator(".repository-browser").getAttribute("aria-label") !== "仓库列表") throw new Error("The phone code page does not list repositories");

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
  const nav = (link: string) => page.locator(`.side a[href^="${link}"]`);
  const ticketPath = pagePath({ view: "ticket", ticket: fixture.ticket });
  page.setDefaultTimeout(12_000);
  await expectPages(page, ["code", "tickets"]);
  await expectRail(page, "/tickets", []);
  if (await page.locator(".workspace-tabs, .workspace-tab, .workspace-pane-bar").count() !== 0) throw new Error("A pane still renders a tab row");
  const popup = page.locator(".ticket-popup[open]");
  const openTicket = async () => {
    await panes.nth(0).locator(`.stream a[href="${ticketPath}"]`).first().click();
    await page.waitForURL(`**${ticketPath}`);
    await popup.locator(".timeline").waitFor();
    await expectPages(page, ["code", "tickets"]);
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
  await expectPages(page, ["code", "tickets"]);

  await nav("/settings").click();
  await page.locator(".settings-page").waitFor();
  if (await panes.first().isVisible()) throw new Error("Settings is inside the workspace");
  await page.goBack();
  await panes.first().waitFor();
  await nav("/settings").click();
  await page.getByRole("link", { name: "关闭设置" }).click();
  await expectPages(page, ["code", "tickets"]);

  await nav("/todos").click();
  await expectPages(page, ["code", "todos"]);
  await expectRail(page, "/todos", []);
  await page.locator(".preset-header").getByRole("tab", { name: "工单" }).click();
  await expectPages(page, ["code", "tickets"]);
  await nav("/flows").click();
  await expectPages(page, ["flows"]);
  await nav("/tickets").click();
  await expectPages(page, ["code", "tickets"]);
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
  await panes.nth(1).locator(".wb-canvas").waitFor();
  await expectPages(page, ["code", "tickets"]);
  await page.waitForFunction((value) => document.querySelector(".workspace-divider")?.getAttribute("aria-valuenow") === value, String(ratio));
  await divider.dblclick();
  if (await divider.getAttribute("aria-valuenow") !== "50") throw new Error("Double-click did not reset pane sizes");

  await checkWorkspaceAppearance(page);
}

async function checkWorkspaceAppearance(page: Page): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction((theme) => document.documentElement.dataset["theme"] === theme, colorScheme);
    for (const width of [1440, 1280, 1024, 768]) {
      await page.setViewportSize({ width, height: 900 });
      for (const label of ["工单", "灵感", "流程"]) {
        await page.locator(`.side a[title="${label}"]`).click();
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const problems = await page.evaluate(() => {
          const issues: string[] = [];
          const rail = document.querySelector(".side")!.getBoundingClientRect();
          const status = document.querySelector(".rail-status")?.getBoundingClientRect();
          const grid = document.querySelector(".workspace-grid")!.getBoundingClientRect();
          if (rail.width !== 52 || status === undefined || status.right > rail.right || status.top < innerHeight / 2
            || rail.right > grid.left || document.querySelector(".conv-toolbar .brain-chip")) issues.push("Rail or connection status is misplaced");
          for (const conversation of document.querySelectorAll(".conv--topics:not([data-panel=closed])")) {
            if (conversation.getBoundingClientRect().width <= 581) continue;
            const list = conversation.querySelector(".repository-browser")!.getBoundingClientRect();
            const sheet = conversation.querySelector(".conv-main")!.getBoundingClientRect();
            if (list.width === 0 || list.right > sheet.left + 1 || Math.abs(list.top - sheet.top) > 1) {
              issues.push("Repository list and conversation are not side by side");
            }
          }
          for (const pane of document.querySelectorAll(".workspace-pane")) {
            const sheet = pane.querySelector(".workspace-content")!;
            const top = sheet.getBoundingClientRect().top + sheet.clientTop;
            const header = pane.querySelector(".preset-header, .conversation-header, .flows-head");
            if (header === null) continue;
            const box = header.getBoundingClientRect();
            const host = header.closest(".flows")?.getBoundingClientRect().width ?? Infinity;
            const wraps = header.matches(".flows-head") && host <= 600;
            if (Math.abs(box.top - top) > 0.5 || !wraps && Math.abs(box.height - 38) > 0.5) issues.push(`The first row of a pane spans ${box.top.toFixed(1)}–${box.bottom.toFixed(1)} below a pane starting at ${top.toFixed(1)}`);
          }
          if (document.querySelector(".workspace-tabs, .workspace-tab, .workspace-pane-bar") !== null) issues.push("A pane tab row is still rendered");
          if (document.documentElement.scrollWidth > innerWidth) issues.push("Workspace overflows narrow desktop");
          return issues;
        });
        if (label !== "流程") problems.push(...await page.evaluate(paneTabProblems));
        if (problems.length !== 0) throw new Error(`${colorScheme}, ${width}px ${label}:\n${problems.join("\n")}`);
      }
    }
  }
}

async function checkWorkspaceStatus(browser: Browser, url: string): Promise<void> {
  const page = await browser.newPage({ viewport: viewports.desktop });
  page.setDefaultTimeout(12_000);
  try {
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket("**/ws", (route) => { sockets.push(route); });
    await page.goto(url + "/code");
    const status = page.locator(".side .rail-status");
    await status.locator('[title="hub 在线"] .dot--ok').waitFor();
    for (const socket of sockets) socket.send(JSON.stringify({ type: "brain", brain: { linked: true, model: "layout-check-model" } }));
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
    await card.evaluate(applyAnimations);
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
    for (const socket of sockets) socket.send(JSON.stringify({ type: "brain", brain: { linked: false, model: null } }));
    await status.locator('[title="大脑 未连接"] .dot--bad').waitFor();
    for (const socket of sockets) await socket.close();
    await status.locator('[title="hub 正在重新连接"] .dot--warn').waitFor();
  } finally {
    await page.close();
  }
}

async function expectClosedMenus(page: Page): Promise<void> {
  const menus = await page.locator('[role="menu"]').count();
  if (menus !== 0) throw new Error(`${menus} closed menu panel(s) still have the menu role after a creation entry opened its dialog`);
}

async function checkTopicPicker(page: Page, width: Width, fixture: LayoutFixture): Promise<void> {
  page.setDefaultTimeout(12_000);
  const picker = page.locator(".topic-picker[open]");
  const row = picker.locator(`.topic-row-link[href*="/${fixture.codeTopic}"]`);
  const field = picker.getByRole("searchbox");
  const stream = page.url();
  await row.locator(".topic-waiting").waitFor();
  const sheet = await picker.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { left: box.left, right: innerWidth - box.right, bottom: innerHeight - box.bottom };
  });
  if (width === "phone" && (Math.abs(sheet.left) > 0.5 || Math.abs(sheet.right) > 0.5 || Math.abs(sheet.bottom) > 0.5)) throw new Error(`The phone topic picker leaves ${sheet.left}px on the left, ${sheet.right}px on the right and ${sheet.bottom}px below instead of spanning the bottom of the screen`);
  if (width === "desktop" && Math.abs(sheet.left - sheet.right) > 1) throw new Error(`The topic picker sits ${sheet.left}px from the left and ${sheet.right}px from the right instead of in the middle`);
  const title = (await row.locator(".agent-row-name strong").textContent())!;
  await picker.getByRole("tab", { name: /^已归档/ }).click();
  await row.waitFor({ state: "detached" });
  await picker.getByRole("tab", { name: /^等你/ }).click();
  await row.waitFor();
  await picker.getByRole("tab", { name: "全部", exact: true }).click();
  await field.fill("温室维护工具");
  await row.click();
  await page.waitForURL((route) => route.pathname.endsWith("/" + fixture.codeTopic) && route.searchParams.get("repository") === "demo/garden-notes");
  await picker.waitFor({ state: "hidden" });
  await page.locator(".stream .msg-text").first().waitFor();
  const current = page.locator(width === "phone" ? ".conv-title" : ".topic-current-button").filter({ hasText: title });
  await current.waitFor();
  await page.locator(width === "phone" ? ".conv-bar .topic-list-back" : ".topic-current-close").click();
  await page.waitForURL(width === "phone" ? stream : (route) => route.pathname === "/code" && route.searchParams.get("repository") === "demo/garden-notes");
  await current.waitFor({ state: "detached" });
  await page.locator(".topic-picker-button:visible").first().click();
  await picker.locator(".topic-new").click();
  const dialog = page.getByRole("dialog", { name: "新话题", exact: true });
  await dialog.getByRole("textbox").fill("查看苗圃记录");
  await dialog.getByRole("button", { name: "新话题", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.locator(width === "phone" ? ".conv-title" : ".topic-current-button").filter({ hasText: "查看苗圃记录" }).waitFor();
}

async function checkRepositoryList(page: Page, width: Width): Promise<void> {
  page.setDefaultTimeout(12_000);
  const list = page.locator(".repository-browser");
  await list.locator(".machine-row").first().waitFor();
  const rows = list.locator(".repository-row");
  const keys = () => rows.evaluateAll((items) => items.map((item) => item.getAttribute("data-project")));
  const first = await keys();
  if (first.slice(0, 3).join() !== "all,daily,transfer" || !first.includes("repo:demo/garden-notes")) throw new Error("Fixed rows or pinned repository missing");
  const movable = list.locator("[data-sidebar-id]");
  const original = await movable.first().getAttribute("data-sidebar-id");
  const second = await movable.nth(1).getAttribute("data-sidebar-id");
  const start = (await movable.nth(1).boundingBox())!;
  const end = (await movable.first().boundingBox())!;
  const expectOrder = async (firstId: string | null, secondId: string | null) => {
    await page.waitForFunction((ids) => {
      const entries = document.querySelectorAll(".repository-browser [data-sidebar-id]");
      return ids.every((id, index) => entries[index]?.getAttribute("data-sidebar-id") === id);
    }, [firstId, secondId]);
  };
  await dragSelection(page, width, { x: start.x + 32, y: start.y + 30 }, { x: end.x + 32, y: end.y + 10 }, list.locator("[data-dragging]"));
  await expectOrder(second, original);
  await page.reload();
  await expectOrder(second, original);
  await movable.first().locator("a").press("Alt+ArrowDown");
  await expectOrder(original, second);
  const field = list.getByRole("searchbox");
  const other = "demo/empty-project-for-pane-links";
  const row = list.locator(`.repository-row[data-project="repo:${other}"]`);
  if (await row.count()) throw new Error("Unpinned repository listed before opening the menu");
  await list.locator(".project-add").click();
  await page.locator(".project-add-option").filter({ hasText: "empty-project-for-pane-links" }).click();
  await page.waitForURL((route) => route.pathname === "/code" && route.searchParams.get("repository") === other);
  if (width === "phone") {
    await page.locator(".conv-bar .topic-list-back").click();
  } else {
    const tab = page.locator(`.conversation-header .repository-tab[data-repository="${other}"]`);
    await tab.locator(".pane-tab-close").click();
    await tab.waitFor({ state: "detached" });
  }
  await field.fill("empty-project");
  await row.hover();
  await row.locator(".repository-unpin").click();
  await row.waitFor({ state: "detached" });
  await field.fill("");
  await list.locator(".sidebar-filter-button").click();
  const menu = page.getByRole("menu", { name: "筛选仓库", exact: true });
  await menu.getByRole("menuitemradio", { name: /^等你/ }).click();
  await page.waitForFunction(() => {
    const shown = [...document.querySelectorAll(".repository-browser .repository-row")];
    return shown.length > 0 && shown.slice(3).every((item) => item.querySelector(".topic-waiting") !== null);
  });
  await menu.getByRole("menuitemradio", { name: /^全部/ }).click();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  if ((await keys()).length !== first.length) throw new Error("Clearing the repository filter did not restore every row");
  if (width === "phone") {
    await page.setViewportSize({ width: viewports.phone.width, height: 600 });
    const scroll = list.locator(".repository-browser-scroll");
    await page.waitForFunction(() => {
      const pane = document.querySelector(".repository-browser-scroll")!;
      return pane.scrollHeight > pane.clientHeight;
    });
    await scroll.evaluate(async (pane) => {
      pane.scrollTop = 0;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const box = (await movable.nth(1).boundingBox())!;
    await dragSelection(page, width, { x: box.x + 30, y: box.y + 30 }, { x: box.x + 30, y: box.y - 80 });
    await page.waitForFunction(() => document.querySelector(".repository-browser-scroll")!.scrollTop > 0);
    await expectOrder(original, second);
    await page.setViewportSize(viewports.phone);
  }
}

async function checkRepositoryListResize(page: Page, width: Width): Promise<void> {
  const divider = page.getByRole("separator", { name: "调整仓库列表宽度" });
  if (width === "phone") {
    if (await divider.count() !== 0) throw new Error("Phone repository list has a resize separator");
    return;
  }
  const list = page.locator(".repository-browser:visible");
  const expectWidth = async (expected: number) => {
    await page.waitForFunction((value) => {
      const divider = document.querySelector(".topic-pane-divider");
      const pane = document.getElementById(divider?.getAttribute("aria-controls") ?? "");
      return divider?.getAttribute("aria-valuenow") === String(value) && pane?.getBoundingClientRect().width === value;
    }, expected);
  };
  const drag = async (delta: number, expected: number) => {
    const box = (await divider.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + 100;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 5 });
    await expectWidth(expected);
    await page.mouse.up();
  };
  await expectWidth(280);
  const limit = Math.min(480, Math.floor(await list.evaluate((element) => element.parentElement!.clientWidth) / 2));
  if (await divider.getAttribute("aria-valuemax") !== String(limit)) throw new Error("Repository divider does not reflect the available width");
  await drag(32, Math.min(312, limit));
  await drag(500, limit);
  await drag(180 - limit, 200);
  await divider.press("ArrowRight");
  await expectWidth(224);
  await page.reload();
  await expectWidth(224);
  await list.locator('button[aria-label="收起仓库列表"]').click();
  await divider.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "显示仓库列表" }).click();
  await expectWidth(224);
  await list.locator('.repository-row[data-project="transfer"] .repository-row-link').click();
  await page.waitForURL("**/transfer");
  await expectWidth(224);
  await divider.dblclick();
  await expectWidth(280);
  await page.reload();
  await expectWidth(280);
}

async function checkLinkedWorkspace(page: Page, fixture: LayoutFixture): Promise<void> {
  page.setDefaultTimeout(10_000);
  const code = page.locator(".workspace-pane").nth(0);
  const board = page.locator(".workspace-pane").nth(1);
  const garden = "demo/garden-notes";
  const plants = "demo/plant-log";
  const other = "demo/empty-project-for-pane-links";
  const key = (repository: string | null | undefined) => repository === undefined ? "all" : repository === null ? "daily" : `repo:${repository.toLowerCase()}`;
  const codeProject = async (repository: string | null | undefined) => {
    await code.locator(`.repository-tab[aria-selected="true"][data-key="${key(repository)}"]`).waitFor();
  };
  const wantedTicket = pagePath({ view: "ticket", ticket: fixture.ticket });
  await codeProject(undefined);
  await expectProject(board, undefined);
  await expectPages(page, ["code", "tickets"]);
  await page.waitForURL(`**${wantedTicket}`);
  await page.keyboard.press("Escape");
  await page.locator(".ticket-popup").waitFor({ state: "hidden" });
  await codeProject(undefined);
  await code.locator(".topic-picker-button").waitFor();
  await expectProject(board, undefined);
  await pickProject(board, plants);
  await codeProject(plants);
  await code.locator(".topic-picker-button").waitFor();
  await pickProject(board, undefined);
  await codeProject(undefined);
  await code.locator(`.repository-row[data-project="${key(garden)}"] .repository-row-link`).click();
  await codeProject(garden);
  await expectProject(board, garden);
  await pickProject(board, null);
  await codeProject(null);
  await page.reload();
  await codeProject(null);
  await expectProject(board, null);
  await code.locator(".repository-tabs .project-add").click();
  const menu = page.locator(".project-add-menu");
  await menu.locator("[data-menu-search]").fill("empty-project");
  await menu.locator(".project-add-option").filter({ hasText: "empty-project-for-pane-links" }).click();
  await codeProject(other);
  await expectProject(board, other);
  await code.locator(`.repository-tab[data-repository="${other}"] .pane-tab-close`).click();
  await code.locator(`.repository-tab[data-repository="${other}"]`).waitFor({ state: "detached" });
  const row = code.locator(`.repository-row[data-project="repo:${other}"]`);
  await row.hover();
  await row.locator(".repository-unpin").click();
  await row.waitFor({ state: "detached" });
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

async function checkTicketLog(browser: Browser, url: string, fixture: LayoutFixture): Promise<void> {
  const total = 50_000;
  const size = 200;
  for (const width of ["desktop", "phone"] as const) {
    const page = await browser.newPage({ viewport: viewports[width], serviceWorkers: "block", isMobile: width === "phone", hasTouch: width === "phone", reducedMotion: "reduce" });
    page.setDefaultTimeout(12_000);
    try {
      const asked: string[] = [];
      let release = () => {};
      let held: Promise<void> | undefined;
      const hold = () => { held = new Promise((resolve) => { release = resolve; }); };
      await page.route(`**/api/tickets/${fixture.ticket}/work?*`, async (route) => {
        const query = new URL(route.request().url()).searchParams;
        if (query.get("order") !== "newest") {
          await route.fulfill({ json: { events: [] } });
          return;
        }
        asked.push(query.get("before") ?? "newest");
        await held;
        const end = Number(query.get("before") ?? total + 1);
        const start = Math.max(1, end - size);
        const events = Array.from({ length: end - start }, (_, index) => start + index).map((id) => ({
          id, ticket: fixture.ticket, attempt: 1, seq: id, at: Date.now(),
          event: { kind: "text", block: `line-${id}`, delta: `进度 ${id}\n\n${"已核对苗床的维护记录。".repeat(id % 13 * 4)}` },
        }));
        await route.fulfill({ json: { events, before: start === 1 ? null : start } });
      });
      await page.goto(url + pagePath({ view: "ticket", ticket: fixture.ticket }));
      const items = page.locator(".work-item");
      await page.waitForFunction((last) => [...document.querySelectorAll(".work-item")].at(-1)?.textContent?.startsWith(`进度 ${last}`), total);
      const place = () => page.evaluate(() => {
        const main = document.querySelector(".work-item")!.closest<HTMLElement>(".main, #main")!;
        const top = main.getBoundingClientRect().top;
        const shown = [...document.querySelectorAll<HTMLElement>(".work-item")];
        const item = shown.find((element) => element.getBoundingClientRect().bottom > top)!;
        return { name: item.querySelector("p")!.textContent!, offset: item.getBoundingClientRect().top, below: main.scrollHeight - main.scrollTop - main.clientHeight, top: main.scrollTop,
          skipped: shown.filter((element) => !element.firstElementChild!.checkVisibility({ contentVisibilityAuto: true })).length };
      });
      const settled = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.waitForFunction(() => document.querySelectorAll(".work-item:not([data-sized])").length === 0);
      await settled();
      const opened = await place();
      if (await items.count() !== size || asked.join() !== "newest") throw new Error(`Opening a long ticket at ${width} read ${asked.join(", ")} and drew ${await items.count()} items`);
      if (opened.below > 1) throw new Error(`A long ticket opened ${opened.below}px above its latest progress at ${width}`);
      if (opened.skipped < size / 2) throw new Error(`Only ${opened.skipped} of ${size} items skip rendering off screen at ${width}`);
      const scroll = (delta: number) => page.evaluate((by) => {
        const main = document.querySelector(".work-item")!.closest<HTMLElement>(".main, #main")!;
        main.scrollTop += by;
      }, delta);
      for (let loaded = 1; loaded <= 2; loaded += 1) {
        hold();
        while (asked.length === loaded) {
          await scroll(-300);
          await settled();
        }
        await settled();
        const before = await place();
        release();
        await page.waitForFunction((count) => document.querySelectorAll(".work-item").length === count, (loaded + 1) * size);
        await settled();
        const after = await place();
        if (after.name !== before.name || Math.abs(after.offset - before.offset) > 1) throw new Error(`Loading older progress at ${width} moved the page from ${JSON.stringify(before)} to ${JSON.stringify(after)}`);
        for (let step = 0; step < 10; step += 1) {
          const from = await place();
          await scroll(-150);
          await settled();
          const target = await page.evaluate((name) => [...document.querySelectorAll<HTMLElement>(".work-item")].find((element) => element.querySelector("p")!.textContent === name)!.getBoundingClientRect().top, from.name);
          if (Math.abs(target - from.offset - 150) > 1) throw new Error(`Scrolling into older progress at ${width} jumped by ${target - from.offset - 150}px`);
        }
      }
      const names = await items.locator("p:first-child").allTextContents();
      if (names.join() !== Array.from({ length: 3 * size }, (_, index) => `进度 ${total - 3 * size + index + 1}`).join()) throw new Error(`Older progress is out of order at ${width}`);
      if (width === "desktop") {
        await page.locator(".ticket-jump").getByRole("button", { name: "最新" }).click();
        await settled();
        if ((await place()).below > 1) throw new Error("最新 does not reach the latest progress of a long ticket");
        await page.locator(".ticket-jump").getByRole("button", { name: "顶部" }).click();
        await settled();
        if ((await place()).top !== 0 || asked.length !== 3) throw new Error("顶部 does not stay at the top of a long ticket");
        await page.locator(".work-older").click();
        await page.waitForFunction((count) => document.querySelectorAll(".work-item").length === count, 4 * size);
        await settled();
        if ((await place()).top !== 0) throw new Error("Loading older progress from the top moved the page");
      }
    } finally {
      await page.close();
    }
  }
}

async function checkBoardProjects(page: Page): Promise<void> {
  const repository = "demo/catalog-repository-01";
  await page.locator(".wb-project").click();
  const menu = page.locator(".project-select-menu");
  const pinned = ["demo/garden-notes", "demo/plant-log", "demo/seed-exchange", "demo/weather-station", "demo/community-notices", "demo/a-repository-with-a-long-name-for-layout-testing"];
  const options = await menu.locator('[role="menuitemradio"]').evaluateAll((items) => items.slice(0, 8).map((item) => item.getAttribute("data-value") ?? ""));
  if (options.slice(0, 2).join() !== "all,daily" || options.slice(2).toSorted().join() !== pinned.toSorted().join()) throw new Error(`The board dropdown does not list All, Daily and the pinned repositories first: ${options.join(", ")}`);
  const search = menu.locator("[data-menu-search]");
  if (!await search.evaluate((element) => element === document.activeElement)) throw new Error("The board dropdown does not focus its search");
  await search.fill("catalog-repository-01");
  await page.keyboard.press("Enter");
  await menu.waitFor({ state: "detached" });
  await page.waitForURL(`**/tickets?repository=${encodeURIComponent(repository)}`);
  await expectProject(page, repository);
  await pickProject(page, undefined);
  await page.waitForURL((url) => url.pathname === "/tickets" && url.search === "");
}

async function checkTicketFilter(page: Page, fixture: LayoutFixture): Promise<void> {
  await pickProject(page, "demo/garden-notes");
  await page.waitForURL((url) => url.pathname === "/tickets" && url.searchParams.get("repository") === "demo/garden-notes");
  await page.locator(`.wb-slot[data-ticket="${fixture.ticket}"] .wb-card`).waitFor();
  if (await page.locator(`.wb-slot[data-ticket="${fixture.graphs[1]![0]}"] .wb-card`).count() !== 0) throw new Error("Ticket filter retained another repository");
  await pickProject(page, null);
  await page.waitForURL("**/tickets?scope=daily");
  if (await page.locator(`.wb-slot[data-ticket="${fixture.ticket}"] .wb-card`).count() !== 0) throw new Error("Daily retained a repository ticket");
  await pickProject(page, undefined);
  await page.waitForURL("**/tickets");
}

function checkLayout(page: Page, width: Width, targets: LayoutTargets): Promise<string[]> {
  return page.evaluate(layoutProblems, { width: page.viewportSize()?.width ?? viewports[width].width, targets });
}

const savedPreviews = (page: Page) => page.evaluate(() => {
  const saved = JSON.parse(localStorage.getItem("desktop.workspace") ?? "{}") as { previews?: unknown[] };
  return saved.previews?.length ?? 0;
});

async function checkMediaPopup(page: Page, width: Width, opener: Locator): Promise<void> {
  const popup = page.locator("dialog.media-popup");
  const place = () => page.evaluate(() => ({ url: location.href, scroll: [...document.querySelectorAll(".stream")].map((stream) => stream.scrollTop) }));
  const before = await place();
  const reopen = async () => {
    await opener.scrollIntoViewIfNeeded();
    const position = await place();
    await opener.click();
    await popup.locator(".fv-image").waitFor();
    return position;
  };
  const closed = async (how: string, position: Awaited<ReturnType<typeof place>>) => {
    await previewStep(`${how} did not close the media popup`, popup.waitFor({ state: "detached", timeout: previewTimeout }));
    const after = await place();
    if (JSON.stringify(after) !== JSON.stringify(position)) throw new Error(`${how} did not return to the same page and scroll position (${JSON.stringify({ before: position, after })})`);
    if (await page.locator(".workspace-pane .fv, .fv--fullscreen").count() !== 0 || await savedPreviews(page) !== 0) throw new Error("Opening an image created a preview tab");
  };
  const fit = await popup.evaluate((element, phone) => {
    const bounds = element.getBoundingClientRect();
    const viewer = element.querySelector(".fv")?.getBoundingClientRect();
    const filled = viewer !== undefined && viewer.width === bounds.width && viewer.height === bounds.height;
    if (phone) return filled && bounds.top === 0 && bounds.left === 0 && bounds.width === innerWidth && bounds.height === innerHeight;
    return filled && bounds.top > 0 && bounds.left > 0 && bounds.right < innerWidth && bounds.bottom < innerHeight;
  }, width === "phone");
  if (!fit) throw new Error(width === "phone" ? "Media popup did not fill the phone screen" : "Media popup did not sit inside the desktop window");
  for (const action of [".fv-download", ".fv-external", ".fv-dismiss"]) {
    if (!await popup.locator(action).isVisible()) throw new Error(`Media popup is missing ${action}`);
  }
  await page.keyboard.press("Escape");
  await closed("Escape", before);
  const backPosition = await reopen();
  await page.goBack();
  await closed("Back", backPosition);
  const forwardPosition = await place();
  await page.goForward();
  await popup.locator(".fv-image").waitFor();
  await popup.locator(".fv-dismiss").click();
  await closed("The close button", forwardPosition);
  if (width === "phone") return;
  const backdropPosition = await reopen();
  await page.mouse.click(4, 4);
  await closed("The backdrop", backdropPosition);
}

async function checkStandaloneHtml(page: Page, width: Width, viewer: Locator): Promise<void> {
  const stored = await page.evaluate(() => localStorage.getItem("desktop.workspace"));
  const external = viewer.locator(".fv-external");
  const href = await external.evaluate((link: HTMLAnchorElement) => link.href);
  const [popup] = await previewStep("The external preview did not open a browser tab", Promise.all([
    page.context().waitForEvent("page", { timeout: previewTimeout }), external.click(),
  ]));
  try {
    popup.setDefaultTimeout(previewTimeout);
    await popup.waitForURL(href, { waitUntil: "domcontentloaded" });
    await previewStep("The external tab did not display the standalone viewer", popup.locator(".fv--fullscreen .fv-header").waitFor());
    await checkHtmlInteractions(popup, width);
    if (await popup.locator(".workspace-pane").count() !== 0) throw new Error("New browser tab did not open a standalone preview");
  } finally {
    await popup.close();
  }
  if (await page.evaluate(() => localStorage.getItem("desktop.workspace")) !== stored) throw new Error("Standalone preview changed the saved workspace");
}

async function checkFilePreview(page: Page, width: Width, name: FileViewName, fixture: LayoutFixture): Promise<void> {
  const source = name === "ticket-preview" ? ".timeline" : ".stream";
  const viewer = page.locator(".fv");
  const launcher = viewer.locator(".pick-launch");
  const picker = viewer.locator(".pick-overlay");
  if (name === "code-preview" || name === "transfer") await checkHtmlInteractions(page, width);
  if (name === "code-preview") {
    await launcher.click();
    await picker.waitFor();
    const title = viewer.locator(".fv-header strong");
    if (width === "phone") await title.tap();
    else { await title.hover(); await title.click(); }
    if (await picker.locator(".pick-outline, .ann-note").count() !== 0) throw new Error("Picking selected preview chrome");
    await viewer.locator(".fv-toggle").click();
    await viewer.locator(".fv-text").waitFor();
    if (await launcher.count() || await picker.count()) throw new Error("Picking remained available in HTML source view");
    await viewer.locator(".fv-toggle").click();
    await launcher.waitFor();
  }
  if (name === "daily-preview") {
    await checkMediaPopup(page, width, page.locator(".stream .msg-files a[download]:visible").filter({ has: page.getByAltText(fixture.deliveredPreview.image, { exact: true }) }));
    await showFile(page, page.locator(".stream .msg-files a[download]:visible").filter({ hasText: fixture.deliveredPreview.html }), "html");
    await checkHtmlInteractions(page, width);
    return;
  }
  if (width === "phone") {
    const full = await viewer.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return bounds.top === 0 && bounds.left === 0 && bounds.width === innerWidth && bounds.height === innerHeight
        && document.documentElement.scrollWidth === innerWidth;
    });
    if (!full || !await viewer.locator(phoneMenu).isVisible()) throw new Error("Phone preview did not fill the viewport or lacks navigation");
    if (name === "transfer") await checkStandaloneHtml(page, width, viewer);
    if (name === "code-preview") await launcher.click();
    await viewer.locator(".fv-close").click();
    await viewer.waitFor({ state: "hidden" });
    await page.locator(source).waitFor();
    if (await page.locator(".pick-launch, .pick-overlay").count()) throw new Error("Picking remained available after closing the preview");
    if (name === "transfer") {
      await page.goForward();
      await viewer.waitFor();
      await page.goBack();
      await viewer.waitFor({ state: "hidden" });
    }
    if (name === "ticket-preview") {
      await showFile(page, page.locator(".timeline .msg-files a[download]").filter({ hasText: fixture.deliveredPreview.html }).first(), "html");
      await checkHtmlInteractions(page, width);
      await viewer.locator(".fv-close").click();
      await viewer.waitFor({ state: "hidden" });
      await page.locator(source).waitFor();
    }
    return;
  }

  const panes = page.locator(".workspace-pane");
  const previewPane = panes.nth(2);
  const sourcePane = panes.first();
  await previewStep("The file viewer did not appear in the third pane", previewPane.locator(".fv").waitFor());
  await page.locator(".workspace-pane .pane-tab-row").nth(2).waitFor();
  const tabRows = await page.evaluate(paneTabProblems);
  if (tabRows.length > 0) throw new Error(tabRows.join("\n"));
  if ((name !== "ticket-preview" && !await sourcePane.locator(source).isVisible()) || await sourcePane.locator(".fv").count() > 0
    || !await previewPane.locator(".fv-dismiss").isVisible()) throw new Error("Preview did not leave its source visible in the neighboring pane");

  if (name === "ticket-preview") {
    if (await page.locator(".ticket-popup").isVisible()) throw new Error("Ticket popup covers its file preview");
    await page.goBack();
    await page.locator(".ticket-popup[open] .timeline").waitFor();
    await page.goForward();
    await viewer.locator(".fv-text").waitFor();
    await page.goBack();
    const ticket = page.locator(".ticket-popup[open]:not(.media-popup)");
    await ticket.locator(".timeline .msg-files a[download]").filter({ has: page.getByAltText(fixture.deliveredPreview.image, { exact: true }) }).first().click();
    await page.locator("dialog.media-popup .fv-image").waitFor();
    if (await savedPreviews(page) !== 1) throw new Error("Opening an image from a ticket created a tab");
    await page.keyboard.press("Escape");
    await page.locator("dialog.media-popup").waitFor({ state: "detached" });
    if (!await ticket.locator(".timeline").isVisible()) throw new Error("Closing an image opened from a ticket closed the ticket");
    await showFile(page, ticket.locator(".timeline .msg-files a[download]").filter({ hasText: fixture.deliveredPreview.html }).first(), "html");
    await checkHtmlInteractions(page, width);
  }
  if (name === "code-preview") {
    const opener = panes.first().locator(source).locator(".msg-files a[download]").filter({ hasText: fixture.deliveredPreview.html });
    await opener.click();
    if (await savedPreviews(page) !== 1) throw new Error("Opening the same file created another tab");
    await viewer.locator(".fv-toggle").click();
    await viewer.locator(".fv-text").filter({ hasText: /<!doctype html>/ }).waitFor();
    await viewer.locator(".fv-next").click();
    await viewer.locator(".fv-text").filter({ hasText: /本周温室维护记录/ }).waitFor();
    if (await viewer.locator(".fv-next").isEnabled()) throw new Error("Preview paging reached an image in the pane");
    await page.reload();
    await viewer.locator(".fv-text").filter({ hasText: /本周温室维护记录/ }).waitFor();
    await viewer.locator(".fv-prev").click();
    await page.frameLocator(".workspace-pane .fv-html").locator("h1").waitFor();
    if (await savedPreviews(page) !== 2) throw new Error("Preview paging did not keep one tab per file");
    const image = panes.first().locator(source).locator(".msg-files a[download]").filter({ has: page.getByAltText(fixture.deliveredPreview.image, { exact: true }) });
    await image.click();
    await page.locator("dialog.media-popup .fv-image").waitFor();
    if (await savedPreviews(page) !== 2) throw new Error("Opening an image beside file tabs created a tab");
    await page.keyboard.press("Escape");
    await page.locator("dialog.media-popup").waitFor({ state: "detached" });
    for (let left = 2; left > 0; left--) await viewer.locator(".fv-dismiss").click();
    await previewPane.locator(".fv").waitFor({ state: "detached" });
    if (await savedPreviews(page) !== 0) throw new Error("Closing the preview left it in the pane");
    if (await page.locator(".pick-launch, .pick-overlay").count()) throw new Error("Picking remained available after closing the preview");
  }
  if (name === "transfer") {
    const initial = await viewer.boundingBox();
    if (initial === null) throw new Error("Preview has no pane bounds");
    const divider = page.locator('.workspace-grid > .workspace-divider[aria-orientation="vertical"]').last();
    await divider.press("ArrowLeft");
    await previewStep("The separator did not widen the preview pane", page.waitForFunction((before) => {
      return (document.querySelector(".workspace-pane .fv")?.getBoundingClientRect().width ?? 0) > before;
    }, initial.width));
    await checkStandaloneHtml(page, width, viewer);
    await page.locator('.side a[title="流程"]').click();
    await expectPages(page, ["flows", "preview"]);
    await viewer.locator(".fv-dismiss").click();
    await expectPages(page, ["flows"]);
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

async function checkConversationStream(page: Page, stream: Locator, width: Width, aggregate: boolean): Promise<void> {
  await stream.locator(".chat-message .msg-text table").first().waitFor();
  const problems: string[] = [];
  for (const pixels of width === "phone" ? [390, 375] : [1440, 1280]) {
    await page.setViewportSize({ width: pixels, height: viewports[width].height });
    const issues = await stream.evaluate((stream, { aggregate, interimReply }) => {
      const issues: string[] = [];
      const left = stream.getBoundingClientRect().left + stream.clientLeft;
      const right = left + stream.clientWidth;
      const inner = stream.querySelector(".stream-inner")!;
      const innerStyle = getComputedStyle(inner);
      const bubbleCap = 0.9 * (inner.clientWidth - parseFloat(innerStyle.paddingLeft) - parseFloat(innerStyle.paddingRight));
      if (stream.scrollWidth > stream.clientWidth) issues.push(`.stream scrollWidth ${stream.scrollWidth} > clientWidth ${stream.clientWidth}`);
      for (const element of stream.querySelectorAll("*")) {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || (box.left >= left - 0.5 && box.right <= right + 0.5)) continue;
        const localScroller = element.parentElement?.closest(".markdown-block > .scroll-edges > .scroll-edges-view");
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
      const required = aggregate ? [
        ".day", ".msg--me .topic-label", ".sent-quote", ".att-image img", ".msg-text li code", ".msg-text li a",
        ".sysline--note", ".delivery .msg-files", ".chat-message:has(.msg-who a.message-quote) .chat-message-row .msg-text", ".conversation-chains .start-actions",
        ".conversation-hold", ".question-card", ".brain-status", ".sysline-reason",
      ] : [];
      for (const selector of [...required, ".chat-message.msg--me:has(.msg-text) .chat-meta .message-quote:not([aria-haspopup])", ".chat-meta button[aria-haspopup]"]) {
        if (!stream.querySelector(selector)) issues.push(`Stream fixture is missing ${selector}`);
      }
      const brainQuote = ".chat-actions .message-quote";
      if (aggregate && ![...stream.querySelectorAll(`.chat-message:has(${brainQuote}) .msg-text`)].some((body) => body.textContent === interimReply)) {
        issues.push("Stream fixture needs a short brain bubble with a quote button");
      }
      for (const tag of ["pre", "table"]) {
        const blocks = [...stream.querySelectorAll(`.chat-message:has(${brainQuote}) .msg-text .scroll-edges-view:has(> ${tag})`)];
        if (!blocks.some((block) => block.scrollWidth > block.clientWidth && getComputedStyle(block).overflowX === "auto")) {
          issues.push(`Wide brain ${tag} cannot scroll inside its bubble`);
        }
      }
      for (const body of stream.querySelectorAll(".chat-message .msg-text")) {
        const message = body.closest(".chat-message")!;
        const bubble = body.getBoundingClientRect();
        const label = body.textContent?.slice(0, 32);
        if (bubble.width > bubbleCap + 0.5) issues.push(`Bubble width ${bubble.width}px exceeds the 90% cap of ${bubbleCap}px (${label})`);
        if (body.scrollWidth > body.clientWidth) issues.push(`Content overflows its bubble (${label})`);
        for (const action of message.querySelectorAll(".chat-meta button.message-quote, .chat-actions button.message-quote")) {
          const button = action.getBoundingClientRect();
          if (action.closest(".chat-actions")) {
            const gap = button.left - bubble.right;
            if (gap < -0.5 || gap > 8 || Math.abs(button.bottom - bubble.bottom) > 0.5 || button.width < 28 || button.height < 28) {
              issues.push(`Brain quote button is not beside the bubble's bottom-right corner or is smaller than 28px (${label})`);
            }
          } else if (button.left < bubble.right - 0.5 && button.right > bubble.left + 0.5
            && button.top < bubble.bottom - 0.5 && button.bottom > bubble.top + 0.5) {
            issues.push(`Owner action overlaps its bubble (${label})`);
          }
        }
      }
      const row = document.createElement("div");
      row.style.width = "200%";
      row.textContent = "Oversized conversation item";
      inner.append(row);
      try {
        stream.scrollLeft = 100;
        if (stream.scrollWidth > stream.clientWidth || stream.scrollLeft !== 0) issues.push("An oversized row can widen the conversation stream");
      } finally {
        row.remove();
        stream.scrollLeft = 0;
      }
      return issues;
    }, { aggregate, interimReply });
    problems.push(...issues.map((issue) => `${pixels}px: ${issue}`));
    if (aggregate && width === "phone" && issues.length === 0) {
      for (const button of await stream.locator(".chat-actions button, .chat-meta button").all()) {
        await button.click({ trial: true });
      }
    }
  }
  await page.setViewportSize(viewports[width]);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await stream.locator(".stream-item:not([data-settled])").first().waitFor({ state: "detached" });
  if (problems.length) throw new Error(problems.join("\n"));
}

async function checkTopicLabelAlignment(page: Page): Promise<void> {
  for (const own of [true, false]) {
    const label = page.locator(`.stream .chat-message.msg--${own ? "me" : "brain"} .topic-label`)
      .filter({ has: page.locator(".topic-repo", { hasText: "花园笔记" }) }).first();
    const aligned = await label.evaluate((element, own) => {
      const box = element.getBoundingClientRect();
      const stream = element.closest(".stream")!.getBoundingClientRect();
      const bubble = element.closest(".chat-message")!.querySelector(".msg-text")!.getBoundingClientRect();
      const title = element.firstElementChild!;
      return box.left >= stream.left && box.right <= stream.right && box.bottom <= bubble.top
        && Math.abs(own ? box.right - bubble.right : box.left - bubble.left) < 1
        && title.clientWidth > 0 && title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === "ellipsis";
    }, own);
    if (!aligned) throw new Error(`The long ${own ? "owner" : "brain"} topic label does not truncate above its message`);
  }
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
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('.machine-load input[type="number"]')?.value === "75", undefined, { timeout: 15_000 });
}

function offerPush(): void {
  const registration = { pushManager: { getSubscription: async () => null } };
  const worker = { register: async () => registration, ready: Promise.resolve(registration), addEventListener: () => undefined, removeEventListener: () => undefined };
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: worker });
  Object.defineProperty(window, "PushManager", { configurable: true, value: class {} });
  Object.defineProperty(window, "Notification", { configurable: true, value: { permission: "default", requestPermission: async () => "default" } });
}

async function visit(browser: Browser, url: string, fixture: LayoutFixture, name: ViewName, width: Width, mode: Mode): Promise<void> {
  const phone = width === "phone";
  const showKeyboard = phone && mode.kind === "screenshot" && mode.phoneKeyboard;
  const desktopViewport = name === "workbench-portrait" ? { width: 900, height: 1180 } : viewports.desktop;
  const viewport = phone ? viewports.phone : mode.kind === "check" ? desktopViewport
    : { width: mode.desktopWidth ?? desktopViewport.width, height: mode.desktopHeight ?? desktopViewport.height };
  const page = await browser.newPage({
    viewport, colorScheme: mode.kind === "screenshot" ? mode.theme : "light", reducedMotion: "reduce", locale: "zh-CN", timezoneId: "UTC",
    isMobile: phone, hasTouch: phone, deviceScaleFactor: 1, serviceWorkers: "block",
  });
  const view: View = views[name];
  page.setDefaultTimeout(name === "page-element" || name === "preview-region" || view.after !== undefined || mode.kind === "screenshot" || name.startsWith("workbench-") || name.startsWith("flows") || name.startsWith("project-") || name.startsWith("new-") || name === "usage" ? 20_000 : 0);
  const pageError = new Promise<never>((_, reject) => {
    page.on("pageerror", reject);
    page.on("crash", () => reject(new Error("Chromium page crashed")));
  });
  const openView = async () => {
    if (mode.kind === "screenshot" && (name === "usage" || name === "more")) await prepareAllowanceScreenshot(page);
    if (name === "notifications") await page.addInitScript(offerPush);
    if (name === "flows-empty") await page.route("**/api/flows", async (route) => {
      try {
        if (route.request().method() === "GET") await route.fulfill({ json: { flows: [] } });
        else await route.continue();
      } catch (error) {
        if (!closedPage(page, error)) throw error;
      }
    });
    const linkedWorkbench = mode.kind === "screenshot" && !phone && name === "workbench-canvas";
    const route = linkedWorkbench ? { view: "home" } as const : typeof view.route === "function" ? view.route(fixture) : view.route;
    const checkDiagnostics = mode.kind === "check" && name === "appearance" && phone;
    if (checkDiagnostics) await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { configurable: true, value: true }));
    const response = await page.goto(url + pagePath(route) + (checkDiagnostics ? "?debug=keyboard" : ""), { waitUntil: "domcontentloaded" });
    if (response?.ok() !== true) throw new Error(`Could not load ${pagePath(route)} (HTTP ${response?.status() ?? "unknown"})`);
    if (linkedWorkbench) {
      await pickProject(page, undefined);
      await page.locator('.repository-browser button[aria-label="收起仓库列表"]').click();
      const divider = page.getByRole("separator", { name: "调整分栏大小", exact: true });
      const box = (await divider.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 100);
      await page.mouse.down();
      await page.mouse.move(440, box.y + 100, { steps: 4 });
      await page.mouse.up();
      await page.mouse.move(0, 0);
    }
    await view.prepare?.(page, width, fixture);
    const ready = typeof view.ready === "function" ? view.ready(width) : view.ready;
    const readyElement = page.locator(ready).first().waitFor();
    if (view.after) await previewStep(`The preview source did not become visible (${ready})`, readyElement);
    else await readyElement;
    if (mode.kind === "check" && !await page.locator(".fv-html").isVisible() && await page.locator(".pick-launch").count()) {
      throw new Error("The page picker appeared without a rendered HTML preview");
    }
    const assets = Promise.all([loadImages(page.locator(".att-image img")), page.evaluate(async () => { await document.fonts.ready; })]);
    if (view.after) await previewStep("The source images or fonts did not load", assets);
    else await assets;
    if (checkDiagnostics) {
      const toggle = page.getByRole("switch", { name: "键盘诊断" });
      const control = page.locator(".appearance-settings .ui-switch-control");
      const panel = page.locator(".keyboard-diagnostics");
      await panel.waitFor({ timeout: 4000 });
      if (!await toggle.isChecked() || !(await panel.textContent())?.includes("standalone")) throw new Error("The keyboard query flag did not enable diagnostics in the installed app");
      await control.tap();
      await panel.waitFor({ state: "detached" });
      await control.tap();
      await page.reload({ waitUntil: "domcontentloaded" });
      await panel.waitFor();
      if (!await toggle.isChecked()) throw new Error("The phone's keyboard diagnostics setting did not survive reload");
      await navigateFromDrawer(page, "/code");
      await openAggregateOnPhone(page, width);
      await page.locator(".conv-main .composer textarea:visible").first().focus();
      await page.waitForFunction(() => {
        const panel = document.querySelector(".keyboard-diagnostics");
        const menu = document.querySelector(".phone-menu-button");
        return panel && menu && /composer bottom \d/.test(panel.textContent)
          && panel.getBoundingClientRect().top >= menu.getBoundingClientRect().bottom;
      }, undefined, { timeout: 4000 });
      await page.goto(url + pagePath(route), { waitUntil: "domcontentloaded" });
      await control.waitFor();
      await control.tap();
      await panel.waitFor({ state: "detached" });
    }
    if (mode.kind === "check" && name === "code") await checkTopicLabelAlignment(page);
    if (mode.kind === "check" && name === "tool-details") {
      await checkLongTopic(page, fixture);
      await page.locator(".brain-tool-toggle").click();
      await page.locator(".brain-tool-detail pre").nth(1).waitFor();
    }
    if (mode.kind === "check" && (name === "code" || name === "daily" || name === "pane-layout")) {
      await checkConversationStream(page, page.locator(".stream"), width, name !== "pane-layout");
    }
    if (mode.kind === "check" && phone && name === "code") {
      const message = page.locator(".stream .msg-text").first();
      const composer = page.locator(".composer textarea").first();
      await message.scrollIntoViewIfNeeded();
      const held = [(await message.elementHandle())!, (await composer.elementHandle())!] as const;
      const baseline = await drawnFontSizes(page, ...held);
      await page.evaluate(() => {
        localStorage.setItem("superagent2.chatFontScale", "extraLarge");
        window.dispatchEvent(new StorageEvent("storage", { key: "superagent2.chatFontScale" }));
      });
      await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--chat-font-scale") === "1.25");
      const enlarged = await drawnFontSizes(page, ...held);
      const readings = ["message", "composer"].map((name, index) => {
        const before = baseline[index]!;
        const after = enlarged[index]!;
        const ratio = after.size / before.size;
        return { ratio, shown: before.shown && after.shown, text: `${name} ${before.size}px to ${after.size}px, ratio ${ratio.toFixed(3)}, spanning ${before.top.toFixed(0)}..${before.bottom.toFixed(0)} then ${after.top.toFixed(0)}..${after.bottom.toFixed(0)}` };
      });
      const measured = readings.map(({ text }) => text).join("; ");
      if (readings.some(({ shown }) => !shown)) throw new Error(`Conversation text was not drawn on screen for the font size readings (${measured})`);
      if (readings.some(({ ratio }) => Math.abs(ratio - 1.25) > 0.01)) throw new Error(`Conversation font size did not update (${measured})`);
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)) throw new Error(`Conversation overflows at ${width}px`);
      }
      await page.reload({ waitUntil: "domcontentloaded" });
      await message.waitFor();
      if (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--chat-font-scale")) !== "1.25") throw new Error("Conversation font size did not survive reload");
      await page.evaluate(() => {
        localStorage.removeItem("superagent2.chatFontScale");
        window.dispatchEvent(new StorageEvent("storage", { key: "superagent2.chatFontScale" }));
      });
      await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--chat-font-scale") === "1");
      await page.setViewportSize(viewports.phone);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await checkPhoneComposer(page);
      await checkComposerButtonsInside(page);
    }
    if (mode.kind === "check" && (name === "code" || name === "transfer" && phone)) await checkComposerKeyboard(page, phone);
    if (mode.kind === "check" && name === "workbench-canvas") {
      await checkWaitingRows(page, width);
      await checkBatches(page, width);
      await checkTicketFilter(page, fixture);
      await checkBoardProjects(page);
    }
    if (mode.kind === "check" && name === "project-menu") await checkRepositoryMenu(page);
    if (mode.kind === "check" && name === "flows") await checkFlowPanes(page, width);
    if (mode.kind === "check" && name === "flows-canvas" && phone) {
      const canvas = page.locator(".flow-viewport");
      await canvas.dblclick({ position: { x: 8, y: 8 } });
      if (await page.locator(".flow-node-search, .flow-hud-tools, .flows-save").count() > 0) throw new Error("Phone canvas exposes editing controls");
      const before = await page.locator(".flow-node").count();
      await canvas.press("Delete");
      if (await page.locator(".flow-node").count() !== before) throw new Error("Phone canvas deletes nodes");
    }
    if (mode.kind === "check" && name === "flows-canvas" && !phone) {
      await page.locator(".flow-hud-zoom output").waitFor();
      await checkFlowDraft(page);
      await checkFlowCanvas(page);
      await checkConversationStream(page, page.locator(".flows-chat .stream"), width, false);
    }
    if (mode.kind === "check") {
      await loadImages(page.locator(".att-image img"));
      if (name === "ticket" && !phone) await page.locator(".ticket-jump button").first().waitFor({ timeout: 20_000 }).catch(() => undefined);
    }
    const phoneNavigation: LayoutTargets = { "navigation menu button": ".phone-menu-button" };
    const navigation: LayoutTargets = phone ? phoneNavigation : { "page rail": ".side" };
    const targets = { ...navigation, ...view.targets, ...view[width] };
    const issues = mode.kind === "check" ? await checkLayout(page, width, targets) : [];
    const checkBubbles = name === "code" || name === "daily" || name === "pane-layout";
    if (mode.kind === "check" && checkBubbles) issues.push(...await checkBrainBubbles(page, phone));
    if (mode.kind === "check" && (name === "code" || name === "daily")) issues.push(...await checkStreamFade(page));
    if (mode.kind === "check" && checkBubbles && !phone) {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForFunction(() => document.documentElement.dataset["theme"] === "dark");
      issues.push(...(await checkBrainBubbles(page, false)).map((issue) => `dark: ${issue}`));
      await page.emulateMedia({ colorScheme: "light" });
    }
    if (mode.kind === "check" && phone) {
      for (const [pixels, theme] of [[320, "light"], [320, "dark"], [390, "dark"]] as const) {
        const menu = await page.locator('[role="menu"]').count() > 0;
        if (menu) {
          await page.keyboard.press("Escape");
          await page.locator('[role="menu"]').waitFor({ state: "detached" });
        }
        await page.emulateMedia({ colorScheme: theme });
        await page.setViewportSize({ width: pixels, height: viewport.height });
        await page.waitForFunction((value) => document.documentElement.dataset["theme"] === value, theme);
        await page.evaluate(async () => {
          for (let frame = 0; frame < 4; frame += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
        });
        if (menu) {
          await view.prepare?.(page, width, fixture);
          await page.locator('[role="menu"]').waitFor();
        }
        const narrowIssues = [
          ...await page.evaluate(layoutProblems, { width: pixels, targets: phoneNavigation }),
          ...await page.evaluate(boardToolbarProblems),
          ...await page.evaluate(topicRowProblems),
        ];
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
    if (mode.kind === "check" && name === "topics" && issues.length === 0) await checkTopicPicker(page, width, fixture);
    if (mode.kind === "check" && name === "repository-list" && issues.length === 0) {
      await checkRepositoryList(page, width);
      await checkRepositoryListResize(page, width);
    }
    if (mode.kind === "check" && name === "linked-panes" && issues.length === 0) {
      if (phone && await page.locator(".workspace-link").count() !== 0) issues.push("Pane links are visible on phone");
      if (!phone) await checkLinkedWorkspace(page, fixture);
    }
    if (mode.kind === "check" && phone && name === "more" && issues.length === 0) await checkPhoneNavigation(page, fixture);
    if (mode.kind === "check" && name === "machines" && width === "desktop" && issues.length === 0) await checkLoadSettings(page);
    if (view.after !== undefined && issues.length === 0 && !showKeyboard) {
      await previewStep("Could not open and render the file attachment", view.after(page, width, fixture));
      if (mode.kind === "check") issues.push(...await checkLayout(page, width, {
        "file preview": ".fv-body",
        "preview filename": ".fv-header strong",
        "preview actions": ".fv-header button, .fv-header a",
      }));
      if (mode.kind === "check" && issues.length === 0 && name !== "approval-image") await checkFilePreview(page, width, name as FileViewName, fixture);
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
      if (!(await dialog.textContent())?.includes("大脑选择 · 巡检记录保存在这台 Mac 上。")) {
        issues.push("Start card is missing the brain's machine choice and reason");
      }
      if (!(await dialog.locator(".wb-start-plan").textContent())?.includes("发布复核后的巡检记录")) {
        issues.push("Start card is missing a later dependent ticket");
      }
    }
    if (mode.kind === "check" && name === "workbench-question" && issues.length === 0) {
      await showBoardCard(page, ".wb-question:has(.question-prompt-custom-input:only-child)");
      const reply = page.locator(".wb-question .question-prompt-custom-input:only-child");
      if (await reply.evaluate((input) => input.clientWidth < input.parentElement!.clientWidth / 2)) {
        issues.push("Worker reply is clipped to the option letter column");
      }
    }
    if (mode.kind === "check" && name === "workbench-question" && issues.length === 0 && !phone) {
      await checkQuestionDraft(page, url, fixture);
      await showBoardCard(page, ".wb-question:has(.question-prompt-custom-input:only-child)");
      const workerQuestion = page.locator(".wb-question").filter({ hasText: "花园周报发给谁？" });
      await workerQuestion.getByRole("textbox").fill("养护小组");
      await workerQuestion.getByRole("button", { name: "提交" }).click();
      await workerQuestion.waitFor({ state: "detached" });
      await showBoardCard(page, ".wb-question");
      const question = page.locator(".wb-question:visible");
      await question.getByRole("radio", { name: "归档记录" }).check();
      await question.getByRole("button", { name: "提交" }).click();
      await page.locator(".wb-owner .question-card:visible").waitFor({ state: "detached" });
    }
    if (mode.kind === "check" && name === "remote-conversation" && issues.length === 0) {
      const attachment = page.locator(".stream .msg-files a[download]").filter({ hasText: fixture.deliveredPreview.html }).first();
      await previewStep("Could not open and use the relayed HTML preview", (async () => {
        await showFile(page, attachment, "html");
        await checkHtmlInteractions(page, width);
      })());
    }
    if (mode.kind === "check" && name === "code") {
      await previewStep("Diagram check failed", checkDiagrams(page), 90_000);
      const chain = page.locator(".conversation-chains").first();
      await chain.scrollIntoViewIfNeeded();
      await checkStartActions(page, ".conversation-chains .conversation-chain-row .start-actions");
      const actions = page.locator(".conversation-hold .card-actions").first();
      await actions.waitFor();
      await actions.scrollIntoViewIfNeeded();
      const labels = await actions.locator("button").allTextContents();
      if (labels.join(",") !== "确认,拒绝") throw new Error(`The conversation hold card shows ${labels.join(",")} instead of 确认,拒绝`);
      const box = await actions.boundingBox();
      if (box === null || box.x < 0 || box.x + box.width > viewports[width].width) throw new Error("The conversation hold card actions leave the viewport");
    }
    if (mode.kind === "check") {
      if (phone && name === "ticket") await checkComposers(page, url, fixture);
      if (issues.length > 0) throw new Error(issues.join("\n"));
      process.stdout.write(`Layout passed for ${name} at ${width} (${viewports[width].width}px)\n`);
    } else {
      if (name === "ticket") await page.locator(".dhead").evaluate((element) => element.scrollIntoView({ block: "start" }));
      if (name === "machines" && phone) await page.locator(".machine-list").first().evaluate((card) => card.scrollIntoView({ block: "start" }));
      if (name === "usage" || name === "more") {
        const allowance = page.locator(".more-allowance");
        if (name === "more" && await allowance.count() !== 0) {
          await allowance.locator("summary").click();
          await allowance.getByText(/¥19\.80/).waitFor();
          await allowance.scrollIntoViewIfNeeded();
        }
        if (name === "usage" && !phone) {
          const ring = page.locator(".allowance-rings").getByRole("button", { name: /GPT .*\d+%/ });
          if (await page.locator(".rail-popover--allowance").count() > 0) await ring.hover();
          else await ring.click();
          await page.locator(".allowance-rings .rail-popover-content:popover-open").waitFor();
        }
      }
      if (name === "daily" || name === "code" || name === "pane-layout") {
        const interim = page.locator(".stream .chat-message-row .msg-text").getByText(interimReply, { exact: true });
        await interim.evaluate((element) => element.scrollIntoView({ block: "center" }));
        if (!phone) await interim.hover();
      }
      if (name === "flows-folder-trigger" && !phone) {
        const trigger = page.locator('.flow-node[data-node="arrived"] .flow-node-head');
        await trigger.hover();
        const head = (await trigger.boundingBox())!;
        await page.mouse.down();
        await page.mouse.move(head.x + head.width / 2 - 8, head.y + head.height / 2 + 2, { steps: 3 });
        await page.locator(".flow-snap-guide").first().waitFor({ state: "attached" });
      }
      if (name === "workbench-question") {
        const question = page.locator(".wb-question:visible").filter({ has: page.getByRole("radio") });
        await question.getByRole("radio", { name: "归档记录" }).check();
        await question.getByRole("textbox").fill("对比上周的灌溉记录");
        await page.reload();
        await showBoardCard(page, ".wb-question:has(input[type=radio])");
      }
      if (name === "flows-canvas" && !phone) {
        const field = page.locator('.flow-node[data-node="analyze"] textarea.flow-node-content');
        await field.fill(await field.inputValue() + " 对比上周的记录。");
        await page.reload();
        await page.locator(".flows-status").getByText("已恢复未保存的草稿").waitFor();
        const table = page.locator(".flows-chat .stream .chat-message .msg-text .scroll-edges-view").filter({ has: page.locator("table") }).first();
        await table.evaluate((element) => {
          const stream = element.closest(".stream")!;
          const bubble = element.closest(".msg-text")!;
          stream.scrollTop += bubble.getBoundingClientRect().bottom - stream.getBoundingClientRect().bottom + 24;
        });
        await table.hover();
      }
      if (name === "remote-conversation") {
        const delivery = page.locator(".stream .delivery").first();
        await delivery.evaluate((entry) => {
          const stream = entry.closest(".stream")!;
          const box = entry.getBoundingClientRect();
          const view = stream.getBoundingClientRect();
          stream.scrollTop += box.top + box.height / 2 - (view.top + view.height / 2);
        });
      }
      if (showKeyboard) await showSimulatedKeyboard(page);
      const file = join(mode.out, `${name}-${width}.png`);
      await page.evaluate(() => {
        for (const animation of document.getAnimations()) {
          if (animation.timeline !== document.timeline) continue;
          try {
            animation.finish();
          } catch {
            animation.cancel();
          }
        }
      });
      await drawEntriesOnScreen(page);
      await page.screenshot({ path: file, animations: "allow" });
      process.stdout.write(`Saved ${file}\n`);
    }
  };
  try {
    await Promise.race([openView(), pageError]);
  } catch (error) {
    throw new Error(`${name} at ${width} (${viewport.width}px)\n${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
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

function paneTabProblems(): string[] {
  const rows = [...document.querySelectorAll<HTMLElement>(".workspace-pane .pane-tab-row")].filter((row) => row.getClientRects().length > 0);
  const pick = (element: Element | null | undefined, names: readonly string[]) => {
    if (element === null || element === undefined) return "missing";
    const style = getComputedStyle(element);
    return names.map((name) => `${name} ${style.getPropertyValue(name)}`).join(", ");
  };
  const describe = (row: HTMLElement): Record<string, string> => {
    const tab = row.querySelector('.pane-tab[aria-selected="true"]');
    const shape = row.querySelector(":scope > .tab-shape");
    const box = row.getBoundingClientRect();
    const tabBox = tab?.getBoundingClientRect();
    const shapeBox = shape?.getBoundingClientRect();
    const plain = tab?.querySelector(".agent-threads-state") === null;
    return {
      row: pick(row, ["height", "padding-left", "background-color", "border-bottom-width", "border-bottom-style", "border-bottom-color"]),
      tab: pick(tab, ["height", "padding-left", "padding-right", "border-radius", "font-family", "font-size", "font-weight", "line-height", "color", "background-color", "column-gap"]),
      ...plain ? {
        mark: pick(tab?.querySelector(".agent-threads-tab-close"), ["width", "height", "border-radius", "background-color"]),
        icon: pick(tab?.querySelector(".agent-threads-tab-icon"), ["width", "height", "opacity"]),
      } : {},
      title: pick(tab?.querySelector(".agent-threads-tab-title"), ["font-size", "font-weight", "color", "text-overflow"]),
      shape: pick(shape, ["border-top-width", "border-top-color", "border-left-color", "border-top-left-radius", "border-top-right-radius", "border-bottom-width"]),
      place: tabBox === undefined ? "missing" : `${(tabBox.top - box.top).toFixed(1)} from the top`,
      ...shapeBox === undefined || tabBox === undefined || shape?.hasAttribute("data-hidden") ? {} : {
        joins: `${(shapeBox.top - tabBox.top).toFixed(1)} above the tab, ${(shapeBox.bottom - box.bottom).toFixed(1)} below the row`,
      },
    };
  };
  const described = rows.map(describe);
  const keys = [...new Set(described.flatMap((row) => Object.keys(row)))];
  return keys.flatMap((key) => {
    const found = described.map((row, index) => ({ index, value: row[key] })).filter((row) => row.value !== undefined);
    const first = found[0];
    return first === undefined ? [] : found.filter((row) => row.value !== first.value)
      .map((row) => `pane tab row ${row.index + 1} ${key} is ${row.value}, row ${first.index + 1} has ${first.value}`);
  });
}

function headerRowProblems(): string[] {
  const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
  const edges = (box: DOMRect) => `${box.top.toFixed(1)}–${box.bottom.toFixed(1)}`;
  const problems: string[] = [];
  const panes = [...document.querySelectorAll(".workspace-pane")].filter(visible);
  if (document.querySelector(".workspace-tabs, .workspace-tab, .workspace-pane-bar") !== null) problems.push("a pane still renders a tab row");
  const headers = ".sidebar-topbar, .conversation-header, .flows-head, .conv--transfer .conv-bar, .fv-header";
  const rows = panes.flatMap((pane, index) => {
    const sheet = pane.querySelector(".workspace-content")!;
    const content = { top: sheet.getBoundingClientRect().top + sheet.clientTop };
    const preset = pane.querySelector(".preset-header");
    const found = preset ? [preset] : [...pane.querySelectorAll(`.workspace-content :is(${headers})`)].filter(visible);
    if (found.length === 0) problems.push(`pane ${index + 1} has no header row`);
    return found.map((element) => {
      const box = element.getBoundingClientRect();
      const name = element.classList[0] ?? element.tagName;
      const host = element.closest(".flows")?.getBoundingClientRect().width ?? Infinity;
      const wraps = element.matches(".flows-head") && host <= 600;
      if (Math.abs(box.top - content.top) > 0.5) problems.push(`pane ${index + 1} ${name} starts at ${box.top.toFixed(1)}, not at the top of its pane (${content.top.toFixed(1)})`);
      if (!wraps && Math.abs(box.height - 38) > 0.5) problems.push(`pane ${index + 1} ${name} is ${box.height.toFixed(1)}px tall, not 38px`);
      return { pane: index + 1, name, box, wraps };
    });
  });
  const first = rows.find((row) => !row.wraps);
  for (const row of rows) {
    if (first === undefined) break;
    if (Math.abs(row.box.top - first.box.top) > 0.5 || !row.wraps && Math.abs(row.box.bottom - first.box.bottom) > 0.5) {
      problems.push(`pane ${row.pane} ${row.name} spans ${edges(row.box)}, pane ${first.pane} ${first.name} spans ${edges(first.box)}`);
    }
  }
  return problems;
}

function topicRowProblems(): string[] {
  const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
  const problems: string[] = [];
  const parts = [".agent-row-avatar", ".agent-row-name strong", ".agent-role-badge", ".agent-row-time", ".agent-row-wait-chip", ".agent-row-preview", ".topic-actions-button"];
  for (const list of document.querySelectorAll<HTMLElement>(".topic-browser-scroll")) {
    if (!visible(list)) continue;
    const view = list.getBoundingClientRect();
    const left = view.left + list.clientLeft;
    const right = left + list.clientWidth;
    const style = getComputedStyle(list);
    if (style.scrollbarWidth !== "none" || style.scrollbarGutter !== "auto" || list.offsetWidth - list.clientWidth - list.clientLeft * 2 > 0.5) problems.push("a row list reserves room for a scrollbar");
    if (list.scrollWidth > list.clientWidth) problems.push(`a row list scrolls sideways (${list.scrollWidth}px in ${list.clientWidth}px)`);
    for (const item of list.querySelectorAll(".topic-row, .repository-row")) {
      const link = item.querySelector(".agent-row")!;
      const row = link.getBoundingClientRect();
      if (row.bottom <= view.top || row.top >= view.bottom) continue;
      const title = item.querySelector("strong")?.textContent ?? "";
      const start = row.left - left;
      const end = right - row.right;
      if (start < 2 || end < 2 || Math.abs(start - end) > 0.5) problems.push(`${title}: the row background is inset ${start.toFixed(2)}px on the left and ${end.toFixed(2)}px on the right`);
      const boxes = parts.flatMap((selector) => [...item.querySelectorAll(selector)].filter((element) => visible(element) && (selector !== ".agent-row-preview" || element.textContent !== "")).map((element) => ({ selector, element, box: element.getBoundingClientRect() })));
      for (const { selector, box } of boxes) {
        if (box.width <= 0 || box.height <= 0 || box.left < row.left - 0.5 || box.right > row.right + 0.5 || box.top < row.top - 0.5 || box.bottom > row.bottom + 0.5) problems.push(`${title}: ${selector} (${box.left.toFixed(1)}–${box.right.toFixed(1)} × ${box.top.toFixed(1)}–${box.bottom.toFixed(1)}) is clipped by its row (${row.left.toFixed(1)}–${row.right.toFixed(1)} × ${row.top.toFixed(1)}–${row.bottom.toFixed(1)})`);
        if (box.right > right - start + 0.5) problems.push(`${title}: ${selector} reaches into the right inset of its column`);
      }
      boxes.filter((box) => box.selector !== ".topic-actions-button").forEach((a, index, inline) => inline.slice(index + 1).forEach((b) => {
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
    for (const control of composer.querySelectorAll("button, label, select, textarea, .composer-attachment")) {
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
  for (const [selector, area] of [[".wb-toolbar-bar", ".wb-canvas"], [".flows-project-hud", ".flows"]] as const) {
    for (const toolbar of [...document.querySelectorAll(selector)].filter(visible)) {
      const name = selector === ".wb-toolbar-bar" ? "board" : "flows";
      const host = toolbar.closest(area)!;
      const room = host.getBoundingClientRect();
      const bar = toolbar.getBoundingClientRect();
      const controls = [...toolbar.querySelectorAll(":scope > .ui-button, :scope > * > .ui-button")].filter(visible)
        .map((element) => ({ name: element.getAttribute("aria-label") ?? (element.textContent?.trim() || element.className), box: element.getBoundingClientRect() }));
      if (controls.length === 0) problems.push(`the ${name} toolbar has no controls`);
      if (bar.left < room.left - 0.5 || bar.right > room.right + 0.5) problems.push(`the ${name} toolbar (${bar.left.toFixed(1)}–${bar.right.toFixed(1)}) leaves its ${room.width.toFixed(0)}px pane (${room.left.toFixed(1)}–${room.right.toFixed(1)})`);
      if (getComputedStyle(toolbar).backdropFilter === "none") problems.push(`the ${name} toolbar does not float over the canvas`);
      for (const control of controls) {
        if (Math.abs(control.box.height - controls[0]!.box.height) > 0.5) problems.push(`${name} control ${control.name} is ${control.box.height.toFixed(1)}px tall, ${controls[0]!.name} is ${controls[0]!.box.height.toFixed(1)}px`);
      }
      const middle = (box: DOMRect) => box.top + box.height / 2;
      if (room.width > (name === "board" ? 380 : 600) && controls.some((part) => Math.abs(middle(part.box) - middle(controls[0]!.box)) > 1)) problems.push(`${name} toolbar parts do not share one line in a ${room.width.toFixed(0)}px pane: ${controls.map((part) => `${part.name} ${middle(part.box).toFixed(1)}`).join(", ")}`);
      if (name === "board" && bar.top - room.top < 8) problems.push(`a board toolbar group sits ${(bar.top - room.top).toFixed(1)}px below the top of its canvas`);
      for (const part of controls) {
        if (part.box.left < bar.left - 0.5 || part.box.right > bar.right + 0.5 || part.box.top < bar.top - 0.5 || part.box.bottom > bar.bottom + 0.5) problems.push(`${name} control ${part.name} leaves the toolbar`);
      }
    }
  }
  for (const canvas of [...document.querySelectorAll(".wb-canvas")].filter(visible)) {
    const left = canvas.getBoundingClientRect().left + canvas.clientLeft;
    const right = left + canvas.clientWidth;
    const actions = canvas.querySelector(".wb-toolbar-actions");
    const project = canvas.querySelector(".wb-toolbar-project");
    if (actions === null || !visible(actions)) {
      problems.push("the board has no action group");
      continue;
    }
    const end = actions.getBoundingClientRect();
    if (right - end.right > 16) problems.push(`the board actions end ${(right - end.right).toFixed(1)}px before the right edge of the canvas`);
    if (project === null || !visible(project)) continue;
    const start = project.getBoundingClientRect();
    if (start.left - left > 16) problems.push(`the board repository dropdown starts ${(start.left - left).toFixed(1)}px after the left edge of the canvas`);
    if (Math.min(start.right, end.right) - Math.max(start.left, end.left) > 0.5 && Math.min(start.bottom, end.bottom) - Math.max(start.top, end.top) > 0.5) problems.push("the board repository dropdown overlaps the board actions");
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
    if (todos.scrollWidth > todos.clientWidth + 1) problems.push("灵感 overflows its pane");
    const sidebar = todos.querySelector(".todo-sidebar");
    const content = todos.querySelector(".todo-content");
    if (sidebar !== null && content !== null && overlap(box(sidebar), box(content))) problems.push("灵感 navigation overlaps the list");
    const nav = [...todos.querySelectorAll(".todo-views a, .todo-list-links a, .todo-list-picker, .todo-list-manage")].filter(visible);
    separate("灵感 navigation", nav);
    for (const item of nav) if (!inside(box(item), area)) problems.push(`灵感 ${label(item)} leaves the pane`);
    const heading = todos.querySelector(".todo-heading");
    if (visible(todos.querySelector(".todo-list-picker")) && visible(heading) && heading.getAttribute("data-detail") !== "true" && box(heading).width > 1) problems.push("灵感 repeats the selected view as a heading");
    for (const row of todos.querySelectorAll(".todo-row")) {
      const parts = [...row.querySelectorAll(":scope > .todo-check, :scope > .todo-copy, :scope > .todo-topic, :scope > .todo-grip")].filter(visible);
      separate("灵感 row", parts);
      for (const part of parts) if (!inside(box(part), box(row))) problems.push(`灵感 row part ${label(part)} leaves its row`);
      const check = row.querySelector(".todo-check");
      const title = row.querySelector(".todo-title");
      if (check !== null && title !== null && box(title).left - box(check).right > 16) problems.push(`灵感 row leaves a ${(box(title).left - box(check).right).toFixed(0)}px gutter before the title`);
    }
  }
  const flows = pane.querySelector(".flows");
  if (visible(flows)) {
    if (flows.scrollWidth > flows.clientWidth + 1) problems.push("流程 overflows its pane");
    const head = flows.querySelector(".flows-head");
    if (visible(head)) {
      if (head.childElementCount === 0) problems.push("流程 shows an empty header band");
      if (!head.querySelector('[role="tablist"]') || head.querySelector("select, .canvas-hud")) problems.push("The flow header must contain only tabs");
    }
    const board = flows.querySelector(".flows-board");
    const column = flows.querySelector(".flows-canvas");
    if (visible(board) && visible(column)) {
      const huds = [...flows.querySelectorAll(".flow-hud, .flows-status, .flows-controls > .canvas-hud")].filter(visible);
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
  const settle = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const problems: string[] = [];
  try {
    await page.goto(url + pagePath({ view: "todos" }));
    await page.locator(".todo-row").first().waitFor();
    const todoPane = panes.filter({ has: page.locator(".todos-page") });
    const flowPane = panes.filter({ has: page.locator(".flows") });
    await page.locator('.side a[title="流程"]').click();
    await pickFlowProject(flowPane, "温室控制");
    await flowPane.locator(".flows-item", { hasText: "温室巡检周报" }).click();
    await flowPane.locator(".flow-node").first().waitFor();
    for (const width of [1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
        for (const [path, pane, ready] of [["/todos", todoPane, ".todo-row"], ["/flows", flowPane, ".flow-node"]] as const) {
          if (!await pane.isVisible()) await page.locator(`.side a[href^="${path}"]`).click();
          await pane.locator(ready).first().waitFor();
          await settle();
          const index = (await panePages(page)).indexOf(path.slice(1));
          const paneWidth = (await pane.boundingBox())!.width.toFixed(0);
          problems.push(...(await page.evaluate(panePageProblems, index)).map((problem) => `${width}px, ${paneWidth}px pane: ${problem}`));
          problems.push(...(await page.evaluate(boardToolbarProblems)).map((problem) => `${width}px, ${paneWidth}px pane: ${problem}`));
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
    try {
      if (route.request().method() !== "GET") return await route.continue();
      const response = await route.fetch();
      const type = response.headers()["content-type"] ?? "";
      if (!type.includes("json")) return await route.fulfill({ response });
      return await route.fulfill({ response, body: markWorking(await response.text(), topic) });
    } catch (error) {
      if (!closedPage(page, error)) throw error;
    }
  });
  const problems: string[] = [];
  const panes = page.locator(".workspace-pane");
  try {
    await page.goto(url + pagePath({ view: "conversations", conversation: topic }));
    await page.locator(".conv-main .composer").first().waitFor();
    for (const width of [1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      for (const label of ["工单", "灵感"]) {
        await page.locator(`.side a[title="${label}"]`).click();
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
    await page.locator('.side a[title="工单"]').click();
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
    const field = composer.locator("textarea");
    await field.fill("窄分栏里换行的草稿不能比旁边的模型选择还窄");
    await composer.locator(".brain-pill").waitFor();
    const editorWidth = (await field.boundingBox())!.width;
    const pillWidth = (await composer.locator(".brain-pill").boundingBox())!.width;
    if (editorWidth < pillWidth) problems.push(`A wrapped draft in the ${paneWidth.toFixed(0)}px pane is ${editorWidth.toFixed(1)}px wide beside a ${pillWidth.toFixed(1)}px model pill`);
    problems.push(...(await page.evaluate(composerProblems)).map((problem) => `${paneWidth.toFixed(0)}px pane, wrapped draft: ${problem}`));
    await field.fill("");
    await composer.locator('input[type="file"]').setInputFiles([
      { name: "greenhouse-north.png", mimeType: "image/png", buffer: tinyPng },
      { name: "greenhouse-south.png", mimeType: "image/png", buffer: tinyPng },
    ]);
    await composer.locator(".composer-attachment").nth(1).waitFor();
    await composer.locator(".composer-send").waitFor();
    problems.push(...(await page.evaluate(composerProblems)).map((problem) => `${paneWidth.toFixed(0)}px pane, two attachments: ${problem}`));
    await composer.locator('.composer-attachment[data-upload="done"]').nth(1).waitFor();
    const header = code.locator(".conversation-header");
    const headerBox = (await header.boundingBox())!;
    for (const part of await header.locator(".agent-threads-header > *, .conversation-header-actions > *").all()) {
      const box = await part.boundingBox();
      if (box !== null && box.x + box.width > headerBox.x + headerBox.width + 0.5) problems.push(`A header control leaves the ${paneWidth.toFixed(0)}px conversation header`);
    }
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.close();
  }
  if (problems.length > 0) throw new Error(`Shell rows:\n${problems.join("\n")}`);
}

async function checkRowInsets(browser: Browser, url: string): Promise<void> {
  const problems: string[] = [];
  const cases = [
    { viewport: { width: 1280, height: 900 }, scale: 1, phone: false },
    { viewport: { width: 1280, height: 900 }, scale: 1.25, phone: false },
    { viewport: { width: 1024, height: 768 }, scale: 1.25, phone: false },
    { viewport: { width: 390, height: 844 }, scale: 1.25, phone: true },
    { viewport: { width: 320, height: 640 }, scale: 1, phone: true },
  ] as const;
  for (const { viewport, scale, phone } of cases) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: scale, isMobile: phone, hasTouch: phone, colorScheme: "light", reducedMotion: "reduce", locale: "zh-CN", timezoneId: "UTC", serviceWorkers: "block" });
    page.setDefaultTimeout(15_000);
    const where = `${viewport.width}px at ${scale * 100}%`;
    const measure = async (label: string) => problems.push(...(await page.evaluate(topicRowProblems)).map((problem) => `${where}, ${label}: ${problem}`));
    const hover = async (label: string, row: Locator) => {
      if (phone) return;
      await row.hover();
      await row.evaluate(applyAnimations);
      const background = await row.evaluate((element) => getComputedStyle(element).backgroundColor);
      if (background === "rgba(0, 0, 0, 0)") problems.push(`${where}, ${label}: the hovered row has no background`);
      await measure(`${label} with a hovered row`);
    };
    try {
      await page.goto(url + pagePath({ view: "code", conversation: null }));
      const rows = page.locator(".repository-browser .repository-row-link");
      await rows.first().waitFor({ state: "attached" });
      if (!phone && !await rows.first().isVisible()) await page.locator(".topic-panel-toggle").click();
      await rows.nth(3).waitFor();
      await measure("repository list");
      await hover("repository list", rows.nth(3));
      await page.locator('.repository-row[data-project="repo:demo/garden-notes"] .repository-row-link').click();
      await page.locator(".conv-main .composer:visible").first().waitFor();
      if (!phone) await measure("repository list with a selected row");
      await page.locator(".topic-picker-button:visible").first().click();
      const picker = page.locator(".topic-picker[open]");
      await picker.locator(".topic-row-link").first().waitFor();
      await measure("topic picker");
      await hover("topic picker", picker.locator(".topic-row-link").first());
    } finally {
      await page.close();
    }
  }
  if (problems.length > 0) throw new Error(`Row insets:\n${[...new Set(problems)].join("\n")}`);
}

async function checkLostReplies(browser: Browser, url: string, fixture: LayoutFixture): Promise<void> {
  const page = await browser.newPage({ viewport: viewports.desktop, reducedMotion: "reduce", locale: "zh-CN", timezoneId: "UTC", serviceWorkers: "block" });
  page.setDefaultTimeout(15_000);
  const dropFirstReply = async (pattern: string) => {
    let dropped = false;
    await page.route(pattern, async (route) => {
      if (route.request().method() !== "POST" || dropped) return route.continue();
      dropped = true;
      const accepted = await route.fetch();
      if (!accepted.ok()) return route.fulfill({ response: accepted });
      await route.abort("connectionreset");
    });
  };
  const sendTwice = async (form: Locator, text: string, what: string) => {
    const field = form.locator("textarea");
    const button = form.locator("button[type=submit]:not([disabled])");
    await field.fill(text);
    const lost = page.waitForEvent("requestfailed", (request) => request.method() === "POST");
    await button.click();
    await lost;
    await button.waitFor();
    if (await field.inputValue() !== text) throw new Error(`${what} lost its unsent text with the reply`);
    await button.click();
    await page.waitForFunction((element) => (element as HTMLTextAreaElement).value === "", await field.elementHandle());
    await page.reload();
  };
  const once = async (found: Locator, what: string) => {
    await found.first().waitFor();
    const count = await found.count();
    if (count !== 1) throw new Error(`A resend after a lost reply left ${count} copies of ${what}`);
  };
  const note = "回复丢失后重发的内容";
  try {
    await dropFirstReply(`**/api/tickets/${fixture.replyTicket}/messages`);
    await page.goto(url + pagePath({ view: "ticket", ticket: fixture.replyTicket }));
    await sendTwice(page.locator(".steer"), note, "The worker message");
    await once(page.locator(".timeline .work-msg-text").getByText(note, { exact: true }), "the worker message");
    await dropFirstReply("**/api/transfer");
    await page.goto(url + pagePath({ view: "transfer" }));
    const composerForm = page.locator(".conv--transfer .composer");
    await composerForm.locator('input[type="file"]').setInputFiles({ name: "resend.txt", mimeType: "text/plain", buffer: Buffer.from("resend") });
    await composerForm.locator('.composer-attachment[data-upload="done"]').waitFor();
    await sendTwice(composerForm, note, "The transfer entry");
    const entry = page.locator(".conv--transfer .stream article").filter({ hasText: note });
    await once(entry, "the transfer entry");
    await once(entry.locator(".msg-files a[download]"), "its file");
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.close();
  }
}

async function run(names: readonly ViewName[], widths: readonly Width[], mode: Mode, pageDir?: string, minimalIntegrations = false, remoteFixture = false): Promise<void> {
  const executablePath = chromiumExecutable();
  const scratch = process.platform === "win32" ? tmpdir() : resolve(process.env.SUPERAGENT2_ARTIFACTS_DIR || tmpdir());
  await mkdir(scratch, { recursive: true });
  const data = await mkdtemp(join(scratch, "page-layout-"));
  const push = names.includes("notifications") || (!minimalIntegrations && names.includes("settings"));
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
    const launch = async () => {
      browser = await chromium.launch({ executablePath, timeout: 0 });
      return browser;
    };
    await launch();
    const attempt = async (work: (current: Browser) => Promise<void>): Promise<void> => {
      for (let tries = 1; ; tries += 1) {
        const current = browser!.isConnected() ? browser! : await launch();
        try {
          await work(current);
          return;
        } catch (error) {
          const lost = !current.isConnected() || error instanceof Error && error.message === "Chromium page crashed";
          if (!lost || tries >= 3) throw error;
          const reason = error instanceof Error ? error.message.split(/\r?\n/)[0] : String(error);
          process.stderr.write(`Chromium was lost (${reason}); relaunching it and repeating the step\n`);
          if (current.isConnected()) await current.close().catch(() => undefined);
          await launch();
        }
      }
    };
    if (mode.kind === "check") {
      await Promise.race([attempt((current) => checkMobileShell(current, url, fixture)), stopped]);
      await Promise.race([attempt((current) => checkWorkspaceStatus(current, url)), stopped]);
    }
    const failures: string[] = [];
    for (const name of names) {
      for (const width of widths) {
        if (mode.kind === "check") process.stdout.write(`Checking ${name} at ${width} (${viewports[width].width}px)\n`);
        try {
          await Promise.race([attempt((current) => visit(current, url, fixture, name, width, mode)), stopped]);
        } catch (error) {
          const failure = error instanceof Error ? error.message : String(error);
          process.stderr.write(failure + "\n");
          failures.push(failure);
        }
      }
    }
    if (mode.kind === "check") {
      const checks = [
        [(current: Browser) => checkAccentWithoutBootstrap(current, url, fixture), "Accent changes and reloads with the appearance bootstrap blocked"],
        [(current: Browser) => checkCachedLaunch(current, url, fixture), "The topic list and the last topic open from the device cache with the hub stalled"],
        [(current: Browser) => checkLegacyScheduleProposals(current, url, fixture), "Legacy schedule proposals confirmed at both widths"],
        [(current: Browser) => checkTicketLog(current, url, fixture), "A ticket with 50,000 events opens on one page, loads older progress in place and skips items off screen"],
        [(current: Browser) => checkShellRows(current, url, fixture), "Header rows, topic rows, the board toolbar and the narrow composer passed at 1280px and 1920px"],
        [(current: Browser) => checkRowInsets(current, url), "Repository and topic rows keep equal insets at 100% and 125% scale"],
        [(current: Browser) => checkPanePages(current, url), "灵感 and 流程 passed in every split-pane width at 1280px and 1920px"],
        [(current: Browser) => checkStalePage(current, url, fixture), "A stale page reconnects, names an expired sign-in, catches up and refreshes for a new build"],
        [(current: Browser) => checkLostReplies(current, url, fixture), "A worker message and a transfer entry resent after a lost reply each arrived once"],
        [(current: Browser) => checkReadStates(current, url, fixture), "Failed reads, retries, the start card, model selects and long history names passed"],
      ] as const;
      for (const [check, passed] of checks) {
        try {
          await Promise.race([attempt(check), stopped]);
          process.stdout.write(`${passed}\n`);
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
  options: { view: { type: "string", multiple: true }, width: { type: "string" }, out: { type: "string" }, theme: { type: "string" }, "desktop-width": { type: "string" }, "desktop-height": { type: "string" }, "page-dir": { type: "string" }, "minimal-integrations": { type: "boolean" }, "remote-fixture": { type: "boolean" }, "phone-keyboard": { type: "boolean" }, help: { type: "boolean" } },
});
const names = Object.keys(views) as ViewName[];
const widths = Object.keys(viewports) as Width[];
const usage = [
  "pnpm layout [--view <name>] [--page-dir <built page dir>]",
  `pnpm screenshot --view <${names.join("|")}> [--width phone|desktop] [--desktop-width <pixels>] [--desktop-height <pixels>] [--out <dir>] [--theme light|dark] [--page-dir <built page dir>] [--minimal-integrations] [--remote-fixture] [--phone-keyboard]`,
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
  await run(values.view as ViewName[], values.width === undefined ? widths : [values.width as Width], { kind: "screenshot", out, theme: values.theme === "dark" ? "dark" : "light", desktopWidth, desktopHeight, phoneKeyboard: values["phone-keyboard"] ?? false }, values["page-dir"], values["minimal-integrations"], values["remote-fixture"]);
} else {
  process.stderr.write(`${usage}\n`);
  process.exitCode = 1;
}
