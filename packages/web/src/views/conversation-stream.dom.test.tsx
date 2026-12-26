import { text } from "@super-agent2/catalog";
import { ClientMessage, type Conversation, type ConversationDetail, EngineTableBody, type OwnerEntry, type ToolEntry, type ServerMessage, settingsSections, type StreamEntry } from "@super-agent2/protocol";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { App } from "../App.js";
import { settingsSnapshot, ticket, workStatus } from "../live/fixtures.js";
import { loadEveryView } from "./lazy-views.js";

const at = Date.UTC(2026, 10, 19);
const repositories = ["owner/one", "owner/two"];
const topics: Conversation[] = [null, ...repositories].map((repository, index) => ({
  id: `topic-${index}`, title: `Topic ${index}`, repository, state: "idle", topicState: "active",
  provider: null, createdAt: at, updatedAt: at,
}));

function record(topic: Conversation, position: number, words: string): StreamEntry {
  return {
    position,
    topic: { id: topic.id, title: topic.title, repository: topic.repository },
    entry: { id: `${topic.id}-reply`, conversation: topic.id, seq: 1, at, kind: "text", turn: `${topic.id}-turn`, text: words },
  };
}

const daily = record(topics[0]!, 1, "Daily reply");
const first = record(topics[1]!, 2, "First repository reply");
const second = record(topics[2]!, 3, "Second repository reply");

class TestSocket {
  static readonly OPEN = 1;
  static current: TestSocket;
  static active = new Set<TestSocket>();
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  readonly messages: ClientMessage[] = [];

  constructor() {
    TestSocket.current = this;
    TestSocket.active.add(this);
  }

  open() {
    this.readyState = TestSocket.OPEN;
    this.onopen?.();
  }

  close() {
    this.readyState = 3;
    TestSocket.active.delete(this);
  }

  send(data: string) {
    this.messages.push(ClientMessage.parse(JSON.parse(data)));
  }

  deliver(message: z.input<typeof ServerMessage>) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

let host: HTMLDivElement;
let root: Root;

beforeAll(loadEveryView);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WebSocket", TestSocket);
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path === "/api/conversations?all=1"
    ? Response.json({ conversations: topics, repositories, brain: { linked: true } })
    : Response.json({}, { status: 404 })));
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(path: string) {
  window.history.replaceState(null, "", path);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await act(async () => {
    for (const socket of TestSocket.active) {
      socket.open();
      socket.deliver({ type: "settings", settings: settingsSnapshot({
        repositories: repositories.map((repository) => ({ repository, account: "novan-xu", chosen: false, pinned: true })),
      }) });
    }
  });
}

it("shows the global brain model alongside the default workbench and updates it live", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path === "/api/conversations?all=1"
    ? Response.json({ conversations: topics, repositories, brain: { linked: true, model: "gpt-current" } })
    : Response.json({}, { status: 404 })));
  await open("/workbench");
  const brainLine = () => host.querySelector(".rail-status .rail-popover-content .mono")?.textContent;
  expect(brainLine()).toBe("gpt-current");
  await act(async () => { for (const socket of TestSocket.active) socket.deliver({ type: "brain", brain: { linked: true, model: "claude-current" } }); });
  expect(brainLine()).toBe("claude-current");
  expect(host.querySelector(".brain-chip, .side .hub-card")).toBeNull();
  await act(async () => { for (const socket of TestSocket.active) socket.deliver({ type: "brain", brain: { linked: false, model: null } }); });
  expect(brainLine()).toBe(text("brain.offline"));
});

it("keeps remote navigation in the sidebar as the paired installations change", async () => {
  await open("/code");
  const remote = () => host.querySelector<HTMLAnchorElement>(`.side a[aria-label^="${text("navigation.remote")}"]`);
  const peer = { name: "studio-laptop", online: true };
  expect(remote()).toBeNull();

  await act(async () => TestSocket.current.deliver({ type: "peers", peers: [peer] }));
  expect(remote()?.getAttribute("href")).toBe("/remote/studio-laptop/");

  await act(async () => TestSocket.current.deliver({ type: "peers", peers: [{ ...peer, online: false }] }));
  expect(remote()?.getAttribute("aria-disabled")).toBe("true");
  await act(async () => TestSocket.current.deliver({ type: "peers", peers: [peer, { name: "travel-laptop", online: false }] }));
  expect(remote()?.getAttribute("href")).toBe("/remote");
  expect(remote()?.hasAttribute("aria-disabled")).toBe(false);
});

const media = {
  image: { id: "a".repeat(32), name: "garden.png", size: 42, mediaType: "image/png" },
  photo: { id: "c".repeat(32), name: "greenhouse.jpg", size: 42, mediaType: "image/jpeg" },
  video: { id: "d".repeat(32), name: "tour.mp4", size: 42, mediaType: "video/mp4" },
  notes: { id: "b".repeat(32), name: "garden-notes.txt", size: 16, mediaType: "text/plain" },
};

async function showAttachments(attachments: readonly (typeof media)[keyof typeof media][]) {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path === `/api/attachments/${media.notes.id}` ? new Response("Greenhouse notes")
    : path === "/api/conversations?all=1" ? Response.json({ conversations: topics, repositories, brain: { linked: true } })
    : Response.json({}, { status: 404 })));
  await open("/code");
  const conversation = topics[1]!;
  await act(async () => {
    const watch = lastWatch();
    if (watch.type !== "watch.stream") throw new Error("Missing conversation stream");
    showPage(watch.subscription, [{
      position: 1, topic: { id: conversation.id, title: conversation.title, repository: conversation.repository },
      entry: { id: "files", kind: "owner", conversation: conversation.id, seq: 1, at, text: "Attachments", taken: true, attachments: [...attachments] },
    }]);
  });
}

const popup = () => host.querySelector<HTMLDialogElement>("dialog.media-popup");
const attachment = (name: string) => [...host.querySelectorAll<HTMLAnchorElement>(".msg-files a[download], .att-image")].find((link) => link.title === name || link.textContent?.includes(name))!;

it("opens delivery images in file order, including the first hidden image and mixed files", async () => {
  const conversation = topics[1]!;
  const files = ["one.png", "notes.txt", "two.svg", "three.jpg", "four.gif", "five.webp", "six.png"].map(name => ({ name, size: 42 }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("Notes")));
  await open(`/code/${conversation.id}`);
  await act(async () => TestSocket.current.deliver({ type: "topic.detail", requested: conversation.id, conversation, turns: [], entries: [
    { id: "delivery", kind: "delivery", conversation: conversation.id, seq: 1, at, turn: null, ticket: 42, files,
      title: { en: "Plan", zh: "计划" }, report: null, text: `![diagram](/api/attachments/${media.image.id})` },
  ] }));
  const row = host.querySelector(".delivery-images")!;
  expect([...row.querySelectorAll("img")].map(img => img.alt)).toEqual(["one.png", "two.svg", "three.jpg", "four.gif"]);
  expect(row.querySelector("svg")).toBeNull();
  expect(row.querySelector("img")?.getAttribute("loading")).toBe("lazy");
  expect(attachment("notes.txt").classList.contains("z-badge")).toBe(true);
  expect(attachment("five.webp").textContent).toBe("+2");
  await act(async () => attachment("five.webp").click());
  expect(popup()?.getAttribute("aria-label")).toBe("five.webp");
  await act(async () => history.back());
  await act(async () => attachment("one.png").click());
  const body = popup()!.querySelector(".fv-body")!;
  await act(async () => {
    body.dispatchEvent(Object.assign(new Event("touchstart", { bubbles: true }), { touches: [{ clientX: 180, clientY: 100 }] }));
    body.dispatchEvent(Object.assign(new Event("touchend", { bubbles: true }), { changedTouches: [{ clientX: 70, clientY: 105 }] }));
  });
  expect(popup()?.getAttribute("aria-label")).toBe("notes.txt");
  await act(async () => history.back());
  await act(async () => host.querySelector<HTMLImageElement>(".markdown-image")!.click());
  expect(popup()?.querySelector(".fv-image")?.getAttribute("src")).toBe(`/api/attachments/${media.image.id}`);
});

async function resizableMediaStream() {
  let resizeStream: ((entries: { readonly target: Element }[]) => void) | undefined;
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly resized: (entries: { readonly target: Element }[]) => void) {}
    observe(element: Element) {
      if (element.classList.contains("stream")) resizeStream = this.resized;
    }
    unobserve() {}
    disconnect() {}
  });
  await showAttachments([media.image]);
  const stream = host.querySelector<HTMLElement>(".conv-main .stream")!;
  let height = 500;
  let scrollTop = 0;
  Object.defineProperties(stream, {
    scrollHeight: { get: () => 1000 },
    clientHeight: { get: () => height },
    scrollTop: { get: () => scrollTop, set: (value: number) => { scrollTop = Math.min(value, 1000 - height); } },
  });
  return { stream, resize: () => resizeStream!([{ target: stream }]), setHeight: (value: number) => { height = value; stream.scrollTop = scrollTop; } };
}

it("preserves the stream position when it resizes behind a media popup", async () => {
  const { stream, resize, setHeight } = await resizableMediaStream();
  await act(async () => {
    stream.scrollTop = 480;
    stream.dispatchEvent(new Event("scroll"));
    attachment(media.image.name).click();
  });
  expect(popup()?.open).toBe(true);
  setHeight(440);
  await act(async () => resize());
  expect(stream.scrollTop).toBe(480);
  await act(async () => {
    stream.scrollTop = 540;
    stream.dispatchEvent(new Event("scroll"));
  });
  await act(async () => history.back());
  expect(popup()).toBeNull();
  expect(stream.scrollTop).toBe(480);
  await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await act(async () => {
    stream.scrollTop = 550;
    stream.dispatchEvent(new Event("scroll"));
    resize();
  });
  expect(stream.scrollTop).toBe(560);
});

