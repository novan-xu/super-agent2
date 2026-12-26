import type { Conversation, ConversationDetail, ConversationList, OwnerEntry } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { emptyConversation, openWindow } from "../live/conversation.js";
import { openDetail, receiveDetail, receiveWorkPage } from "../live/detail.js";
import { settingsSnapshot, ticket, workEvent } from "../live/fixtures.js";
import type { Answer } from "./api.js";
import type { CacheStore } from "./cache-store.js";
import { cacheLimits, PageCache, type PageCacheOptions, topicKey } from "./page-cache.js";

const conversation = (id: string, title = id): Conversation => ({ id, title, state: "idle", topicState: "active", repository: null, provider: null, createdAt: 1, updatedAt: 1 });
const message = (topic: string, seq: number): OwnerEntry => ({ id: `${topic}-${seq}`, conversation: topic, seq, at: seq, kind: "owner", text: `Message ${seq}`, attachments: [], taken: true });
const detail = (id: string, count = 1): ConversationDetail => ({ conversation: conversation(id), turns: [], entries: Array.from({ length: count }, (_, index) => message(id, index + 1)), pending: [], before: null, revision: 0 });

function memoryStore(): CacheStore & { readonly records: Map<string, unknown> } {
  const records = new Map<string, unknown>();
  return {
    records,
    get: async (keys) => keys.map((key) => structuredClone(records.get(key))),
    keys: async (prefix) => [...records.keys()].filter((key) => key.startsWith(prefix)),
    write: async (values, removed) => {
      for (const [key, value] of values) records.set(key, structuredClone(value));
      for (const key of removed) records.delete(key);
    },
    clear: async () => records.clear(),
  };
}

async function reopened(options: PageCacheOptions): Promise<PageCache> {
  const cache = new PageCache(options);
  await cache.load();
  const settled = Promise.withResolvers<void>();
  let calls = 0;
  cache.whenLoaded(() => { if ((calls += 1) === 2) settled.resolve(); });
  await settled.promise;
  return cache;
}

