import { text } from "@super-agent2/catalog";
import { ClientMessage, type Conversation, EngineTableBody, type ServerMessage, settingsSections, type StreamEntry } from "@super-agent2/protocol";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App.js";
import { settingsSnapshot } from "../live/fixtures.js";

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

  deliver(message: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

let host: HTMLDivElement;
let root: Root;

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
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${text("workspace.layout.columnsTwo")}"]`)!.click());
  expect(host.querySelector(".workspace-launcher")).not.toBeNull();
  expect(host.querySelector('.workspace-launcher a[href^="/remote"]')).toBeNull();

  await act(async () => TestSocket.current.deliver({ type: "peers", peers: [{ ...peer, online: false }] }));
  expect(remote()?.getAttribute("aria-disabled")).toBe("true");
  await act(async () => TestSocket.current.deliver({ type: "peers", peers: [peer, { name: "travel-laptop", online: false }] }));
  expect(remote()?.getAttribute("href")).toBe("/remote");
  expect(remote()?.hasAttribute("aria-disabled")).toBe(false);
});

it("opens conversation attachments in another pane and reuses an open file tab", async () => {
  const image = { id: "a".repeat(32), name: "garden.png", size: 42, mediaType: "image/png" };
  const notes = { id: "b".repeat(32), name: "garden-notes.txt", size: 16, mediaType: "text/plain" };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path === `/api/attachments/${notes.id}` ? new Response("Greenhouse notes")
    : path === "/api/conversations?all=1" ? Response.json({ conversations: topics, repositories, brain: { linked: true } })
    : Response.json({}, { status: 404 })));
  await open("/code");
  const conversation = topics[1]!;
  await act(async () => {
    const watch = lastWatch();
    if (watch.type !== "watch.stream") throw new Error("Missing conversation stream");
    showPage(watch.subscription, [{
      position: 1, topic: { id: conversation.id, title: conversation.title, repository: conversation.repository },
      entry: { id: "files", kind: "owner", conversation: conversation.id, seq: 1, at, text: "Attachments", taken: true, attachments: [image, notes] },
    }]);
  });
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${text("workspace.layout.columnsTwo")}"]`)!.click());
  const panes = [...host.querySelectorAll(".workspace-pane")];
  const opener = panes[0]!.querySelector<HTMLAnchorElement>(".att-image")!;
  await act(async () => opener.click());
  expect(panes[0]?.querySelector(".conv .fv")).toBeNull();
  expect(panes[0]?.querySelector(".conv")).not.toBeNull();
  expect(panes[1]?.querySelector(".fv-image")?.getAttribute("alt")).toBe(image.name);
  expect(panes[1]?.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("garden.png · 代码");
  await act(async () => opener.click());
  expect(panes[1]?.querySelectorAll('[role="tab"]')).toHaveLength(1);
  await act(async () => panes[1]!.querySelector<HTMLButtonElement>(".fv-next")!.click());
  expect(panes[1]?.querySelector(".fv-header strong")?.textContent).toBe(notes.name);
  expect(panes[1]?.querySelector(".fv-text")?.textContent).toBe("Greenhouse notes");
  expect(panes[1]?.querySelectorAll('[role="tab"]')).toHaveLength(1);
});

