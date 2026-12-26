import { mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fingerprintOf, type Hub, type Job, type Target } from "@super-agent2/hub";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, startTestHub, TestClock, testConfig, testCredentials } from "@super-agent2/hub/testing";
import {
  brainToolsPath,
  type Conversation,
  type ConversationDetail,
  ConversationDetail as DetailShape,
  ConversationList,
  conversationHeader,
  turnHeader,
  MemoryList,
  type Provider,
  readingBudget,
  StreamEntry,
  type StreamMessage,
} from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Brain, type BrainOptions, createBrain } from "./brain.js";
import { createDrain, requestDrain, serveDrain } from "./drain.js";
import { createHubLink, type HubLink, type Schedule } from "./link.js";
import { claudeAdapter, codexAdapter, type OpenOptions } from "@super-agent2/programs";
import { fakeClaudeSource, fakeCodexSource, writeFake } from "../../programs/src/testing/programs.js";
import { FakeProgram } from "./testing/fake.js";

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub | undefined;
let brain: Brain | undefined;
let link: HubLink | undefined;
let token: string;
let port: number;
let jobs: Job[];
let retries: (() => void)[];
let autoRetry: boolean;
let programs: Record<Provider, FakeProgram>;

const pullRequests = "#29\tAdd the Chinese presentation\tclaude/issue-22\n#28\tAdd the confirmation lock\tclaude/issue-4\n";

function scriptedTarget(): Target {
  return {
    name: "hub",
    run: (job, output) => {
      jobs.push(job);
      if (job.command.startsWith("gh pr list")) {
        output("stdout", Buffer.from(pullRequests));
      }
      return { ended: Promise.resolve({ exitCode: 0, signal: null }), stop: () => Promise.resolve() };
    },
  };
}

function drainRetries(): void {
  while (retries.length > 0) {
    retries.shift()?.();
  }
}

const manualSchedule: Schedule = (callback) => {
  retries.push(callback);
  if (autoRetry) {
    setImmediate(drainRetries);
  }
  return () => {
    retries = retries.filter((entry) => entry !== callback);
  };
};

async function startHub(fixedPort = 0, environment: Readonly<Record<string, string | undefined>> = {}): Promise<Hub> {
  hub = await startTestHub({
    config: { ...testConfig(dataDir), port: fixedPort, projectFolders: ["/srv/projects"] },
    environment,
    keySource: staticKeySource(keySet(key)),
    clock,
    targets: [scriptedTarget()],
    credentials: testCredentials,
  });
  port = hub.address.port;
  token = readFileSync(join(dataDir, "brain.token"), "utf8").trim();
  return hub;
}

function hubUrl(): string {
  return `http://127.0.0.1:${port}`;
}

function startBrain(
  order: readonly Provider[] = ["gpt", "claude", "deepseek"],
  settings: Partial<Pick<BrainOptions, "adapters" | "attachments" | "idleMilliseconds" | "schedule" | "maximumOpen">> = {},
): Brain {
  link = createHubLink({ hubUrl: hubUrl(), token, schedule: manualSchedule, reconnectDelay: 0 });
  brain = createBrain({
    adapters: new Map(Object.entries(programs) as [Provider, FakeProgram][]),
    order,
    transport: link,
    clock,
    tools: { url: `${hubUrl()}${brainToolsPath}`, token },
    workspace: dataDir,
    ...settings,
  });
  const current = brain;
  link.bind({ receive: (message) => current.receive(message), running: () => current.running(), status: () => current.status() });
  link.connect();
  return brain;
}

async function stopBrain(): Promise<void> {
  await link?.close();
  await brain?.close();
  link = undefined;
  brain = undefined;
}

function freshPrograms(): Record<Provider, FakeProgram> {
  return { gpt: new FakeProgram("gpt"), claude: new FakeProgram("claude"), deepseek: new FakeProgram("deepseek") };
}

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "brain-session-"));
  clock = new TestClock();
  key = await signingKey("key-1");
  jobs = [];
  retries = [];
  autoRetry = false;
  programs = freshPrograms();
});

