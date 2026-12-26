import { pagePath } from "@super-agent2/protocol";
import type { Page, Route } from "playwright";
import type { LayoutFixture } from "./layout-fixture.js";

export async function checkComposers(page: Page, url: string, { replyTicket, codeTopic }: LayoutFixture) {
  page.setDefaultTimeout(45_000);
  const topic = pagePath({ view: "code", conversation: codeTopic });
  const form = page.locator(".composer:visible, .steer:visible");
  const field = form.locator("textarea");
  const button = form.locator("button[type=submit]");
  const leave = async () => {
    await page.locator(".conv-bar .topic-list-back").click();
    await page.locator(".topic-picker-button").waitFor();
  };
  const returnToTopic = async () => {
    await page.locator(".topic-picker-button").click();
    await page.locator(`.topic-picker[open] .topic-row-link[href*="/${codeTopic}"]`).click();
    await page.locator(".conv-title").waitFor();
  };

  async function send(path: string, leaveBeforeSuccess = false) {
    const held = Promise.withResolvers<Route>();
    const match = (address: URL) => address.pathname === path;
    await page.route(match, route => {
      if (route.request().method() === "POST") held.resolve(route);
      else void route.continue();
    });
    await field.fill("First");
    const posted = page.waitForRequest(request => match(new URL(request.url())) && request.method() === "POST");
    await button.focus();
    await Promise.all([posted, form.evaluate(element => (element as HTMLFormElement).requestSubmit())]);
    const route = await held.promise;
    if (route.request().postDataJSON().text !== "First") throw new Error(`Unexpected message at ${path}`);
    if (leaveBeforeSuccess) await leave();
    else await field.pressSequentially(" later");
    await route.fulfill({ json: path === "/api/transfer" ? { ok: true } : { id: "sent", entry: { id: "sent", conversation: codeTopic, seq: 10000, at: Date.now(), kind: "owner", text: "First", taken: false } } });
    await page.unroute(match);
    if (leaveBeforeSuccess) await returnToTopic();
    await form.locator("button[type=submit]:not([aria-busy=true]):not(.is-busy)").waitFor();
    const actual = await field.inputValue();
    if (actual !== (leaveBeforeSuccess ? "" : " later")) throw new Error(`Unexpected draft at ${path}: ${JSON.stringify(actual)}`);
  }

  await page.goto(url + pagePath({ view: "ticket", ticket: replyTicket }));
  await send(`/api/tickets/${replyTicket}/messages`);
  await page.goto(url + pagePath({ view: "transfer" }));
  await field.waitFor();
  await send("/api/transfer");
  await page.goto(url + topic);
  const messages = `/api/conversations/${codeTopic}/messages`;
  await send(messages);
  const picker = form.locator('input[type="file"]');
  const file = (name: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
  const names = ["one.txt", "two.txt"];
  const uploads = Promise.withResolvers<void>();
  await page.route("**/api/attachments", async route => {
    await uploads.promise;
    await route.continue();
  });
  await picker.setInputFiles(names.map(file));
  await leave();
  if (await page.locator(".composer-attachment").count()) throw new Error("Attachments leaked to another draft");
  await returnToTopic();
  const checkFiles = async (state: string) => {
    for (const name of names) await page.locator(`.composer-attachment[title="${name}"][data-upload="${state}"]`).waitFor();
  };
  await checkFiles("uploading");
  uploads.resolve();
  await checkFiles("done");
  await page.unroute("**/api/attachments");
  await page.route("**/api/attachments", route => route.abort());
  await picker.setInputFiles(file("lost.txt"));
  await page.locator('[data-upload="failed"]').waitFor();
  await page.reload();
  await checkFiles("done");
  await page.locator(".composer-attachments [role=status]").waitFor();
  await send(messages, true);
  if (await page.locator(".composer-attachment").count()) throw new Error("Sent attachments returned");
}
