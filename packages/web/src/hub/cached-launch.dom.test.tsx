import { text } from "@super-agent2/catalog";
import type { Conversation, OwnerEntry } from "@super-agent2/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App.js";
import { openWindow } from "../live/conversation.js";
import { settingsSnapshot } from "../live/fixtures.js";
import { AppearancePage } from "../views/settings/AppearancePage.js";
import { PageCache } from "./page-cache.js";

const at = Date.UTC(2026, 11, 25);
const topics: Conversation[] = ["Greenhouse plan", "Garden notes"].map((title, index) => ({
  id: `topic-${index}`, title, repository: "owner/one", state: "idle", topicState: "active", provider: null, createdAt: at, updatedAt: at - index,
}));
const reply: OwnerEntry = { id: "o1", conversation: "topic-0", seq: 1, at, kind: "owner", text: "Water the seedlings", attachments: [], taken: true };

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WebSocket", class { static OPEN = 1; readyState = 0; close() {} send() {} });
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("renders the topic list and the last opened topic from the cache while the hub has not answered", async () => {
  const cache = new PageCache();
  cache.setList({ base: { brain: { linked: true, model: "m" }, conversations: topics, repositories: ["owner/one"], revision: "r1" }, rows: topics });
  cache.setSnapshot({ type: "settings", settings: settingsSnapshot({ repositories: [{ repository: "owner/one", account: "novan-xu", chosen: false, pinned: true }] }) });
  cache.setTopic(openWindow({ conversation: topics[0]!, turns: [], entries: [reply], pending: [], before: null, revision: 0 }));
  window.history.replaceState(null, "", "/code/topic-0");
  await act(async () => root.render(<App cache={cache} />));
  expect(host.querySelector(".stream")?.textContent).toContain("Water the seedlings");
  expect(host.textContent).toContain("Greenhouse plan");
  expect(host.textContent).toContain("Garden notes");
  expect(host.querySelector('[data-repository="owner/one"], .repository-row-link')).not.toBeNull();
});

it("clears the cache from the appearance settings", async () => {
  const clear = vi.fn(async () => true);
  await act(async () => root.render(<AppearancePage appearance={{ theme: "system", accent: "orange", chatFont: "standard" }} choose={() => undefined} clearCache={clear} />));
  const button = [...host.querySelectorAll("button")].find((each) => each.textContent === text("cache.clear"))!;
  await act(async () => button.click());
  expect(clear).toHaveBeenCalledOnce();
  expect(button.disabled).toBe(false);
});