it("uses separate watches, drafts and send destinations for Code and Daily in different panes", async () => {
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
    layout: "columnsTwo", focused: 0, sizes: {}, placements: { daily: 1 },
    panes: [
      { linked: false, active: "code", tabs: [{ id: "code", path: "/code/topic-1" }] },
      { linked: false, active: "daily", tabs: [{ id: "daily", path: "/daily/topic-0" }] },
    ],
  }));
  await open("/conversations/topic-1");
  const watch = (id: string) => expect.objectContaining({ type: "watch", conversation: id });
  const left = [...TestSocket.active].find((socket) => socket.messages.some((message) => message.type === "watch" && message.conversation === first.topic.id))!;
  const right = [...TestSocket.active].find((socket) => socket.messages.some((message) => message.type === "watch" && message.conversation === daily.topic.id))!;
  expect(left.messages).toContainEqual(watch("topic-1"));
  expect(right.messages).toContainEqual(watch("topic-0"));
  expect(left).not.toBe(right);
  const panes = () => [...host.querySelectorAll<HTMLElement>(".workspace-pane")];
  await act(async () => {
    left.deliver({ type: "topic.detail", requested: first.topic.id, conversation: topics[1]!, entries: [first.entry], turns: [] });
    right.deliver({ type: "topic.detail", requested: daily.topic.id, conversation: topics[0]!, entries: [daily.entry], turns: [] });
  });
  const logs = () => panes().map((pane) => pane.querySelector('[role="log"]')?.textContent);
  expect(logs()).toEqual([expect.stringContaining("First repository reply"), expect.stringContaining("Daily reply")]);
  expect(logs()[0]).not.toContain("Daily reply");
  expect(logs()[1]).not.toContain("First repository reply");

  const input = (pane: number) => panes()[pane]!.querySelector("textarea")!;
  for (const [pane, draft] of ["Left draft", "Right draft"].entries()) {
    const field = input(pane);
    await act(async () => {
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, draft);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  expect(location.pathname).toBe("/daily/topic-0");
  expect(document.title).toContain("Topic 0");
  expect(input(0).value).toBe("Left draft");
  await act(async () => {
    left.deliver({ type: "delta", conversation: first.topic.id, entry: first.entry.id, field: "text", text: " left live" });
    right.deliver({ type: "delta", conversation: daily.topic.id, entry: daily.entry.id, field: "text", text: " right live" });
  });
  expect(logs()).toEqual([expect.stringContaining("reply left live"), expect.stringContaining("reply right live")]);
  const send = (pane: number) => panes()[pane]!.querySelector<HTMLButtonElement>('.composer button[type="submit"]')!.click();
  await act(async () => send(0));
  expect(sent).toEqual([["topic-1", "Left draft"]]);
  expect(input(1).value).toBe("Right draft");
  await act(async () => send(1));
  expect(sent).toEqual([["topic-1", "Left draft"], ["topic-0", "Right draft"]]);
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
  const link = [...host.querySelectorAll<HTMLAnchorElement>(".side a")].find((link) => link.getAttribute("title") === label)!;
  await act(async () => link.click());
}

async function selectRepository(repository: string) {
  await act(async () => host.querySelector<HTMLButtonElement>(".topic-browser .sidebar-filter-button")!.click());
  const submenu = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"][aria-haspopup="menu"]')].find((item) => item.textContent === text("conversation.repository"))!;
  await act(async () => submenu.click());
  await act(async () => document.querySelector<HTMLElement>(`[role="menuitemradio"][data-value="${repository}"]`)!.click());
}

describe("switching conversation streams", () => {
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

  it("loads the default code and ticket pages separately from the old workbench URL", async () => {
    await open("/workbench");
    const [codePane, boardPane] = host.querySelectorAll(".workspace-pane");
    expect(codePane?.querySelector('[role="tab"]')?.textContent).toBe(text("conversation.code"));
    expect(codePane?.querySelector(".topic-browser .sidebar-filter-button")).not.toBeNull();
    expect(codePane?.querySelector(".conv .repository-filter")).toBeNull();
    expect(boardPane?.querySelector('[role="tab"]')?.textContent).toBe(text("navigation.tickets"));
    expect(boardPane?.querySelector(".wb-canvas")).not.toBeNull();
    expect(boardPane?.querySelector(".conv")).toBeNull();
    expect(boardPane?.querySelector(".repository-filter")).toBeNull();
    const boardTab = boardPane!.querySelector<HTMLButtonElement>('.wb-tabs [role="tab"][data-key="repo:owner/one"]')!;
    await act(async () => { boardTab.focus(); boardTab.click(); });
    expect(location.pathname + location.search).toBe("/tickets?repository=owner%2Fone");
    expect(codePane?.querySelector('[role="tab"]')?.getAttribute("href")).toBe("/code/topic-1?repository=owner%2Fone");
  });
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
    const add = () => host.querySelector<HTMLButtonElement>(".wb-add")!;
    await act(async () => add().click());
    const rows = [...host.querySelectorAll(".wb-repo-option")].map((row) => row.textContent);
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
  expect(host.querySelector(".wb-tab-select[aria-label=\"Short name\"]")).not.toBeNull();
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
  expect(host.querySelector(".wb-tab-select[aria-label=\"Short name\"]")).toBeNull();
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
  await act(async () => root.render(<App />));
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
    host.querySelector('.tabbar a[href="/more"] .tab-badge'),
    memoryLink().querySelector(".settings-nav-count.is-hot"),
  ].map((badge) => badge?.textContent ?? null);
  expect(badges()).toEqual(["2", "2", "2"]);
  expect(memoryLink().getAttribute("aria-current")).toBe("page");
  await act(async () => host.querySelector<HTMLAnchorElement>('.side a[href="/settings"]')!.click());
  expect(window.location.pathname).toBe("/settings");
  expect(host.querySelector('.settings-modal-nav a[aria-current="page"]')?.getAttribute("href")).toBe("/settings/machines");
  expect(badges()).toEqual(["2", "2", "2"]);
  await act(async () => memoryLink().click());
  expect(window.location.pathname).toBe("/settings/memory");
  const decide = async (id: number, label: string) => {
    const row = [...host.querySelectorAll(".mrow")].find((item) => item.querySelector(".mrow-text")?.textContent === `建议 ${id}`)!;
    const button = [...row.querySelectorAll<HTMLButtonElement>(".mrow-actions button")].find((item) => item.textContent === label)!;
    await act(async () => button.click());
  };
  await decide(1, text("memory.confirm"));
  expect(fetcher).toHaveBeenCalledWith("/api/memories/suggestions/1/confirm", expect.anything());
  expect(badges()).toEqual(["1", "1", "1"]);
  await decide(2, text("memory.decline"));
  expect(fetcher).toHaveBeenCalledWith("/api/memories/suggestions/2/decline", expect.anything());
  expect(badges()).toEqual([null, null, null]);
});

