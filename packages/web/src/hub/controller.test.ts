import type { ClientMessage, CommandRecord, Conversation, ConversationList, FlowRun, OwnerEntry, QuestionEntry, ServerMessage, Ticket, TicketHistory, ToolEntry, WorkEventList } from "@super-agent2/protocol";
import { defaultPushCategorySettings } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import type { Answer, Failure, HubApi } from "./api.js";
import { adoptionCard, approvalCard, holdCard, settingsSnapshot, startCard, ticket, workEvent } from "../live/fixtures.js";
import { useOf } from "../live/waiting.js";
import { PageController } from "./controller.js";
import { PageCache } from "./page-cache.js";
import type { SocketEvents } from "./socket.js";

const conversation: Conversation = { id: "c9", title: "", state: "idle", topicState: "active", repository: null, provider: null, createdAt: 1, updatedAt: 1 };
const entry: OwnerEntry = { id: "o1", conversation: "c9", seq: 1, at: 2, kind: "owner", text: "你好", attachments: [], taken: false };

function record(id: string): CommandRecord {
  const { command } = holdCard(id) as { command: CommandRecord };
  return { ...command, state: "running" };
}

function api(overrides: Partial<HubApi> = {}): HubApi & { readonly calls: string[] } {
  const calls: string[] = [];
  const answer = <T,>(name: string, value: T): Promise<Answer<T>> => {
    calls.push(name);
    return Promise.resolve({ ok: true, value });
  };
  return {
    calls,
    moveLane: () => answer("moveLane", { batch: "next" }),
    rearrange: () => answer("rearrange", { conversation }),
    conversations: () => answer("conversations", { brain: { linked: true, model: null }, conversations: [] }),
    conversation: (id) => answer(`conversation ${id}`, { conversation: { ...conversation, id }, turns: [], entries: [], pending: [], before: null, revision: 0 }),
    createTopic: (title) => answer(`create topic ${title}`, { conversation }),
    dismissQuestion: () => Promise.resolve({ ok: false, error: "network" }),
    answerQuestions: (id) => answer(`questions ${id}`, { entry }),
    send: (id, text) => answer(`send ${id} ${text}`, { entry }),
    previewStream: () => Promise.resolve({ ok: false, error: "network" }),
    sendToStream: (text) => answer(`stream ${text}`, { entry, topic: conversation, position: 1 }),
    renameTopic: (id, title) => answer(`rename ${id} ${title}`, { conversation }),
    archiveTopic: (id) => answer(`archive ${id}`, { conversation }),
    mergeTopic: (id, destination) => answer(`merge ${id} ${destination}`, { conversation }),
    undoTopicMerge: (id, destination) => answer(`undo merge ${id} ${destination}`, { conversation }),
    moveMessage: (id, message, destination) => answer(`move ${id} ${message} ${destination}`, { conversation }),
    interrupt: (id) => answer(`interrupt ${id}`, { conversation }),
    retryWaiting: (id, choice) => answer(`retry ${id} ${choice.model}`, { conversation }),
    release: (id, fingerprint) => answer(`release ${id} ${fingerprint}`, { command: record(id) }),
    refuse: (id, fingerprint) => answer(`refuse ${id} ${fingerprint}`, { command: record(id) }),
    tickets: (scope) => answer(`tickets ${scope ?? "open"}`, { tickets: [] }),
    history: (page) => answer(`history ${page.query} ${page.before ?? ""}`, { tickets: [], next: null }),
    ticket: (id) => answer(`ticket ${id}`, { ticket: ticket(id), moves: [], attempts: [], rounds: [], switches: [] }),
    work: (id, after) => answer(`work ${id} ${after}`, { events: [] }),
    workPage: (id, before) => answer(`page ${id} ${before ?? "newest"}`, { events: [], before: null }),
    messageWorker: (id, text) => answer(`message ${id} ${text}`, { id: "m1" }),
    stopTicket: (id) => answer(`stop ${id}`, { ticket: ticket(id, { state: "stopped", updatedAt: 99_000 }) }),
    reviewDecision: (id, decision, review) => answer(`review ${id} ${decision} ${review.verdict}`, { ticket: ticket(id, { updatedAt: 99_000 }) }),
    decideAdoption: (id, plan, decision) => answer(`adoption ${id} ${plan} ${decision.approved}`, { decision: { id: plan, approved: decision.approved } }),
    decideFlowApproval: (id, approval, decision) => answer(`approval ${id} ${approval} ${decision.approved} ${decision.comment ?? ""}`.trim(), { run: {} as FlowRun }),
    answerStuck: (id, request) => answer(`answer ${id} ${JSON.stringify(request)}`, { ticket: ticket(id, { state: request.answer === "resume" ? "working" : "stopped", updatedAt: 99_000 }) }),
    reassignOptions: (ticket) => answer(`reassignOptions ${ticket}`, { machines: [], choice: null }),
    waiting: () => answer("waiting", { cards: [] }),
    startChains: (chains) => answer(`start ${chains.map((chain) => `${chain.ticket}:${chain.fingerprint.slice(0, 1)}`).join(" ")}`, { tickets: [] }),
    chooseChain: (id, change) => answer(`choose ${id} ${JSON.stringify(change)}`, { tickets: [] }),
    reassign: (id, change) => answer(`reassign ${id} ${JSON.stringify(change)}`, { tickets: [] }),
    pushKey: () => answer("pushKey", { publicKey: null }),
    refreshAllowance: () => answer("refreshAllowance", { requested: 1 }),
    subscribePush: () => answer("subscribePush", { subscribed: true }),
    unsubscribePush: () => answer("unsubscribePush", { subscribed: false }),
    addMemory: (text) => answer(`addMemory ${text}`, { memories: [], suggestions: [] }),
    editMemory: (id, text) => answer(`editMemory ${id} ${text}`, { memories: [], suggestions: [] }),
    deleteMemory: (id) => answer(`deleteMemory ${id}`, { memories: [], suggestions: [] }),
    decideSuggestion: (id, decision) => answer(`decideSuggestion ${id} ${decision}`, { memories: [], suggestions: [] }),
    settings: () => answer("settings", settingsSnapshot()),
    addMachine: (name, system) => answer(`addMachine ${name} ${system}`, { name, system, command: "run" }),
    revokeMachine: (name) => answer(`revokeMachine ${name}`, { name, accessToken: "removed" as const }),
    updatePrograms: (request) => answer(`updatePrograms ${request.machine ?? "all"}`, { machines: [] }),
    setMachineStorage: (name, storage) => answer(`setMachineStorage ${name}`, storage),
    setMachineAllowance: (name, change) => answer(`setMachineAllowance ${name} ${change.mode}`, settingsSnapshot()),
    setMachineLoad: (machineLoad) => answer("setMachineLoad", settingsSnapshot({ machineLoad })),
    setProgramAutoUpdate: () => answer("setProgramAutoUpdate", settingsSnapshot()),
    setTodoReminders: (change) => answer("setTodoReminders", settingsSnapshot({ todoReminders: { enabled: true, summaryTime: "09:00", timeZone: "UTC", ...change } })),
    setPushCategories: (change) => answer("setPushCategories", settingsSnapshot({ pushCategories: { ...defaultPushCategorySettings, ...change } })),
    setHiddenLevels: (change) => answer(`setHiddenLevels ${change.provider}`, settingsSnapshot()),
    setTickTickSync: (enabled) => answer("setTickTickSync", settingsSnapshot({ tickTickSync: { enabled, state: enabled ? "ready" : "off", lastSync: null, log: [] } })),
    setBrainDefault: (choice) => answer(`setBrainDefault ${choice.model}`, settingsSnapshot()),
    setOrder: (role, order) => answer(`setOrder ${role} ${order.join(",")}`, settingsSnapshot(role === "brain" ? { brain: { linked: true, order: [...order], providers: [] } } : { workerOrder: [...order] })),
    setAccount: (repository, account) => answer(`setAccount ${repository} ${account}`, settingsSnapshot()),
    setAlias: (repository, alias) => answer(`setAlias ${repository} ${alias}`, settingsSnapshot()),
    setContributor: (repository, contributor) => answer(`setContributor ${repository} ${contributor}`, settingsSnapshot()),
    setSidebarOrder: (sidebar) => answer(`setSidebarOrder ${sidebar.join(",")}`, settingsSnapshot()),
    setPinned: (repository, pinned) => answer(`setPinned ${repository} ${pinned}`, settingsSnapshot()),
    refreshRepositories: () => answer("refreshRepositories", {}),
    addRepositoryProject: (request) => answer(`addRepositoryProject ${JSON.stringify(request)}`, { repository: "repository" in request ? request.repository : `${request.account}/${request.name}`, account: "novan-xu", created: !("repository" in request), settings: settingsSnapshot() }),
    createLocalProject: (request) => answer(`createLocalProject ${request.name}`, { project: { id: "local:made", name: request.name, path: request.path, machines: null, active: true, createdAt: 1, updatedAt: 1 } }),
    setFlowPinned: (project, pinned) => answer(`setFlowPinned ${project} ${pinned}`, settingsSnapshot({ flowProjects: pinned ? [project] : [] })),
    setFlowOrder: (projects) => answer(`setFlowOrder ${projects.join(",")}`, settingsSnapshot({ flowProjects: [...projects] })),
    setTable: (table) => answer("setTable", { table }),
    createAttachment: (name, size, mediaType) => answer(`createAttachment ${name}`, { attachment: { id: "0".repeat(32), name, size, mediaType }, received: 0 }),
    uploadState: (id) => answer(`uploadState ${id}`, { attachment: { id, name: "a", size: 0, mediaType: "text/plain" }, received: 0 }),
    uploadPart: (id, offset, part) => answer(`uploadPart ${id} ${offset}`, { attachment: { id, name: "a", size: part.size, mediaType: "text/plain" }, received: offset + part.size }),
    ...overrides,
  };
}