it.each([
  { before: 458, afterResize: 458 },
  { before: 500, afterResize: 598 },
])("handles a resize delivered after Back at scrollTop $before", async ({ before, afterResize }) => {
  const { stream, resize, setHeight } = await resizableMediaStream();
  await act(async () => {
    stream.scrollTop = before;
    stream.dispatchEvent(new Event("scroll"));
    attachment(media.image.name).click();
  });
  await act(async () => history.back());
  expect(popup()).toBeNull();
  expect(stream.scrollTop).toBe(before);
  await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await act(async () => {
    stream.dispatchEvent(new Event("scroll"));
    setHeight(402);
    resize();
  });
  expect(stream.scrollTop).toBe(afterResize);
});

it.each([
  { before: 458, afterFrame: false },
  { before: 458, afterFrame: true },
  { before: 500, afterFrame: false },
  { before: 500, afterFrame: true },
])("recovers scrollTop $before after a viewport clamp around Back (after frame: $afterFrame)", async ({ before, afterFrame }) => {
  const { stream, resize, setHeight } = await resizableMediaStream();
  await act(async () => {
    stream.scrollTop = before;
    stream.dispatchEvent(new Event("scroll"));
    attachment(media.image.name).click();
  });
  if (!afterFrame) setHeight(560);
  await act(async () => history.back());
  await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  if (afterFrame) setHeight(560);
  expect(stream.scrollTop).toBe(440);
  await act(async () => {
    if (afterFrame) resize();
    stream.dispatchEvent(new Event("scroll"));
    if (!afterFrame) resize();
    setHeight(402);
    resize();
  });
  expect(stream.scrollTop).toBe(before);
});

it("opens images and videos in a popup and other attachments in another pane", async () => {
  await showAttachments([media.image, media.notes, media.photo, media.video]);
  const panes = () => [...host.querySelectorAll(".workspace-pane")];
  const stream = host.querySelector<HTMLElement>(".conv-main .stream")!;
  await act(async () => {
    stream.scrollTop = 48;
    stream.dispatchEvent(new Event("scroll"));
  });
  const path = location.pathname + location.search + location.hash;
  await act(async () => attachment(media.image.name).click());
  expect(popup()?.open).toBe(true);
  expect(popup()?.getAttribute("aria-label")).toBe(media.image.name);
  expect(popup()?.querySelector(".fv-image")?.getAttribute("alt")).toBe(media.image.name);
  expect(popup()?.querySelector(".fv-paging .num")?.textContent).toBe("1 / 3");
  expect(popup()?.querySelector(".fv-download")?.getAttribute("href")).toBe(`/api/attachments/${media.image.id}`);
  expect(popup()?.querySelector(".fv-external")?.getAttribute("href")).toMatch(/^\/code#file-view=/);
  expect(panes()).toHaveLength(2);
  expect(location.pathname + location.search + location.hash).toBe(path);
  const key = async (name: string) => act(async () => popup()!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })));
  await key("ArrowRight");
  expect(popup()?.querySelector(".fv-image")?.getAttribute("alt")).toBe(media.photo.name);
  await key("ArrowRight");
  const video = popup()?.querySelector("video");
  expect(video?.hasAttribute("controls")).toBe(true);
  expect(video?.hasAttribute("playsinline")).toBe(true);
  await key("ArrowRight");
  expect(popup()?.querySelector(".fv-paging .num")?.textContent).toBe("3 / 3");
  await key("ArrowLeft");
  expect(popup()?.querySelector(".fv-image")?.getAttribute("alt")).toBe(media.photo.name);
  await act(async () => popup()!.querySelector(".fv")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(popup()).toBeNull();
  expect(location.pathname + location.search + location.hash).toBe(path);
  expect(history.state?.superAgentMedia).toBeUndefined();
  expect(stream.scrollTop).toBe(48);
  expect(panes()).toHaveLength(2);
  expect(JSON.parse(localStorage.getItem("desktop.workspace")!).previews).toEqual([]);

  await act(async () => attachment(media.notes.name).click());
  expect(popup()).toBeNull();
  expect(panes()[2]?.querySelector(".fv-text")?.textContent).toBe("Greenhouse notes");
  expect(panes()[2]?.querySelector(".fv-paging")).toBeNull();
  const files = () => [...(panes()[2]?.querySelectorAll('[data-preview-tabs] [role="tab"]') ?? [])].map((tab) => tab.getAttribute("aria-label"));
  expect(files()).toEqual([media.notes.name]);

  await act(async () => attachment(media.video.name).click());
  expect(popup()?.querySelector("video")).not.toBeNull();
  await act(async () => history.back());
  expect(popup()).toBeNull();
  expect(files()).toEqual([media.notes.name]);
  await act(async () => attachment(media.image.name).click());
  await act(async () => popup()!.querySelector<HTMLButtonElement>(".fv-dismiss")!.click());
  expect(popup()).toBeNull();
  expect(files()).toEqual([media.notes.name]);
});

it("opens an image in a popup over the phone page and closes it with Back", async () => {
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const result = matchMedia(query);
    if (query === "(min-width: 768px)") Object.defineProperty(result, "matches", { value: false });
    return result;
  });
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path === `/api/attachments/${media.notes.id}` ? new Response("Greenhouse notes")
    : path === "/api/conversations?all=1" ? Response.json({ conversations: topics, repositories, brain: { linked: true } })
    : Response.json({}, { status: 404 })));
  const conversation = topics[1]!;
  await open(`/code/${conversation.id}`);
  await act(async () => TestSocket.current.deliver({ type: "topic.detail", requested: conversation.id, conversation, turns: [], entries: [
    { id: "files", kind: "owner", conversation: conversation.id, seq: 1, at, text: "Attachments", taken: true, attachments: [media.image, media.notes] },
  ] }));
  const path = location.pathname + location.search;
  await act(async () => attachment(media.image.name).click());
  expect(popup()?.querySelector(".fv-image")?.getAttribute("alt")).toBe(media.image.name);
  expect(popup()?.querySelector(".fv-paging")).toBeNull();
  expect(host.querySelector(".fv--fullscreen")).toBeNull();
  expect(location.pathname + location.search).toBe(path);
  await act(async () => history.back());
  expect(popup()).toBeNull();
  expect(location.pathname + location.search).toBe(path);
  expect(host.querySelector(".conv-main .stream")).not.toBeNull();
  await act(async () => attachment(media.notes.name).click());
  expect(popup()).toBeNull();
  expect(host.querySelector(".fv--fullscreen .fv-text")?.textContent).toBe("Greenhouse notes");
});

it("still restores an image tab saved before images opened in a popup", async () => {
  const file = { name: media.image.name, size: media.image.size, mime: media.image.mediaType, url: `/api/attachments/${media.image.id}` };
  localStorage.setItem("desktop.workspace", JSON.stringify({
    preset: "tickets", second: "tickets", focused: 2, sizes: {}, preview: file.url,
    conversation: "/code", tickets: "/tickets", todos: "/todos", flows: "/flows",
    previews: [{ path: `/code#file=${encodeURIComponent(JSON.stringify(file))}`, files: [file] }],
  }));
  await open("/code");
  const pane = host.querySelectorAll(".workspace-pane")[2];
  expect(pane?.querySelector(".fv-image")?.getAttribute("alt")).toBe(media.image.name);
  expect(pane?.querySelector('[data-preview-tabs] [role="tab"]')?.getAttribute("aria-label")).toBe(media.image.name);
  expect(popup()).toBeNull();
});

it("closes file tabs from their mark, the Delete key and a middle click", async () => {
  const files = [0, 1, 2].map((index) => ({ id: String(index + 1).repeat(32), name: `notes-${index}.txt`, size: 4, mediaType: "text/plain" }));
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path === "/api/conversations?all=1" ? Response.json({ conversations: topics, repositories, brain: { linked: true } })
    : path.startsWith("/api/attachments/") ? new Response("note") : Response.json({}, { status: 404 })));
  await open("/code");
  const conversation = topics[1]!;
  await act(async () => {
    const watch = lastWatch();
    if (watch.type !== "watch.stream") throw new Error("Missing conversation stream");
    showPage(watch.subscription, [{
      position: 1, topic: { id: conversation.id, title: conversation.title, repository: conversation.repository },
      entry: { id: "files", kind: "owner", conversation: conversation.id, seq: 1, at, text: "Notes", taken: true, attachments: files },
    }]);
  });
  const panes = () => [...host.querySelectorAll(".workspace-pane")];
  for (const opener of panes()[0]!.querySelectorAll<HTMLAnchorElement>(".msg-files a[download]")) await act(async () => opener.click());
  const tabs = () => [...(panes()[2]?.querySelectorAll<HTMLElement>("[data-preview-tabs] .pane-tab") ?? [])];
  expect(tabs().map((tab) => tab.getAttribute("aria-label"))).toEqual(files.map((file) => file.name));
  expect(panes()[2]?.querySelector(".preset-header")?.classList.contains("pane-tab-row")).toBe(true);
  await act(async () => tabs()[0]!.querySelector<HTMLElement>(".pane-tab-close")!.click());
  expect(tabs().map((tab) => tab.getAttribute("aria-label"))).toEqual(["notes-1.txt", "notes-2.txt"]);
  await act(async () => tabs()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })));
  expect(tabs().map((tab) => tab.getAttribute("aria-label"))).toEqual(["notes-2.txt"]);
  await act(async () => tabs()[0]!.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true })));
  expect(panes()).toHaveLength(2);
});