it("uses the six phone destinations and keeps optional pages reachable", async () => {
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const media = matchMedia(query);
    if (query === "(min-width: 768px)") Object.defineProperty(media, "matches", { value: false });
    return media;
  });
  localStorage.setItem("desktop.workspace", "desktop-layout");
  await open("/settings");
  expect(location.pathname).toBe("/more");
  expect(host.querySelector(".workspace-pane")).toBeNull();
  const tabs = [...host.querySelectorAll<HTMLAnchorElement>(".tabbar a")];
  expect(tabs.map((link) => link.getAttribute("href"))).toEqual(["/todos", "/tickets", "/code", "/daily", "/transfer", "/more"]);
  const entries = [...host.querySelectorAll<HTMLAnchorElement>(".more-nav a")];
  expect(entries.map((link) => link.getAttribute("href")).sort()).toEqual([
    "/flows", "/remote", ...settingsSections.map((section) => `/settings/${section}`),
  ].sort());
  await act(async () => TestSocket.current.deliver({ type: "peers", peers: [{ name: "studio-laptop", online: true }] }));
  expect(host.querySelector('.more-nav a[href="/remote/studio-laptop/"]')).not.toBeNull();
  await act(async () => TestSocket.current.deliver({ type: "settings", settings: settingsSnapshot({
    features: { enabled: [], workerPrograms: [], brainProviders: [], extraMcp: [] },
  }) }));
  await act(async () => entries.find((link) => link.getAttribute("href") === "/settings/models")!.click());
  expect(location.pathname).toBe("/settings/models");
  expect(host.querySelector(".settings-page")?.textContent).toContain(text("settings.sectionUnavailable"));
  expect(tabs.at(-1)?.getAttribute("aria-current")).toBe("page");
  await act(async () => tabs.find((link) => link.getAttribute("href") === "/transfer")!.click());
  expect(location.pathname).toBe("/transfer");
  expect(host.querySelector(".main")?.textContent).toContain(text("transfer.unavailable"));
  expect(localStorage.getItem("desktop.workspace")).toBe("desktop-layout");
});