function controller(hub: HubApi, failures: Failure[] = []): PageController {
  return new PageController({
    api: hub,
    socket: { url: "ws://hub/ws", create: () => ({ isOpen: () => false, send: () => undefined, close: () => undefined }), schedule: () => () => undefined },
    onFailure: (failure) => failures.push(failure),
  });
}

describe("PageController", () => {
  it("sends an approval decision to its flow run or adoption and removes the answered card", async () => {
    const hub = api();
    const page = controller(hub);
    const flow = approvalCard(4), adoption = adoptionCard(5);
    page.store.dispatch({ type: "server", message: { type: "waiting", cards: [flow, adoption] } });
    expect(await page.answerApproval(flow.key, true, "ignored")).toBe(true);
    expect(page.store.getState().waiting.cards).toEqual([adoption]);
    expect(await page.answerApproval(adoption.key, false, " Keep it. ")).toBe(true);
    expect(page.store.getState().waiting.cards).toEqual([]);
    expect(hub.calls).toEqual([`approval 4 ${flow.request.id} true`, `adoption 5 ${adoption.request.id} false`]);
    const refused = controller(api({ decideFlowApproval: () => Promise.resolve({ ok: false, error: "conflict" }) }));
    refused.store.dispatch({ type: "server", message: { type: "waiting", cards: [flow] } });
    expect(await refused.answerApproval(flow.key, true, "")).toBe(false);
    expect(useOf(refused.store.getState().waiting, flow.key).failure).toBe("conflict");
  });

  it("preserves a live brain model update that arrives during a list refresh", async () => {
    const pending = Promise.withResolvers<Answer<ConversationList>>();
    const page = controller(api({ conversations: () => pending.promise }));
    const refresh = page.refresh();
    page.store.dispatch({ type: "server", message: { type: "brain", brain: { linked: true, model: "current-model" } } });
    pending.resolve({ ok: true, value: { brain: { linked: true, model: "earlier-model" }, conversations: [conversation] } });
    await refresh;
    expect(page.store.getState()).toMatchObject({ brain: { linked: true, model: "current-model" }, list: [conversation] });
  });

  it("refreshes a scoped stream when a topic moves into or out of it", () => {
    for (const scope of [{ kind: "daily" } as const, { kind: "repository", repository: "owner/project" } as const]) {
      let events: SocketEvents | undefined;
      const sent: unknown[] = [];
      const page = new PageController({
        api: api(),
        socket: { url: "ws://hub/ws", create: (_url, given) => {
          events = given;
          return { isOpen: () => true, send: (data) => sent.push(JSON.parse(data)), close: () => undefined };
        }, schedule: () => () => undefined },
        onFailure: () => undefined,
      });
      page.store.dispatch({ type: "list", list: { brain: { linked: true, model: null }, conversations: [conversation] } });
      page.start();
      page.open(null, true, scope);
      events?.message(JSON.stringify({ type: "conversation", conversation: { ...conversation, repository: "owner/project", updatedAt: 2 } }));
      expect(sent.filter((message) => (message as { type: string }).type === "watch.stream")).toHaveLength(2);
      expect(page.store.getState().stream.entries).toEqual([]);
      page.stop();
    }
  });

  it("sends a new-topic move using the selected message and its source", async () => {
    const hub = api();
    const page = controller(hub);
    expect(await page.moveMessage("source", "entry", null)).toBe(true);
    expect(hub.calls).toEqual(["move source entry null"]);
  });

  it("sends to the stream without opening a topic", async () => {
    const hub = api();
    const page = controller(hub);
    page.open(null, true);
    expect(await page.send("你好")).toBe(true);
    expect(hub.calls).toEqual(["stream 你好"]);
    expect(page.store.getState().current).toBeNull();
  });

  it("carries a quote to the stream or to the topic that owned the draft", async () => {
    const sent: unknown[][] = [];
    const page = controller(api({
      send: async (...args) => {
        sent.push(args);
        return { ok: true, value: { entry } };
      },
      sendToStream: async (...args) => {
        sent.push(args);
        return { ok: true, value: { entry, topic: conversation, position: 1 } };
      },
    }));
    const scope = { kind: "repository", repository: "owner/project" } as const;
    page.open(null, true, scope);
    expect(await page.send("回复", [], "source")).toBe(true);
    page.open("c8");
    expect(await page.send("继续", [], "source", "c9")).toBe(true);
    const attempt = { id: undefined, signal: expect.any(AbortSignal) };
    expect(sent).toEqual([["回复", [], "source", scope, undefined, attempt], ["c9", "继续", [], "source", attempt]]);
  });

  it("opens an existing topic and sends directly to it", async () => {
    const hub = api();
    const page = controller(hub);
    page.open("c9");
    expect(await page.send("你好")).toBe(true);
    expect(hub.calls).toEqual(["send c9 你好"]);
    expect(page.store.getState().current?.entries).toEqual([entry]);
  });

  describe("a topic loaded in windows", () => {
    const message = (seq: number): OwnerEntry => ({ ...entry, id: `o${seq}`, seq });
    const tool: ToolEntry = { id: "k1", conversation: "c9", seq: 30, at: 3, kind: "tool", turn: "t1", name: "run_command", input: "ls", output: "", state: "running", summary: true };

    function connected(focus?: string) {
      const hub = api();
      const sent: ClientMessage[] = [];
      const links: SocketEvents[] = [];
      const retries: (() => void)[] = [];
      const page = new PageController({
        api: hub,
        socket: {
          url: "ws://hub/ws", schedule: (run) => { retries.push(run); return () => undefined; },
          create: (_url, events) => {
            links.push(events);
            return { isOpen: () => true, send: (data) => sent.push(JSON.parse(data) as ClientMessage), close: () => undefined };
          },
        },
        onFailure: () => undefined,
      });
      const deliver = (value: z.input<typeof ServerMessage>) => links.at(-1)!.message(JSON.stringify(value));
      const detail = (first: number, before: number | null, pending: QuestionEntry[] = []) => deliver({
        type: "topic.detail", requested: "c9", conversation, turns: [], entries: [message(first), message(first + 1)], before, pending,
      });
      page.start();
      links[0]!.open();
      page.open("c9", false, undefined, focus);
      const topicMessages = () => sent.filter(({ type }) => type === "watch" || type === "read.topic");
      return { page, hub, sent, deliver, detail, topicMessages, seqs: () => page.store.getState().current?.entries.map(({ seq }) => seq),
        reconnect: () => { links.at(-1)!.close(); retries.at(-1)!(); links.at(-1)!.open(); } };
    }

    it("opens over the socket alone, and again after a reconnection with everything already loaded", async () => {
      const { hub, detail, topicMessages, reconnect, seqs } = connected();
      expect(topicMessages()).toEqual([{ type: "watch", conversation: "c9", snapshot: true }]);
      detail(20, 20);
      expect(seqs()).toEqual([20, 21]);
      reconnect();
      await Promise.resolve();
      expect(topicMessages()).toEqual([{ type: "watch", conversation: "c9", snapshot: true }, { type: "watch", conversation: "c9", snapshot: true, from: "o20" }]);
      expect(new Set(hub.calls)).toEqual(new Set(["conversations"]));
    });

    it("reads one older page at a time until the first entry, and drops a page that no longer fits", () => {
      const { page, deliver, detail, topicMessages, seqs } = connected();
      detail(20, 20);
      page.loadOlder();
      page.loadOlder();
      expect(topicMessages().slice(1)).toEqual([{ type: "read.topic", conversation: "c9", before: 20 }]);
      deliver({ type: "topic.page", conversation: "c9", through: 12, turns: [], entries: [message(11)], before: null });
      expect(seqs()).toEqual([20, 21]);
      deliver({ type: "topic.page", conversation: "c9", through: 20, turns: [], entries: [message(1), message(2)], before: null });
      expect(seqs()).toEqual([1, 2, 20, 21]);
      page.loadOlder();
      expect(topicMessages()).toHaveLength(2);
    });

    it("asks for the window that reaches a linked entry, and for the part missing when another link opens in the same topic", () => {
      const { page, deliver, detail, topicMessages } = connected("o20");
      const card: QuestionEntry = { id: "card", conversation: "c9", seq: 3, at: 1, kind: "question", turn: "t1", answer: null,
        questions: [{ id: "q", prompt: "Which?", required: true, multiple: false, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }] };
      expect(topicMessages()).toEqual([{ type: "watch", conversation: "c9", snapshot: true, from: "o20" }]);
      detail(20, 20, [card]);
      page.open("c9", false, undefined, "o21");
      page.open("c9", false, undefined, "card");
      expect(topicMessages()).toHaveLength(1);
      page.open("c9", false, undefined, "o5");
      expect(topicMessages().at(-1)).toEqual({ type: "read.topic", conversation: "c9", before: 20, from: "o5" });
      deliver({ type: "topic.page", conversation: "c9", through: 20, turns: [], entries: [message(9)], before: 9 });
      expect(topicMessages()).toHaveLength(2);
    });

    it("reads an opened tool call in full, follows its output, and lets it go when its turn ends", () => {
      const { page, sent, deliver, reconnect } = connected();
      const opened = () => page.store.getState().tool;
      const output = (text: string) => deliver({ type: "delta", conversation: "c9", entry: "k1", field: "output", text });
      page.openTool(tool);
      expect(sent.at(-1)).toEqual({ type: "watch.tool", conversation: "c9", entry: "k1" });
      output("before the full entry");
      expect(opened()).toEqual(tool);
      const { summary: _, ...full } = { ...tool, input: "ls -la\nsecond line", output: "one\n" };
      deliver({ type: "tool", entry: full });
      output("two\n");
      expect(opened()).toEqual({ ...full, output: "one\ntwo\n" });
      reconnect();
      expect(sent.filter(({ type }) => type === "watch.tool")).toHaveLength(2);
      deliver({ type: "turn", turn: { id: "t1", conversation: "c9", provider: "claude", model: "m", state: "completed", reason: null, startedAt: 1, endedAt: 2 } });
      expect(opened()).toBeNull();
      page.openTool(tool);
      page.open(null);
      expect(sent.findLast(({ type }) => type === "unwatch.tool")).toEqual({ type: "unwatch.tool", entry: "k1" });
      expect(opened()).toBeNull();
    });

    it("opens a tool call from an older hub, which already sent it in full, without asking for it", () => {
      const { page, sent, deliver } = connected();
      const { summary: _, ...full } = tool;
      page.openTool(full);
      deliver({ type: "delta", conversation: "c9", entry: "k1", field: "output", text: "one" });
      expect(page.store.getState().tool).toEqual({ ...full, output: "one" });
      page.openTool(null);
      expect(sent.filter(({ type }) => type.endsWith("watch.tool"))).toEqual([]);
    });
  });

  describe("opened from the local cache", () => {
    const topic = (id: string, fields: Partial<Conversation> = {}): Conversation => ({ ...conversation, id, title: id, updatedAt: 10, ...fields });
    const message = (id: string, seq: number, text = `${id} ${seq}`): OwnerEntry => ({ ...entry, id: `${id}-${seq}`, conversation: id, seq, text, taken: true });
    const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve(); };

    function visit(cache: PageCache, overrides: Partial<HubApi> = {}, primary = true) {
      const hub = api(overrides);
      const sent: ClientMessage[] = [];
      const links: SocketEvents[] = [];
      const retries: (() => void)[] = [];
      let online = false;
      const page = new PageController({
        api: hub, cache, primary, onFailure: () => undefined,
        socket: {
          url: "ws://hub/ws", schedule: (run) => { retries.push(run); return () => undefined; },
          create: (_url, events) => {
            links.push(events);
            return { isOpen: () => online, send: (data) => sent.push(JSON.parse(data) as ClientMessage), close: () => undefined };
          },
        },
      });
      const deliver = (value: z.input<typeof ServerMessage>) => links.at(-1)!.message(JSON.stringify(value));
      const connect = async () => { online = true; links.at(-1)!.open(); await settle(); };
      const lose = () => { online = false; links.at(-1)!.close(); };
      const texts = () => page.store.getState().current?.entries.map((item) => "text" in item ? item.text : "");
      page.start();
      return { page, hub, sent, deliver, connect, texts, lose, reconnect: async () => { lose(); retries.at(-1)!(); await connect(); } };
    }

    const listed = (conversations: Conversation[], revision = "r1"): Partial<HubApi> => ({
      conversations: (since) => Promise.resolve({ ok: true, value: since === revision
        ? { brain: { linked: true, model: null }, conversations: [], repositories: [], revision, since, removed: [] }
        : { brain: { linked: true, model: null }, conversations, repositories: [], revision } }),
    });

    async function populated(topics = [topic("a"), topic("b")]) {
      const cache = new PageCache();
      const first = visit(cache, listed(topics));
      await first.connect();
      for (const each of topics) {
        first.page.open(each.id);
        first.deliver({ type: "topic.detail", requested: each.id, conversation: each, turns: [], entries: [message(each.id, 1), message(each.id, 2)], before: null, revision: 0 });
      }
      first.page.stop();
      return cache;
    }

    it("shows the list and a topic before the hub answers anything, then asks only for what came after", async () => {
      const cache = await populated();
      const stalled = () => new Promise<never>(() => undefined);
      const { page, sent, texts, connect, deliver } = visit(cache, { conversations: stalled });
      page.open("b");
      expect(page.store.getState().list.map(({ id }) => id)).toEqual(["a", "b"]);
      expect(texts()).toEqual(["b 1", "b 2"]);
      await connect();
      expect(sent).toEqual([{ type: "watch", conversation: "b", snapshot: true, resume: { revision: 0, after: 2, before: null, start: "b-1", open: [] } }]);
      deliver({ type: "topic.resumed", conversation: topic("b"), entries: [message("b", 3)], turns: [], pending: [] });
      expect(texts()).toEqual(["b 1", "b 2", "b 3"]);
      expect(page.store.getState().current?.stale).toBeUndefined();
    });

    it("sends only cursors on a reconnection with nothing new, for the list, the open topic and the open ticket", async () => {
      const cache = await populated();
      const asked: string[] = [];
      const list = listed([topic("a"), topic("b")]).conversations!;
      const { page, hub, sent, connect, deliver, reconnect } = visit(cache, {
        conversations: (since) => { asked.push(`list ${since}`); return list(since); },
        ticket: (id, revision) => {
          asked.push(`ticket ${id} ${revision}`);
          return Promise.resolve({ ok: true, value: revision === "t1" ? { unchanged: true, revision } : { ticket: ticket(id), moves: [], attempts: [], rounds: [], switches: [], revision: "t1" } });
        },
        workPage: () => Promise.resolve({ ok: true, value: { events: [workEvent(5, { kind: "text", block: "b", delta: "Working" })], before: null } }),
      });
      page.open("b");
      await connect();
      await page.openTicket(1);
      deliver({ type: "topic.resumed", conversation: topic("b"), entries: [], turns: [], pending: [] });
      deliver({ type: "entry", entry: message("b", 3) });
      asked.length = 0;
      sent.length = 0;
      hub.calls.length = 0;
      await reconnect();
      expect(asked).toEqual(["list r1", "ticket 1 t1"]);
      expect(hub.calls).toEqual(["work 1 5"]);
      expect(sent).toEqual([
        { type: "watch", conversation: "b", snapshot: true, from: "b-1", resume: { revision: 0, after: 3, before: null, start: "b-1", open: [] } },
        { type: "watch.ticket", ticket: 1, after: 5 },
      ]);
      expect(page.store.getState().list).toHaveLength(2);
    });

    it("asks for the list, the ticket, its log and the history at the same time", async () => {
      const asked: string[] = [];
      const wait = (name: string) => () => { asked.push(name); return new Promise<never>(() => undefined); };
      const { page, connect } = visit(new PageCache(), { conversations: wait("list"), ticket: wait("ticket"), workPage: wait("log"), history: wait("history") });
      void page.openTicket(1);
      void page.openHistory();
      asked.length = 0;
      page.store.dispatch({ type: "ticket.paging", paging: "failed" });
      await connect();
      expect(new Set(asked)).toEqual(new Set(["list", "ticket", "log", "history"]));
    });

    it("keeps what arrived while the text of a running turn was being cached", async () => {
      const cache = new PageCache();
      const running = { id: "t1", conversation: "a", provider: "claude" as const, model: "m", state: "running" as const, reason: null, startedAt: 1, endedAt: null };
      const text = { id: "x", conversation: "a", seq: 2, at: 2, kind: "text" as const, turn: "t1", text: "One" };
      const first = visit(cache, listed([topic("a")]));
      await first.connect();
      first.page.open("a");
      first.deliver({ type: "topic.detail", requested: "a", conversation: topic("a"), turns: [running], entries: [message("a", 1), text], before: null, revision: 4 });
      first.lose();
      first.deliver({ type: "delta", conversation: "a", entry: "x", field: "text", text: " lost" });
      expect(first.texts()).toEqual(["a 1", "One"]);
      const second = visit(cache);
      second.page.open("a");
      await second.connect();
      expect(second.sent[0]).toMatchObject({ type: "watch", resume: { revision: 4, after: 2, open: ["x", "t1"] } });
      second.deliver({ type: "turn", turn: { ...running, state: "completed", endedAt: 9 } });
      expect(second.page.store.getState().current?.turns).toEqual([running]);
      second.deliver({ type: "topic.resumed", conversation: topic("a"), entries: [{ ...text, text: "One two" }], turns: [{ ...running, state: "completed", endedAt: 9 }], pending: [] });
      expect(second.texts()).toEqual(["a 1", "One two"]);
      expect(second.page.store.getState().current?.turns[0]?.state).toBe("completed");
    });

    it("does not count its own message as everything the hub had before it", async () => {
      const cache = await populated();
      const { page, connect, deliver, reconnect, sent } = visit(cache, { ...listed([topic("a")]), send: () => Promise.resolve({ ok: true, value: { entry: message("a", 9) } }) });
      page.open("a");
      await connect();
      deliver({ type: "topic.resumed", conversation: topic("a"), entries: [], turns: [], pending: [] });
      await page.send("Hello");
      await reconnect();
      expect(sent.findLast(({ type }) => type === "watch")).toMatchObject({ resume: { after: 2 } });
    });

    it("switches back to a topic and reopens a ticket without waiting, also in another pane", async () => {
      const cache = await populated();
      const { page, connect, texts } = visit(cache, { ...listed([topic("a"), topic("b")]),
        ticket: (id) => Promise.resolve({ ok: true, value: { ticket: ticket(id), moves: [], attempts: [], rounds: [], switches: [], revision: "t1" } }),
        workPage: () => Promise.resolve({ ok: true, value: { events: [workEvent(5, { kind: "text", block: "b", delta: "Working" })], before: null } }) });
      await connect();
      page.open("a");
      expect(texts()).toEqual(["a 1", "a 2"]);
      page.open("b");
      expect(texts()).toEqual(["b 1", "b 2"]);
      await page.openTicket(1);
      await page.openTicket(null);
      const asked: unknown[] = [];
      const pane = visit(cache, { ticket: () => new Promise(() => undefined), workPage: (...given) => { asked.push(given); return new Promise(() => undefined); } }, false);
      void pane.page.openTicket(1);
      expect(pane.page.store.getState().detail).toMatchObject({ ticket: { id: 1 }, paged: true, paging: "idle", log: { events: [{ id: 5 }] } });
      expect(asked).toEqual([[1, null, 5]]);
      expect(pane.page.store.getState().list).toHaveLength(2);
    });

    it("replaces a cached log that ends before the latest page begins", async () => {
      const cache = new PageCache();
      const pages = [{ events: [workEvent(5, { kind: "text", block: "b", delta: "Old" })], before: null }, { events: [workEvent(900, { kind: "text", block: "c", delta: "New" })], before: 900 }];
      const { page } = visit(cache, {
        ticket: (id) => Promise.resolve({ ok: true, value: { ticket: ticket(id), moves: [], attempts: [], rounds: [], switches: [], revision: "t1" } }),
        workPage: () => Promise.resolve({ ok: true, value: pages.shift()! }),
      });
      await page.openTicket(1);
      await page.openTicket(null);
      await page.openTicket(1);
      expect(page.store.getState().detail).toMatchObject({ before: 900, log: { events: [{ id: 900 }] } });
    });

    it("prefetches the newest topics it does not hold and the one under the pointer, and opens them at once", async () => {
      const topics = ["a", "b", "c", "d"].map((id, index) => topic(id, { updatedAt: 20 - index }));
      const { page, hub, connect, texts } = visit(new PageCache(), { ...listed(topics),
        conversation: (id) => { hub.calls.push(`window ${id}`); return Promise.resolve({ ok: true, value: { conversation: topics.find((each) => each.id === id)!, turns: [], entries: [message(id, 1)], pending: [], before: null, revision: 0 } }); } });
      await connect();
      const windows = () => hub.calls.filter((call) => call.startsWith("window"));
      expect(windows()).toEqual(["window a", "window b", "window c"]);
      await page.prefetchTopic("d");
      await page.prefetchTopic("a");
      expect(windows()).toEqual(["window a", "window b", "window c", "window d"]);
      page.open("d");
      expect(texts()).toEqual(["d 1"]);
    });

    it("does not prefetch from a hub that sends whole topics", async () => {
      const { hub, connect } = visit(new PageCache(), { conversations: () => Promise.resolve({ ok: true, value: { brain: { linked: true, model: null }, conversations: [topic("a")], repositories: [] } }) });
      await connect();
      expect(hub.calls).toEqual([]);
    });

    it("takes over what another session merged, moved or archived, live and after an absence", async () => {
      const cache = await populated();
      const watching = visit(cache, listed([topic("a"), topic("b")]));
      await watching.connect();
      expect(cache.topic("a")).toBeDefined();
      watching.deliver({ type: "topic.history", topics: ["a"] });
      expect(cache.topic("a")).toBeUndefined();
      watching.page.stop();

      const archived = topic("c", { topicState: "archived", updatedAt: 30 });
      const { page, connect, deliver, texts, sent } = visit(cache, { conversations: (since) => Promise.resolve({ ok: true, value: {
        brain: { linked: true, model: null }, conversations: [archived], repositories: [], revision: "r2", since: since!, removed: ["a"],
      } }) });
      page.open("b");
      expect(texts()).toEqual(["b 1", "b 2"]);
      await connect();
      expect(page.store.getState().list).toEqual([archived, topic("b")]);
      expect(sent[0]).toMatchObject({ type: "watch", conversation: "b", resume: { revision: 0 } });
      deliver({ type: "topic.detail", requested: "b", conversation: topic("b"), turns: [], entries: [message("b", 2, "kept"), message("b", 3, "from a")], before: null, revision: 7 });
      expect(texts()).toEqual(["kept", "from a"]);
      expect(cache.topic("b")).toMatchObject({ revision: 7, entries: [{ text: "kept" }, { text: "from a" }] });
    });

    it("corrects a row that changed live and changed back while it was away", async () => {
      const machine = (online: boolean) => topic("m", { machine: { name: "pc", online, engines: [], engine: null, pinned: false } });
      const { page, connect, deliver, reconnect } = visit(new PageCache(), listed([machine(true)]));
      await connect();
      deliver({ type: "conversation", conversation: machine(false) });
      expect(page.store.getState().list[0]?.machine?.online).toBe(false);
      await reconnect();
      expect(page.store.getState().list[0]?.machine?.online).toBe(true);
    });

    it("shows a cached stream, resumes it within bounds and keeps it on screen while it is read again", async () => {
      const cache = new PageCache();
      const scope = { kind: "daily" } as const;
      const item = (position: number) => ({ position, topic: { id: "a", title: "a", repository: null }, entry: message("a", position) });
      const first = visit(cache, listed([topic("a")]));
      await first.connect();
      first.page.open(null, true, scope);
      first.deliver({ type: "stream.page", entries: [item(1), item(2)], turns: [], before: null, revision: 3, subscription: 1 });
      const second = visit(cache, listed([topic("a")]));
      second.page.open(null, true, scope);
      const positions = () => second.page.store.getState().stream.entries.map(({ position }) => position);
      expect(positions()).toEqual([1, 2]);
      await second.connect();
      expect(second.sent.at(-1)).toMatchObject({ type: "watch.stream", after: 2, revision: 3, bounded: true });
      second.deliver({ type: "stream.page", entries: [item(3)], turns: [], before: null, resumed: true, revision: 3, subscription: 1 });
      expect(positions()).toEqual([1, 2, 3]);
      second.deliver({ type: "conversation", conversation: topic("a", { repository: "owner/project", updatedAt: 11 }) });
      expect(positions()).toEqual([1, 2, 3]);
      expect(second.sent.at(-1)).not.toHaveProperty("after");
      second.deliver({ type: "stream.page", entries: [], turns: [], before: null, revision: 3, subscription: 2 });
      expect(positions()).toEqual([]);
    });
  });

  it("keeps the message when the hub refuses it, and says why", async () => {
    const failures: Failure[] = [];
    const page = controller(api({ send: () => Promise.resolve({ ok: false, error: "network" }) }), failures);
    page.open("c9");
    expect(await page.send("你好")).toBe(false);
    expect(failures).toEqual(["network"]);
    expect(page.store.getState().current?.entries).toEqual([]);
  });

  it.each([null, "c9"])("ends a send to %s that gets no answer within the limit, says so, and passes the send's id", async (topic) => {
    const failures: Failure[] = [];
    const limits: { readonly delay: number; readonly run: () => void; cancelled: boolean }[] = [];
    const signals: AbortSignal[] = [];
    const ids: (string | undefined)[] = [];
    const never = <T,>(attempt: { id?: string | undefined; signal?: AbortSignal | undefined } = {}) => {
      ids.push(attempt.id);
      signals.push(attempt.signal!);
      return new Promise<T>(() => undefined);
    };
    const page = new PageController({
      api: api({ send: (...args) => never(args[4]), sendToStream: (...args) => never(args[5]) }),
      socket: { url: "ws://hub/ws", create: () => ({ isOpen: () => false, send: () => undefined, close: () => undefined }), schedule: (run, delay) => {
        const limit = { delay, run, cancelled: false };
        limits.push(limit);
        return () => {
          limit.cancelled = true;
        };
      } },
      onFailure: (failure) => failures.push(failure),
    });
    page.open(topic, topic === null);
    const id = "4f0c1d2e-3b4a-4c5d-8e6f-708192a3b4c5";
    const sending = page.send("你好", [], undefined, topic, undefined, undefined, id);
    expect(limits.map(({ delay }) => delay)).toEqual([20_000]);
    expect(ids).toEqual([id]);
    expect(signals[0]?.aborted).toBe(false);
    limits[0]!.run();
    expect(await sending).toBe(false);
    expect(signals[0]?.aborted).toBe(true);
    expect(failures).toEqual(["timeout"]);

    const answered = controller(api(), failures);
    answered.open(topic, topic === null);
    expect(await answered.send("你好", [], undefined, topic, undefined, undefined, id)).toBe(true);
    expect(failures).toEqual(["timeout"]);
  });

  it("ends a message to a worker that gets no answer within the limit, says so, and passes the send's id", async () => {
    const failures: Failure[] = [];
    const limits: { readonly delay: number; readonly run: () => void }[] = [];
    const attempts: { id?: string | undefined; signal?: AbortSignal | undefined }[] = [];
    const page = new PageController({
      api: api({ messageWorker: (_ticket, _text, _attachments, attempt = {}) => {
        attempts.push(attempt);
        return new Promise(() => undefined);
      } }),
      socket: { url: "ws://hub/ws", create: () => ({ isOpen: () => false, send: () => undefined, close: () => undefined }), schedule: (run, delay) => {
        limits.push({ delay, run });
        return () => undefined;
      } },
      onFailure: (failure) => failures.push(failure),
    });
    const id = "4f0c1d2e-3b4a-4c5d-8e6f-708192a3b4c5";
    const sending = page.messageTicket(1, "use tabs", [], id);
    expect(limits.map(({ delay }) => delay)).toEqual([20_000]);
    expect(attempts.map((attempt) => attempt.id)).toEqual([id]);
    limits[0]!.run();
    expect(await sending).toBe(false);
    expect(attempts[0]?.signal?.aborted).toBe(true);
    expect(failures).toEqual(["timeout"]);
  });

  it("interrupts the conversation that is open", async () => {
    const hub = api();
    const page = controller(hub);
    await page.interrupt();
    page.open("c9");
    await page.interrupt();
    expect(hub.calls.filter((call) => call.startsWith("interrupt"))).toEqual(["interrupt c9"]);
  });

  describe("answering a held command", () => {
    const first = holdCard("a1");

    function shown(hub: HubApi, failures: Failure[] = []): PageController {
      const page = controller(hub, failures);
      page.store.dispatch({ type: "waiting", action: { type: "snapshot", cards: [first, holdCard("b2", { at: 2000 })] } });
      return page;
    }

    it("releases with one press, with the fingerprint the owner saw, and removes the card", async () => {
      const hub = api();
      const page = shown(hub);
      expect(await page.answer("hold:a1", "release")).toBe(true);
      expect(hub.calls).toEqual([`release a1 ${first.kind === "hold" ? first.hold.fingerprint : ""}`]);
      expect(page.store.getState().waiting.cards.map((card) => card.key)).toEqual(["hold:b2"]);
    });

    it("refuses with one press", async () => {
      const hub = api();
      const page = shown(hub);
      expect(await page.answer("hold:b2", "refuse")).toBe(true);
      expect(hub.calls).toHaveLength(1);
      expect(hub.calls[0]).toMatch(/^refuse b2 /);
      expect(page.store.getState().waiting.cards.map((card) => card.key)).toEqual(["hold:a1"]);
    });

    it("sends only one request however many times the button is pressed", async () => {
      let release: (value: Answer<{ command: CommandRecord }>) => void = () => undefined;
      let requests = 0;
      const hub = api({
        release: () =>
          new Promise((resolve) => {
            requests += 1;
            release = resolve;
          }),
      });
      const page = shown(hub);
      const presses = [page.answer("hold:a1", "release"), page.answer("hold:a1", "release"), page.answer("hold:a1", "refuse")];
      expect(useOf(page.store.getState().waiting, "hold:a1").step).toBe("sending");
      release({ ok: true, value: { command: record("a1") } });
      expect(await Promise.all(presses)).toEqual([true, false, false]);
      expect(requests).toBe(1);
      expect(hub.calls).toEqual([]);
    });

    it("keeps the card and says why when the hub refuses, so the owner can try again", async () => {
      const failures: Failure[] = [];
      let refuse = true;
      const hub = api({
        release: (id) => (refuse ? Promise.resolve({ ok: false, error: "conflict" }) : Promise.resolve({ ok: true, value: { command: record(id) } })),
      });
      const page = shown(hub, failures);
      expect(await page.answer("hold:a1", "release")).toBe(false);
      expect(useOf(page.store.getState().waiting, "hold:a1")).toEqual({ step: "idle", verdict: null, failure: "conflict" });
      expect(page.store.getState().waiting.cards).toHaveLength(2);
      refuse = false;
      expect(await page.answer("hold:a1", "release")).toBe(true);
    });

    it("does nothing for a card that is not there", async () => {
      const hub = api();
      const page = shown(hub);
      expect(await page.answer("hold:zz", "refuse")).toBe(false);
      expect(hub.calls).toEqual([]);
    });

    it("shows the cards the hub lists over the socket", () => {
      const page = controller(api());
      page.store.dispatch({ type: "server", message: { type: "waiting", cards: [first] } });
      expect(page.store.getState().waiting.cards).toHaveLength(1);
      page.store.dispatch({ type: "server", message: { type: "waiting", cards: [] } });
      expect(page.store.getState().waiting.cards).toEqual([]);
      expect(page.store.getState().waiting.known).toBe(true);
    });
  });

  describe("starting chains", () => {
    function shown(hub: HubApi): PageController {
      const page = controller(hub);
      const cards = [startCard(1), startCard(2, { before: [{ id: 1, zh: "工作 1" }], startable: false }), startCard(3), holdCard("a1")];
      page.store.dispatch({ type: "server", message: { type: "waiting", cards } });
      return page;
    }

    it("names each chain with the arrangement the page showed", async () => {
      const hub = api();
      const page = shown(hub);
      expect(await page.startChains(["start:1"])).toBe(true);
      expect(hub.calls).toEqual(["start 1:1"]);
      expect(page.store.getState().waiting.cards.map((card) => card.key)).not.toContain("start:1");
    });

    it("rejects a stale conversation fingerprint before sending", async () => {
      const hub = api();
      const page = shown(hub);
      expect(await page.startChains(["start:1"], { "start:1": "f".repeat(64) })).toBe(false);
      expect(hub.calls).toEqual([]);
      expect(useOf(page.store.getState().waiting, "start:1").failure).toBe("conflict");
      expect(await page.startChains(["start:1"], { "start:1": "1".repeat(64) })).toBe(true);
      expect(hub.calls).toEqual(["start 1:1"]);
    });

    it("starts everything shown with one request", async () => {
      const hub = api();
      const page = shown(hub);
      expect(await page.startChains(["start:1", "start:2", "start:3"])).toBe(true);
      expect(hub.calls).toEqual(["start 1:1 2:2 3:3"]);
    });

    it("sends one request however many times 开始 is pressed", async () => {
      let finish: (value: Answer<{ tickets: never[] }>) => void = () => undefined;
      let requests = 0;
      const hub = api({
        startChains: () =>
          new Promise((resolve) => {
            requests += 1;
            finish = resolve;
          }),
      });
      const page = shown(hub);
      const presses = [page.startChains(["start:1"]), page.startChains(["start:1"]), page.startChains(["start:1", "start:3"])];
      expect(useOf(page.store.getState().waiting, "start:1").step).toBe("sending");
      finish({ ok: true, value: { tickets: [] } });
      expect(await Promise.all(presses)).toEqual([true, false, false]);
      expect(requests).toBe(1);
    });

    it("keeps the cards and says why when the hub refuses", async () => {
      const updated = startCard(1, { fingerprint: "f".repeat(64) });
      const page = shown(api({
        startChains: () => Promise.resolve({ ok: false, error: "conflict" }),
        waiting: () => Promise.resolve({ ok: true, value: { cards: [updated, startCard(3)] } }),
      }));
      expect(await page.startChains(["start:1", "start:3"])).toBe(false);
      expect(useOf(page.store.getState().waiting, "start:1")).toEqual({ step: "idle", verdict: null, failure: "conflict" });
      expect(useOf(page.store.getState().waiting, "start:3").failure).toBe("conflict");
      expect(page.store.getState().waiting.cards).toContainEqual(updated);
    });

    it("does not start a hold, or a card that is not there", async () => {
      const hub = api();
      const page = shown(hub);
      expect(await page.startChains(["hold:a1"])).toBe(false);
      expect(await page.startChains(["start:9"])).toBe(false);
      expect(await page.startChains([])).toBe(false);
      expect(hub.calls).toEqual([]);
    });

    it("sends a change of the card for its ticket and keeps the card", async () => {
      const hub = api();
      const page = shown(hub);
      expect(await page.chooseChain("start:1", { model: "gpt-6.1-sol", effort: "medium" })).toBe(true);
      expect(hub.calls).toEqual(['choose 1 {"model":"gpt-6.1-sol","effort":"medium"}']);
      expect(useOf(page.store.getState().waiting, "start:1")).toEqual({ step: "idle", verdict: null, failure: null });
      expect(await page.chooseChain("hold:a1", { engine: "codex" })).toBe(false);
    });

    it("says why the hub refused a change of the card", async () => {
      const page = shown(api({ chooseChain: () => Promise.resolve({ ok: false, error: "unsupported" }) }));
      expect(await page.chooseChain("start:1", { model: "gpt-6.1-sol", effort: "max" })).toBe(false);
      expect(useOf(page.store.getState().waiting, "start:1").failure).toBe("unsupported");
    });

    it("forgets a failure when the card's arrangement changes", () => {
      const page = controller(api());
      page.store.dispatch({ type: "server", message: { type: "waiting", cards: [startCard(1)] } });
      page.store.dispatch({ type: "waiting", action: { type: "failed", key: "start:1", failure: "conflict" } });
      page.store.dispatch({ type: "server", message: { type: "waiting", cards: [startCard(1)] } });
      expect(useOf(page.store.getState().waiting, "start:1").failure).toBe("conflict");
      page.store.dispatch({ type: "server", message: { type: "waiting", cards: [startCard(1, { fingerprint: "e".repeat(64) })] } });
      expect(useOf(page.store.getState().waiting, "start:1").failure).toBeNull();
    });
  });

  describe("a ticket's detail", () => {
    function open(hub: HubApi, frame?: (run: () => void) => void) {
      const sent: unknown[] = [];
      let events: SocketEvents | undefined;
      const page = new PageController({
        api: hub,
        socket: {
          url: "ws://hub/ws",
          create: (_url, given) => {
            events = given;
            return { isOpen: () => true, send: (data) => void sent.push(JSON.parse(data)), close: () => undefined };
          },
          schedule: () => () => undefined,
        },
        onFailure: () => undefined,
        ...(frame === undefined ? {} : { frame }),
      });
      page.start();
      events?.open();
      const deliver = (message: unknown) => events?.message(JSON.stringify(message));
      return { page, sent, deliver };
    }

    const line = (id: number) => workEvent(id, { kind: "text", block: `b${id}`, delta: `${id}` });
    const shown = (page: PageController) => page.store.getState().detail?.log.attempts.flatMap((attempt) => attempt.items.map((item) => item.kind === "text" ? item.text : item.kind));

    it("opens a long log with one page of its latest events, then watches for what comes next", async () => {
      const hub = api();
      const asked: unknown[] = [];
      const { page, sent } = open({ ...hub, workPage: (id, before) => {
        asked.push([id, before]);
        return Promise.resolve({ ok: true, value: { events: [line(49_999), line(50_000)], before: 49_999 } });
      } });
      await page.openTicket(1);
      expect(page.store.getState().detail).toMatchObject({ ticket: { id: 1 }, before: 49_999, paging: "idle" });
      expect(shown(page)).toEqual(["49999", "50000"]);
      expect(asked).toEqual([[1, null]]);
      expect(hub.calls.filter((call) => call.startsWith("work ") && call !== "work 1 50000")).toEqual([]);
      expect(sent.at(-1)).toEqual({ type: "watch.ticket", ticket: 1, after: 50_000 });
    });

    it("shows a ticket it already holds before the hub answers", () => {
      const { page } = open(api({ ticket: () => new Promise(() => undefined), workPage: () => new Promise(() => undefined) }));
      page.store.dispatch({ type: "server", message: { type: "tickets", tickets: [ticket(1, { state: "working" })], reviews: [] } });
      void page.openTicket(1);
      expect(page.store.getState().detail).toMatchObject({ ticket: { id: 1, state: "working" }, paging: "loading" });
    });

    it("loads older pages back to the first event while live events are appended in order", async () => {
      const older = Promise.withResolvers<Answer<WorkEventList>>();
      const asked: (number | null)[] = [];
      const { page, deliver } = open(api({ workPage: (_id, before) => {
        asked.push(before);
        if (before === null) return Promise.resolve({ ok: true, value: { events: [line(5), line(6)], before: 5 } });
        return before === 5 ? older.promise : Promise.resolve({ ok: true, value: { events: [line(1), line(2)], before: null } });
      } }));
      await page.openTicket(1);
      const loading = page.loadOlderWork();
      void page.loadOlderWork();
      expect(page.store.getState().detail?.paging).toBe("loading");
      deliver({ type: "work", event: line(7) });
      deliver({ type: "work", event: line(8) });
      expect(shown(page)).toEqual(["5", "6", "7", "8"]);
      older.resolve({ ok: true, value: { events: [line(3), line(4)], before: 3 } });
      await loading;
      expect(shown(page)).toEqual(["3", "4", "5", "6", "7", "8"]);
      await page.loadOlderWork();
      await page.loadOlderWork();
      expect(asked).toEqual([null, 5, 3]);
      expect(shown(page)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
      expect(page.store.getState().detail?.before).toBeNull();
    });

    it("reads past a stretch that holds nothing to show", async () => {
      const { page } = open(api({ workPage: (_id, before) => Promise.resolve({ ok: true, value: before === null ? { events: [line(9)], before: 9 } : before === 9 ? { events: [], before: 4 } : { events: [line(3)], before: 3 } }) }));
      await page.openTicket(1);
      await page.loadOlderWork();
      expect(shown(page)).toEqual(["3", "9"]);
      expect(page.store.getState().detail?.before).toBe(3);
    });

    it("drops an older page that arrives after the ticket was closed and opened again", async () => {
      const late = Promise.withResolvers<Answer<WorkEventList>>();
      const { page } = open(api({ workPage: (_id, before) => before === null ? Promise.resolve({ ok: true, value: { events: [line(9)], before: 9 } }) : late.promise }));
      await page.openTicket(1);
      const loading = page.loadOlderWork();
      await page.openTicket(null);
      await page.openTicket(1);
      late.resolve({ ok: true, value: { events: [line(3)], before: 3 } });
      await loading;
      expect(shown(page)).toEqual(["9"]);
      expect(page.store.getState().detail).toMatchObject({ before: 9, paging: "idle" });
    });

    it("does not watch from the start of the log when the latest page fails, and tries again on request", async () => {
      let fails = true;
      const { page, sent } = open(api({ workPage: () => Promise.resolve(fails ? { ok: false, error: "network" } : { ok: true, value: { events: [line(9)], before: 9 } }) }));
      await page.openTicket(1);
      expect(page.store.getState().detail?.paging).toBe("failed");
      expect(sent).not.toContainEqual(expect.objectContaining({ type: "watch.ticket" }));
      fails = false;
      await page.loadOlderWork();
      expect(shown(page)).toEqual(["9"]);
      expect(sent.at(-1)).toEqual({ type: "watch.ticket", ticket: 1, after: 9 });
    });

    it("reads the whole log from a hub that does not page backwards yet", async () => {
      const asked: number[] = [];
      const { page, sent } = open(api({
        workPage: () => Promise.resolve({ ok: true, value: { events: [line(1), line(2)] } }),
        work: (_id, after) => {
          asked.push(after);
          return Promise.resolve({ ok: true, value: { events: after === 2 ? [line(3)] : [] } });
        },
      }));
      await page.openTicket(1);
      expect([...new Set(asked)]).toEqual([2, 3]);
      expect(shown(page)).toEqual(["1", "2", "3"]);
      expect(page.store.getState().detail).toMatchObject({ paged: true, before: null });
      expect(sent.at(-1)).toEqual({ type: "watch.ticket", ticket: 1, after: 3 });
    });

    it("takes the worker's output from the socket, once each", async () => {
      const { page, deliver } = open(api());
      await page.openTicket(1);
      const event = workEvent(5, { kind: "text", block: "a", delta: "x" });
      deliver({ type: "work", event });
      deliver({ type: "work", event });
      expect(page.store.getState().detail?.log.attempts[0]?.items).toMatchObject([{ text: "x" }]);
    });

    it("gathers a burst of output into one change of the page", async () => {
      const queued: (() => void)[] = [];
      const { page, deliver } = open(api(), (run) => void queued.push(run));
      await page.openTicket(1);
      let changes = 0;
      page.store.subscribe(() => {
        changes += 1;
      });
      for (let id = 1; id <= 50; id += 1) {
        deliver({ type: "work", event: workEvent(id, { kind: "text", block: "a", delta: "y" }) });
      }
      expect(queued).toHaveLength(1);
      queued[0]?.();
      expect(changes).toBe(1);
      expect(page.store.getState().detail?.log.attempts[0]?.items).toMatchObject([{ text: "y".repeat(50) }]);
    });

    it("says a ticket the hub does not have is missing, and stops watching the last one", async () => {
      const { page, sent } = open(api({ ticket: () => Promise.resolve({ ok: false, error: "not_found" }) }));
      await page.openTicket(1);
      await page.openTicket(2);
      expect(page.store.getState().detail?.missing).toBe(true);
      expect(sent).toContainEqual({ type: "unwatch.ticket", ticket: 1 });
    });

    it("says a ticket could not be read and reads it again when asked", async () => {
      const source = api();
      let down = true;
      const { page, sent } = open(api({ ticket: (id) => down ? Promise.resolve({ ok: false, error: "network" }) : source.ticket(id) }));
      await page.openTicket(1);
      expect(page.store.getState().detail).toMatchObject({ failed: true, missing: false, ticket: null });
      down = false;
      await page.retryTicket(1);
      expect(page.store.getState().detail).toMatchObject({ failed: false, ticket: { id: 1 } });
      expect(sent.at(-1)).toMatchObject({ type: "watch.ticket", ticket: 1 });
    });

    it("sends the owner's message, 停止 and 改派 to the hub", async () => {
      const hub = api();
      const { page } = open(hub);
      await page.openTicket(1);
      expect(await page.messageTicket(1, "use tabs")).toBe(true);
      expect(await page.stopTicket(1)).toBe(true);
      expect(page.store.getState().detail?.ticket?.state).toBe("stopped");
      expect(await page.reassignTicket(1, { machine: "pc", engine: "claude" })).toBe(true);
      expect(hub.calls).toContain("message 1 use tabs");
      expect(hub.calls).toContain("stop 1");
      expect(hub.calls).toContain('reassign 1 {"machine":"pc","engine":"claude"}');
    });

    it("says why the hub refused a message", async () => {
      const failures: Failure[] = [];
      const page = controller(api({ messageWorker: () => Promise.resolve({ ok: false, error: "conflict" }) }), failures);
      expect(await page.messageTicket(1, "hi")).toBe(false);
      expect(failures).toEqual(["conflict"]);
    });
  });
});