it("draws every pane tab row with the conversation tab parts and switches it by mouse and keyboard", async () => {
  await open("/code");
  const rows = () => [...host.querySelectorAll<HTMLElement>(".workspace-pane .pane-tab-row")];
  expect(rows().map((row) => row.classList.contains("conversation-header") ? "conversation" : row.classList.contains("preset-header") ? "preset" : "other")).toEqual(["conversation", "preset"]);
  for (const row of rows()) {
    expect(row.classList.contains("tab-shape-row")).toBe(true);
    expect(row.querySelector(":scope > .tab-shape")).not.toBeNull();
    expect(row.querySelector('.pane-tabs .agent-threads-tabs[role="tablist"] > .agent-threads-fill')).not.toBeNull();
    const selected = row.querySelector('.pane-tab[aria-selected="true"]')!;
    expect(selected.classList.contains("agent-threads-tab")).toBe(true);
    expect([...selected.children].map((part) => part.classList[0])).toEqual(["agent-threads-tab-close", "agent-threads-tab-title"]);
  }
  const tabs = () => [...rows()[1]!.querySelectorAll<HTMLElement>(".pane-tab")];
  expect(tabs().map((tab) => tab.querySelector(".pane-tab-mark svg") !== null && tab.querySelector(".pane-tab-close") === null)).toEqual([true, true]);
  const rail = (view: string) => host.querySelector<HTMLAnchorElement>(`.side a[href="/${view}"]`)!;
  await act(async () => tabs()[0]!.focus());
  await act(async () => tabs()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  expect(rail("todos").getAttribute("aria-current")).toBe("page");
  expect(tabs()[1]!.getAttribute("aria-selected")).toBe("true");
  await act(async () => tabs()[0]!.click());
  expect(rail("tickets").getAttribute("aria-current")).toBe("page");
  expect(tabs()[0]!.getAttribute("aria-selected")).toBe("true");
});

it("keeps separate drafts and send destinations for a repository topic and a daily topic", async () => {
  const sent: [string, string][] = [];
  const fetchTopic = async (path: string, request?: RequestInit) => {
    if (path === "/api/conversations?all=1") return Response.json({ conversations: topics, repositories, brain: { linked: true } });
    const topic = topics.find(({ id }) => path === `/api/conversations/${id}` || path === `/api/conversations/${id}/messages`);
    if (topic === undefined) return Response.json({}, { status: 404 });
    if (!path.endsWith("/messages")) return Response.json({ conversation: topic, entries: [], turns: [] });
    const { id, text: message } = JSON.parse(String(request?.body));
    sent.push([topic.id, message]);
    return Response.json({ entry: { id, at, seq: 2, conversation: topic.id, kind: "owner", text: message, attachments: [] } });
  };
  vi.stubGlobal("fetch", vi.fn(fetchTopic));
  localStorage.setItem("desktop.workspace", JSON.stringify({
    layout: "single", focused: 0, sizes: {}, placements: {},
    panes: [{ linked: true, active: "code", tabs: [{ id: "code", path: "/code/topic-1" }] }],
  }));
  await open("/conversations/topic-1");
  const socket = TestSocket.current;
  expect(socket.messages).toContainEqual(expect.objectContaining({ type: "watch", conversation: "topic-1", snapshot: true }));
  await act(async () => socket.deliver({ type: "topic.detail", requested: first.topic.id, conversation: topics[1]!, entries: [first.entry], turns: [] }));
  expect(log().textContent).toContain("First repository reply");
  const input = () => host.querySelector("textarea")!;
  const write = async (draft: string) => act(async () => {
    const field = input();
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, draft);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await write("Repository draft");
  window.history.pushState(null, "", "/daily/topic-0");
  await act(async () => window.dispatchEvent(new PopStateEvent("popstate")));
  expect(socket.messages).toContainEqual(expect.objectContaining({ type: "watch", conversation: "topic-0", snapshot: true }));
  await act(async () => socket.deliver({ type: "topic.detail", requested: daily.topic.id, conversation: topics[0]!, entries: [daily.entry], turns: [] }));
  expect(log().textContent).toContain("Daily reply");
  expect(log().textContent).not.toContain("First repository reply");
  expect(host.querySelector('.repository-row-link[aria-current="page"]')?.closest(".repository-row")?.getAttribute("data-project")).toBe("daily");
  expect(input().value).toBe("");
  await write("Daily draft");
  await act(async () => host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')!.click());
  expect(sent).toEqual([["topic-0", "Daily draft"]]);
  window.history.back();
  await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 0)); window.dispatchEvent(new PopStateEvent("popstate")); });
  expect(location.pathname).toBe("/code/topic-1");
  expect(input().value).toBe("Repository draft");
  await act(async () => host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')!.click());
  expect(sent).toEqual([["topic-0", "Daily draft"], ["topic-1", "Repository draft"]]);
});

function lastWatch() {
  return TestSocket.current.messages.findLast((message) => message.type === "watch.stream")!;
}

function showPage(subscription: number | undefined, entries: StreamEntry[], options: { resumed?: true; before?: number } = {}) {
  TestSocket.current.deliver({ type: "stream.page", subscription, entries, before: options.before ?? null, turns: [], resumed: options.resumed });
}

function log() {
  expect(host.querySelectorAll('[role="log"]')).toHaveLength(1);
  return host.querySelector('[role="log"]')!;
}

function replies() {
  return [...log().querySelectorAll(".msg-text")].map((message) => message.textContent);
}

async function selectTab(label: string) {
  const key = label === text("conversation.daily") ? "daily" : "all";
  const link = host.querySelector<HTMLAnchorElement>(`.repository-row[data-project="${key}"] a`)!;
  await act(async () => link.click());
}

async function selectRepository(repository: string) {
  const key = repository === "" ? "all" : `repo:${repository.toLowerCase()}`;
  await act(async () => host.querySelector<HTMLAnchorElement>(`.repository-row[data-project="${key}"] a`)!.click());
}

it.each(["desktop", "phone"])("opens scope history after a to-do hand-off on %s and follows classification", async (width) => {
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const media = matchMedia(query);
    if (query === "(min-width: 768px)") Object.defineProperty(media, "matches", { value: width === "desktop" });
    return media;
  });
  const todo = { id: "ad9f19d6-a31c-47aa-9189-af31e589f600", title: "Water the garden", notes: "", list: null,
    date: null, time: null, doneAt: null, position: 0, createdAt: at, updatedAt: at, topic: null };
  const topic: Conversation = { ...topics[0]!, id: "handed-off", title: todo.title, updatedAt: at + 1 };
  const entry = { id: "handoff", conversation: topic.id, seq: 1, at: at + 1, kind: "owner" as const, text: todo.title, attachments: [], taken: true };
  const handoff = (conversation: Conversation): StreamEntry => ({
    position: 4, topic: { id: topic.id, title: topic.title, repository: conversation.repository }, entry,
  });
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path === "/api/conversations?all=1") return Response.json({ conversations: topics, repositories, brain: { linked: true } });
    if (path === "/api/todos") return Response.json({ todos: [todo], lists: [], timeZone: "UTC" });
    if (path === `/api/todos/${todo.id}/handoff`) return Response.json({ topic: topic.id });
    return Response.json({}, { status: 404 });
  }));
  await open("/todos?view=inbox");
  await act(async () => host.querySelector<HTMLButtonElement>(".todo-topic button")!.click());
  const socket = TestSocket.current;
  expect(socket.messages).toContainEqual(expect.objectContaining({ type: "watch", conversation: topic.id, snapshot: true }));
  await act(async () => socket.deliver({ type: "topic.detail", requested: topic.id, conversation: topic, entries: [entry], turns: [] }));
  expect(location.pathname).toBe(`/daily/${topic.id}`);
  const personal = socket.messages.findLast((message) => message.type === "watch.stream" && message.scope?.kind === "daily");
  if (personal?.type !== "watch.stream") throw new Error("Daily stream was not requested");
  await act(async () => showPage(personal.subscription, [daily, handoff(topic)], { before: daily.position }));
  const messages = () => [...host.querySelectorAll(".stream:where(:not([hidden] *)) [data-entry] .msg-text")].map((element) => element.textContent);
  expect(messages()).toEqual(["Daily reply", todo.title]);
  expect(host.querySelector(".stream-older")).not.toBeNull();

  const classified: Conversation = { ...topic, repository: repositories[0]!, updatedAt: at + 2 };
  await act(async () => socket.deliver({ type: "conversation", conversation: classified }));
  expect(location.pathname + location.search).toBe(`/code/${topic.id}?repository=owner%2Fone&stream=1`);
  const repository = socket.messages.findLast((message) => message.type === "watch.stream" && message.scope?.kind === "repository");
  expect(repository).toMatchObject({ scope: { kind: "repository", repository: repositories[0] } });
  if (repository?.type !== "watch.stream") throw new Error("Repository stream was not requested");
  expect(repository.after).toBeUndefined();
  await act(async () => {
    showPage(personal.subscription, [daily, handoff(topic)]);
    showPage(repository.subscription, [first, handoff(classified)]);
  });
  expect(messages()).toEqual(["First repository reply", todo.title]);
});