it("opens an unscoped old daily topic link and keeps its entry anchor", async () => {
  await open("/conversations/topic-0?entry=topic-0-reply");
  expect(location.pathname + location.search).toBe("/daily/topic-0?entry=topic-0-reply");
  expect(host.querySelector(".conv .repository-filter")).toBeNull();
});

it("sorts the topic browser by recency, searches previews and collapses archived topics", async () => {
  const older = { ...topics[1]!, updatedAt: at - 1 };
  const newer = { ...topics[2]!, preview: { text: "温室巡检结果", incoming: 5, awaitingAnswer: true } };
  const archived = { ...older, id: "archived", title: "Archived", topicState: "archived" };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path === "/api/conversations?all=1"
    ? Response.json({ conversations: [older, archived, newer], repositories, brain: { linked: true } })
    : Response.json({}, { status: 404 })));
  await open("/conversations?scope=code");
  expect(location.pathname).toBe("/code");
  const picker = host.querySelector(".topic-browser-scroll")!;
  expect([...picker.querySelectorAll(":scope > ul .agent-row-heading strong")].map((label) => label.textContent)).toEqual([newer.title, older.title]);
  expect(picker.querySelector("details")?.hasAttribute("open")).toBe(false);
  expect(picker.querySelector("details a")?.textContent).toContain("Archived");
  const first = picker.querySelector(":scope > ul .topic-row")!;
  expect(first.querySelector(".agent-row-preview")?.textContent).toBe("温室巡检结果");
  expect(first.querySelector(".agent-row-wait-chip")?.textContent).toBe(text("conversation.waitingOwner"));
  expect(first.querySelector(".agent-row-time")).toBeNull();
  expect(first.querySelector(".agent-row-agent-status-unread")?.textContent).toMatch(/^[1-9][0-9]*$/);
  expect(first.querySelector(".agent-row-agent-status-waiting")).toBeNull();
  expect(first.querySelector(".sr-only")?.textContent).toBe(`${text("conversation.waitingOwner")}，${text("conversation.unread")}`);
  expect(first.querySelector(".agent-role-badge")?.textContent).toBe(newer.repository!.split("/").at(-1));
  const search = host.querySelector<HTMLInputElement>(".topic-search input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "巡检");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect([...picker.querySelectorAll(":scope > ul .agent-row-heading strong")].map((label) => label.textContent)).toEqual([newer.title]);
});

it("keeps one page switcher and still reaches every destination the old list footer offered", async () => {
  await open(`/code/${topics[1]!.id}`);
  expect(host.querySelector(".topic-browser-footer")).toBeNull();
  expect(host.querySelector(".topic-scope")).toBeNull();
  expect(host.querySelectorAll(".conv .repository-filter")).toHaveLength(0);
  const rail = [...host.querySelectorAll<HTMLAnchorElement>(".side a")].map((link) => link.getAttribute("href"));
  for (const destination of ["/code", "/daily"]) expect(rail.filter((href) => href === destination)).toHaveLength(1);
  const switchers = [...host.querySelectorAll("nav, [role=tablist]")].filter((element) =>
    [text("conversation.code"), text("conversation.daily")].every((label) => [...element.querySelectorAll("a, button, [role=tab]")].some((item) => item.textContent === label)));
  expect(switchers.filter((element) => element.closest(".side, .tabbar") === null)).toHaveLength(0);

  const stream = host.querySelector<HTMLAnchorElement>(".topic-browser .topic-stream-link")!;
  expect(stream.getAttribute("aria-current")).toBeNull();
  await act(async () => stream.click());
  expect(location.pathname).toBe("/code");
  expect(host.querySelector(".topic-browser .topic-stream-link")?.getAttribute("aria-current")).toBe("page");

  await selectRepository(repositories[1]!);
  expect(new URL(location.href).searchParams.get("repository")).toBe(repositories[1]);
  expect(host.querySelector(".topic-browser .sidebar-filter-button")?.classList.contains("sidebar-filter-button-active")).toBe(true);
  await selectRepository("");
  expect(new URL(location.href).searchParams.get("repository")).toBeNull();

  await selectTab(text("conversation.daily"));
  expect(location.pathname).toBe("/daily");
  await selectTab(text("conversation.code"));
  expect(location.pathname).toBe("/code");
});