describe("PageController and the history", () => {
  function ended(id: number, at: number, overrides: Partial<Ticket> = {}): Ticket {
    return ticket(id, { state: "merged", updatedAt: at, endedAt: at, ...overrides });
  }

  function pagesOf(given: Readonly<Record<string, TicketHistory>>): HubApi["history"] {
    return (request) => Promise.resolve({ ok: true, value: given[`${request.query}|${request.before ?? ""}`] ?? { tickets: [], next: null } });
  }

  function open(hub: HubApi) {
    let events: SocketEvents | undefined;
    const page = new PageController({
      api: hub,
      socket: {
        url: "ws://hub/ws",
        create: (_url, given) => {
          events = given;
          return { isOpen: () => true, send: () => undefined, close: () => undefined };
        },
        schedule: () => () => undefined,
      },
      onFailure: () => undefined,
    });
    page.start();
    const deliver = (message: unknown) => events?.message(JSON.stringify(message));
    return { page, deliver };
  }

  const ids = (page: PageController) => page.store.getState().history.tickets.map((entry) => entry.id);

  it("reads the first page when the view is opened, and not again while it is known", async () => {
    const asked: string[] = [];
    const read = pagesOf({ "|": { tickets: [ended(2, 2000), ended(1, 1000)], next: null } });
    const page = controller(
      api({
        history: (request) => {
          asked.push(`${request.query}|${request.before ?? ""}`);
          return read(request);
        },
      }),
    );
    await page.openHistory();
    await page.openHistory();
    expect(ids(page)).toEqual([2, 1]);
    expect(page.store.getState().history.status).toBe("ready");
    expect(asked).toEqual(["|"]);
  });

  it("says it failed, and reads again when asked", async () => {
    let answers = 0;
    const page = controller(
      api({
        history: () => {
          answers += 1;
          return Promise.resolve(answers === 1 ? { ok: false, error: "network" } : { ok: true, value: { tickets: [ended(1, 1000)], next: null } });
        },
      }),
    );
    await page.openHistory();
    expect(page.store.getState().history.status).toBe("failed");
    await page.openHistory();
    expect(page.store.getState().history.status).toBe("ready");
    expect(ids(page)).toEqual([1]);
  });

  it("searches in the hub with the words as the owner typed them, and shows the answer", async () => {
    const page = controller(
      api({
        history: pagesOf({ "|": { tickets: [ended(2, 2000), ended(1, 1000)], next: null }, "日期|": { tickets: [ended(1, 1000)], next: null } }),
      }),
    );
    await page.openHistory();
    await page.searchHistory("  日期 ");
    expect(page.store.getState().history).toMatchObject({ query: "  日期 ", applied: "日期", status: "ready" });
    expect(ids(page)).toEqual([1]);
    await page.searchHistory("日期  ");
    expect(ids(page)).toEqual([1]);
    await page.searchHistory("");
    expect(ids(page)).toEqual([2, 1]);
  });

  it("drops the answer to a search that is no longer in the box", async () => {
    const waiting = new Map<string, (answer: Answer<TicketHistory>) => void>();
    const page = controller(api({ history: (request) => new Promise((resolve) => waiting.set(request.query, resolve)) }));
    const first = page.openHistory();
    const slow = page.searchHistory("a");
    const fast = page.searchHistory("ab");
    waiting.get("ab")?.({ ok: true, value: { tickets: [ended(2, 2000)], next: null } });
    await fast;
    waiting.get("a")?.({ ok: true, value: { tickets: [ended(1, 1000)], next: null } });
    waiting.get("")?.({ ok: true, value: { tickets: [ended(3, 3000)], next: null } });
    await Promise.all([first, slow]);
    expect(page.store.getState().history).toMatchObject({ applied: "ab", status: "ready" });
    expect(ids(page)).toEqual([2]);
  });

  it("reads the next page after the last one read, and only while there is one", async () => {
    const page = controller(
      api({
        history: pagesOf({ "|": { tickets: [ended(3, 3000), ended(2, 2000)], next: "2000.2" }, "|2000.2": { tickets: [ended(1, 1000)], next: null } }),
      }),
    );
    await page.openHistory();
    await page.moreHistory();
    expect(ids(page)).toEqual([3, 2, 1]);
    expect(page.store.getState().history.next).toBeNull();
    await page.moreHistory();
    expect(ids(page)).toEqual([3, 2, 1]);
  });

  it("keeps the list and offers the next page again when it could not be read", async () => {
    let more = 0;
    const page = controller(
      api({
        history: (request) => {
          if (request.before === null) {
            return Promise.resolve({ ok: true, value: { tickets: [ended(3, 3000)], next: "3000.3" } });
          }
          more += 1;
          return Promise.resolve(more === 1 ? { ok: false, error: "network" } : { ok: true, value: { tickets: [ended(2, 2000)], next: null } });
        },
      }),
    );
    await page.openHistory();
    await page.moreHistory();
    expect(page.store.getState().history.more).toBe("failed");
    expect(ids(page)).toEqual([3]);
    await page.moreHistory();
    expect(ids(page)).toEqual([3, 2]);
  });

  it("puts a ticket that ends while the view is open at the top of the list and takes it off the open tickets, without asking the hub", async () => {
    const asked: string[] = [];
    const read = pagesOf({ "|": { tickets: [ended(1, 1000)], next: null } });
    const { page, deliver } = open(
      api({
        history: (request) => {
          asked.push(request.query);
          return read(request);
        },
      }),
    );
    await page.openHistory();
    deliver({ type: "tickets", tickets: [ticket(2, { state: "verifying" })] });
    expect(page.store.getState().tickets.open.map((entry) => entry.id)).toEqual([2]);
    deliver({ type: "ticket", ticket: ended(2, 2000) });
    expect(ids(page)).toEqual([2, 1]);
    expect(page.store.getState().tickets.open).toEqual([]);
    expect(asked).toEqual([""]);
  });

  it("asks the hub for the first page again when a ticket ends while a search is shown, and ignores one that was joined into another", async () => {
    const asked: string[] = [];
    let answers = 0;
    const { page, deliver } = open(
      api({
        history: (request) => {
          asked.push(`${request.query}|${request.before ?? ""}`);
          answers += 1;
          return Promise.resolve({ ok: true, value: { tickets: answers < 3 ? [ended(1, 1000)] : [ended(2, 2000), ended(1, 1000)], next: null } });
        },
      }),
    );
    await page.openHistory();
    await page.searchHistory("日期");
    const changed = new Promise<void>((resolve) => {
      const off = page.store.subscribe(() => {
        if (ids(page).includes(2)) {
          off();
          resolve();
        }
      });
    });
    deliver({ type: "ticket", ticket: ended(3, 3000, { state: "stopped", joinedInto: 1 }) });
    deliver({ type: "ticket", ticket: ended(2, 2000) });
    await changed;
    expect(ids(page)).toEqual([2, 1]);
    expect(asked).toEqual(["|", "日期|", "日期|"]);
  });

  it("reads the first page again when the connection comes back, to take what ended meanwhile", async () => {
    let round = 0;
    const { page } = open(
      api({
        history: () => {
          round += 1;
          return Promise.resolve({ ok: true, value: { tickets: round === 1 ? [ended(1, 1000)] : [ended(2, 2000), ended(1, 1000)], next: null } });
        },
      }),
    );
    await page.openHistory();
    await page.refresh();
    expect(ids(page)).toEqual([2, 1]);
  });

  it("adds, edits and deletes a memory, confirms and declines a suggestion, and reports a refusal", async () => {
    const hub = api({ editMemory: () => Promise.resolve({ ok: false, error: "not_found" }) });
    const failures: Failure[] = [];
    const page = controller(hub, failures);
    expect(await page.addMemory(" 先说结论\n再列细节 ")).toBe(true);
    expect(await page.deleteMemory(3)).toBe(true);
    expect(await page.decideSuggestion(4, "confirm")).toBe(true);
    expect(await page.decideSuggestion(5, "decline")).toBe(true);
    expect(hub.calls).toEqual(["addMemory  先说结论\n再列细节 ", "deleteMemory 3", "decideSuggestion 4 confirm", "decideSuggestion 5 decline"]);
    expect(await page.editMemory(3, "先说结论")).toBe(false);
    expect(failures).toEqual(["not_found"]);
  });

  it("reads the settings and keeps what a change answers", async () => {
    const hub = api();
    const page = controller(hub);
    await page.loadSettings();
    expect(page.store.getState().settings?.brain.order).toEqual(["gpt", "claude", "deepseek"]);
    expect(await page.setOrder("brain", ["deepseek", "claude", "gpt"])).toBe(true);
    expect(page.store.getState().settings?.brain.order).toEqual(["deepseek", "claude", "gpt"]);
    expect(await page.setOrder("worker", ["claude", "deepseek", "gpt"])).toBe(true);
    expect(page.store.getState().settings?.workerOrder).toEqual(["claude", "deepseek", "gpt"]);
    expect(await page.addMachine("studio", "macos")).toEqual({ name: "studio", system: "macos", command: "run" });
    expect(hub.calls).toContain("addMachine studio macos");
  });

  it("keeps a newer settings update when an earlier pin response arrives", async () => {
    const page = controller(api({ setPinned: async () => ({ ok: true, value: settingsSnapshot() }) }));
    const update = page.setPinned("org/project", true);
    const current = settingsSnapshot({ repositories: [{ repository: "org/project", account: "nuofan-island", chosen: false, pinned: true }] });
    page.store.dispatch({ type: "server", message: { type: "settings", settings: current } });
    expect(await update).toBe(true);
    expect(page.store.getState().settings).toBe(current);
  });

  it("keeps the flow page pins in the settings and hands back the creation answers", async () => {
    const hub = api();
    const page = controller(hub);
    expect(await page.setFlowPinned("org/project", true)).toBe(true);
    expect(page.store.getState().settings?.flowProjects).toEqual(["org/project"]);
    expect(await page.setFlowOrder(["org/project"])).toBe(true);
    const added = await page.addRepositoryProject({ account: "novan-xu", name: "notes" });
    expect(added).toMatchObject({ ok: true, value: { repository: "novan-xu/notes", created: true } });
    expect(page.store.getState().settings).not.toBeNull();
    const local = await page.createLocalProject({ name: "Rhino", path: "V:\Rhino", scaffold: true });
    expect(local).toMatchObject({ ok: true, value: { project: { id: "local:made" } } });
    expect(hub.calls).toContain("createLocalProject Rhino");
    const refused = controller(api({ createLocalProject: () => Promise.resolve({ ok: false, error: "refused", reason: "The folder is not empty." }) }));
    expect(await refused.createLocalProject({ name: "Rhino", path: "V:\Rhino" })).toEqual({ ok: false, error: "refused", reason: "The folder is not empty." });
  });

  it("tells a refused table change apart from other failures", async () => {
    const failures: Failure[] = [];
    const refused = controller(api({ setTable: () => Promise.resolve({ ok: false, error: "unsupported" }) }), failures);
    expect(await refused.setTable(settingsSnapshot().table)).toBe("unsupported");
    expect(failures).toEqual([]);
    const lost = controller(api({ setTable: () => Promise.resolve({ ok: false, error: "network" }) }), failures);
    expect(await lost.setTable(settingsSnapshot().table)).toBe("failed");
    expect(failures).toEqual(["network"]);
  });

  it("says when adding a machine is refused for want of Cloudflare", async () => {
    const failures: Failure[] = [];
    const page = controller(api({ addMachine: () => Promise.resolve({ ok: false, error: "cloudflare" }) }), failures);
    expect(await page.addMachine("studio", "windows")).toBeUndefined();
    expect(failures).toEqual(["cloudflare"]);
  });

  it("hands Cloudflare's reason to the form instead of a passing notice when it refuses the token", async () => {
    const failures: Failure[] = [];
    const page = controller(api({ addMachine: () => Promise.resolve({ ok: false, error: "cloudflare_refused", reason: "Cloudflare refused to create the service token (HTTP 403)" }) }), failures);
    expect(await page.addMachine("studio", "windows")).toEqual({ refused: "Cloudflare refused to create the service token (HTTP 403)" });
    expect(failures).toEqual([]);
  });
});