describe("switching conversation streams", () => {
  it("labels code stream topics with their alias, short name, local name, or pending status", async () => {
    await open("/conversations");
    const pending = { ...topics[0]!, id: "pending", needsRepository: true as const };
    const local = { ...topics[0]!, id: "local", repository: "local:plant-log" };
    await act(async () => {
      TestSocket.current.deliver({ type: "settings", settings: settingsSnapshot({
        repositories: [{ repository: "owner/one", alias: "Garden / Notes", account: "novan-xu", chosen: false, pinned: true }],
        localProjects: [{ id: "local:plant-log", name: "Plant Log", path: "/projects/plant-log", machines: null, active: true, createdAt: at, updatedAt: at }],
      }) });
      showPage(lastWatch().subscription, [
        first, second, record(local, 4, "Local reply"),
        { ...record(pending, 5, "Pending reply"), topic: { id: pending.id, title: pending.title, repository: null, needsRepository: true } },
      ]);
    });
    expect([...log().querySelectorAll(".topic-label .topic-repo")].map((label) => label.textContent)).toEqual([
      "Garden / Notes", "two", "Plant Log", text("conversation.repository.pending"),
    ]);
  });

  it("discards previous subscriptions and renders each entry once, even when it is replayed at a new position", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await open("/conversations");
    const code = lastWatch();
    await act(async () => showPage(code.subscription, [first, second], { before: first.position }));
    expect(replies()).toEqual(["First repository reply", "Second repository reply"]);
    const scroller = log().parentElement!;
    Object.defineProperty(scroller, "scrollHeight", { get: () => 500 });
    scroller.scrollTop = 120;
    await act(async () => host.querySelector<HTMLButtonElement>(".stream-older")!.click());
    expect(TestSocket.current.messages.at(-1)).toEqual({ type: "read.stream", before: first.position });

    await selectTab(text("conversation.daily"));
    const personal = lastWatch();
    expect(personal).toMatchObject({ scope: { kind: "daily" } });
    expect(personal.after).toBeUndefined();
    expect(scroller.scrollTop).toBe(500);
    await act(async () => {
      showPage(code.subscription, [first, second], { resumed: true });
      TestSocket.current.deliver({ ...second, type: "stream.entry", subscription: code.subscription });
      showPage(personal.subscription, [daily]);
    });
    expect(replies()).toEqual(["Daily reply"]);

    await selectTab(text("conversation.code"));
    const nextCode = lastWatch();
    await act(async () => {
      showPage(nextCode.subscription, [first, second]);
      showPage(nextCode.subscription, [{ ...first, position: 20 }], { resumed: true });
      TestSocket.current.deliver({ ...second, position: 21, type: "stream.entry", subscription: nextCode.subscription });
      showPage(personal.subscription, [daily], { resumed: true });
      showPage(code.subscription, [record(topics[1]!, 12, "Stale code reply")]);
    });
    expect(replies()).toEqual(["First repository reply", "Second repository reply"]);
    expect(log().parentElement).toBe(scroller);

    await selectRepository(repositories[0]!);
    const one = lastWatch();
    await act(async () => showPage(one.subscription, [first]));
    expect(replies()).toEqual(["First repository reply"]);

    await selectRepository(repositories[1]!);
    const two = lastWatch();
    await act(async () => {
      showPage(two.subscription, [second]);
      TestSocket.current.deliver({ ...first, type: "stream.entry", subscription: one.subscription });
      showPage(nextCode.subscription, [record(topics[2]!, 22, "Stale repository reply")], { resumed: true });
    });
    expect(replies()).toEqual(["Second repository reply"]);
    expect(log().parentElement).toBe(scroller);
    expect(errors).not.toHaveBeenCalled();
  });

  it("loads the default code and ticket pages separately from the old workbench URL and shares the repository both ways", async () => {
    await open("/workbench");
    const [codePane, boardPane] = host.querySelectorAll(".workspace-pane");
    expect(host.querySelector(".workspace-tabs, .workspace-pane-bar, .workspace-tab")).toBeNull();
    expect(codePane?.querySelector(".workspace-content")?.getAttribute("aria-label")).toBe(text("navigation.conversation"));
    expect(codePane?.querySelector(".repository-browser")).not.toBeNull();
    expect(boardPane?.querySelector(".workspace-content")?.getAttribute("aria-label")).toBe(text("navigation.tickets"));
    expect(boardPane?.querySelector(".wb-canvas .wb-toolbar .project-select")).not.toBeNull();
    expect(boardPane?.querySelector(".conv")).toBeNull();
    const current = () => boardPane!.querySelector(".project-select")!.getAttribute("aria-label");
    expect(current()).toBe(text("projects.current", { project: text("board.all") }));
    await act(async () => boardPane!.querySelector<HTMLButtonElement>(".project-select")!.click());
    await act(async () => document.querySelector<HTMLElement>('[role="menuitemradio"][data-value="owner/one"]')!.click());
    expect(location.pathname + location.search).toBe("/tickets?repository=owner%2Fone");
    expect(codePane?.querySelector('.repository-row-link[aria-current="page"]')?.getAttribute("href")).toBe("/code?repository=owner%2Fone");
    expect(codePane?.querySelector('.repository-tab[aria-selected="true"]')?.getAttribute("data-repository")).toBe("owner/one");
    const dailyTab = codePane!.querySelector<HTMLElement>('.repository-row[data-project="daily"] a')!;
    await act(async () => { dailyTab.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); dailyTab.click(); });
    expect(location.pathname + location.search).toBe("/daily");
    expect(current()).toBe(text("projects.current", { project: text("conversation.daily") }));
    await selectRepository("");
    expect(current()).toBe(text("projects.current", { project: text("board.all") }));
  });
});

it.each(["close", "Escape", "Back"])("keeps the current topic and project through ticket open and %s", async (action) => {
  const topic = topics[1]!;
  await open("/code/topic-1?repository=owner%2Fone");
  const card = ticket(7, { state: "working", repository: topic.repository, conversation: topics[2]!.id, work: workStatus() });
  await act(async () => {
    for (const socket of TestSocket.active) socket.deliver({ type: "tickets", tickets: [card], reviews: [] });
  });
  const expectOriginal = () => {
    expect(host.querySelector(".conversation-header .topic-current-button")?.getAttribute("title")).toBe(topic.title);
    expect(host.querySelector('.repository-row-link[aria-current="page"]')?.getAttribute("title")).toBe(topic.repository);
    expect(host.querySelector(".wb-project")?.getAttribute("title")).toBe(topic.repository);
  };
  expectOriginal();
  await act(async () => host.querySelector<HTMLAnchorElement>('.wb-slot[data-ticket="7"] .wb-card')!.click());
  const popup = host.querySelector<HTMLDialogElement>(".ticket-popup[open]")!;
  expect(popup).not.toBeNull();
  expectOriginal();
  await act(async () => {
    if (action === "close") popup.querySelector<HTMLButtonElement>(".ticket-popup-close")!.click();
    else if (action === "Escape") popup.dispatchEvent(new Event("cancel", { cancelable: true }));
    else window.history.back();
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(host.querySelector(".ticket-popup[open]")).toBeNull();
  expectOriginal();
});

it("still follows an explicit topic link on the board", async () => {
  const topic = topics[2]!;
  const pending: Conversation = { ...topic, pendingQuestions: [{
    id: "question", conversation: topic.id, seq: 1, at, kind: "question", turn: "turn", answer: null,
    questions: [{ id: "choice", prompt: "Choose", required: true, multiple: false, options: [{ id: "archive", label: "Archive" }, { id: "keep", label: "Keep" }] }],
  }] };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path === "/api/conversations?all=1"
    ? Response.json({ conversations: [pending], repositories, brain: { linked: true } })
    : Response.json({}, { status: 404 })));
  await open("/tickets");
  await act(async () => host.querySelector<HTMLAnchorElement>(".wb-question-topic")!.click());
  expect(host.querySelector(".conversation-header .topic-current-button")?.getAttribute("title")).toBe(topic.title);
  expect(host.querySelector(".wb-project")?.getAttribute("title")).toBe(topic.repository);
});

it("puts the board or to-dos above the conversation in portrait and flows in a single pane", async () => {
  const original = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const media = original(query);
    if (query === "(orientation: portrait)") Object.defineProperty(media, "matches", { value: true });
    return media;
  });
  await open("/");
  const panes = () => [...host.querySelectorAll<HTMLElement>(".workspace-pane")];
  for (const view of ["todos", "tickets"]) {
    await act(async () => host.querySelector<HTMLAnchorElement>(`.side a[href="/${view}"]`)!.click());
    expect(panes().map((pane) => pane.style.gridRow)).toEqual(["3", "1"]);
    expect(host.querySelector(".workspace-divider")?.getAttribute("aria-orientation")).toBe("horizontal");
  }
  await act(async () => host.querySelector<HTMLAnchorElement>('.side a[href="/flows"]')!.click());
  expect(panes()).toHaveLength(1);
  expect(panes()[0]?.querySelector(".flows")).not.toBeNull();
});