afterEach(async () => {
  await stopBrain();
  await hub?.close();
  hub = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

function running(): Hub {
  if (hub === undefined) {
    throw new Error("The hub is not running");
  }
  return hub;
}

function until<T>(check: () => T | undefined | false): Promise<T> {
  return new Promise((resolve) => {
    const current = running();
    let stop = () => undefined as void;
    const test = () => {
      const value = check();
      if (value !== undefined && value !== false) {
        stop();
        resolve(value);
        return true;
      }
      return false;
    };
    if (test()) {
      return;
    }
    const off = [current.conversations.subscribe(() => void test()), current.commands.subscribe(() => void test())];
    stop = () => off.forEach((unsubscribe) => unsubscribe());
  });
}

function detail(id: string): Pick<ConversationDetail, "conversation" | "turns" | "entries"> {
  const { conversations } = running();
  const conversation = conversations.get(id);
  if (conversation === undefined) {
    throw new Error(`The conversation ${id} is not known`);
  }
  return { conversation, turns: conversations.turns(id), entries: conversations.entries(id) };
}

function lastTurn(id: string) {
  return detail(id).turns.at(-1);
}

function turnWaiting(id: string) {
  return until(() => lastTurn(id)?.state === "running" && lastTurn(id)?.waitingUntil !== undefined);
}

function turnEnded(id: string, count: number) {
  return until(() => {
    const turns = detail(id).turns;
    return turns.length >= count && turns.slice(0, count).every((turn) => turn.state !== "running") && turns;
  });
}

async function owner(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Cf-Access-Jwt-Assertion", await assertion({ key, clock }));
  headers.set("origin", hubUrl());
  headers.set("content-type", "application/json");
  return fetch(`${hubUrl()}${path}`, { ...init, headers });
}

async function newConversation(): Promise<Conversation> {
  const response = await owner("/api/conversations", { method: "POST", body: "{}" });
  expect(response.status).toBe(201);
  return ((await response.json()) as { conversation: Conversation }).conversation;
}

async function say(conversation: string, text: string, quotedMessage?: string): Promise<void> {
  const response = await owner(`/api/conversations/${conversation}/messages`, { method: "POST", body: JSON.stringify({ text, quotedMessage }) });
  expect(response.status).toBe(202);
}

async function sayInStream(message: Omit<StreamMessage, "attachments">): Promise<StreamEntry> {
  const response = await owner("/api/stream", { method: "POST", body: JSON.stringify(message) });
  expect(response.status).toBe(202);
  return StreamEntry.parse(await response.json());
}

async function callTool(options: OpenOptions, name: string, args: Record<string, unknown>, bearer?: string): Promise<string> {
  const tools = options.tools;
  if (tools === null) {
    throw new Error("The brain opened its program without the hub's tools");
  }
  const response = await fetch(tools.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer ?? tools.token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      [conversationHeader]: tools.conversation,
      [turnHeader]: tools.turn,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { result: { content: { text: string }[] } } | { error: { message: string } };
  return "error" in body ? body.error.message : body.result.content.map((item) => item.text).join("\n");
}

describe("classification of to-do hand-offs", () => {
  it("opens a named repository with the normal brain tools and no classification prompt", async () => {
    const hub = await startHub();
    hub.database.connection.exec("INSERT INTO repositories (repository, pinned) VALUES ('owner/loom', 1)");
    startBrain();
    const todo = hub.todos.add({ title: "loom 界面重构", notes: "", list: null, date: null, time: null });
    const topic = hub.todos.handoff(todo.id);
    const { handle, text } = await programs.gpt.next();
    expect(handle.options.toolset).toBe("brain");
    expect(text).not.toContain("classify_topic");
    expect(detail(topic).conversation.repository).toBe("owner/loom");
    handle.finish();
    await turnEnded(topic, 1);
    expect(handle.prompts).toHaveLength(1);
  });

  it.each([
    { kind: "daily" },
    { kind: "code" },
    { kind: "code", repository: "owner/loom" },
  ])("allows lookups before classification and unlocks actions for $kind $repository", async (choice) => {
    const hub = await startHub();
    startBrain();
    const todo = hub.todos.add({ title: "Review the plan", notes: "", list: null, date: null, time: null });
    const topic = hub.todos.handoff(todo.id);
    const { handle, text } = await programs.gpt.next();
    expect(handle.options.toolset).toBe("classification");
    expect(text).toContain("classify_topic");
    const call = (name: string, args: Record<string, unknown>) => callTool(handle.options, name, args);
    expect(await call("add_todo", { owner_requested: true, title: "Another item" })).toContain("classify_topic");
    expect(await call("file_issue", {})).toContain("classify_topic");
    expect(await call("set_topic_repository", { repository: null })).toContain("classify_topic");
    expect(await call("todo_lookup", { query: "Review the plan" })).toContain(todo.id);
    expect(await call("read_topic_history", {})).toContain("Review the plan");
    expect(await call("list_tickets", {})).not.toContain("classify_topic");
    expect(await call("run_command", { command: "git status && touch changed" })).toContain("classify_topic");
    expect(await call("run_command", { command: "git status" })).toContain("exit code 0");
    expect(jobs.map(({ command }) => command)).toEqual(["git status"]);
    expect(await call("classify_topic", { kind: "daily", repository: "owner/loom" })).toContain("Use classify_topic");
    expect(hub.conversations.needsClassification(topic)).toBe(true);
    expect(await call("classify_topic", choice)).toBe(`Topic classified as ${choice.kind}.`);
    expect(hub.conversations.needsClassification(topic)).toBe(false);
    const info = hub.conversations.get(topic)!;
    expect(info.repository).toBe(choice.repository ?? null);
    expect(Boolean(info.needsRepository)).toBe(choice.kind === "code" && choice.repository === undefined);
    expect(hub.conversations.stream(undefined, 20, { kind: "code" }).entries.some((item) => item.topic.id === topic)).toBe(choice.kind === "code");
    expect(await call("set_topic_title", { title: "Review the plan" })).toContain("will be updated");
    handle.finish();
    await turnEnded(topic, 1);
    expect(handle.prompts).toHaveLength(1);
  });

  it.each([true, false])("gives one reminder within the original turn, classification on reminder: %s", async (classifies) => {
    const hub = await startHub();
    startBrain();
    const todo = hub.todos.add({ title: "Review the plan", notes: "", list: null, date: null, time: null });
    const topic = hub.todos.handoff(todo.id);
    const { handle } = await programs.gpt.next();
    handle.finish();
    const reminder = await programs.gpt.next();
    expect(reminder.handle).toBe(handle);
    expect(reminder.text).toContain("classify_topic");
    expect(detail(topic).turns).toHaveLength(1);
    expect(hub.conversations.needsClassification(topic)).toBe(true);
    if (classifies) expect(await callTool(handle.options, "classify_topic", { kind: "code" })).toBe("Topic classified as code.");
    handle.finish();
    await turnEnded(topic, 1);
    expect(handle.prompts).toHaveLength(2);
    expect(hub.conversations.needsClassification(topic)).toBe(false);
    expect(Boolean(hub.conversations.get(topic)?.needsRepository)).toBe(classifies);
  });
});

describe("owner requests in hub-started and resumed turns", () => {
  const rename = (handle: { options: OpenOptions }, topic: string, title: string) =>
    callTool(handle.options, "topic_action", { action: "rename", ownerRequested: true, topic, input: { title } });
  const refused = "This tool requires an active owner turn.";

  async function listTools({ tools }: OpenOptions): Promise<string[]> {
    const response = await fetch(tools!.url, {
      method: "POST",
      headers: { authorization: `Bearer ${tools!.token}`, "content-type": "application/json", [conversationHeader]: tools!.conversation, [turnHeader]: tools!.turn },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    return ((await response.json()) as { result: { tools: { name: string }[] } }).result.tools.map(({ name }) => name);
  }

  it("runs an owner tool for a message injected into a turn the hub started", async () => {
    const hub = await startHub();
    startBrain();
    const topic = hub.conversations.tell(null, "A notice", "Read this notice.");
    const { handle } = await programs.gpt.next();
    const before = await listTools(handle.options);
    expect(before).toContain("topic_action");
    expect(await rename(handle, topic, "Refused")).toBe(refused);

    await say(topic, "Rename this topic.");
    await programs.gpt.next("steer");
    await until(() => detail(topic).entries.some((entry) => entry.kind === "owner" && entry.taken));
    expect(await listTools(handle.options)).toEqual(before);
    expect(await rename(handle, topic, "Renamed in the same turn")).toContain("Renamed in the same turn");
    expect(detail(topic).turns).toHaveLength(1);
    expect(detail(topic).conversation.title).toBe("Renamed in the same turn");
  });

  it("finishes an interrupted owner request with an owner tool and does not resume it twice", async () => {
    await startHub();
    startBrain();
    const { id: topic } = await newConversation();
    await say(topic, "Rename this topic.");
    await programs.gpt.next();
    await stopBrain();
    startBrain();
    const resume = await programs.gpt.next();
    expect(resume.text).toContain("A brain restart cut off turn");
    expect(await rename(resume.handle, topic, "Renamed by the resume")).toContain("Renamed by the resume");
    await stopBrain();
    startBrain();
    await turnEnded(topic, 2);
    await say(topic, "What happened?");
    const next = await programs.gpt.next();
    expect(next.text).not.toContain("A brain restart cut off turn");
    expect(detail(topic).entries.filter((entry) => entry.kind === "notice")).toHaveLength(1);
  });

  it("answers a message that joined a resume when a second restart cuts that resume off", async () => {
    await startHub();
    startBrain();
    const { id: topic } = await newConversation();
    await say(topic, "Start the long task.");
    await programs.gpt.next();
    await stopBrain();
    startBrain();
    const resume = await programs.gpt.next();
    await say(topic, "Rename this topic too.");
    await programs.gpt.next("steer");
    await until(() => detail(topic).entries.filter((entry) => entry.kind === "owner" && entry.taken).length === 2);
    expect(detail(topic).turns).toHaveLength(2);
    expect(resume.handle.steers).toHaveLength(1);
    await stopBrain();
    startBrain();
    const answer = await programs.gpt.next();
    expect(answer.text).toContain("Owner message:\nRename this topic too.");
    expect(await rename(answer.handle, topic, "Renamed after two restarts")).toContain("Renamed after two restarts");
    answer.handle.finish("Renamed.");
    const turns = await turnEnded(topic, 3);
    expect(turns.map(({ state }) => state)).toEqual(["interrupted", "interrupted", "completed"]);
  });
});

describe("brain usage accounting", () => {
  it.each(["gpt", "claude"] as const)("stores real %s adapter events through the hub", async (provider) => {
    const hub = await startHub();
    const source = provider === "gpt"
      ? fakeCodexSource.replace('notify("turn/started", { turn: { id: turnId } });', 'notify("turn/started", { turn: { id: turnId } }); notify("thread/tokenUsage/updated", { turnId, tokenUsage: { modelContextWindow: 200000, last: { inputTokens: 100, cachedInputTokens: 60, outputTokens: 12, reasoningOutputTokens: 2 } } });')
      : fakeClaudeSource.replace('subtype: "success", is_error: false, user_message_uuids: uuids, ...extra', 'subtype: "success", is_error: false, user_message_uuids: uuids, usage: { input_tokens: 40, cache_read_input_tokens: 60, output_tokens: 12 }, ...extra');
    const settings = { program: writeFake(dataDir, `${provider}.mjs`, source), model: "test-model", effort: "high", environment: { ...process.env, FAKE_LOG: join(dataDir, "program.log") }, clock };
    const adapter = provider === "gpt" ? codexAdapter(settings) : claudeAdapter(settings);
    startBrain([provider], { adapters: new Map([[provider, adapter]]) });
    const topic = await newConversation();
    await say(topic.id, "Record usage");
    await turnEnded(topic.id, 1);
    expect(hub.database.connection.prepare("SELECT provider, input, cache_read, output FROM brain_usage WHERE topic = ?").get(topic.id)).toEqual({ provider, input: 40, cache_read: 60, output: 12 });
  });
  it("stores each provider attempt, preserving missing fields and seed estimates", async () => {
    const hub = await startHub();
    startBrain(["gpt", "claude"]);
    const topic = await newConversation();
    await say(topic.id, "Account for this turn");
    const first = await programs.gpt.next();
    first.handle.emit({ type: "model", model: "reported-model", effort: null });
    first.handle.emit({ type: "usage", input: 20, cacheRead: 80, cacheWrite: null, output: 7, reasoning: 2, costUsd: null });
    first.handle.emit({ type: "usage", input: 25, cacheRead: 90, cacheWrite: null, output: 8, reasoning: 3, costUsd: null });
    first.handle.emit({ type: "unavailable", reason: "limit", until: null });
    const second = await programs.claude.next();
    second.handle.emit({ type: "usage", input: 10, cacheRead: 40, cacheWrite: 5, output: 6, reasoning: null, costUsd: 0.1 });
    second.handle.finish();
    await turnEnded(topic.id, 1);
    const rows = hub.database.connection.prepare("SELECT provider, model, input, cache_read, cache_write, output, reasoning, cost_usd, seed FROM brain_usage WHERE topic = ? ORDER BY attempt").all(topic.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ provider: "gpt", model: "reported-model", input: 25, cache_read: 90, cache_write: null, output: 8, reasoning: 3, cost_usd: null });
    expect(rows[1]).toMatchObject({ provider: "claude", input: 10, cache_read: 40, cache_write: 5, output: 6, reasoning: null, cost_usd: 0.1 });
    expect(JSON.parse(String(rows[0]?.["seed"]))).toMatchObject({ input: expect.any(Number), memory: expect.any(Number), board: expect.any(Number) });
    hub.database.connection.prepare("UPDATE brain_usage SET at = ? WHERE topic = ?").run(Date.now(), topic.id);
    const response = await owner("/api/brain/usage");
    expect(response.status).toBe(200);
    const report = await response.json() as { daily: unknown[]; topics: unknown[] };
    expect(report.daily).toContainEqual(expect.objectContaining({ provider: "gpt", input: 25, cacheRead: 90, output: 8 }));
    expect(report.daily).toContainEqual(expect.objectContaining({ provider: "claude", input: 10, cacheRead: 40, cacheWrite: 5, output: 6 }));
    expect(report.topics).toContainEqual(expect.objectContaining({ topic: topic.id, tokens: 184 }));
  });
  it("records seed estimates only when opening a new session", async () => {
    const hub = await startHub();
    startBrain(["gpt"]);
    const topic = await newConversation();
    await say(topic.id, "First");
    const first = await programs.gpt.next();
    first.handle.emit({ type: "session", session: "saved-session" });
    first.handle.finish();
    await turnEnded(topic.id, 1);
    await say(topic.id, "Second");
    const second = await programs.gpt.next();
    second.handle.finish();
    await turnEnded(topic.id, 2);
    const rows = hub.database.connection.prepare("SELECT seed FROM brain_usage WHERE topic = ? ORDER BY rowid").all(topic.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.["seed"]).not.toBeNull();
    expect(rows[1]?.["seed"]).toBeNull();
  });
  it("records an attempt even when no usage is reported", async () => {
    const hub = await startHub();
    startBrain(["deepseek"]);
    const topic = await newConversation();
    await say(topic.id, "Hello");
    const { handle } = await programs.deepseek.next();
    handle.finish();
    await turnEnded(topic.id, 1);
    expect(hub.database.connection.prepare("SELECT provider, input, output FROM brain_usage WHERE topic = ?").get(topic.id)).toEqual({ provider: "deepseek", input: null, output: null });
  });
});

describe("the brain's session", () => {
  it("receives the hub's extra MCP servers before opening a program", async () => {
    const definition = { name: "Agent_wring", url: "http://mini/mcp", secret: "WRING_TOKEN", brain: true, workers: false };
    await startHub(0, { HUB_EXTRA_MCP_SERVERS: JSON.stringify([definition]), WRING_TOKEN: "example-secret" });
    startBrain(["gpt"]);
    const conversation = await newConversation();
    await say(conversation.id, "Hello");
    const first = await programs.gpt.next();
    expect(first.handle.options.extraMcp).toEqual([{ name: "Agent_wring", url: definition.url, token: "example-secret" }]);
    expect(first.handle.options.toolset).toBe("brain");
  });
  it("bypasses routing for topic input and quotes, including steering a live session and reading a long quote", async () => {
    const running = await startHub();
    startBrain(["gpt", "claude", "deepseek"]);
    const conversation = await newConversation();
    const other = await newConversation();
    await say(conversation.id, "Original topic input");
    const first = await programs.gpt.next();
    expect(first.text.endsWith("Original topic input")).toBe(true);
    first.handle.emit({ type: "session", session: "gpt-with-quotes" });
    const short = "完整引用\n第二行";
    first.handle.finish(short);
    await turnEnded(conversation.id, 1);
    const original = detail(conversation.id).entries.at(-1)!;

    const mismatch = await owner(`/api/conversations/${other.id}/messages`, {
      method: "POST", body: JSON.stringify({ text: "Wrong topic", quotedMessage: original.id }),
    });
    expect(mismatch.status).toBe(404);
    expect(detail(other.id).entries).toEqual([]);

    await say(conversation.id, "Direct reply to the quote", original.id);
    const direct = await programs.gpt.next();
    expect(direct.handle.options.session).toBe("gpt-with-quotes");
    expect(direct.text).toContain(short);
    const steered = await sayInStream({ text: "One more point", quotedMessage: original.id, scope: { kind: "code" } });
    expect(steered).toMatchObject({ topic: { id: conversation.id }, entry: { quotedMessage: original.id } });
    expect((await programs.gpt.next("steer")).text).toContain(short);
    await until(() => detail(conversation.id).entries.some((entry) => entry.id === steered.entry.id && entry.kind === "owner" && entry.taken));

    const long = "中".repeat(readingBudget("gpt").page - 1) + "🌱" + "a".repeat(readingBudget("gpt").page) + "\nLast line";
    direct.handle.finish(long);
    await turnEnded(conversation.id, 2);
    const longEntry = detail(conversation.id).entries.at(-1)!;
    running.database.connection.prepare("UPDATE conversations SET topic_state = 'archived' WHERE id = ?").run(conversation.id);
    const quoted = await sayInStream({ text: "Reply to the long text", quotedMessage: longEntry.id });
    expect(quoted.topic.id).toBe(conversation.id);
    expect(detail(conversation.id).conversation.topicState).toBe("active");
    const next = await programs.gpt.next();
    expect(next.text).toContain(longEntry.id);
    expect(next.text).toContain("read_quote");
    expect(next.text).not.toContain(long);
    let offset: number | null = 0;
    let collected = "";
    do {
      const part: { text: string; next: number | null } = JSON.parse(await callTool(next.handle.options, "read_quote", { id: longEntry.id, offset }));
      if (offset === 0) {
        expect(part.text.endsWith("🌱")).toBe(true);
      }
      collected += part.text;
      offset = part.next;
    } while (offset !== null);
    expect(collected).toBe(long);
    expect(await callTool({ ...next.handle.options, tools: { ...next.handle.options.tools!, conversation: other.id } }, "read_quote", { id: longEntry.id }))
      .toBe("No quote at that offset in this topic.");
  });

  it("shows a cached model copy of a 40 MiB owner image even when the quoted text needs paging", async () => {
    const hub = await startHub();
    startBrain(["claude"], { attachments: hub.attachments.root });
    const topic = await newConversation();
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const { attachment } = hub.attachments.create({ name: "photo.png", size: 40 * 1024 * 1024, mediaType: "image/png" });
    const original = hub.attachments.path(attachment);
    writeFileSync(original, png);
    truncateSync(original, attachment.size);
    const owner = hub.conversations.send(topic.id, "Photo".repeat(15_000), [attachment])!;
    const first = await programs.claude.next();
    expect(first.text).toContain("compressed copy shown, 1×1 to 1×1");
    expect(first.text).toContain(original);
    const image = first.handle.images[0]![0]!;
    expect(image.mediaType).toBe("image/webp");
    expect(image.size).toBeLessThanOrEqual(20 * 1024 * 1024);
    expect(readFileSync(image.path).toString("ascii", 8, 12)).toBe("WEBP");
    const cached = statSync(image.path).ino;
    await say(topic.id, "Check the photo", owner.id);
    const quoted = await programs.claude.next("steer");
    expect(quoted.text).toContain("read_quote");
    expect(quoted.text).toContain("compressed copy shown, 1×1 to 1×1");
    expect(quoted.handle.images.at(-1)).toEqual([image]);
    expect(statSync(image.path).ino).toBe(cached);
    expect(hub.attachments.received(attachment.id)).toBe(attachment.size);
    expect(await hub.attachments.read(attachment.id, 0, png.length)).toEqual(png);
  });

  it("uses the reported window for the next seed and for reads during a turn", async () => {
    const hub = await startHub();
    startBrain();
    const topic = await newConversation();
    await say(topic.id, "Save this");
    const first = await programs.gpt.next();
    const long = "a".repeat(100_000);
    first.handle.finish(long);
    await turnEnded(topic.id, 1);
    const id = detail(topic.id).entries.at(-1)!.id;
    await say(topic.id, "Read it", id);
    const small = await programs.gpt.next();
    expect(small.text).toContain("read_quote");
    const before = JSON.parse(await callTool(small.handle.options, "read_topic_history", { message: id, length: 1_000_000 }));
    expect(before.nextOffset).toBe(51_200);
    small.handle.emit({ type: "capacity", tokens: 1_000_000 });
    await expect.poll(() => hub.conversations.budget(topic.id).page).toBe(400_000);
    expect(JSON.parse(await callTool(small.handle.options, "read_quote", { id }))).toEqual({ text: long, next: null });
    const after = JSON.parse(await callTool(small.handle.options, "read_topic_history", { message: id }));
    expect(after.nextOffset).toBeNull();
    expect(JSON.parse(after.text).item.text).toBe(long);
    small.handle.finish("Read");
    await turnEnded(topic.id, 2);
    await say(topic.id, "Again", id);
    const large = await programs.gpt.next();
    expect(large.text).toContain(long);
    expect(large.text).not.toContain("read_quote");
    large.handle.emit({ type: "unavailable", reason: "Quota", until: clock.now() + 60_000 });
    const fallback = await programs.claude.next();
    expect(fallback.text).toContain("read_quote");
    expect(JSON.parse(await callTool(fallback.handle.options, "read_quote", { id })).next).toBe(60_000);
  });

  it("routes a stream message in the hub without asking the brain and opens a topic waiting for a repository", async () => {
    await startHub();
    startBrain(["claude", "gpt", "deepseek"]);
    const topic = await newConversation();
    await say(topic.id, "A topic about mowing the grass");
    const session = await programs.claude.next();
    session.handle.emit({ type: "session", session: "claude-mowing" });
    session.handle.finish("Mow the grass only when it is dry.");
    await turnEnded(topic.id, 1);

    const first = await sayInStream({ text: "Does the grass need mowing today?" });
    expect(first.topic.id).toBe(topic.id);
    expect((await programs.claude.next()).handle.options.session).toBe("claude-mowing");

    const failed = await sayInStream({ text: "Start something else", scope: { kind: "code" } });
    expect(failed.topic).toMatchObject({ title: "Start something else", repository: null, needsRepository: true });
    expect(failed.entry).not.toHaveProperty("possibleMatch");
    const pending = await programs.claude.next();
    expect(pending.handle.options.tools?.conversation).toBe(failed.topic.id);
    expect(pending.text).toContain("waiting for a repository");
    expect(await callTool(pending.handle.options, "set_topic_repository", { repository: "owner/new-project" })).toBe("Repository assigned to this topic.");
    expect(detail(failed.topic.id).conversation).toMatchObject({ repository: "owner/new-project" });
    expect(detail(failed.topic.id).conversation).not.toHaveProperty("needsRepository");
  });

  it("runs gh through the hub for a question about open pull requests and answers with the result", async () => {
    await startHub();
    startBrain();
    const conversation = await newConversation();
    await say(conversation.id, "novan-xu/super-agent2 现在有哪些打开的 PR？");
    const { handle, text } = await programs.gpt.next();
    expect(text.endsWith("novan-xu/super-agent2 现在有哪些打开的 PR？")).toBe(true);
    handle.emit({ type: "session", session: "gpt-session-1" });
    const command = "gh pr list --repo novan-xu/super-agent2 --state open";
    handle.emit({ type: "tool.started", call: "c1", name: "mcp__hub__run_command", input: JSON.stringify({ target: "hub", command }) });
    const result = await callTool(handle.options, "run_command", { target: "hub", command });
    expect(result).toContain("exited with exit code 0");
    expect(result).toContain("#29\tAdd the Chinese presentation");
    handle.emit({ type: "tool.finished", call: "c1", output: result, ok: true });
    handle.emit({ type: "text", block: "a", delta: "打开的 PR 有两个：" });
    handle.emit({ type: "text", block: "a", delta: "#29 和 #28。" });
    handle.emit({ type: "turn.finished", outcome: "completed" });
    await turnEnded(conversation.id, 1);
    expect(jobs.map((job) => job.command)).toEqual([command]);
    expect(jobs[0]?.credentials["GH_TOKEN"]).toBe("test-token-for-novan-xu");
    const shown = detail(conversation.id);
    expect(shown.turns[0]).toMatchObject({ state: "completed", provider: "gpt", model: "gpt-model" });
    expect(shown.entries.map((entry) => entry.kind)).toEqual(["owner", "tool", "text"]);
    expect(shown.entries[1]).toMatchObject({ kind: "tool", state: "done", output: result });
    expect(shown.entries[2]).toMatchObject({ kind: "text", text: "打开的 PR 有两个：#29 和 #28。" });
    expect(shown.conversation).toMatchObject({ title: "novan-xu/super-agent2 现在有哪些打开的 PR？", state: "idle", provider: "gpt" });
  });

  it("pins a routed topic, queues a changed effort, records the actual reply model and restores the edited defaults", async () => {
    const hub = await startHub();
    const current = startBrain();
    const choice = { provider: "claude" as const, model: "claude-next", effort: "max" };
    current.setModels("claude", [{ id: choice.model, efforts: ["high", "max"] }]);
    current.setModels("gpt", [{ id: "gpt-next", efforts: ["ultra", "persistent"] }]);
    await new Promise<void>((resolve) => {
      const off = hub.conversations.watchBrain(() => {
        if (hub.conversations.providers()?.providers.some((item) => item.models?.some(({ id }) => id === choice.model))) {
          off();
          resolve();
        }
      });
    });
    const update = async (effort: string) => owner("/api/brain/default", {
      method: "PUT", body: JSON.stringify({ provider: "gpt", model: "gpt-next", effort }),
    });
    expect((await update("unsupported")).status).toBe(409);
    expect((await update("ultra")).status).toBe(200);
    const { topic } = await sayInStream({ text: "Check the plan", newTopic: true, brainChoice: choice });
    const first = (await programs.claude.next()).handle;
    expect(first.options.selection).toEqual({ model: "claude-next", effort: "max" });
    first.emit({ type: "session", session: "plan" });
    first.emit({ type: "capacity", tokens: 1_000_000 });
    first.emit({ type: "model", model: "claude-resolved", effort: null });
    await expect.poll(() => hub.conversations.budget(topic.id).page).toBe(300_000);
    const standardTopic = await newConversation();
    const standardChoice = { ...choice, model: "claude-model", effort: "high" };
    const response = await owner(`/api/conversations/${standardTopic.id}/messages`, {
      method: "POST", body: JSON.stringify({ text: "Use the standard Claude model", brainChoice: standardChoice }),
    });
    expect(response.status).toBe(202);
    const standard = (await programs.claude.next()).handle;
    expect(hub.conversations.budget(standardTopic.id).page).toBe(60_000);
    standard.finish();
    await turnEnded(standardTopic.id, 1);
    const send = (brainChoice: typeof choice | null) => owner(`/api/conversations/${topic.id}/messages`, {
      method: "POST", body: JSON.stringify({ text: "Again", brainChoice }),
    });
    expect((await send({ ...choice, effort: "high" })).status).toBe(202);
    expect(detail(topic.id).conversation.brainChoice?.effort).toBe("high");
    first.finish("First reply");
    const next = (await programs.claude.next()).handle;
    expect(hub.conversations.budget(topic.id).page).toBe(300_000);
    expect(next.options).toMatchObject({ session: "plan", selection: { model: choice.model, effort: "high" } });
    expect(detail(topic.id).entries.find((entry) => entry.kind === "text")).toMatchObject({ model: "claude-resolved" });
    next.finish("Second reply");
    await turnEnded(topic.id, 2);
    const other = await newConversation();
    await say(other.id, "Unrelated");
    const separate = (await programs.gpt.next()).handle;
    expect(separate.options.selection).toEqual({ model: "gpt-next", effort: "ultra" });
    separate.finish();
    await turnEnded(other.id, 1);
    await stopBrain();
    startBrain();
    await say(topic.id, "Continue");
    const resumed = (await programs.claude.next()).handle;
    expect(resumed.options.selection).toEqual({ model: choice.model, effort: "high" });
    resumed.emit({ type: "unavailable", reason: "limited", until: clock.now() + 60_000 });
    const fallback = (await programs.gpt.next()).handle;
    expect(fallback.options.selection).toEqual({ model: "gpt-next", effort: "ultra" });
    fallback.finish();
    await turnEnded(topic.id, 3);
    await say(topic.id, "Still unavailable");
    (await programs.gpt.next()).handle.finish();
    await turnEnded(topic.id, 4);
    expect(detail(topic.id).entries.filter((entry) => entry.kind === "notice" && entry.text.includes("limited"))).toHaveLength(2);
    expect((await send(null)).status).toBe(202);
    (await programs.gpt.next()).handle.finish();
    await turnEnded(topic.id, 5);
    expect(detail(topic.id).conversation.brainChoice).toBeUndefined();
  });

  it("keeps one program session across turns and resumes it after the brain, the hub and the machine restart", async () => {
    const first = await startHub();
    startBrain();
    const conversation = await newConversation();
    await say(conversation.id, "记住：我的猫叫 Mochi。");
    const opening = await programs.gpt.next();
    expect(opening.handle.options.session).toBeNull();
    opening.handle.emit({ type: "session", session: "gpt-session-1" });
    opening.handle.finish("记住了。");
    await turnEnded(conversation.id, 1);

    await say(conversation.id, "今天天气不错。");
    const second = await programs.gpt.next();
    expect(second.handle).not.toBe(opening.handle);
    expect(second.handle.options.session).toBe("gpt-session-1");
    expect(second.handle.options.tools?.turn).not.toBe(opening.handle.options.tools?.turn);
    expect(second.text.endsWith("今天天气不错。")).toBe(true);
    second.handle.finish("是的。");
    await turnEnded(conversation.id, 2);

    await stopBrain();
    startBrain();
    await say(conversation.id, "我的猫叫什么？");
    const afterBrain = await programs.gpt.next();
    expect(afterBrain.handle).not.toBe(opening.handle);
    expect(afterBrain.handle.options.session).toBe("gpt-session-1");
    expect(afterBrain.text.endsWith("我的猫叫什么？")).toBe(true);
    afterBrain.handle.finish("Mochi。");
    await turnEnded(conversation.id, 3);

    const fixedPort = first.address.port;
    await first.close();
    hub = undefined;
    await startHub(fixedPort);
    autoRetry = true;
    drainRetries();
    await until(() => running().conversations.linked());
    await say(conversation.id, "它几岁了？我没说过。");
    const afterHub = await programs.gpt.next();
    expect(afterHub.handle.options.session).toBe("gpt-session-1");
    expect(afterHub.text.endsWith("它几岁了？我没说过。")).toBe(true);
    afterHub.handle.finish("你没告诉过我。");
    await turnEnded(conversation.id, 4);

    await stopBrain();
    await running().close();
    hub = undefined;
    await startHub(fixedPort);
    startBrain();
    await say(conversation.id, "再说一遍猫的名字。");
    const afterMachine = await programs.gpt.next();
    expect(afterMachine.handle.options.session).toBe("gpt-session-1");
    expect(afterMachine.text.endsWith("再说一遍猫的名字。")).toBe(true);
    afterMachine.handle.finish("Mochi。");
    await turnEnded(conversation.id, 5);
    expect(second.text).not.toContain("Owner: 记住：我的猫叫 Mochi。");
    expect(afterBrain.text).not.toContain("Owner: 记住：我的猫叫 Mochi。");
    expect(afterHub.text).not.toContain("Owner: 记住：我的猫叫 Mochi。");
    expect(afterMachine.text).not.toContain("Owner: 记住：我的猫叫 Mochi。");
  });

  it("runs a scheduled input in its own turn between owner messages", async () => {
    const running = await startHub();
    startBrain();
    const topic = await newConversation();
    await say(topic.id, "安排一次空间检查。");
    const request = await programs.gpt.next();
    const planned = await callTool(request.handle.options, "propose_schedule", {
      title: "空间检查",
      instruction: "检查可用磁盘空间。",
      recurrence: { at: clock.now() + 60_000 },
    });
    const found = /Schedule proposal for flow ([a-f0-9-]+) is pending as revision ([0-9]+)/.exec(planned);
    if (found === null) throw new Error(planned);
    const [, proposal, revision] = found;
    request.handle.finish(`请在[流程](/flows?flow=${proposal})确认。`);
    await turnEnded(topic.id, 1);

    await say(topic.id, "好。");
    const approval = await programs.gpt.next();
    expect(approval.text).not.toContain("Current schedule proposal");
    expect(await callTool(approval.handle.options, "create_schedule", { proposal })).toContain("Unknown tool");
    expect(running.schedules.list().schedules).toEqual([]);
    const confirmation = await owner(`/api/flows/${proposal}/revisions/${revision}/confirm`, { method: "POST", body: "{}" });
    expect(confirmation.status).toBe(200);
    clock.advance(60_000);
    running.schedules.tick();
    await say(topic.id, "解释一下这个设置。");
    expect(approval.handle.steers).toEqual([]);
    approval.handle.finish("定时任务已启用。");
    const scheduled = await programs.gpt.next();
    expect(scheduled.text).toContain("检查可用磁盘空间。");
    expect(scheduled.text).toContain("Write all step outputs in English unless the step's own instructions explicitly specify another language for an output.");
    expect(scheduled.text).toContain("Your reply in this topic is a step output.");
    expect(scheduled.text).not.toContain("Summarize the result or arrangement in Chinese");
    expect(scheduled.text).not.toContain("解释一下这个设置。");
    scheduled.handle.finish("There is enough disk space.");
    const nextOwner = await programs.gpt.next();
    expect(nextOwner.text.endsWith("解释一下这个设置。")).toBe(true);
    nextOwner.handle.finish("这个设置控制运行时间。");
    await turnEnded(topic.id, 4);
  });

  it("closes a topic at its idle deadline and sends only what changed when resuming the same saved session", async () => {
    await startHub();
    let timer: { callback: () => void; deadline: number } | undefined;
    const current = startBrain(["gpt"], {
      idleMilliseconds: 1000,
      schedule: (callback, delay) => {
        timer = { callback, deadline: clock.now() + delay };
        return () => { timer = undefined; };
      },
    });
    running().memories.add("Write dates in full.");
    const known = await newConversation();
    await say(known.id, "Known topic");
    (await programs.gpt.next()).handle.finish("Known status.");
    await turnEnded(known.id, 1);
    const topic = await newConversation();
    await say(topic.id, "Decide the release date");
    const opening = await programs.gpt.next();
    expect(opening.text).toContain("[hub] Topic board\n");
    expect(opening.text).toContain("Known status.");
    expect(opening.text).toContain("Write dates in full.");
    opening.handle.emit({ type: "session", session: "saved-at-idle" });
    opening.handle.finish("Release on Friday.\nSecond detail.");
    await turnEnded(topic.id, 1);
    expect(running().conversations.topics.summary(topic.id)).toContain("Release on Friday.");
    expect(timer?.deadline).toBe(clock.now() + 1000);
    clock.advance(999);
    expect(opening.handle.closed).toBe(false);
    clock.advance(1);
    timer?.callback();
    await current.settled();
    expect(opening.handle.closed).toBe(true);

    const added = await newConversation();
    await say(added.id, "Added topic");
    (await programs.gpt.next()).handle.finish("Added status.");
    await turnEnded(added.id, 1);
    await say(topic.id, "Which day?");
    const resumed = await programs.gpt.next();
    expect(resumed.handle.options.session).toBe("saved-at-idle");
    for (const repeated of ["Release on Friday", "Second detail", "Known status", known.id, "Write dates in full", "[hub] Your memory", "[hub] Topic board\n", "[hub] Topic history", "[hub] Open tickets"]) {
      expect(resumed.text).not.toContain(repeated);
    }
    expect(resumed.text).toContain("[hub] Topic board changes\n");
    expect(resumed.text).toContain("Added status.");
    expect(resumed.text.endsWith("Which day?")).toBe(true);
    resumed.handle.finish("Friday.");
    await turnEnded(topic.id, 2);

    running().memories.add("Name the time zone.");
    await say(topic.id, "What time?");
    const informed = await programs.gpt.next();
    expect(informed.text).toContain("[hub] Your memory changed since you last saw it.");
    expect(informed.text).toContain("Name the time zone.");
    expect(informed.text).not.toContain("Added status.");
    informed.handle.finish("Noon.");
    await turnEnded(topic.id, 3);
  });

  it("holds a waiting topic until a slot is fully closed and evicts the least recently used idle topic", async () => {
    await startHub();
    startBrain(["gpt"], { maximumOpen: 2 });
    const alpha = await newConversation();
    const beta = await newConversation();
    const gamma = await newConversation();
    await say(alpha.id, "Alpha");
    const first = await programs.gpt.next();
    await say(beta.id, "Beta");
    const second = await programs.gpt.next();

    let release = () => {};
    const closing = new Promise<void>((resolve) => { release = resolve; });
    const close = first.handle.close.bind(first.handle);
    first.handle.close = async () => {
      await closing;
      await close();
    };
    try {
      await say(gamma.id, "Gamma");
      expect(detail(gamma.id).turns).toHaveLength(0);
      first.handle.finish("Alpha complete");
      await turnEnded(alpha.id, 1);
      expect(programs.gpt.handles).toHaveLength(2);
      expect(detail(gamma.id).turns).toHaveLength(0);
    } finally {
      release();
    }
    const third = await programs.gpt.next();
    expect(first.handle.closed).toBe(true);
    expect(second.handle.closed).toBe(false);
    expect(third.text.endsWith("Gamma")).toBe(true);

    second.handle.finish("Beta complete");
    await turnEnded(beta.id, 1);
    third.handle.finish("Gamma complete");
    await turnEnded(gamma.id, 1);
    const delta = await newConversation();
    await say(delta.id, "Delta");
    const fourth = await programs.gpt.next();
    expect(second.handle.closed).toBe(true);
    expect(third.handle.closed).toBe(false);
    fourth.handle.finish();
    await turnEnded(delta.id, 1);
  });

  it("sends a quote and confirmed memory changes to a turn already in progress", async () => {
    await startHub();
    startBrain();
    const topic = await newConversation();
    await say(topic.id, "Collect the release decisions.");
    const opening = await programs.gpt.next();
    opening.handle.emit({ type: "session", session: "steering-session" });
    opening.handle.emit({ type: "text", block: "quote", delta: "The decision is Friday." });
    const quote = await until(() => detail(topic.id).entries.find((entry) => entry.kind === "text"));
    running().memories.add("你希望同时写下日期。");
    running().conversations.send(topic.id, "Include this decision.", [], quote.id);
    const steered = await programs.gpt.next("steer");
    expect(steered.text).toContain(`[hub] Quoted message ${quote.id}\nAssistant (GPT): The decision is Friday.`);
    expect(steered.text).toContain("你希望同时写下日期。");
    await until(() => detail(topic.id).entries.filter((entry) => entry.kind === "owner").every((entry) => entry.taken));
    opening.handle.finish("Recorded.");
    await turnEnded(topic.id, 1);

    await say(topic.id, "Another follow-up");
    const next = await programs.gpt.next();
    expect(next.text).not.toContain("你希望同时写下日期。");
    next.handle.finish();
    await turnEnded(topic.id, 2);
  });

  it("gives a message sent during a turn to that turn", async () => {
    await startHub();
    startBrain();
    const conversation = await newConversation();
    await say(conversation.id, "列出 hub 上的文件，然后总结。");
    const { handle } = await programs.gpt.next();
    await say(conversation.id, "顺便把结果按大小排序。");
    const steered = await programs.gpt.next("steer");
    expect(steered.text).toBe("顺便把结果按大小排序。");
    const turn = lastTurn(conversation.id);
    await until(() => detail(conversation.id).entries.filter((entry) => entry.kind === "owner").every((entry) => entry.taken));
    handle.finish("按大小排好了。");
    await turnEnded(conversation.id, 1);
    expect(detail(conversation.id).turns).toHaveLength(1);
    expect(turn?.state).toBe("running");
  });

  it("queues a message as the next turn when the program cannot take it into the running one", async () => {
    await startHub();
    programs.gpt.steering = false;
    startBrain();
    const conversation = await newConversation();
    await say(conversation.id, "第一件事。");
    const first = await programs.gpt.next();
    await say(conversation.id, "第二件事。");
    await until(() => detail(conversation.id).entries.length === 2);
    expect(first.handle.steers).toEqual([]);
    first.handle.emit({ type: "session", session: "gpt-one" });
    first.handle.finish("第一件做完了。");
    const second = await programs.gpt.next();
    expect(second.text.endsWith("第二件事。")).toBe(true);
    second.handle.finish("第二件也做完了。");
    const turns = await turnEnded(conversation.id, 2);
    expect(turns.map((turn) => turn.state)).toEqual(["completed", "completed"]);
  });

  it("stops a turn when the owner interrupts it", async () => {
    await startHub();
    startBrain();
    const conversation = await newConversation();
    await say(conversation.id, "数到一百万。");
    const { handle } = await programs.gpt.next();
    handle.emit({ type: "text", block: "a", delta: "1, 2, 3" });
    const response = await owner(`/api/conversations/${conversation.id}/interrupt`, { method: "POST", body: "{}" });
    expect(response.status).toBe(202);
    await programs.gpt.next("interrupt");
    handle.emit({ type: "turn.finished", outcome: "interrupted" });
    const turns = await turnEnded(conversation.id, 1);
    expect(turns[0]?.state).toBe("interrupted");
    expect(detail(conversation.id).conversation.state).toBe("idle");
  });

  it("hands the conversation to Claude when GPT is unavailable, and to DeepSeek only when both are", async () => {
    await startHub();
    startBrain();
    const conversation = await newConversation();
    await say(conversation.id, "我叫 Novan。");
    const gpt = await programs.gpt.next();
    gpt.handle.emit({ type: "session", session: "gpt-session-1" });
    gpt.handle.finish("你好 Novan。");
    await turnEnded(conversation.id, 1);

    await say(conversation.id, "帮我查一下 CI。");
    const gptAgain = await programs.gpt.next();
    gptAgain.handle.emit({ type: "unavailable", reason: "You've hit your usage limit", until: null });
    const claude = await programs.claude.next();
    expect(claude.text).toContain("Owner: 帮我查一下 CI。");
    expect(claude.text).toContain("Assistant (GPT): 你好 Novan。");
    expect(claude.handle.options.session).toBeNull();
    claude.handle.emit({ type: "session", session: "claude-session-1" });
    claude.handle.finish("CI 是绿的。");
    const turns = await turnEnded(conversation.id, 2);
    expect(turns[1]).toMatchObject({ state: "completed", provider: "claude" });
    const notice = detail(conversation.id).entries.find((entry) => entry.kind === "notice");
    expect(notice).toMatchObject({ text: "GPT 暂时不可用（You've hit your usage limit），改由 Claude 接手" });

    await say(conversation.id, "我叫什么？");
    const gptThird = await programs.gpt.next();
    gptThird.handle.emit({ type: "unavailable", reason: "usage limit", until: clock.now() + 3_600_000 });
    const claudeAgain = await programs.claude.next();
    expect(claudeAgain.handle.options.session).toBe("claude-session-1");
    expect(claudeAgain.text).toContain("Owner: 我叫什么？");
    expect(claudeAgain.text).not.toContain("CI 是绿的。");
    expect(claudeAgain.text).not.toContain("Owner: 我叫 Novan。");
    claudeAgain.handle.emit({ type: "unavailable", reason: "rate limited", until: clock.now() + 3_600_000 });
    const deepseek = await programs.deepseek.next();
    expect(deepseek.text).toContain("Owner: 我叫 Novan。");
    expect(deepseek.text).toContain("Assistant (Claude): CI 是绿的。");
    expect(deepseek.text).toContain("Owner: 我叫什么？");
    deepseek.handle.emit({ type: "session", session: "deepseek-session-1" });
    deepseek.handle.finish("你叫 Novan。");
    const third = await turnEnded(conversation.id, 3);
    expect(third[2]).toMatchObject({ state: "completed", provider: "deepseek" });

    await say(conversation.id, "谢谢。");
    const deepseekAgain = await programs.deepseek.next();
    expect(deepseekAgain.text.endsWith("谢谢。")).toBe(true);
    deepseekAgain.handle.finish("不客气。");
    await turnEnded(conversation.id, 4);

    clock.advance(3_600_000);
    await say(conversation.id, "GPT 回来了吗？");
    const gptBack = await programs.gpt.next();
    expect(gptBack.handle.options.session).toBe("gpt-session-1");
    expect(gptBack.text).toContain("Assistant (Claude): CI 是绿的。");
    expect(gptBack.text).toContain("Assistant (DeepSeek): 不客气。");
    expect(gptBack.text).not.toContain("你好 Novan。");
    expect(gptBack.text).toContain("GPT 回来了吗？");
    gptBack.handle.finish("回来了。");
    await turnEnded(conversation.id, 5);
  });

  it("reports a failed turn when no provider can answer", async () => {
    await startHub();
    startBrain(["gpt", "deepseek"]);
    const conversation = await newConversation();
    await say(conversation.id, "在吗？");
    (await programs.gpt.next()).handle.emit({ type: "failed", reason: "authentication failed", lostSession: false });
    (await programs.deepseek.next()).handle.emit({ type: "unavailable", reason: "quota exhausted", until: null });
    const turns = await turnEnded(conversation.id, 1);
    expect(turns[0]).toMatchObject({ state: "failed", reason: "gpt: authentication failed; deepseek: quota exhausted" });
  });

  it("shows when a waiting message will continue, starts it then, and never starts a cancelled one", async () => {
    await startHub();
    let wake = () => undefined as void;
    const current = startBrain(["gpt"], { schedule: (callback) => { wake = callback; return () => undefined; } });
    const until = clock.now() + 3_600_000;
    current.providers.markUnavailable("gpt", "usage limit", until);
    const conversation = await newConversation();
    await say(conversation.id, "明天提醒我。");
    await turnWaiting(conversation.id);
    expect(lastTurn(conversation.id)).toMatchObject({ state: "running", waitingUntil: until });
    expect(detail(conversation.id).entries).toMatchObject([{ kind: "owner", taken: true }]);
    expect(programs.gpt.handles).toHaveLength(0);
    clock.advance(3_600_000);
    wake();
    const resumed = await programs.gpt.next();
    expect(resumed.text).toContain("明天提醒我。");
    resumed.handle.finish("好。");
    await turnEnded(conversation.id, 1);
    expect(lastTurn(conversation.id)).not.toHaveProperty("waitingUntil");

    current.providers.markUnavailable("gpt", "usage limit", clock.now() + 3_600_000);
    await say(conversation.id, "这条不要了。");
    await turnWaiting(conversation.id);
    expect((await owner(`/api/conversations/${conversation.id}/interrupt`, { method: "POST", body: "{}" })).status).toBe(202);
    await turnEnded(conversation.id, 2);
    clock.advance(3_600_000);
    wake();
    await current.settled();
    expect(programs.gpt.handles).toHaveLength(1);
    expect(lastTurn(conversation.id)).toMatchObject({ state: "interrupted" });
  });

  it("sends the waiting message with the model the owner picks, and keeps it through a brain restart", async () => {
    await startHub();
    const limited = () => startBrain(["gpt", "claude"]).providers.markUnavailable("gpt", "usage limit", clock.now() + 3_600_000);
    limited();
    brain!.providers.markUnavailable("claude", "usage limit", clock.now() + 3_600_000);
    const conversation = await newConversation();
    await say(conversation.id, "帮我看一下。");
    await turnWaiting(conversation.id);
    await stopBrain();
    startBrain(["gpt", "claude"]).providers.markUnavailable("gpt", "usage limit", clock.now() + 3_600_000);
    brain!.providers.markUnavailable("claude", "usage limit", clock.now() + 3_600_000);
    await turnEnded(conversation.id, 1);
    await turnWaiting(conversation.id);
    expect(detail(conversation.id).entries.filter((entry) => entry.kind === "owner")).toMatchObject([{ text: "帮我看一下。", taken: true }]);
    expect(detail(conversation.id).entries.filter((entry) => entry.kind === "notice")).toEqual([]);

    const retry = { method: "POST", body: JSON.stringify({ brainChoice: { provider: "claude", model: "claude-model", effort: "high" } }) };
    expect((await owner(`/api/conversations/${conversation.id}/retry`, retry)).status).toBe(202);
    const retried = await programs.claude.next();
    expect(retried.text).toContain("帮我看一下。");
    retried.handle.finish("好。");
    await turnEnded(conversation.id, 2);
    expect(running().conversations.get(conversation.id)?.brainChoice).toMatchObject({ provider: "claude" });
    expect((await owner(`/api/conversations/${conversation.id}/retry`, retry)).status).toBe(409);
  });

  it("starts a new program session with the whole conversation when the old one is lost", async () => {
    await startHub();
    startBrain();
    const conversation = await newConversation();
    await say(conversation.id, "项目代号是 Falcon。");
    const first = await programs.gpt.next();
    first.handle.emit({ type: "session", session: "gpt-session-1" });
    first.handle.finish("好的。");
    await turnEnded(conversation.id, 1);
    await stopBrain();
    startBrain();
    await say(conversation.id, "代号是什么？");
    const resumed = await programs.gpt.next();
    expect(resumed.handle.options.session).toBe("gpt-session-1");
    expect(resumed.text).not.toContain("好的。");
    resumed.handle.emit({ type: "failed", reason: "No conversation found with session ID", lostSession: true });
    const fresh = await programs.gpt.next();
    expect(fresh.handle.options.session).toBeNull();
    expect(fresh.text).toContain("Owner: 项目代号是 Falcon。");
    expect(fresh.text).toContain("代号是什么？");
    fresh.handle.emit({ type: "session", session: "gpt-session-2" });
    fresh.handle.finish("Falcon。");
    const turns = await turnEnded(conversation.id, 2);
    expect(turns).toMatchObject([{ state: "completed" }, { state: "completed", provider: "gpt", reason: null }]);
    expect(fresh.text.split("代号是什么？")).toHaveLength(2);
    expect(detail(conversation.id).entries.map((entry) => "text" in entry ? entry.text : entry.kind)).toEqual(["项目代号是 Falcon。", "好的。", "代号是什么？", "Falcon。"]);

    await say(conversation.id, "谢谢。");
    const next = await programs.gpt.next();
    expect(next.handle.options.session).toBe("gpt-session-2");
    expect(next.text).not.toContain("Owner: 项目代号是 Falcon。");
    expect(next.text).not.toContain("Assistant (GPT)");
    next.handle.finish("不客气。");
    await turnEnded(conversation.id, 3);
    expect(programs.gpt.handles).toHaveLength(4);
  });

  it("records a turn cut off by a brain restart as interrupted and still answers a message that was waiting", async () => {
    await startHub();
    programs.gpt.steering = false;
    startBrain();
    const conversation = await newConversation();
    await say(conversation.id, "开始一个很长的任务。");
    await programs.gpt.next();
    await say(conversation.id, "还有这个。");
    await until(() => detail(conversation.id).entries.length === 2);
    await stopBrain();
    startBrain();
    const turns = await turnEnded(conversation.id, 1);
    expect(turns[0]).toMatchObject({ state: "interrupted", reason: "大脑在这一轮结束前重启了，这一轮被中断" });
    const next = await programs.gpt.next();
    expect(next.text.endsWith("还有这个。")).toBe(true);
    next.handle.finish("好。");
    await turnEnded(conversation.id, 2);
  });

  it("tells the brain a command is held, and tells it the outcome once the owner answers", async () => {
    await startHub();
    startBrain();
    const conversation = await newConversation();
    await say(conversation.id, "删掉 novan-xu/old 这个仓库。");
    const { handle } = await programs.gpt.next();
    const command = "gh repo delete novan-xu/old --yes";
    const result = await callTool(handle.options, "run_command", { target: "hub", command });
    expect(result).toContain("is held");
    expect(result).toContain("confirmation card");
    expect(result).toContain("in this conversation");
    expect(result).toContain("does not release it");
    expect(jobs).toEqual([]);
    handle.finish("这个操作需要你在页面上确认。");
    await turnEnded(conversation.id, 1);

    const held = running().commands.list().find((record) => record.command === command);
    expect(held?.state).toBe("held");
    if (held === undefined) {
      return;
    }
    const release = await owner(`/api/commands/${held.id}/release`, {
      method: "POST",
      body: JSON.stringify({ fingerprint: fingerprintOf(held) }),
    });
    expect(release.status).toBe(202);
    const told = await programs.gpt.next();
    expect(told.text).toContain(`[hub] The command ${held.id} that was held for the owner's confirmation has an outcome.`);
    expect(told.text).toContain(`requested in this topic (${conversation.id})`);
    expect(told.text).toContain("exited with exit code 0");
    expect(jobs.map((job) => job.command)).toEqual([command]);
    expect(running().conversations.list().some(({ title }) => title === "System")).toBe(false);
    const entries = detail(conversation.id).entries;
    expect(entries.find((entry) => entry.kind === "hold")).toMatchObject({ command: held.id, state: "released" });
    expect(entries.find((entry) => entry.kind === "notice")).toMatchObject({ text: `等你确认的命令有了结果（已结束）：${command}` });
    told.handle.finish("仓库已经删掉了。");
    await turnEnded(conversation.id, 2);
  });

  it("does not let the brain's token release or refuse a held command", async () => {
    await startHub();
    startBrain();
    const conversation = await newConversation();
    await say(conversation.id, "删掉 novan-xu/old。");
    const { handle } = await programs.gpt.next();
    await callTool(handle.options, "run_command", { target: "hub", command: "gh repo delete novan-xu/old --yes" });
    const held = running().commands.list().find((record) => record.state === "held");
    if (held === undefined) {
      throw new Error("Nothing was held");
    }
    const body = JSON.stringify({ fingerprint: fingerprintOf(held) });
    for (const path of [`/api/commands/${held.id}/release`, `/api/commands/${held.id}/refuse`, `/brain/commands/${held.id}/release`]) {
      const response = await fetch(`${hubUrl()}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, origin: hubUrl(), "content-type": "application/json" },
        body,
      });
      expect(response.status, path).not.toBe(202);
      expect([403, 404]).toContain(response.status);
    }
    const listed = await callTool(handle.options, "read_command", { id: held.id });
    expect(listed).toContain("is held");
    expect(running().commands.get(held.id)?.state).toBe("held");
    expect(running().lock?.get(held.id)?.answer).toBeNull();
    expect(jobs).toEqual([]);
  });

  it("refuses the brain's paths without the brain's token, and the owner's paths with it", async () => {
    await startHub();
    const tools = await fetch(`${hubUrl()}${brainToolsPath}`, {
      method: "POST",
      headers: { authorization: "Bearer wrong", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(tools.status).toBe(403);
    const signedIn = await fetch(`${hubUrl()}${brainToolsPath}`, {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(signedIn.status).toBe(403);
    const conversations = await fetch(`${hubUrl()}/api/conversations`, { headers: { authorization: `Bearer ${token}` } });
    expect(conversations.status).toBe(403);
  });

  it("lists conversations and returns to an earlier one, each with its own session", async () => {
    await startHub();
    startBrain();
    const first = await newConversation();
    await say(first.id, "第一个对话。");
    const one = await programs.gpt.next();
    one.handle.emit({ type: "session", session: "session-one" });
    one.handle.finish("一。");
    await turnEnded(first.id, 1);
    const second = await newConversation();
    await say(second.id, "第二个对话。");
    const two = await programs.gpt.next();
    expect(two.handle).not.toBe(one.handle);
    two.handle.emit({ type: "session", session: "session-two" });
    two.handle.finish("二。");
    await turnEnded(second.id, 1);
    clock.advance(1000);
    await say(first.id, "回到第一个。");
    const back = await programs.gpt.next();
    expect(back.handle.options.session).toBe("session-one");
    back.handle.finish("回来了。");
    await turnEnded(first.id, 2);

    const response = await owner("/api/conversations");
    const list = ConversationList.parse(await response.json());
    expect(list.brain.linked).toBe(true);
    expect(list.conversations.map((conversation) => conversation.id)).toEqual([first.id, second.id]);
    const read = DetailShape.parse(await (await owner(`/api/conversations/${first.id}`)).json());
    expect(read.entries.map((entry) => entry.kind)).toEqual(["owner", "text", "owner", "text"]);
  });

  it("carries what the owner confirmed into a new conversation after a restart and to another provider, and tells a running session what the owner changed", async () => {
    await startHub();
    startBrain();
    const first = await newConversation();
    await say(first.id, "记住：以后回答先说结论。");
    const opening = await programs.gpt.next();
    expect(opening.text.endsWith("记住：以后回答先说结论。")).toBe(true);
    opening.handle.emit({ type: "session", session: "gpt-one" });
    expect(await callTool(opening.handle.options, "remember", { text: "你希望先说结论。" })).toContain("Suggested (suggestion 1)");
    opening.handle.finish("已经放进记忆的待确认里。");
    await turnEnded(first.id, 1);
    expect((await owner("/api/memories/suggestions/1/confirm", { method: "POST", body: "{}" })).status).toBe(200);

    await say(first.id, "好。");
    const same = await programs.gpt.next();
    expect(same.text).toContain('- #1 "你希望先说结论。"');
    expect(same.text.endsWith("好。")).toBe(true);
    same.handle.finish("嗯。");
    await turnEnded(first.id, 2);

    await stopBrain();
    startBrain();
    const second = await newConversation();
    await say(second.id, "CI 怎么样？");
    const fresh = await programs.gpt.next();
    expect(fresh.handle.options.session).toBeNull();
    expect(fresh.text).toContain("[hub] Your memory");
    expect(fresh.text).toContain('- #1 "你希望先说结论。"');
    expect(fresh.text.endsWith("CI 怎么样？")).toBe(true);
    fresh.handle.emit({ type: "session", session: "gpt-two" });
    fresh.handle.finish("结论：绿的。");
    await turnEnded(second.id, 1);

    const edited = await owner("/api/memories/1", { method: "PUT", body: JSON.stringify({ text: "你希望先说结论，再列细节。" }) });
    expect(edited.status).toBe(200);
    await say(second.id, "部署呢？");
    const told = await programs.gpt.next();
    expect(told.handle.options.session).toBe("gpt-two");
    expect(told.text).toContain('The owner edited #1; it now reads: "你希望先说结论，再列细节。"');
    expect(told.text).toContain('- #1 "你希望先说结论，再列细节。"');
    told.handle.emit({ type: "unavailable", reason: "usage limit", until: null });
    const claude = await programs.claude.next();
    expect(claude.text).toContain("[hub] Your memory: ");
    expect(claude.text).toContain("你希望先说结论，再列细节。");
    claude.handle.emit({ type: "session", session: "claude-two" });
    claude.handle.finish("结论：部署好了。");
    await turnEnded(second.id, 2);

    expect(MemoryList.parse(await (await owner("/api/memories")).json()).memories).toHaveLength(1);
    expect((await owner("/api/memories/1", { method: "DELETE", body: "{}" })).status).toBe(200);
    await say(first.id, "还记得什么？");
    const back = await programs.gpt.next();
    expect(back.handle.options.session).toBe("gpt-one");
    expect(back.text).toContain("The owner deleted #1");
    expect(back.text).toContain("Your memory is empty.");
    expect(back.text).toContain('(was #1): "你希望先说结论，再列细节。"');
    back.handle.finish("没有了。");
    await turnEnded(first.id, 3);
  });
});

describe("topic corrections across the brain link", () => {
  it.each(["queued cancellation", "interrupt deadline", "owner stop"] as const)("releases the moved input and its follow-up on %s", async (ending) => {
    const hub = await startHub();
    const source = await newConversation();
    const destination = await newConversation();
    const settings = {
      program: writeFake(dataDir, "claude.mjs", fakeClaudeSource), model: "test-model", effort: "high", clock,
      environment: { ...process.env, FAKE_LOG: join(dataDir, "claude.log") },
    };
    const queued = claudeAdapter({
      ...settings, environment: { ...settings.environment, FAKE_QUEUE_INPUTS: "1", FAKE_IGNORE_INTERRUPT: ending === "queued cancellation" ? undefined : "1" },
    });
    const open = vi.spyOn(queued, "open");
    const answering = claudeAdapter(settings);
    const deadline = Promise.withResolvers<{ expire: () => void; delay: number }>();
    const cancelDeadline = vi.fn();
    const schedule = vi.fn<Schedule>(() => () => undefined).mockImplementationOnce((expire, delay) => {
      deadline.resolve({ expire, delay });
      return cancelDeadline;
    });
    const current = startBrain(["claude"], {
      adapters: new Map([["claude", {
        ...answering,
        open: (options, listener) => (options.tools?.conversation === source.id ? queued : answering).open(options, listener),
      }]]),
      schedule,
    });

    const original = await sayInStream({ topic: source.id, text: "A misplaced request" });
    await until(() => lastTurn(source.id)?.state === "running");
    await current.settled();
    const pid = open.mock.results[0]?.value.processId?.();
    expect(pid).toEqual(expect.any(Number));
    expect(hub.conversations.move(original.entry.id, destination.id).ok).toBe(true);
    const followUp = hub.conversations.send(destination.id, "A follow-up to the moved request")!;
    expect(detail(destination.id).entries).toMatchObject([{ id: original.entry.id, taken: false }, { id: followUp.id, taken: false }]);

    const { expire, delay } = await deadline.promise;
    expect(delay).toBe(20_000);
    if (ending === "interrupt deadline") expire();
    if (ending === "owner stop") {
      const response = await owner(`/api/conversations/${source.id}/interrupt`, { method: "POST", body: "{}" });
      expect(response.status).toBe(202);
    }
    expect((await turnEnded(source.id, 1))[0]?.state).toBe("interrupted");
    await until(() => detail(destination.id).entries.some((entry) => entry.id === followUp.id && entry.kind === "owner" && entry.taken));
    expect(detail(destination.id).entries.filter((entry) => entry.kind === "owner")).toMatchObject([{ id: original.entry.id, taken: true }, { id: followUp.id, taken: true }]);
    await current.settled();
    expect(cancelDeadline).toHaveBeenCalledOnce();
    expect(() => process.kill(pid!, 0)).toThrow();
  });

  it("moves the original input during an answer and starts the destination after the source stops", async () => {
    const hub = await startHub();
    programs.gpt.steering = false;
    startBrain();
    const source = await newConversation();
    const destination = await newConversation();
    hub.conversations.rename(source.id, "Source topic");
    const original = await sayInStream({ topic: source.id, text: "A misplaced request" });
    const opening = await programs.gpt.next();
    opening.handle.emit({ type: "session", session: "source-with-moved-request" });
    opening.handle.emit({ type: "text", block: "partial", delta: "Earlier reply" });
    opening.handle.emit({ type: "tool.started", call: "effect", name: "record", input: "" });
    opening.handle.emit({ type: "tool.finished", call: "effect", output: "Already recorded", ok: true });
    await until(() => detail(source.id).entries.some((entry) => entry.kind === "tool" && entry.state === "done"));

    const next = hub.conversations.send(source.id, "A different request should stay here");
    const moved = await owner(`/api/conversations/${source.id}/move`, {
      method: "POST", body: JSON.stringify({ message: original.entry.id, destination: destination.id }),
    });
    expect(moved.status).toBe(200);
    expect((await programs.gpt.next("interrupt")).handle).toBe(opening.handle);
    expect(detail(destination.id).entries[0]).toMatchObject({ id: original.entry.id, at: original.entry.at, taken: false });
    expect(detail(destination.id).turns).toEqual([]);
    expect(detail(source.id).entries.map(({ id }) => id)).not.toContain(original.entry.id);
    expect(hub.conversations.stream().entries.find(({ entry }) => entry.id === original.entry.id))
      .toMatchObject({ position: original.position, topic: { id: destination.id } });
    expect(detail(source.id).entries).toContainEqual(expect.objectContaining({ kind: "text", text: "Earlier reply" }));
    expect(detail(source.id).entries).toContainEqual(expect.objectContaining({ kind: "tool", state: "done", output: "Already recorded" }));

    opening.handle.emit({ type: "turn.finished", outcome: "interrupted" });
    const first = await programs.gpt.next();
    const second = await programs.gpt.next();
    const to = [first, second].find(({ handle }) => handle.options.tools?.conversation === destination.id);
    const atSource = [first, second].find(({ handle }) => handle.options.tools?.conversation === source.id);
    expect(to?.text).toContain("A misplaced request");
    expect(atSource?.text).toContain("A different request should stay here");
    expect(atSource?.text).not.toContain("A misplaced request");
    expect(atSource?.handle.options.session).toBeNull();
    expect(lastTurn(source.id)?.id).not.toBe(opening.handle.options.tools?.turn);
    expect(detail(source.id).turns[0]?.state).toBe("interrupted");
    expect(detail(source.id).entries).toContainEqual(expect.objectContaining({ id: next?.id, taken: true }));
    expect(detail(destination.id).entries[0]).toMatchObject({ id: original.entry.id, taken: true });
  });

  it("withdraws an input queued behind a different answer without interrupting that answer", async () => {
    const hub = await startHub();
    programs.gpt.steering = false;
    startBrain();
    const source = await newConversation();
    const destination = await newConversation();
    await say(source.id, "Finish this answer in its original topic.");
    const first = await programs.gpt.next();
    const queued = hub.conversations.send(source.id, "Move only this queued request.")!;
    expect(hub.conversations.move(queued.id, destination.id).ok).toBe(true);
    const moved = await programs.gpt.next();
    expect(moved.handle.options.tools?.conversation).toBe(destination.id);
    expect(moved.text).toContain("Move only this queued request.");
    expect(first.handle.interrupts).toBe(0);
    first.handle.finish("Finished the original answer.");
    await turnEnded(source.id, 1);
    expect(detail(source.id).entries.some(({ id }) => id === queued.id)).toBe(false);
  });

  it("hands over the active owner input through MCP and wakes the archived destination", async () => {
    const hub = await startHub();
    startBrain();
    const source = await newConversation();
    const destination = await newConversation();
    hub.conversations.archive(destination.id);
    const request = await sayInStream({ topic: source.id, text: "Please pass my message to planning" });
    const started = await programs.gpt.next();
    expect(started.text).not.toContain("was routed here");
    const falseTurn = { ...started.handle.options, tools: { ...started.handle.options.tools!, turn: "unrelated-turn" } };
    expect(await callTool(falseTurn, "handover", { destination: destination.id, ownerRequested: true })).toContain("An active turn");
    expect(await callTool(started.handle.options, "handover", { destination: destination.id })).toContain("eligible for handover");
    expect(await callTool(started.handle.options, "handover", { destination: destination.id, ownerRequested: true })).toContain(request.entry.id);
    await programs.gpt.next("interrupt");
    expect(detail(destination.id).conversation.topicState).toBe("active");
    started.handle.finish();
    const relayed = await programs.gpt.next();
    expect(relayed.handle.options.tools?.conversation).toBe(destination.id);
    expect(relayed.text).toContain("Please pass my message to planning");
    expect(detail(destination.id).entries[0]?.id).toBe(request.entry.id);
    expect(detail(source.id).entries).toHaveLength(0);
  });

  it("names an automatic topic on completion and lets the owner take over its title", async () => {
    const hub = await startHub();
    programs.gpt.steering = false;
    startBrain();
    const first = await sayInStream({ text: "Do both\nCheck the routes and the timetable" });
    const topic = first.topic.id;
    expect(first.topic.title).toBe("Do both");
    const opening = await programs.gpt.next();
    expect(opening.text.match(/This topic has an automatic title/g)).toHaveLength(1);
    const options = opening.handle.options;
    const other = hub.conversations.create();
    const otherTopic = { ...options, tools: { ...options.tools!, conversation: other.id } };
    expect(await callTool(otherTopic, "set_topic_title", { title: "Routes and timetable" })).toContain("Only an active turn");
    expect(await callTool(options, "set_topic_title", { title: "Routes and timetable", topic: other.id })).toContain("Pass only a title");
    for (const title of ["a".repeat(41), "路".repeat(21), `${"路".repeat(19)}abc`, "Two\nlines"]) {
      expect(await callTool(options, "set_topic_title", { title })).toContain("Each Han character counts as two");
    }
    for (const title of ["a".repeat(40), "路".repeat(20), `${"路".repeat(19)}ab`, "  Routes and timetable  "]) {
      expect(await callTool(options, "set_topic_title", { title })).toContain("will be updated");
    }
    expect(detail(topic).conversation.title).toBe("Do both");
    expect(detail(other.id).conversation.title).toBe("");
    opening.handle.emit({ type: "session", session: "title-session" });
    await say(topic, "Now plan the departure");
    opening.handle.finish("I checked the routes and timetable.");
    await turnEnded(topic, 1);
    expect(detail(topic).conversation.title).toBe("Routes and timetable");
    expect(hub.conversations.topics.board().find(({ id }) => id === topic)?.title).toBe("Routes and timetable");
    expect(await callTool(options, "set_topic_title", { title: "Late title" })).toContain("Only an active turn");

    const next = await programs.gpt.next();
    expect(next.text).not.toContain("This topic has an automatic title");
    expect(await callTool(next.handle.options, "set_topic_title", { title: "Departure plan" })).toContain("will be updated");
    next.handle.finish("Here is the departure plan.");
    await turnEnded(topic, 2);
    expect(detail(topic).conversation.title).toBe("Departure plan");

    await say(topic, "Make this a packing list");
    const third = await programs.gpt.next();
    expect(await callTool(third.handle.options, "set_topic_title", { title: "Packing list" })).toContain("will be updated");
    const renamed = await owner(`/api/conversations/${topic}/rename`, {
      method: "POST", body: JSON.stringify({ title: "Departure plan" }),
    });
    expect(renamed.status).toBe(200);
    expect(await callTool(third.handle.options, "set_topic_title", { title: "Another title" })).toContain("Owner titles are protected");
    third.handle.finish("The list is ready.");
    await turnEnded(topic, 3);
    expect(detail(topic).conversation.title).toBe("Departure plan");

    await say(topic, "Add a jacket");
    const fourth = await programs.gpt.next();
    expect(fourth.text).not.toContain("This topic has an automatic title");
    fourth.handle.finish();
    await turnEnded(topic, 4);
  });

  it("hands a routed input over to a titled new topic once and keeps the owner's later correction", async () => {
    const hub = await startHub();
    startBrain();
    const source = await newConversation();
    const request = await sayInStream({ text: "Plan travel" });
    expect(request.topic.id).toBe(source.id);
    const started = await programs.gpt.next();
    expect(started.text).toContain(`Message ${request.entry.id} was routed here (short reply, existing topic)`);
    expect(started.text).toContain("If unsure, answer here.");
    expect(await callTool(started.handle.options, "set_topic_title", { title: "Discarded title" })).toContain("will be updated");
    expect(await callTool(started.handle.options, "handover", { destination: { title: " " } })).toContain("valid destination");

    const title = "旅行计划";
    clock.advance(1);
    const handedOverAt = clock.now();
    expect(await callTool(started.handle.options, "handover", { destination: { title: `  ${title}  ` } })).toContain(request.entry.id);
    await programs.gpt.next("interrupt");
    const destination = hub.conversations.list().find((topic) => topic.title === title)!;
    expect(destination).toMatchObject({ title, repository: null });
    expect(detail(destination.id).turns).toEqual([]);
    started.handle.finish();

    const delivered = await programs.gpt.next();
    expect(delivered.handle.options.tools?.conversation).toBe(destination.id);
    expect(delivered.text).toContain("Plan travel");
    expect(delivered.text).not.toContain("was routed here");
    expect(delivered.text).not.toContain("This topic has an automatic title");
    expect(detail(source.id).conversation.title).toBe("Plan travel");
    expect(await callTool(delivered.handle.options, "set_topic_title", { title: "Travel plans" })).toContain("will be updated");
    expect(detail(source.id).turns).toMatchObject([{ state: "interrupted" }]);
    expect(detail(destination.id).entries).toMatchObject([{ id: request.entry.id, taken: true }]);
    expect(await callTool(delivered.handle.options, "handover", { destination: source.id, message: request.entry.id })).toContain("eligible for handover");
    expect(await callTool(delivered.handle.options, "handover", { destination: { title: "Another topic" }, ownerRequested: true })).toContain("eligible for handover");

    const record = () => hub.database.connection.prepare(
      "SELECT placed_in, brain_moved_to, brain_moved_at, moved_to, moved_at, brain_overridden FROM routing_decisions WHERE entry = ?",
    ).get(request.entry.id);
    expect(record()).toEqual({ placed_in: source.id, brain_moved_to: destination.id, brain_moved_at: handedOverAt, moved_to: null, moved_at: null, brain_overridden: 0 });
    const restored = await owner(`/api/conversations/${destination.id}/move`, {
      method: "POST", body: JSON.stringify({ message: request.entry.id, destination: source.id }),
    });
    expect(restored.status).toBe(200);
    await programs.gpt.next("interrupt");
    delivered.handle.finish();
    const returned = await programs.gpt.next();
    expect(returned.handle.options.tools?.conversation).toBe(source.id);
    expect(returned.text).not.toContain("was routed here");
    expect(await callTool(returned.handle.options, "handover", { destination: destination.id, ownerRequested: true })).toContain("eligible for handover");
    expect(record()).toEqual({
      placed_in: source.id, brain_moved_to: destination.id, brain_moved_at: handedOverAt, moved_to: source.id, moved_at: clock.now(), brain_overridden: 1,
    });
  });

  it("merges after both turns end and resumes the source with its own history after undo", async () => {
    const hub = await startHub();
    programs.gpt.steering = false;
    startBrain();
    const source = await newConversation();
    const destination = await newConversation();
    await say(source.id, "The source request was about a Monday release.");
    const a = await programs.gpt.next();
    a.handle.emit({ type: "session", session: "source" });
    await say(destination.id, "The destination request asked for the checklist.");
    const b = await programs.gpt.next();
    b.handle.emit({ type: "session", session: "destination" });

    await say(source.id, "Summarize both requests.");
    const merging = await owner(`/api/conversations/${source.id}/merge`, {
      method: "POST", body: JSON.stringify({ destination: destination.id }),
    });
    expect(merging.status).toBe(200);
    expect(detail(source.id).conversation.mergePending).toBe(true);
    a.handle.finish("The release is Monday.");
    await turnEnded(source.id, 1);
    expect(detail(source.id).conversation.id).toBe(source.id);
    expect(detail(source.id).turns).toHaveLength(1);
    b.handle.finish("The checklist is ready.");

    const combined = await programs.gpt.next();
    expect(combined.handle.options.tools?.conversation).toBe(destination.id);
    expect(combined.handle.options.session).toBeNull();
    expect(combined.text).toContain("The source request was about a Monday release.");
    expect(combined.text).toContain("The destination request asked for the checklist.");
    expect(combined.text).toContain("The release is Monday.");
    expect(combined.text).toContain("The checklist is ready.");
    expect(combined.text.match(/Summarize both requests\./g)).toHaveLength(1);
    expect(a.handle.interrupts + b.handle.interrupts).toBe(0);
    expect(a.handle.closed && b.handle.closed).toBe(true);

    const redirected = DetailShape.parse(await (await owner(`/api/conversations/${source.id}`)).json());
    expect(redirected.conversation.id).toBe(destination.id);
    expect(redirected.turns.map((turn) => turn.conversation)).toEqual([destination.id, destination.id, destination.id]);
    expect(hub.conversations.list().map(({ id }) => id)).toEqual([destination.id]);
    expect((await hub.conversations.topics.search("Monday", source.id, Number.MAX_SAFE_INTEGER, 5)).messages)
      .toEqual(expect.arrayContaining([expect.objectContaining({ topic: destination.id })]));

    combined.handle.emit({ type: "session", session: "combined" });
    combined.handle.finish("The combined answer stays in the destination.");
    await turnEnded(destination.id, 3);
    const undo = await owner(`/api/conversations/${source.id}/undo-merge`, {
      method: "POST", body: JSON.stringify({ destination: destination.id }),
    });
    expect(undo.status).toBe(200);
    await expect.poll(() => detail(source.id).conversation.id).toBe(source.id);
    await say(source.id, "Check the source again.");
    const restored = await programs.gpt.next();
    expect(restored.handle.options.tools?.conversation).toBe(source.id);
    expect(restored.handle.options.session).toBeNull();
    expect(restored.text).toContain("The source request was about a Monday release.");
    expect(restored.text).not.toContain("Owner: The destination request asked for the checklist.");
  });
});

describe("draining before a deployment", () => {
  const draining = () => createDrain({ brain: brain!, link: link!, pollMilliseconds: 5 });

  it("waits for a running turn over the control socket and records it completed", async () => {
    await startHub();
    startBrain();
    const topic = await newConversation();
    await say(topic.id, "Finish before the deployment");
    const { handle } = await programs.gpt.next();
    const drain = draining();
    const socket = process.platform === "win32" ? `\\\\.\\pipe\\${basename(dataDir)}` : join(dataDir, "drain.sock");
    const control = serveDrain(socket, drain, () => undefined);
    await control.listening;
    let settled = false;
    const report = requestDrain(socket, 60_000).finally(() => { settled = true; });
    await vi.waitFor(() => expect(handle.running).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);
    handle.finish("Done before the deployment");
    expect(await report).toEqual({ turns: 1, remaining: 0 });
    await turnEnded(topic.id, 1);
    await control.close();
    drain.close();
    await stopBrain();
    startBrain();
    await vi.waitFor(() => expect(running().conversations.brainStatus().linked).toBe(true));
    expect(detail(topic.id).turns).toMatchObject([{ state: "completed" }]);
  });

  it("gives up when the wait runs out and leaves the turn to be recorded as interrupted", async () => {
    await startHub();
    startBrain();
    const topic = await newConversation();
    await say(topic.id, "Outlast the deployment");
    await programs.gpt.next();
    const drain = draining();
    expect(await drain.drain(50)).toEqual({ turns: 1, remaining: 1 });
    drain.close();
    await stopBrain();
    startBrain();
    const turns = await turnEnded(topic.id, 1);
    expect(turns[0]).toMatchObject({ state: "interrupted", reason: "大脑在这一轮结束前重启了，这一轮被中断" });
  });

  it("keeps a message sent during the drain out of the running turn and delivers it after the restart", async () => {
    await startHub();
    startBrain();
    const topic = await newConversation();
    const other = await newConversation();
    await say(topic.id, "First message");
    const { handle } = await programs.gpt.next();
    const drain = draining();
    const report = drain.drain(60_000);
    await say(topic.id, "Sent into the running topic");
    await say(other.id, "Sent to an idle topic");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(handle.steers).toEqual([]);
    handle.finish("First answer");
    expect(await report).toEqual({ turns: 1, remaining: 0 });
    await turnEnded(topic.id, 1);
    expect(programs.gpt.handles).toHaveLength(1);
    expect(handle.prompts).toHaveLength(1);
    expect(detail(other.id).turns).toEqual([]);
    drain.close();
    await stopBrain();
    programs = freshPrograms();
    startBrain();
    const prompts = [(await programs.gpt.next()).text, (await programs.gpt.next()).text].join("\n");
    expect(prompts).toContain("Sent into the running topic");
    expect(prompts).toContain("Sent to an idle topic");
  });

  it("takes new turns again when the services were not stopped after all", async () => {
    await startHub();
    startBrain();
    const topic = await newConversation();
    const drain = createDrain({ brain: brain!, link: link!, reopenMilliseconds: 50 });
    expect(await drain.drain(1000)).toEqual({ turns: 0, remaining: 0 });
    await say(topic.id, "Wait for the brain to reopen");
    const { handle, text } = await programs.gpt.next();
    expect(text).toContain("Wait for the brain to reopen");
    handle.finish();
    await turnEnded(topic.id, 1);
    drain.close();
  });
});