describe("the page cache", () => {
  it("gives back topics, streams, tickets, the list and the snapshots after a restart", async () => {
    const store = memoryStore();
    const cache = new PageCache({ store });
    await cache.load();
    const base: ConversationList = { brain: { linked: true, model: "m" }, conversations: [conversation("a"), conversation("b")], repositories: ["owner/one"], revision: "r1" };
    cache.setList({ base, rows: [{ ...conversation("a", "Live"), updatedAt: 2 }, base.conversations[1]!] });
    cache.setSnapshot({ type: "settings", settings: settingsSnapshot() });
    cache.setTopic(openWindow(detail("a", 2)));
    cache.setStream("daily", { entries: [], turns: [], before: null, loading: false, revision: 3 });
    const work = [workEvent(1, { kind: "text", block: "b", delta: "Hello" })];
    cache.setTicket(receiveWorkPage(receiveDetail(openDetail(1), { ticket: ticket(1), moves: [], attempts: [], rounds: [], switches: [], revision: "t1" }), { events: work, before: null }));
    await cache.flush();
    const next = await reopened({ store });
    expect(next.list()).toMatchObject({ base: { revision: "r1", conversations: [{ title: "a" }, { title: "b" }] }, rows: [{ title: "Live" }, { title: "b" }] });
    expect(next.snapshots()).toMatchObject([{ type: "settings" }]);
    expect(next.topic("a")).toMatchObject({ id: "a", through: 2, revision: 0, entries: [{ seq: 1 }, { seq: 2 }] });
    expect(next.stream("daily")).toMatchObject({ revision: 3 });
    expect(next.ticket(1)).toMatchObject({ id: 1, revision: "t1", paged: true, log: { events: [{ id: 1 }] } });
  });

  it("keeps the newest topics and a bounded window of each, and deletes the rest from the device", async () => {
    const store = memoryStore();
    const cache = new PageCache({ store });
    await cache.load();
    for (let index = 0; index < cacheLimits.topic + 5; index += 1) cache.setTopic(openWindow(detail(`t${index}`, index === 20 ? 250 : 1)));
    await cache.flush();
    expect([...store.records.keys()].filter((key) => key.includes("topic/"))).toHaveLength(cacheLimits.topic);
    store.records.set(`\n${topicKey("orphan")}`, {});
    const next = await reopened({ store });
    await next.flush();
    expect([...store.records.keys()].some((key) => key.includes("orphan"))).toBe(false);
    expect(next.topic("t4")).toBeUndefined();
    expect(next.topic("t5")).toBeDefined();
    expect(next.topic("t20")).toMatchObject({ before: 151, through: 250, entries: { length: 100 } });
  });

  it("drops what another version wrote and what no longer parses", async () => {
    const store = memoryStore();
    const cache = new PageCache({ store, version: "1" });
    await cache.load();
    cache.setTopic(openWindow(detail("a")));
    cache.setTopic(openWindow(detail("b")));
    await cache.flush();
    expect((await reopened({ store, version: "2" })).topic("a")).toBeUndefined();
    cache.setTopic(openWindow(detail("a")));
    cache.setTopic(openWindow(detail("b")));
    await cache.flush();
    store.records.set(`\n${topicKey("a")}`, { version: "1", value: { conversation: "broken" } });
    const next = await reopened({ store, version: "1" });
    expect(next.topic("a")).toBeUndefined();
    expect(next.topic("b")).toBeDefined();
    await next.flush();
    expect(store.records.has(`\n${topicKey("a")}`)).toBe(false);
  });

  it("keeps a remote-controlled peer apart, and clears everything on the device", async () => {
    const store = memoryStore();
    const own = new PageCache({ store });
    const peer = new PageCache({ store, scope: "/remote/studio" });
    await Promise.all([own.load(), peer.load()]);
    own.setTopic(openWindow({ ...detail("a"), conversation: conversation("a", "Own") }));
    peer.setTopic(openWindow({ ...detail("a"), conversation: conversation("a", "Peer") }));
    await Promise.all([own.flush(), peer.flush()]);
    expect((await reopened({ store })).topic("a")?.conversation?.title).toBe("Own");
    expect((await reopened({ store, scope: "/remote/studio" })).topic("a")?.conversation?.title).toBe("Peer");
    await own.clear();
    expect(store.records.size).toBe(0);
    expect(own.topic("a")).toBeUndefined();
  });

  it("stores nothing after the session was refused until the page is connected again", async () => {
    const store = memoryStore();
    const cache = new PageCache({ store });
    await cache.load();
    cache.setTopic(openWindow(detail("a")));
    await cache.flush();
    await cache.suspend();
    cache.setTopic(openWindow(detail("a")));
    await cache.flush();
    expect(store.records.size).toBe(0);
    cache.resume();
    cache.setTopic(openWindow(detail("a")));
    await cache.flush();
    expect((await reopened({ store })).topic("a")).toBeDefined();
  });

  it("keeps working in memory when the device refuses storage", async () => {
    const refuse = () => Promise.reject(new Error("No storage"));
    const cache = await reopened({ store: { get: refuse, keys: refuse, write: refuse, clear: refuse } });
    cache.setTopic(openWindow(detail("a")));
    await cache.flush();
    expect(cache.topic("a")).toBeDefined();
  });

  it("drops a prefetched window when the topic changed or was corrected meanwhile", async () => {
    const cache = new PageCache();
    const pending = Promise.withResolvers<Answer<ConversationDetail>>();
    const fetched = cache.prefetchTopic("a", () => pending.promise);
    expect(await cache.prefetchTopic("a", () => Promise.reject(new Error("Asked twice")))).toBeUndefined();
    cache.setTopic({ ...emptyConversation("a"), conversation: conversation("a", "Newer") });
    pending.resolve({ ok: true, value: detail("a") });
    expect(await fetched).toBeUndefined();
    expect(cache.topic("a")?.conversation?.title).toBe("Newer");
  });
});