it("groups repositories and updates settings and the ticket repository filter", async () => {
  const archived = "owner/empty";
  let snapshot = settingsSnapshot({
    repositories: [
      { repository: "owner/one", account: "novan-xu", chosen: false, pinned: true },
      { repository: archived, account: "nuofan-island", chosen: false, pinned: false },
    ],
  });
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/repositories/alias") {
      const { repository, alias } = JSON.parse(String(init?.body));
      snapshot = { ...snapshot, repositories: snapshot.repositories.map((row) => row.repository === repository ? { ...row, alias } : row) };
      for (const socket of TestSocket.active) socket.deliver({ type: "settings", settings: snapshot });
      return Response.json(snapshot);
    }
    if (path === "/api/repositories/account") {
      const { repository, account } = JSON.parse(String(init?.body));
      snapshot = { ...snapshot, repositories: snapshot.repositories.map((row) => row.repository === repository ? { ...row, account } : row) };
      for (const socket of TestSocket.active) socket.deliver({ type: "settings", settings: snapshot });
      return Response.json(snapshot);
    }
    if (path === "/api/repositories/pin") {
      const { repository, pinned } = JSON.parse(String(init?.body));
      snapshot = { ...snapshot, repositories: snapshot.repositories.map((row) => row.repository === repository ? { ...row, pinned } : row) };
      for (const socket of TestSocket.active) socket.deliver({ type: "settings", settings: snapshot });
      return Response.json(snapshot);
    }
    if (path === "/api/settings") return Response.json(snapshot);
    if (path === "/api/repositories/refresh") return Response.json({}, { status: 202 });
    return Response.json({}, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  window.history.replaceState(null, "", "/settings/repositories");
  await act(async () => root.render(<App />));
  await act(async () => {
    for (const socket of TestSocket.active) {
      socket.open();
      socket.deliver({ type: "settings", settings: snapshot });
    }
  });

  const visit = async (path: string) => {
    await act(async () => host.querySelector<HTMLAnchorElement>(`a[href="${path}"]`)!.click());
    await act(async () => { for (const socket of TestSocket.active) if (socket.readyState === 0) socket.open(); });
  };
  const detail = `/settings/repositories?detail=${encodeURIComponent(archived)}`;
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  const saveBar = async () => {
    await act(frame);
    return host.querySelector<HTMLElement>(".settings-modal-footer .settings-modal-save-bar");
  };
  const barButton = async (label: string) => [...(await saveBar())!.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label)!;
  const pin = async () => act(async () => host.querySelector<HTMLInputElement>(".ui-switch-field input[role=\"switch\"]")!.click());
  const back = async () => act(async () => host.querySelector<HTMLAnchorElement>(".settings-page-path .page-header-parent")!.click());
  const titles = () => [...host.querySelectorAll(".repository-path")].map((row) => row.textContent);
  const options = async () => {
    const add = () => host.querySelector<HTMLButtonElement>(".repository-tabs .project-add")!;
    await act(async () => add().click());
    const rows = [...document.querySelectorAll('[role="menu"] .project-add-option')].map((row) => row.textContent);
    await act(async () => add().click());
    return rows;
  };
  const archive = () => host.querySelector<HTMLButtonElement>(".repository-group-toggle")!;
  expect(fetcher).toHaveBeenCalledWith("/api/repositories/refresh", expect.objectContaining({ method: "POST" }));
  expect(archive().getAttribute("aria-expanded")).toBe("false");
  expect(archive().closest("section")?.querySelector("h3")?.textContent).toContain("1");
  expect(titles()).toEqual(["owner/one"]);
  await act(async () => archive().click());
  expect(titles()).toEqual(["owner/one", archived]);
  await visit(detail);
  expect(host.querySelector(".settings-page-path .page-header-title")?.textContent).toBe("empty");
  expect(host.querySelector(".settings-page-path .page-header-parent")?.textContent).toBe(text("settings.section.repositories"));
  const select = host.querySelector<HTMLSelectElement>(`select[aria-label="${archived} 的 GitHub 账号"]`)!;
  await act(async () => { select.value = "novan-xu"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(snapshot.repositories[1]?.account).toBe("novan-xu");
  expect(await saveBar()).toBeNull();
  const change = async (value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${archived} 的别名"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return input;
  };
  let input = await change("Cancelled");
  expect((await saveBar())?.getAttribute("aria-label")).toBe(text("settings.unsaved"));
  const reset = await barButton(text("settings.reset"));
  await act(async () => reset.click());
  expect(input.value).toBe("");
  expect(snapshot.repositories[1]?.alias).toBeUndefined();
  input = await change("Short name");
  const save = await barButton(text("settings.save"));
  await act(async () => save.click());
  expect(snapshot.repositories[1]?.alias).toBe("Short name");
  expect(host.querySelector(".toast--ok")?.textContent).toBe(text("settings.saved"));
  expect(host.querySelector(".settings-page-path .page-header-title")?.textContent).toBe("Short name");
  await pin();
  expect(snapshot.repositories[1]?.pinned).toBe(true);
  await back();
  expect(location.pathname + location.search).toBe("/settings/repositories");
  expect(host.querySelector(".settings-page-path")).toBeNull();
  expect(titles()).toEqual(["owner/one", archived]);
  await visit("/tickets");
  expect(await options()).not.toContain("Short name");
  expect(host.querySelector('.repository-row[data-project="repo:owner/empty"]')).not.toBeNull();
  await visit("/settings");
  await visit("/settings/repositories");
  expect(archive().getAttribute("aria-expanded")).toBe("false");
  await visit(detail);
  await pin();
  expect(snapshot.repositories[1]?.pinned).toBe(false);
  await back();
  expect(titles()).toEqual(["owner/one"]);
  await visit("/tickets");
  expect(await options()).toContain("Short name");
  expect(host.querySelector(".repository-tab[aria-label=\"Short name\"]")).toBeNull();
  expect(host.querySelector('.repository-row[data-project="repo:owner/empty"]')).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>(".repository-browser .project-add")!.click());
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menu"] .project-add-option')].find((row) => row.textContent === "Short name")!.click());
  expect(snapshot.repositories[1]?.pinned).toBe(true);
  expect(host.querySelector('.repository-tab[aria-selected="true"]')?.getAttribute("aria-label")).toBe("Short name");
  const row = () => host.querySelector('.repository-row[data-project="repo:owner/empty"]');
  await act(async () => host.querySelector<HTMLElement>('.repository-tab[data-repository="owner/empty"] .pane-tab-close')!.click());
  expect(snapshot.repositories[1]?.pinned).toBe(true);
  await act(async () => row()!.querySelector<HTMLElement>("a")!.click());
  await act(async () => row()!.querySelector<HTMLElement>(".repository-unpin")!.click());
  expect(snapshot.repositories[1]?.pinned).toBe(false);
  expect(row()).toBeNull();
  expect(host.querySelector('.repository-tab[aria-selected="true"]')?.getAttribute("aria-label")).toBe("Short name");
});

it("edits and saves Antigravity's model order on the Models page", async () => {
  const hydrogen = { model: "gemini-4-hydrogen", effort: "high" };
  const flash = { model: "gemini-3.8-flash", effort: "high" };
  let snapshot = settingsSnapshot({
    machines: [{
      name: "mac", online: true, createdAt: at, lastSeenAt: at,
      report: {
        hostname: "mac", platform: "darwin", arch: "arm64", release: "1", user: "owner", slots: { total: 1, free: 1 }, allowances: [],
        programs: [{ id: "antigravity", installed: true, path: "agy", version: "1", models: [{ id: hydrogen.model, efforts: [hydrogen.effort] }, { id: flash.model, efforts: [flash.effort] }], source: "program", problem: null }],
      },
    }],
  });
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/settings") return Response.json(snapshot);
    if (path === "/api/engine-table") {
      const { table } = EngineTableBody.parse(JSON.parse(String(init?.body)));
      snapshot = { ...snapshot, table };
      return Response.json({ table });
    }
    return Response.json({}, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  window.history.replaceState(null, "", "/settings/models");
  await act(async () => root.render(<App />));
  await act(async () => {
    for (const socket of TestSocket.active) {
      socket.open();
      socket.deliver({ type: "settings", settings: snapshot });
    }
  });

  await act(async () => host.querySelector<HTMLAnchorElement>('a[href="/settings/models?detail=antigravity"]')!.click());
  expect(location.pathname + location.search).toBe("/settings/models?detail=antigravity");
  expect(host.querySelector(".settings-page-path .page-header-title")?.textContent).toBe("Antigravity");
  const section = host.querySelector('[role="list"][aria-label="Antigravity"]')!.closest("section")!;
  const selected = () => [...section.querySelectorAll("select")].map((select) => select.options[select.selectedIndex]?.textContent);
  const buttons = (label: string) => [...host.querySelectorAll<HTMLButtonElement>(".settings-page-content button")].filter((button) => (button.getAttribute("aria-label") ?? button.textContent) === label);
  expect(selected()).toEqual(["gemini-4-hydrogen · high", "gemini-3.8-flash · high"]);
  await act(async () => buttons(text("models.earlier"))[1]!.click());
  expect(selected()).toEqual(["gemini-3.8-flash · high", "gemini-4-hydrogen · high"]);
  await act(async () => buttons(text("models.remove"))[1]!.click());
  expect(buttons(text("models.remove"))[0]?.disabled).toBe(true);
  await act(async () => buttons(text("models.add"))[0]!.click());
  await act(async () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
  await act(async () => buttons(text("settings.save"))[0]!.click());
  expect(snapshot.table.antigravity).toEqual([flash, hydrogen]);
});

it("shows usage totals, daily provider figures, and top topics", async () => {
  const daily = [
    { day: "2026-11-21", provider: "gpt", input: 20, cacheRead: 80, cacheWrite: null, output: 5, reasoning: 2, costUsd: null, attempts: 1 },
    { day: "2026-11-20", provider: "gpt", input: 10, cacheRead: 40, cacheWrite: null, output: 3, reasoning: 1, costUsd: null, attempts: 1 },
  ];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path === "/api/brain/usage"
    ? Response.json({ daily, topics: [{ topic: "topic-1", title: "Test topic", tokens: 158 }], seeds: [{ turn: "turn-1", at: 1, provider: "gpt", title: "Test topic", seed: { input: 42 } }] })
    : Response.json({}, { status: 404 })));
  window.history.replaceState(null, "", "/settings/usage");
  const local = Date.prototype.toLocaleString;
  vi.spyOn(Date.prototype, "toLocaleString").mockImplementation(function (this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
    return local.call(this, locales ?? "en-US", options);
  });
  await act(async () => root.render(<App />));
  expect(host.textContent).toContain(`gpt · ${local.call(new Date(1), "zh-CN")}`);
  const tables = host.querySelectorAll("table");
  expect(tables).toHaveLength(2);
  expect(tables[0]?.textContent).toContain("120");
  expect(tables[0]?.textContent).toContain("30");
  expect(tables[1]?.textContent).toContain("2026-11-21");
  expect(host.textContent).toContain("Test topic");
  expect(host.textContent).toContain("158");
  expect(host.textContent).toContain("42");
});

it("redirects the old History URL into Settings and loads the history", async () => {
  const fetcher = vi.fn(async (path: string) => path.startsWith("/api/tickets?scope=ended")
    ? Response.json({ tickets: [], next: null })
    : Response.json({}, { status: 404 }));
  vi.stubGlobal("fetch", fetcher);
  await open("/history");
  expect(window.location.pathname).toBe("/settings/history");
  expect(host.querySelector('a[href="/settings/history"][aria-current="page"]')).not.toBeNull();
  expect(host.querySelector(`input[aria-label="${text("history.search")}"]`)).not.toBeNull();
  expect(fetcher).toHaveBeenCalledWith("/api/tickets?scope=ended", expect.anything());
});

it("redirects the old Memory URL and keeps the Settings and Memory badges in sync with suggestion decisions", async () => {
  let suggestions = [1, 2].map((id) => ({
    id, kind: "remember" as const, text: `建议 ${id}`, memory: null, replaces: [], createdAt: at,
  }));
  const fetcher = vi.fn(async (path: string) => {
    const decision = /^\/api\/memories\/suggestions\/([12])\/(confirm|decline)$/.exec(path);
    if (decision === null) return Response.json({}, { status: 404 });
    suggestions = suggestions.filter(({ id }) => id !== Number(decision[1]));
    for (const socket of TestSocket.active) socket.deliver({ type: "memories", memories: [], suggestions });
    return Response.json({ memories: [], suggestions });
  });
  vi.stubGlobal("fetch", fetcher);
  await open("/memory");
  expect(window.location.pathname).toBe("/settings/memory");
  await act(async () => { for (const socket of TestSocket.active) socket.deliver({ type: "memories", memories: [], suggestions }); });
  const memoryLink = () => host.querySelector<HTMLAnchorElement>('.settings-modal-nav a[href="/settings/memory"]')!;
  const badges = () => [
    host.querySelector('.side a[href="/settings"] .rail-badge'),
    memoryLink().querySelector(".settings-nav-count.is-hot"),
  ].map((badge) => badge?.textContent ?? null);
  expect(badges()).toEqual(["2", "2"]);
  expect(memoryLink().getAttribute("aria-current")).toBe("page");
  await act(async () => host.querySelector<HTMLAnchorElement>('.side a[href="/settings"]')!.click());
  expect(window.location.pathname).toBe("/settings");
  expect(host.querySelector('.settings-modal-nav a[aria-current="page"]')?.getAttribute("href")).toBe("/settings/machines");
  expect(badges()).toEqual(["2", "2"]);
  await act(async () => memoryLink().click());
  expect(window.location.pathname).toBe("/settings/memory");
  const decide = async (id: number, label: string) => {
    const row = [...host.querySelectorAll(".mrow")].find((item) => item.querySelector(".mrow-text")?.textContent === `建议 ${id}`)!;
    const button = [...row.querySelectorAll<HTMLButtonElement>(".mrow-actions button")].find((item) => item.textContent === label)!;
    await act(async () => button.click());
  };
  await decide(1, text("memory.confirm"));
  expect(fetcher).toHaveBeenCalledWith("/api/memories/suggestions/1/confirm", expect.anything());
  expect(badges()).toEqual(["1", "1"]);
  await decide(2, text("memory.decline"));
  expect(fetcher).toHaveBeenCalledWith("/api/memories/suggestions/2/decline", expect.anything());
  expect(badges()).toEqual([null, null]);
});

it("uses the phone drawer and keeps optional pages reachable", async () => {
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const media = matchMedia(query);
    if (query === "(min-width: 768px)") Object.defineProperty(media, "matches", { value: false });
    return media;
  });
  localStorage.setItem("desktop.workspace", "desktop-layout");
  await open("/settings");
  expect(location.pathname).toBe("/settings");
  expect(host.querySelector(".workspace-pane")).toBeNull();
  const drawerLinks = [...host.querySelectorAll<HTMLAnchorElement>(".phone-drawer a.phone-drawer-link")];
  expect(drawerLinks.map((link) => link.getAttribute("href"))).toEqual(["/code", "/tickets", "/todos", "/flows", "/more", "/remote", "/settings"]);
  expect(drawerLinks.at(-1)?.getAttribute("aria-current")).toBe("page");
  const openDrawer = () => host.querySelector<HTMLButtonElement>(".phone-menu-button")!.click();
  await act(async () => { openDrawer(); drawerLinks[4]!.click(); });
  expect(location.pathname).toBe("/more");
  const entries = [...host.querySelectorAll<HTMLAnchorElement>(".more-nav a")];
  expect(entries.map((link) => link.getAttribute("href")).sort()).toEqual([
    "/flows", "/remote", ...settingsSections.map((section) => `/settings/${section}`),
  ].sort());
  await act(async () => TestSocket.current.deliver({ type: "peers", peers: [{ name: "studio-laptop", online: true }] }));
  expect(host.querySelector('.more-nav a[href="/remote/studio-laptop/"]')).not.toBeNull();
  expect(host.querySelector('.phone-drawer-nav a[href="/remote/studio-laptop/"]')).not.toBeNull();
  await act(async () => TestSocket.current.deliver({ type: "settings", settings: settingsSnapshot({
    features: { enabled: [], workerPrograms: [], brainProviders: [], extraMcp: [] },
  }) }));
  await act(async () => entries.find((link) => link.getAttribute("href") === "/settings/models")!.click());
  expect(location.pathname).toBe("/settings/models");
  expect(host.querySelector(".settings-page")?.textContent).toContain(text("settings.sectionUnavailable"));
  expect(drawerLinks.at(-1)?.getAttribute("aria-current")).toBe("page");
  await act(async () => { openDrawer(); drawerLinks[0]!.click(); });
  await act(async () => host.querySelector<HTMLAnchorElement>('.repository-row[data-project="transfer"] a')!.click());
  expect(location.pathname).toBe("/transfer");
  expect(host.querySelector(".main")?.textContent).toContain(text("transfer.unavailable"));
  expect(localStorage.getItem("desktop.workspace")).toBe("desktop-layout");
});

