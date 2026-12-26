import type { Browser, Page, Route, WebSocketRoute } from "playwright";
import type { LayoutFixture } from "./layout-fixture.js";

const sizes = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } } as const;
const timeout = 20_000;

async function onPage(browser: Browser, width: keyof typeof sizes, work: (page: Page) => Promise<void>): Promise<void> {
  const phone = width === "phone";
  const page = await browser.newPage({ viewport: sizes[width], isMobile: phone, hasTouch: phone, colorScheme: "light", reducedMotion: "reduce", locale: "zh-CN", timezoneId: "UTC", serviceWorkers: "block" });
  page.setDefaultTimeout(timeout);
  try {
    await work(page);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.close();
  }
}

const refuse = (route: Route) => route.fulfill({ status: 502, contentType: "text/plain", body: "bad gateway" });
const offline = (page: Page) => page.addInitScript(() => {
  window.WebSocket = class extends EventTarget {
    static readonly OPEN = 1;
    readonly readyState = 0;
    send() {}
    close() {}
  } as unknown as typeof WebSocket;
});
const retryIn = (page: Page, scope: string) => page.locator(scope).getByRole("button", { name: "重试", exact: true });

async function checkTicket(page: Page, url: string, fixture: LayoutFixture): Promise<void> {
  const read = (address: URL) => address.pathname === `/api/tickets/${fixture.ticket}`;
  await offline(page);
  await page.route(read, refuse);
  await page.goto(`${url}/tickets/${fixture.ticket}`);
  const failure = page.locator(".ticket-page").getByRole("alert").filter({ hasText: "读取失败" });
  await failure.waitFor();
  await page.unroute(read);
  await retryIn(page, ".ticket-page").click();
  await page.locator(".ticket-page .dhead h2").waitFor();
  await failure.waitFor({ state: "detached" });
}

async function checkFlows(page: Page, url: string): Promise<void> {
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket("**/ws", (route) => {
    sockets.push(route);
    route.connectToServer();
  });
  const list = (address: URL) => address.pathname === "/api/flows";
  await page.route(list, refuse);
  await page.goto(`${url}/flows`);
  const browser = page.locator(".flows-list");
  await browser.getByText("读取失败", { exact: true }).waitFor();
  if (await browser.getByText("这里还没有流程").count() !== 0) throw new Error("A flow list that could not be read says there are no flows");
  await page.unroute(list);
  await retryIn(page, ".flows-list").click();
  await browser.locator(".flows-item").first().click();
  await page.waitForURL(/[?&]flow=/);
  const flow = new URL(page.url()).searchParams.get("flow")!;
  const path = `/api/flows/${flow}`;
  const nodes = page.locator(".flow-node");
  await nodes.first().waitFor();
  const before = await nodes.count();
  await page.route((address) => address.pathname === path, refuse);
  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === path && response.status() === 502);
  for (const socket of sockets) socket.send(JSON.stringify({ type: "flows.changed", flow, project: null }));
  await (await refreshed).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (await nodes.count() !== before) throw new Error("A failed refresh cleared the flow canvas");
}

async function checkHistory(page: Page, url: string): Promise<void> {
  let failing = true;
  await offline(page);
  await page.route((address) => address.pathname === "/api/tickets" && address.searchParams.get("scope") === "ended", async (route) => {
    if (new URL(route.request().url()).searchParams.has("before")) {
      return failing ? refuse(route) : route.fulfill({ json: { tickets: [], next: null } });
    }
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...await response.json() as object, next: "1.1" } });
  });
  await page.goto(`${url}/settings/history`);
  const long = page.locator(".lrow-repository[title='demo/a-repository-with-a-long-name-for-layout-testing']").first();
  await long.waitFor();
  const name = await long.evaluate((badge) => {
    const label = badge.querySelector("span")!;
    return { badge: badge.clientHeight, label: label.getBoundingClientRect().height, cut: label.scrollWidth > label.clientWidth, ellipsis: getComputedStyle(label).textOverflow };
  });
  if (name.label > name.badge || !name.cut || name.ellipsis !== "ellipsis") throw new Error(`A long repository name in history is not one line with an ellipsis: ${JSON.stringify(name)}`);
  await page.locator(".more button").click();
  await page.locator(".more").getByText("读取失败", { exact: true }).waitFor();
  failing = false;
  await retryIn(page, ".more").click();
  await page.locator(".more").waitFor({ state: "detached" });
}

async function checkStartCard(page: Page, url: string, fixture: LayoutFixture): Promise<void> {
  await page.goto(`${url}/code/${fixture.codeTopic}`);
  const card = page.locator(".conversation-chains").last();
  await card.locator(".conversation-chain-engine").first().waitFor();
  const problem = await card.evaluate((element) => {
    if (!/^第 \d+ 批$/.test(element.querySelector(".chain-block > strong")?.textContent ?? "")) return "The batch is not numbered as on the workbench";
    for (const identity of element.querySelectorAll(".conversation-chain-identity")) {
      const title = identity.querySelector<HTMLElement>(".conversation-chain-title")!;
      const where = identity.querySelector(".conversation-chain-where")!;
      if (title.scrollWidth > title.clientWidth) return `The title is cut off: ${title.textContent}`;
      if (title.getBoundingClientRect().bottom > where.getBoundingClientRect().top + 0.5) return "The title shares its row with the machine";
      if (where.querySelector(".conversation-chain-engine")?.textContent !== "Claude Code") return "The engine is not named as on the workbench";
    }
    return "";
  });
  if (problem !== "") throw new Error(problem);
}

async function checkModelSelects(page: Page, url: string): Promise<void> {
  for (const [path, selector] of [["/settings/models", ".brain-default"], ["/settings/models?detail=claude", ".model-select"]] as const) {
    await page.goto(url + path);
    await page.locator(selector).first().waitFor();
    const narrow = await page.locator(selector).evaluateAll((selects) => selects.flatMap((select) => {
      const copy = select.cloneNode(true) as HTMLSelectElement;
      copy.style.cssText = "position:absolute;width:max-content;min-width:0;max-width:none";
      select.parentElement!.append(copy);
      const needed = copy.getBoundingClientRect().width;
      copy.remove();
      return select.getBoundingClientRect().width + 0.5 < needed ? [`${select.getBoundingClientRect().width}px of ${needed}px`] : [];
    }));
    if (narrow.length > 0) throw new Error(`Model selects cut off their longest choice at ${path}: ${narrow.join(", ")}`);
  }
}

export async function checkReadStates(browser: Browser, url: string, fixture: LayoutFixture): Promise<void> {
  await onPage(browser, "phone", (page) => checkTicket(page, url, fixture));
  await onPage(browser, "desktop", (page) => checkFlows(page, url));
  await onPage(browser, "phone", (page) => checkHistory(page, url));
  await onPage(browser, "phone", (page) => checkStartCard(page, url, fixture));
  await onPage(browser, "desktop", (page) => checkModelSelects(page, url));
}