it("opens an unscoped old daily topic link and keeps its entry anchor", async () => {
  await open("/conversations/topic-0?entry=topic-0-reply");
  expect(location.pathname + location.search).toBe("/daily/topic-0?entry=topic-0-reply");
  expect(host.querySelector(".conv .repository-filter")).toBeNull();
});

it("marks the visible topic through its incoming position only when the page becomes visible", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const conversation = { ...topics[1]!, preview: { text: "Hello", incoming: 501, unread: 2, awaitingAnswer: false } };
  await open(`/code/${conversation.id}`);
  await act(async () => TestSocket.current.deliver({ type: "topic.detail", requested: conversation.id, conversation, turns: [], entries: [] }));
  const reads = () => TestSocket.current.messages.filter((message) => message.type === "topic.read");
  expect(reads()).toEqual([]);
  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(reads()).toEqual([{ type: "topic.read", conversation: conversation.id, through: 501 }]);
});

it("sorts the topic picker by recency, searches previews and keeps archived topics apart", async () => {
  const older = { ...topics[1]!, updatedAt: at - 1 };
  const newer = { ...topics[2]!, repository: older.repository, preview: { text: "温室巡检结果", incoming: 5000, unread: 5, awaitingAnswer: true } };
  const archived = { ...older, id: "archived", title: "Archived", topicState: "archived" };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path === "/api/conversations?all=1"
    ? Response.json({ conversations: [older, archived, newer], repositories, brain: { linked: true } })
    : Response.json({}, { status: 404 })));
  await open(`/conversations/${older.id}?scope=code`);
  expect(location.pathname + location.search).toBe(`/code/${older.id}?repository=owner%2Fone`);
  const row = host.querySelector('.repository-row[data-project="repo:owner/one"]')!;
  expect(row.querySelector(".repository-row-link")?.getAttribute("aria-current")).toBe("page");
  expect(row.querySelector(".agent-row-agent-status-unread")?.textContent).toBe("5");
  expect(row.querySelector(".agent-row-preview")?.textContent).toBe("温室巡检结果");
  expect(row.querySelector(".agent-row-wait-chip")?.textContent).toBe(text("conversation.waitingOwner"));
  expect(host.querySelector('.repository-row[data-project="all"] .agent-row-agent-status-unread')?.textContent).toBe("5");
  await act(async () => host.querySelector<HTMLButtonElement>(".conversation-header .topic-current-button")!.click());
  const picker = host.querySelector<HTMLDialogElement>("dialog.topic-picker")!;
  expect(picker.open).toBe(true);
  const titles = () => [...picker.querySelectorAll(".topic-picker-list .agent-row-heading strong")].map((label) => label.textContent);
  expect(titles()).toEqual([newer.title, older.title]);
  const first = picker.querySelector(".topic-picker-list .topic-row")!;
  expect(first.querySelector(".agent-row-preview")?.textContent).toBe("温室巡检结果");
  expect(first.querySelector(".agent-row-wait-chip")?.textContent).toBe(text("conversation.waitingOwner"));
  expect(first.querySelector(".agent-row-time")).toBeNull();
  expect(first.querySelector(".agent-row-agent-status-unread")?.textContent).toMatch(/^[1-9][0-9]*$/);
  expect(first.querySelector(".sr-only")?.textContent).toBe(`${text("conversation.waitingOwner")}，${text("conversation.unread")}`);
  expect(first.querySelector(".agent-role-badge")).toBeNull();
  expect(first.querySelector(".topic-actions-button")).not.toBeNull();
  await act(async () => TestSocket.current.deliver({ type: "conversation", conversation: { ...newer, preview: { ...newer.preview, unread: 0 } } }));
  expect(first.querySelector(".agent-row-agent-status-unread")).toBeNull();
  expect(row.querySelector(".agent-row-agent-status-unread")).toBeNull();
  await act(async () => picker.querySelector<HTMLElement>('[role="tab"][data-key="archived"]')!.click());
  expect(titles()).toEqual(["Archived"]);
  await act(async () => picker.querySelector<HTMLElement>('[role="tab"][data-key="any"]')!.click());
  const search = picker.querySelector<HTMLInputElement>(".topic-search input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "巡检");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(titles()).toEqual([newer.title]);
  await act(async () => picker.querySelector<HTMLAnchorElement>(".topic-picker-list .topic-row-link")!.click());
  expect(location.pathname + location.search).toBe(`/code/${newer.id}?repository=owner%2Fone`);
  expect(picker.open).toBe(false);
});

it("keeps one page switcher and still reaches every destination the old list footer offered", async () => {
  await open(`/code/${topics[1]!.id}`);
  expect(host.querySelector(".topic-browser-footer")).toBeNull();
  expect(host.querySelector(".topic-scope")).toBeNull();
  expect(host.querySelectorAll(".conv .repository-filter")).toHaveLength(0);
  const rail = [...host.querySelectorAll<HTMLAnchorElement>(".side a")].map((link) => link.getAttribute("href"));
  for (const destination of ["/code", "/daily", "/transfer"]) expect(rail).not.toContain(destination);
  const all = () => host.querySelector('.repository-row[data-project="all"] a')!;
  expect(location.search).toBe("?repository=owner%2Fone");
  expect(host.querySelector('.repository-row[data-project="repo:owner/one"] a')?.getAttribute("aria-current")).toBe("page");
  await act(async () => host.querySelector<HTMLAnchorElement>(".topic-current-close")!.click());
  expect(location.pathname + location.search).toBe("/code?repository=owner%2Fone");
  expect(host.querySelector(".topic-current")).toBeNull();
  expect(host.querySelector(".topic-picker-button")?.textContent).toContain(text("conversation.picker"));

  await selectRepository(repositories[1]!);
  expect(new URL(location.href).searchParams.get("repository")).toBe(repositories[1]);
  expect(all().getAttribute("aria-current")).toBeNull();
  expect(host.querySelector('.repository-tab[aria-selected="true"]')?.getAttribute("data-repository")).toBe(repositories[1]);
  await selectRepository("");
  expect(new URL(location.href).searchParams.get("repository")).toBeNull();

  await selectTab(text("conversation.daily"));
  expect(location.pathname).toBe("/daily");
  await selectTab(text("conversation.code"));
  expect(location.pathname).toBe("/code");
});

it("keeps the conversation, its draft and scroll through every fixed destination", async () => {
  await open("/code");
  const input = host.querySelector("textarea")!;
  const stream = host.querySelector<HTMLElement>(".conv-main .stream")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Unsent");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    stream.scrollTop = 48;
    stream.dispatchEvent(new Event("scroll"));
  });
  const rail = (view: string) => host.querySelector<HTMLAnchorElement>(`.side a[href="/${view}"]`)!;
  const tabs = () => [...host.querySelectorAll<HTMLButtonElement>(".preset-tab")];
  expect(tabs().map((tab) => tab.textContent)).toEqual(["工单", "灵感"]);
  await act(async () => tabs()[1]!.click());
  expect(rail("todos").getAttribute("aria-current")).toBe("page");
  expect(host.querySelectorAll(".workspace-pane")).toHaveLength(2);
  await act(async () => rail("flows").click());
  expect(host.querySelectorAll(".workspace-pane")).toHaveLength(1);
  await act(async () => rail("tickets").click());
  expect(host.querySelectorAll(".workspace-pane")).toHaveLength(2);
  expect(host.querySelector(".conv-main textarea")).toBe(input);
  expect(input.value).toBe("Unsent");
  expect(stream.scrollTop).toBe(48);
  await act(async () => host.querySelector<HTMLAnchorElement>('.repository-row[data-project="transfer"] a')!.click());
  expect(location.pathname).toBe("/transfer");
  expect(host.querySelector(".conv-main[data-transfer]")).not.toBeNull();
  await selectRepository("");
  expect(host.querySelector(".conv-main .stream")).not.toBeNull();
});

it("sends from a repository's stream without choosing a topic", async () => {
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/conversations?all=1") return Response.json({ conversations: topics, repositories, brain: { linked: true } });
    const body = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, unknown>;
    if (path === "/api/stream/preview") {
      requests.push({ path, body });
      return Response.json({ title: topics[1]!.title, proposal: { candidates: 1, shadow: null, fallback: null,
        decided: { configuration: "bigram", rule: "b", topic: topics[1]!.id, best: null, bestScore: null, runnerUpScore: null } } });
    }
    if (path === "/api/stream") {
      requests.push({ path, body });
      return Response.json({ ...first, entry: { id: body["id"], conversation: topics[1]!.id, seq: 3, at, kind: "owner", text: body["text"], attachments: [] } });
    }
    return Response.json({}, { status: 404 });
  }));
  await open("/code?repository=owner%2Fone");
  expect(lastWatch()).toMatchObject({ type: "watch.stream", scope: { kind: "repository", repository: "owner/one" } });
  expect(host.querySelector(".topic-picker-button")?.textContent).toContain(text("conversation.picker"));
  const field = host.querySelector("textarea")!;
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Check the greenhouse");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 300)); });
  expect(host.querySelector<HTMLSelectElement>(".composer-destination")?.value).toBe(topics[1]!.id);
  await act(async () => host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')!.click());
  const sent = requests.find((request) => request.path === "/api/stream");
  expect(sent?.body).toMatchObject({ text: "Check the greenhouse", scope: { kind: "repository", repository: "owner/one" }, topic: topics[1]!.id });
  expect(location.pathname + location.search).toBe("/code?repository=owner%2Fone");
});

it("drags a local pin across repositories and cancels fixed, outside and escaped drops", async () => {
  localStorage.setItem("conversation.localPins:", JSON.stringify(["local:garden"]));
  await open("/code");
  const settings = settingsSnapshot({
    repositories: repositories.map((repository) => ({ repository, account: "novan-xu", chosen: false, pinned: true })),
    localProjects: [{ id: "local:garden", name: "Garden", path: "/garden", machines: null, active: true, createdAt: at, updatedAt: at }],
  });
  await act(async () => {
    for (const socket of TestSocket.active) socket.deliver({ type: "settings", settings });
  });
  const saved: string[][] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path !== "/api/repositories/order") return Response.json({}, { status: 404 });
    const { sidebar } = JSON.parse(String(init?.body));
    saved.push(sidebar);
    return Response.json({ ...settings, sidebarOrder: sidebar });
  });
  const pane = host.querySelector<HTMLElement>(".repository-browser-scroll")!;
  const rows = () => [...pane.querySelectorAll<HTMLElement>("[data-sidebar-id]")];
  const ids = () => rows().map((row) => row.dataset["sidebarId"]);
  expect(ids()).toEqual([...repositories, "local:garden"]);
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 500));
  rows().forEach((row, index) => vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 200 + index * 60, 300, 60)));
  const pointer = (type: string, y: number, target: EventTarget = window) => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse", pointerId: 1, clientX: 100, clientY: y }));
  };
  const drag = (link: Element) => {
    pointer("pointerdown", 345, link);
    pointer("pointermove", 205);
  };
  const local = rows()[2]!.querySelector("a")!;
  for (const fixed of pane.querySelectorAll("li:not([data-sidebar-id]) a")) {
    drag(fixed);
    expect(pane.querySelector("[data-dragging]")).toBeNull();
    pointer("pointerup", 205);
  }
  drag(local);
  expect(rows()[0]!.dataset["drop"]).toBe("before");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(pane.querySelector("[data-drop]")).toBeNull();
  pointer("pointerup", 205);
  drag(local);
  pointer("pointerup", 510);
  expect(saved).toEqual([]);
  drag(local);
  await act(async () => pointer("pointerup", 205));
  expect(saved).toEqual([["local:garden", ...repositories]]);
  expect(ids()).toEqual(saved[0]);
  await act(async () => rows()[0]!.querySelector<HTMLButtonElement>("button")!.click());
  expect(saved[1]).toEqual(repositories);
  expect(ids()).toEqual(repositories);
});

it("opens a permanent machine row and blocks input while its runner is offline", async () => {
  await open("/code");
  const machine: Conversation = {
    ...topics[0]!, id: "resident", title: "pc", system: true,
    preview: { text: "Hello", incoming: 501, unread: 2, awaitingAnswer: false },
    machine: { name: "pc", online: false, engine: "codex", engines: ["codex", "claude"], pinned: false },
  };
  const publish = async (conversation: Conversation) => act(async () => {
    for (const socket of TestSocket.active) socket.deliver({ type: "conversation", conversation });
  });
  await publish(machine);
  const row = host.querySelector<HTMLAnchorElement>('.machine-row[data-machine="pc"] a')!;
  expect(row.textContent).toContain(text("machine.offline"));
  expect(row.querySelector(".agent-row-agent-status-unread")?.textContent).toBe("2");
  expect(row.closest("li")?.previousElementSibling?.getAttribute("data-project")).toBe("transfer");
  await act(async () => row.click());
  expect(host.querySelector(".machine-blocked")?.textContent).toBe(text("machine.chatOffline"));
  expect(host.querySelector(".conv-main .composer")).toBeNull();
  await publish({ ...machine, machine: { ...machine.machine!, online: true } });
  expect(host.querySelector(".machine-engine")?.textContent).toContain("Codex");
  expect(host.querySelector(".conv-main .composer textarea")).not.toBeNull();
  expect(host.querySelector(".conv-main .topic-actions-button")).toBeNull();
  await publish({ ...machine, machine: { ...machine.machine!, retired: true } });
  expect(host.querySelector(".machine-row")).toBeNull();
});

const runningTurn = (topic: Conversation, state: "running" | "interrupted" = "running") => ({
  id: `${topic.id}-turn`, conversation: topic.id, provider: "gpt" as const, model: "gpt", state, reason: null, startedAt: at, endedAt: state === "running" ? null : at,
});

it("stops one working topic of a combined stream and leaves the other running", async () => {
  const requested: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/interrupt")) requested.push(path);
    return path === "/api/conversations?all=1" ? Response.json({ conversations: topics, repositories, brain: { linked: true } }) : Response.json({}, { status: 404 });
  }));
  await open("/code");
  const watch = lastWatch();
  if (watch.type !== "watch.stream") throw new Error("Missing conversation stream");
  await act(async () => TestSocket.current.deliver({
    type: "stream.page", subscription: watch.subscription, entries: [first, second], before: null,
    turns: [runningTurn(topics[1]!), runningTurn(topics[2]!)],
  }));
  const stops = () => [...host.querySelectorAll<HTMLButtonElement>(".stream-working .stream-stop")];
  const main = () => host.querySelector(".conv-main .composer-stop");
  expect(stops().map((button) => button.getAttribute("aria-label"))).toEqual([
    text("conversation.stopTopic", { topic: "Topic 1" }), text("conversation.stopTopic", { topic: "Topic 2" }),
  ]);
  expect(main()).toBeNull();
  await act(async () => stops()[0]!.click());
  expect(requested).toEqual(["/api/conversations/topic-1/interrupt"]);
  await act(async () => TestSocket.current.deliver({ type: "turn", turn: runningTurn(topics[1]!, "interrupted") }));
  expect(stops().map((button) => button.getAttribute("aria-label"))).toEqual([text("conversation.stopTopic", { topic: "Topic 2" })]);
  await act(async () => host.querySelector<HTMLButtonElement>(".conv-main .composer-stop")!.click());
  expect(requested).toEqual(["/api/conversations/topic-1/interrupt", "/api/conversations/topic-2/interrupt"]);
});

it("does not count a topic that waits for its quota as working", async () => {
  const requested: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/interrupt")) requested.push(path);
    return path === "/api/conversations?all=1" ? Response.json({ conversations: topics, repositories, brain: { linked: true } }) : Response.json({}, { status: 404 });
  }));
  await open("/code");
  const watch = lastWatch();
  if (watch.type !== "watch.stream") throw new Error("Missing conversation stream");
  await act(async () => TestSocket.current.deliver({
    type: "stream.page", subscription: watch.subscription, entries: [first, second], before: null,
    turns: [runningTurn(topics[1]!), { ...runningTurn(topics[2]!), waitingUntil: at + 60_000 }],
  }));
  expect(host.querySelectorAll(".stream-stop")).toHaveLength(1);
  await act(async () => host.querySelector<HTMLButtonElement>(".conv-main .composer-stop")!.click());
  expect(requested).toEqual(["/api/conversations/topic-1/interrupt"]);
});

describe("a topic longer than its window", () => {
  const topic = topics[1]!;
  const size = 50;
  const message = (seq: number, fields: Partial<OwnerEntry> = {}): OwnerEntry =>
    ({ id: `m${seq}`, conversation: topic.id, seq, at, kind: "owner", text: `Message ${seq}`, attachments: [], taken: true, ...fields });
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => message(from + index));
  const stream = () => host.querySelector<HTMLElement>(".conv-main .stream")!;
  const shown = () => [...stream().querySelectorAll<HTMLElement>("[data-entry]")].map((item) => item.dataset["entry"]);
  const reads = () => TestSocket.current.messages.filter(({ type }) => type === "read.topic");
  const window = (fields: Partial<z.input<typeof ConversationDetail>> = {}) => act(async () => TestSocket.current.deliver({
    type: "topic.detail", requested: topic.id, conversation: topic, turns: [], entries: range(151, 201), before: 151, ...fields,
  }));
  const page = (from: number, to: number, before: number | null) => act(async () => TestSocket.current.deliver({
    type: "topic.page", conversation: topic.id, through: to, turns: [], entries: range(from, to), before,
  }));
  const itemHeight = 100;
  const scrollTo = (top: number) => act(async () => {
    stream().scrollTop = top;
    stream().dispatchEvent(new Event("scroll"));
  });
  const offsetOf = (id: string) => stream().querySelector<HTMLElement>(`[data-entry="${id}"]`)!.offsetTop - stream().scrollTop;

  beforeEach(() => {
    const inStream = (element: HTMLElement) => element.classList.contains("stream");
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return [...this.parentElement?.querySelectorAll(":scope > .stream-item") ?? []].indexOf(this) * itemHeight;
    });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return inStream(this) ? 400 : 0; });
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
      return inStream(this) ? this.querySelectorAll(".stream-item").length * itemHeight : 0;
    });
  });

  it("shows the latest messages and loads older pages up to the first entry without moving what is on screen", async () => {
    await open(`/code/${topic.id}`);
    await window();
    expect(shown()).toHaveLength(size);
    expect(stream().scrollTop).toBe(stream().scrollHeight);
    expect(reads()).toEqual([]);
    for (const [from, to, before] of [[101, 151, 101], [51, 101, 51], [1, 51, null]] as const) {
      await scrollTo(130);
      expect(reads().at(-1)).toEqual({ type: "read.topic", conversation: topic.id, before: to });
      const position = offsetOf(`m${to}`);
      await page(from, to, before);
      expect(offsetOf(`m${to}`)).toBe(position);
    }
    expect(shown()).toEqual(range(1, 201).map(({ id }) => id));
    expect(host.querySelector(".stream-older")).toBeNull();
    await scrollTo(0);
    expect(reads()).toHaveLength(3);
  });

  it("holds its position when a new message arrives, and goes back to the latest after sending", async () => {
    await open(`/code/${topic.id}`);
    await window({ before: null });
    await scrollTo(1000);
    await act(async () => TestSocket.current.deliver({ type: "entry", entry: message(201) }));
    expect(stream().scrollTop).toBe(1000);
    await scrollTo(stream().scrollHeight - 400);
    await act(async () => TestSocket.current.deliver({ type: "entry", entry: message(202) }));
    expect(stream().scrollTop).toBe(stream().scrollHeight);
  });

  it("lets the browser skip entries that are off screen once they have been laid out", async () => {
    await open(`/code/${topic.id}`);
    await window();
    const frame = () => act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    await frame();
    await frame();
    await frame();
    expect(stream().querySelectorAll(".stream-item:not([data-settled])")).toHaveLength(0);
  });

  it("shows a pending question and a quoted message from before the window", async () => {
    await open(`/code/${topic.id}`);
    await window({
      entries: [...range(151, 200), message(200, { quotedMessage: "m2", quotedText: "The quoted words" })],
      pending: [{ id: "card", conversation: topic.id, seq: 5, at, kind: "question", turn: "t", answer: null,
        questions: [{ id: "q", prompt: "Which plan?", required: true, multiple: false, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }] }],
    });
    expect(shown()[0]).toBe("card");
    expect(host.querySelector('[data-entry="card"] fieldset')).not.toBeNull();
    expect(host.querySelector(".sent-quote")?.textContent).toBe("The quoted words");
  });

  it("asks for the window that reaches a linked message and centres it", async () => {
    const centred: HTMLElement[] = [];
    vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(function (this: HTMLElement) { centred.push(this); });
    await open(`/code/${topic.id}?entry=m20`);
    expect(TestSocket.current.messages.findLast(({ type }) => type === "watch")).toEqual({ type: "watch", conversation: topic.id, snapshot: true, from: "m20" });
    await window({ entries: range(1, 201), before: null });
    expect(centred.filter((element) => element === stream())).toHaveLength(1);
  });

  it("marks the topic read through a message the window does not hold", async () => {
    await open(`/code/${topic.id}`);
    await window({ conversation: { ...topic, preview: { text: "Hello", incoming: 40, unread: 1, awaitingAnswer: false } } });
    expect(TestSocket.current.messages.filter(({ type }) => type === "topic.read").at(-1)).toEqual({ type: "topic.read", conversation: topic.id, through: 40 });
  });

  it("opens the running tool call from the status line with its full input and live output", async () => {
    const tool: ToolEntry = { id: "k1", conversation: topic.id, seq: 201, at, kind: "tool", turn: "t1", name: "mcp__hub__run_command", input: "gh repo view", output: "", state: "running", summary: true };
    await open(`/code/${topic.id}`);
    await window({
      conversation: { ...topic, state: "working" }, entries: [...range(151, 201), tool],
      turns: [{ id: "t1", conversation: topic.id, provider: "claude", model: "m", state: "running", reason: null, startedAt: at, endedAt: null }],
    });
    const toggle = () => host.querySelector<HTMLButtonElement>(".brain-tool-toggle")!;
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    await act(async () => toggle().click());
    expect(TestSocket.current.messages.at(-1)).toEqual({ type: "watch.tool", conversation: topic.id, entry: "k1" });
    const { summary: _, ...entry } = { ...tool, input: "gh repo view\n--json name", output: "one\n" };
    await act(async () => TestSocket.current.deliver({ type: "tool", entry }));
    await act(async () => TestSocket.current.deliver({ type: "delta", conversation: topic.id, entry: "k1", field: "output", text: "two\n" }));
    const texts = () => [...host.querySelectorAll(".brain-tool-detail pre")].map((block) => block.textContent);
    expect(texts()).toEqual([entry.input, "one\ntwo\n"]);
    await act(async () => toggle().click());
    expect(TestSocket.current.messages.at(-1)).toEqual({ type: "unwatch.tool", entry: "k1" });
    expect(texts()).toEqual([]);
  });
});
