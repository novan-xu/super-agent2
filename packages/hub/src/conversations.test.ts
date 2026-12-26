import { ticketReference } from "@super-agent2/protocol";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { messages } from "@super-agent2/catalog";
import { brainLinkPath, brainToolsPath, type ConversationDetail, ConversationList, ConversationResponse, ConversationState, EntryResponse, type HubToBrain, largestMessageBytes, MachineReport, protocolVersion, ServerMessage, StreamEntry, StreamPage, StreamPreview, type TopicResume, topicWindowSize, TurnState } from "@super-agent2/protocol";
import { hour, minute } from "@super-agent2/routing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { brainTokenCheck, ensureBrainToken } from "./brain-token.js";
import { brainAbsentReason, brainRestartedReason } from "./conversations.js";
import { openDatabase } from "./database.js";
import { createTopicTidy } from "./topic-tidy.js";
import type { Hub } from "./hub.js";
import { migrations } from "./migrations.js";
import { healthPath } from "./server.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { requestBrainTool, startToolTurn } from "./testing/brain-tools.js";
import { fakeTarget, testCredentials } from "./testing/commands.js";
import { startTestHub } from "./testing/http.js";

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub | undefined;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-conversations-"));
  clock = new TestClock();
  key = await signingKey("key-1");
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.terminate();
  }
  await hub?.close();
  hub = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

async function start(topicArchiveMilliseconds?: number, builtInRunner?: string): Promise<Hub> {
  hub = await startTestHub({
    ...(builtInRunner === undefined ? {} : { builtInRunner }),
    config: { ...testConfig(dataDir), ...(topicArchiveMilliseconds === undefined ? {} : { topicArchiveMilliseconds }) },
    keySource: staticKeySource(keySet(key)),
    clock,
    targets: [fakeTarget("hub")],
    credentials: testCredentials,
  });
  return hub;
}

function base(running: Hub): string {
  return `http://127.0.0.1:${running.address.port}`;
}

async function streamRequest(running: Hub, query = "", body?: unknown): Promise<Response> {
  return fetch(`${base(running)}/api/stream${query}`, {
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });
}

async function topicRequest(running: Hub, id: string, action = "", body?: object) {
  return fetch(`${base(running)}/api/conversations/${id}${action}`, {
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json", origin: base(running) },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });
}

function openTicket(running: Hub, conversation?: string, repository: string | null = null) {
  const title = { en: "Translate a notice", zh: "翻译一则通知" };
  return running.tickets.open({
    form: "task",
    kind: "writing",
    repository,
    issues: [],
    title,
    summary: title,
    conversation,
    task: { task: title.en, materials: [] },
  });
}

function openCodeTicket(running: Hub, conversation: string, repository: string) {
  const title = { en: "Update the service", zh: "更新服务" };
  return running.tickets.open({
    conversation, repository, kind: "feature", title, summary: title,
    issues: [{ repository, number: 1, url: `https://github.com/${repository}/issues/1`, title, summary: title }],
  });
}

function brainToken(): string {
  return readFileSync(join(dataDir, "brain.token"), "utf8").trim();
}

async function mcp(running: Hub, body: unknown, method = "POST"): Promise<Response> {
  return fetch(`${base(running)}${brainToolsPath}`, {
    method,
    headers: { authorization: `Bearer ${brainToken()}`, "content-type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
}

function collect(socket: WebSocket): ServerMessage[] {
  const received: ServerMessage[] = [];
  socket.on("message", (data) => received.push(ServerMessage.parse(JSON.parse(String(data)))));
  return received;
}

function until(check: () => boolean, socket: WebSocket): Promise<void> {
  return new Promise((resolve) => {
    if (check()) {
      resolve();
      return;
    }
    const listener = () => {
      if (check()) {
        socket.off("message", listener);
        resolve();
      }
    };
    socket.on("message", listener);
  });
}

async function pageSocket(running: Hub): Promise<{ socket: WebSocket; received: ServerMessage[] }> {
  const socket = new WebSocket(`ws://127.0.0.1:${running.address.port}/ws`, {
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) },
  });
  sockets.push(socket);
  const received = collect(socket);
  await until(() => received.some((message) => message.type === "hello"), socket);
  return { socket, received };
}

async function brainSocket(running: Hub): Promise<{ socket: WebSocket; received: HubToBrain[] }> {
  const socket = new WebSocket(`ws://127.0.0.1:${running.address.port}${brainLinkPath}`, {
    headers: { authorization: `Bearer ${brainToken()}` },
  });
  sockets.push(socket);
  const received: HubToBrain[] = [];
  socket.on("message", (data) => received.push(JSON.parse(String(data)) as HubToBrain));
  await new Promise<void>((resolve) => socket.once("open", () => resolve()));
  return { socket, received };
}

function connect(running: Hub) {
  const messages: HubToBrain[] = [];
  const link = running.conversations.attach({ send: (message) => messages.push(message), close: () => undefined });
  link.receive({ type: "hello", protocol: protocolVersion, running: [] });
  return { link, messages };
}

describe("continuing after a brain restart", () => {
  const restartPrompt = expect.stringContaining("Check the current state of the relevant tickets, issues, and commands before acting");
  const status = messages["notice.brainRestartContinuation"];

  it("retains the to-do hand-off notice after an interrupted turn", async () => {
    const hub = await start();
    const first = connect(hub);
    const todo = hub.todos.add({ title: "Plan a greenhouse", notes: "", list: null, date: null, time: null });
    const conversation = hub.todos.handoff(todo.id);
    const input = first.messages.find((message) => message.type === "input" && message.conversation === conversation);
    if (input?.type !== "input") throw new Error("Missing hand-off input");
    const original = { conversation, turn: "original" };
    first.link.receive({ type: "turn.started", ...original, provider: "gpt", model: "test", inputs: [input.input.id] });
    first.link.detach();
    const second = connect(hub);
    const continuation = second.messages.find((message) => message.type === "input" && message.conversation === conversation);
    if (continuation?.type !== "input") throw new Error("Missing continuation input");
    expect(continuation.input.text).toContain("[hub] This message was handed off from a to-do.");
    expect(continuation.input.text).toContain("proceed only after the owner agrees in this topic");
  });

  it("interrupts the old turn and delivers a continuation after waiting owner input", async () => {
    const hub = await start();
    const service = hub.conversations;
    const { id: conversation } = service.create();
    const first = connect(hub);
    const request = service.send(conversation, "Check the deployment status")!;
    const original = { conversation, turn: "original" };
    first.link.receive({ type: "turn.started", ...original, provider: "gpt", model: "test", inputs: [request.id] });
    first.link.receive({ type: "text", ...original, block: "reply", delta: "I checked the main branch." });
    first.link.receive({ type: "hello", protocol: protocolVersion, running: [original] });
    expect(service.detail(conversation)?.turns).toMatchObject([{ id: original.turn, state: "running" }]);
    first.link.detach();
    const waiting = service.send(conversation, "Also check the latest build")!;

    const second = connect(hub);
    const inputs = second.messages.filter((message) => message.type === "input");
    expect(inputs).toMatchObject([
      { conversation, input: { source: "owner", id: waiting.id } },
      { conversation, input: { source: "hub", text: restartPrompt } },
    ]);
    const continuation = inputs[1]!.input;
    expect(continuation.text).toContain(original.turn);
    expect(service.entries(conversation).at(-1)).toMatchObject({ id: continuation.id, kind: "notice", text: status });

    const retry = { conversation, turn: "retry" };
    second.link.receive({ type: "turn.started", ...retry, provider: "gpt", model: "test", inputs: [waiting.id, continuation.id] });
    expect(service.detail(conversation)?.turns).toMatchObject([
      { id: original.turn, state: "interrupted", reason: brainRestartedReason },
      { id: retry.turn, state: "running" },
    ]);
    second.link.receive({ type: "prepare", request: "retry-context", conversation, provider: "gpt", fresh: false, seed: true, exclude: [waiting.id, continuation.id] });
    expect(second.messages.at(-1)).toMatchObject({ type: "prepared", seed: { turns: [[
      { kind: "owner", text: request.text }, { kind: "text", text: "I checked the main branch." },
    ]] } });
    second.link.receive({ type: "text", ...retry, block: "reply", delta: "The latest build passed." });
    second.link.receive({ type: "turn.finished", ...retry, outcome: "completed", reason: null });
    expect(service.entries(conversation).at(-1)).toMatchObject({ kind: "text", turn: retry.turn, text: "The latest build passed." });
    expect(connect(hub).messages.filter((message) => message.type === "input")).toEqual([]);
  });

  it.each(["turn.started", "input.taken"] as const)("caps recovery once the continuation is taken by %s", async (taken) => {
    const firstHub = await start();
    const { id: conversation } = firstHub.conversations.create();
    const first = connect(firstHub);
    const original = firstHub.conversations.send(conversation, "Check the deployment status")!;
    first.link.receive({ type: "turn.started", conversation, turn: "original", provider: "gpt", model: "test", inputs: [original.id] });
    const second = connect(firstHub);
    const continuation = second.messages.find((message) => message.type === "input")?.input;
    expect(continuation).toMatchObject({ source: "hub", text: restartPrompt });
    await firstHub.close();

    const secondHub = await start();
    const third = connect(secondHub);
    expect(third.messages.filter((message) => message.type === "input")).toMatchObject([{ conversation, input: continuation }]);
    const retry = { conversation, turn: "retry" };
    third.link.receive({ type: "turn.started", ...retry, provider: "gpt", model: "test", inputs: taken === "turn.started" ? [continuation!.id] : [] });
    if (taken === "input.taken") third.link.receive({ type: taken, ...retry, input: continuation!.id });
    expect(connect(secondHub).messages.filter((message) => message.type === "input")).toEqual([]);
    expect(secondHub.conversations.detail(conversation)?.turns).toMatchObject([
      { id: "original", state: "interrupted", reason: brainRestartedReason },
      { id: retry.turn, state: "interrupted", reason: brainRestartedReason },
    ]);
    expect(secondHub.conversations.entries(conversation).filter((entry) => entry.kind === "notice")).toHaveLength(1);
  });

  it("resumes each input at most once and authorizes only what the interrupted turn took from the owner", async () => {
    const hub = await start();
    const service = hub.conversations;
    const { id: conversation } = service.create();
    const resumeOf = (messages: HubToBrain[]) => messages.flatMap((message) => message.type === "input" && message.input.source === "hub" ? [message.input] : []);
    const begin = (brain: ReturnType<typeof connect>, turn: string, inputs: string[]) =>
      brain.link.receive({ type: "turn.started", conversation, turn, provider: "gpt", model: "test", inputs });

    const first = connect(hub);
    const original = service.send(conversation, "Check the deployment status")!;
    begin(first, "original", [original.id]);

    const second = connect(hub);
    const [resume] = resumeOf(second.messages);
    expect(resume!.text).toContain("keeps the authorization");
    const later = service.send(conversation, "Also rename this topic")!;
    begin(second, "resume", [resume!.id, later.id]);
    expect(service.ownerAppTurn(conversation, "resume")).toBe(true);

    const third = connect(hub);
    const [next, ...others] = resumeOf(third.messages);
    expect(others).toEqual([]);
    expect(next!.text).toContain("Owner message:\nAlso rename this topic");
    expect(next!.text).toContain("has had its one resume");
    expect(next!.text).not.toContain(original.text);
    const ticket = openTicket(hub, conversation);
    service.tell(ticket.id, "A result arrived", "Read the ticket result.");
    const result = resumeOf(third.messages).at(-1)!;
    begin(third, "second-resume", [next!.id, result.id]);
    expect(service.ownerAppTurn(conversation, "second-resume")).toBe(true);

    const fourth = connect(hub);
    const [hubOnly, ...rest] = resumeOf(fourth.messages);
    expect(rest).toEqual([]);
    expect(hubOnly!.text).toContain("Hub input:\nRead the ticket result.");
    expect(hubOnly!.text).not.toContain("Also rename this topic");
    expect(hubOnly!.text).not.toContain("keeps the authorization");
    begin(fourth, "third-resume", [hubOnly!.id]);
    expect(service.ownerAppTurn(conversation, "third-resume")).toBe(false);

    expect(connect(hub).messages.filter((message) => message.type === "input")).toEqual([]);
  });

  it("resumes a waiting resume again with the owner's authorization", async () => {
    const hub = await start();
    const service = hub.conversations;
    const { id: conversation } = service.create();
    const resume = (turn: string) => {
      const brain = connect(hub);
      const inputs = brain.messages.flatMap((message) => message.type === "input" ? [message.input] : []);
      expect(inputs).toMatchObject([{ source: "hub", text: expect.stringContaining("keeps the authorization") }]);
      brain.link.receive({ type: "turn.started", conversation, turn, provider: "gpt", model: "test", inputs: [inputs[0]!.id] });
      expect(service.ownerAppTurn(conversation, turn)).toBe(true);
      brain.link.receive({ type: "text", conversation, turn, block: "reply", delta: "Working on it." });
      return (until: number | null) => brain.link.receive({ type: "turn.waiting", conversation, turn, until });
    };

    const request = service.send(conversation, "Rename this topic")!;
    connect(hub).link.receive({ type: "turn.started", conversation, turn: "original", provider: "gpt", model: "test", inputs: [request.id] });
    resume("resume")(clock.now() + 3_600_000);
    resume("waited")(clock.now() + 3_600_000);
    resume("waited-again");
    expect(connect(hub).messages.filter((message) => message.type === "input")).toEqual([]);
  });

  it("grants a resume nothing when the interrupted turn held only a relayed message", async () => {
    const hub = await start();
    const service = hub.conversations;
    const { id: conversation } = service.create();
    const first = connect(hub);
    const sent = await service.sendOwner({ conversation, text: "Refresh the allowance", attachments: [], delegated: true });
    if (!sent.ok) throw new Error("The relayed message was not stored");
    const relayed = sent.item.entry;
    first.link.receive({ type: "turn.started", conversation, turn: "relayed", provider: "gpt", model: "test", inputs: [relayed.id] });
    const second = connect(hub);
    const resume = second.messages.find((message) => message.type === "input")!.input;
    expect(resume.text).not.toContain("keeps the authorization");
    second.link.receive({ type: "turn.started", conversation, turn: "resume", provider: "gpt", model: "test", inputs: [resume.id] });
    expect(service.ownerAppTurn(conversation, "resume")).toBe(false);
  });

  it.each(["acknowledged", "lost acknowledgment", "offline"] as const)("skips an owner stop when it is %s", async (stop) => {
    const hub = await start();
    const service = hub.conversations;
    const { id: conversation } = service.create();
    const first = connect(hub);
    const request = service.send(conversation, "Check the deployment status")!;
    const original = { conversation, turn: "stopped" };
    first.link.receive({ type: "turn.started", ...original, provider: "gpt", model: "test", inputs: [request.id] });
    if (stop === "offline") first.link.detach();
    service.interrupt(conversation);
    if (stop !== "offline") expect(first.messages).toContainEqual({ type: "interrupt", conversation });
    if (stop === "acknowledged") first.link.receive({ type: "turn.finished", ...original, outcome: "interrupted", reason: null });

    expect(connect(hub).messages.filter((message) => message.type === "input")).toEqual([]);
    expect(service.detail(conversation)?.turns).toMatchObject([{
      id: original.turn, state: "interrupted", reason: stop === "offline" ? brainAbsentReason : stop === "lost acknowledgment" ? brainRestartedReason : null,
    }]);
    expect(service.entries(conversation).map((entry) => entry.id)).toEqual([request.id]);
  });

  it("retains the context and silence of a hidden hub input", async () => {
    const hub = await start();
    const service = hub.conversations;
    const title = { en: "Translate a notice", zh: "翻译一则通知" };
    const ticket = hub.tickets.open({ form: "task", directDelivery: "transfer", kind: "writing", repository: null, issues: [], title, summary: title,
      conversation: service.create().id, task: { task: title.en, materials: [] } });
    const first = connect(hub);
    const conversation = service.tell(ticket.id, "Internal notice", "Process this light ticket result.");
    const input = first.messages.find((message) => message.type === "input")!.input;
    first.link.receive({ type: "turn.started", conversation, turn: "quiet", provider: "gpt", model: "test", inputs: [input.id] });

    const second = connect(hub);
    const resume = second.messages.find((message) => message.type === "input")!.input;
    expect(resume.text).toContain(input.text);
    const retry = { conversation, turn: "quiet-retry" };
    second.link.receive({ type: "turn.started", ...retry, provider: "gpt", model: "test", inputs: [resume.id] });
    second.link.receive({ type: "text", ...retry, block: "reply", delta: "Internal reply" });
    expect(service.detail(conversation)).toMatchObject({ turns: [], entries: [] });
  });

  it("keeps a workbench rearrangement serialized through the continuation", async () => {
    const hub = await start();
    const service = hub.conversations;
    const first = connect(hub);
    const conversation = service.rearrange(null)!.id;
    const input = first.messages.find((message) => message.type === "input")!.input;
    first.link.receive({ type: "turn.started", conversation, turn: "rearrange", provider: "gpt", model: "test", inputs: [input.id] });

    const second = connect(hub);
    const resume = second.messages.find((message) => message.type === "input")!.input;
    expect(resume.text).toContain(input.text);
    expect(service.rearrange(null)).toBeUndefined();
    const retry = { conversation, turn: "rearrange-retry" };
    second.link.receive({ type: "turn.started", ...retry, provider: "gpt", model: "test", inputs: [resume.id] });
    expect(service.rearrange(null)).toBeUndefined();
    second.link.receive({ type: "turn.finished", ...retry, outcome: "completed", reason: null });
    expect(service.rearrange(null)).toBeDefined();
  });
});

describe("workbench rearrangement", () => {
  it("authenticates, scopes, delivers and serializes rearrangement turns", async () => {
    const running = await start();
    const project = openTicket(running, undefined, "org/one");
    const daily = openTicket(running);
    const other = openTicket(running, undefined, "org/two");
    const brain = connect(running);
    const url = `${base(running)}/api/workbench/rearrange`;
    const headers = { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json", origin: base(running) };
    const post = (body: unknown, extra: Record<string, string> = {}) => fetch(url, { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) });
    expect((await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(403);
    expect((await post({}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post({ repository: "invalid" })).status).toBe(400);
    const first = await post({ repository: "ORG/ONE" });
    expect(first.status).toBe(201);
    const topic = ConversationResponse.parse(await first.json()).conversation;
    expect(topic.repository).toBe("ORG/ONE");
    const input = brain.messages.find((message) => message.type === "input" && message.conversation === topic.id);
    expect(input?.type).toBe("input");
    if (input?.type !== "input") throw new Error("Missing rearrangement input");
    expect(input.input.text).toContain(`"ticket":"ticket ${ticketReference(project)}"`);
    expect(input.input.text).not.toContain(`"ticket":"ticket ${ticketReference(daily)}"`);
    expect(input.input.text).not.toContain(`"ticket":"ticket ${ticketReference(other)}"`);
    for (const rule of ["list_tickets", "read_ticket", "arrange_chains", "choose_defaults", "stop_ticket", "record_decision", "Never touch a ticket whose worker is running", "Never start anything", "Reply in Chinese"]) expect(input.input.text).toContain(rule);
    expect((await post({})).status).toBe(409);
    brain.link.receive({ type: "turn.started", conversation: topic.id, turn: "rearrange-turn", provider: "gpt", model: "test", inputs: [input.input.id] });
    expect((await post({ repository: null })).status).toBe(409);
    brain.link.receive({ type: "turn.finished", conversation: topic.id, turn: "rearrange-turn", outcome: "completed", reason: null });
    const second = await post({ repository: null });
    expect(second.status).toBe(201);
    const dailyTopic = ConversationResponse.parse(await second.json()).conversation;
    expect(dailyTopic.repository).toBeNull();
    const dailyInput = brain.messages.find((message) => message.type === "input" && message.conversation === dailyTopic.id);
    if (dailyInput?.type !== "input") throw new Error("Missing daily input");
    expect(dailyInput.input.text).toContain(`"ticket":"ticket ${ticketReference(daily)}"`);
    expect(dailyInput.input.text).not.toContain(`"ticket":"ticket ${ticketReference(project)}"`);
    brain.link.receive({ type: "turn.started", conversation: dailyTopic.id, turn: "daily-turn", provider: "gpt", model: "test", inputs: [dailyInput.input.id] });
    brain.link.receive({ type: "turn.finished", conversation: dailyTopic.id, turn: "daily-turn", outcome: "completed", reason: null });
    const all = await post({});
    expect(all.status).toBe(201);
    const allTopic = ConversationResponse.parse(await all.json()).conversation;
    const allInput = brain.messages.find((message) => message.type === "input" && message.conversation === allTopic.id);
    if (allInput?.type !== "input") throw new Error("Missing all-scope input");
    for (const item of [project, daily, other]) expect(allInput.input.text).toContain(`"ticket":"ticket ${ticketReference(item)}"`);
  });
});

describe("the brain's token", () => {
  it("is made once, kept in a file, and accepted only as a bearer token", () => {
    const path = join(dataDir, "secrets", "brain.token");
    const token = ensureBrainToken(path);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(ensureBrainToken(path)).toBe(token);
    const check = brainTokenCheck(token);
    expect(check(`Bearer ${token}`)).toBe(true);
    expect(check(token)).toBe(false);
    expect(check(`Bearer ${token}x`)).toBe(false);
    expect(check(undefined)).toBe(false);
  });
});

describe("the hub's tools for the brain", () => {
  it("speaks MCP over HTTP: initialize, the tool list, notifications and nothing else", async () => {
    const running = await start();
    const initialize = await mcp(running, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(await initialize.json()).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } });
    const unknownVersion = await mcp(running, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    expect(await unknownVersion.json()).toMatchObject({ result: { protocolVersion: "2025-11-25" } });
    expect((await mcp(running, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const list = (await (await mcp(running, { jsonrpc: "2.0", id: 3, method: "tools/list" })).json()) as {
      result: { tools: { name: string; description: string }[] };
    };
    expect(list.result.tools.map((tool) => tool.name)).toEqual(["run_command", "read_command", "stop_command", "read_quote", "set_topic_repository", "set_topic_title", "archive_topics", "merge_topics", "handover", "file_issue", "open_ticket", "open_task_ticket", "answer_worker", "list_tickets", "read_ticket", "list_ticket_files", "read_ticket_file", "message_worker", "record_decision", "stop_ticket", "open_repair_ticket", "follow_up_ticket", "propose_schedule", "list_schedules", "pause_schedule", "resume_schedule", "delete_schedule", "read_flow", "propose_flow_revision", "move_lane_to_next_batch", "abandon_batch", "arrange_chains", "report_deployment", "proceed_ticket", "set_engine_row", "read_allowance", "recheck_machines", "choose_defaults", "rerun_verification", "merge_ticket", "guide_ticket", "describe_stuck", "remember", "recall", "forget", "ask_owner", "withdraw_question", "list_open_questions", "read_topic_board", "read_topic_history", "search_topic_history", "read_seed_material"]);
    expect(list.result.tools[0]?.description).toContain("in the hub container");
    expect(await (await mcp(running, { jsonrpc: "2.0", id: 4, method: "resources/list" })).json()).toMatchObject({ error: { code: -32601 } });
    expect((await mcp(running, undefined, "GET")).status).toBe(405);
  });

  it("answers a bad tool call as an error the model can read", async () => {
    const running = await start();
    const reply = (await (
      await mcp(running, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "run_command", arguments: { target: "hub" } } })
    ).json()) as { result: { isError: boolean; content: { text: string }[] } };
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0]?.text).toContain("The arguments are not valid");
  });
});

describe("conversations for the page", () => {
  it("counts only visible incoming messages and broadcasts forward-only reads to both devices", async () => {
    const running = await start();
    const service = running.conversations;
    const topic = service.create().id;
    const other = service.create().id;
    const preview = () => service.get(topic)!.preview!;
    service.writePromptNotice("initial", topic, "First");
    const first = preview().incoming;
    service.markRead(topic, first);
    service.writePromptNotice("elsewhere", other, "Other");
    service.send(topic, "Owner");
    service.writeMailReview("private", topic, "Hidden");
    service.writePromptNotice("next", topic, "Second");
    expect(preview().unread).toBe(1);
    service.writePromptNotice("another", other, "Other again");
    service.writePromptNotice("last", topic, "Third");
    expect(preview().unread).toBe(2);
    const phone = await pageSocket(running);
    const desktop = await pageSocket(running);
    phone.socket.send(JSON.stringify({ type: "topic.read", conversation: topic, through: preview().incoming }));
    for (const { received, socket } of [phone, desktop]) {
      await until(() => received.some((event) => event.type === "conversation" && event.conversation.id === topic && event.conversation.preview?.unread === 0), socket);
    }
    service.markRead(topic, first);
    expect(preview().unread).toBe(0);
    expect(service.get(other)?.preview?.unread).toBe(2);
  });

  it("creates a scoped topic and returns its latest visible summary without starting a turn", async () => {
    const running = await start();
    const headers = { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json" };
    const path = `${base(running)}/api/conversations`;
    const response = await fetch(path, { method: "POST", headers, body: JSON.stringify({ title: " Nursery ", scope: { kind: "repository", repository: "demo/garden" } }) });
    expect(response.status).toBe(201);
    const { conversation } = await response.json() as { conversation: { id: string } };
    expect(conversation).toMatchObject({ title: "Nursery", repository: "demo/garden", state: "idle" });
    expect(running.conversations.detail(conversation.id)?.entries).toEqual([]);
    running.conversations.send(conversation.id, "  The first message  ", []);
    running.conversations.writeMailReview("hidden-preview", conversation.id, "Private prompt");
    expect(running.conversations.list()).toContainEqual(expect.objectContaining({
      id: conversation.id, preview: { text: "The first message", at: expect.any(Number), incoming: 0, unread: 0, awaitingAnswer: false },
    }));
    running.conversations.writePromptNotice("visible-preview", conversation.id, "  Ready\nfor review ");
    expect(running.conversations.list()).toContainEqual(expect.objectContaining({
      id: conversation.id, preview: { text: "Ready for review", at: expect.any(Number), incoming: expect.any(Number), unread: 1, awaitingAnswer: false },
    }));
    running.conversations.writePromptNotice("marked-preview", conversation.id, `Freed **14 GiB**, see [the log](https://example.com/${"long/".repeat(80)})\n\n- run \`pnpm check\``);
    expect(running.conversations.get(conversation.id)?.preview?.text).toBe("Freed 14 GiB, see the log run pnpm check");
  });

  it("keeps Markdown characters in attachment names within the preview limit", async () => {
    const { conversations } = await start();
    const { id } = conversations.create();
    const name = "**notes**" + "文".repeat(250);
    conversations.send(id, "", [{ id: "a".repeat(32), name, size: 1, mediaType: "text/plain" }]);
    expect(conversations.get(id)?.preview?.text).toBe(name.slice(0, 240));
  });

  it("refuses a message that is empty, not JSON, or for a conversation that does not exist", async () => {
    const running = await start();
    const conversation = running.conversations.create();
    const headers = { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json" };
    const path = `${base(running)}/api/conversations/${conversation.id}/messages`;
    expect((await fetch(path, { method: "POST", headers, body: JSON.stringify({ text: "  " }) })).status).toBe(400);
    expect((await fetch(path, { method: "POST", headers: { ...headers, "content-type": "text/plain" }, body: "hi" })).status).toBe(415);
    const missing = `${base(running)}/api/conversations/nope/messages`;
    expect((await fetch(missing, { method: "POST", headers, body: JSON.stringify({ text: "hi" }) })).status).toBe(404);
  });

  it("takes a message of any length, and says plainly when a request is past what the system can carry at once", async () => {
    const running = await start();
    const conversation = running.conversations.create();
    const headers = { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json" };
    const path = `${base(running)}/api/conversations/${conversation.id}/messages`;
    const long = "很长的一段话。".repeat(300_000);
    expect((await fetch(path, { method: "POST", headers, body: JSON.stringify({ text: long }) })).status).toBe(202);
    expect(running.conversations.detail(conversation.id)?.entries.some((entry) => entry.kind === "owner" && entry.text === long)).toBe(true);
    const refused = await new Promise<{ readonly status: number; readonly body: string }>((resolve, reject) => {
      const sent = httpRequest(path, { method: "POST", headers: { ...headers, "content-length": String(largestMessageBytes + 1) } }, (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () => {
          sent.destroy();
          resolve({ status: response.statusCode ?? 0, body });
        });
      });
      sent.on("error", reject);
      sent.flushHeaders();
    });
    expect(refused.status).toBe(413);
    expect(JSON.parse(refused.body)).toEqual({ error: "too_large" });
    expect(messages["refusal.too_large"]).toContain("物理上限");
  });

  it("streams a watched conversation to the page as the brain works, and nothing of an unwatched one", async () => {
    const running = await start();
    const watched = running.conversations.create();
    const other = running.conversations.create();
    const { socket, received } = await pageSocket(running);
    const brain = await brainSocket(running);
    brain.socket.send(JSON.stringify({ type: "hello", protocol: 1, running: [] }));
    socket.send(JSON.stringify({ type: "watch", conversation: watched.id }));
    await until(() => received.some((message) => message.type === "topic.detail"), socket);
    running.conversations.send(watched.id, "你好");
    running.conversations.send(other.id, "别处");
    await new Promise<void>((resolve) => {
      const check = () => brain.received.filter((message) => message.type === "input").length >= 2;
      if (check()) {
        resolve();
        return;
      }
      brain.socket.on("message", () => check() && resolve());
    });
    const inputs = brain.received.filter((message) => message.type === "input");
    expect(inputs.map((message) => message.type === "input" && message.input.text)).toEqual(["你好", "别处"]);
    const first = inputs[0];
    const turn = { conversation: watched.id, turn: "t1" };
    brain.socket.send(
      JSON.stringify({ type: "turn.started", ...turn, provider: "claude", model: "claude-opus-5-5", inputs: [first?.type === "input" ? first.input.id : ""] }),
    );
    await until(() => received.some((message) => message.type === "turn" && message.turn.id === turn.turn), socket);
    const title = "Morning greeting";
    expect(running.conversations.proposeTitle(watched.id, turn.turn, title)).toBe(true);
    expect(running.conversations.get(watched.id)?.title).toBe("你好");
    brain.socket.send(JSON.stringify({ type: "text", ...turn, block: "b", delta: "你" }));
    brain.socket.send(JSON.stringify({ type: "text", ...turn, block: "b", delta: "好！" }));
    brain.socket.send(JSON.stringify({ type: "turn.finished", ...turn, outcome: "completed", reason: null }));
    await until(() => received.some((message) => message.type === "turn" && message.turn.state === "completed"), socket);
    await until(() => received.some((message) => message.type === "conversation" && message.conversation.id === watched.id && message.conversation.title === title), socket);
    const deltas = received.filter((message) => message.type === "delta").map((message) => (message.type === "delta" ? message.text : ""));
    expect(deltas).toEqual(["好！"]);
    const entries = received.filter((message) => message.type === "entry").map((message) => (message.type === "entry" ? message.entry : undefined));
    expect(entries.every((entry) => entry?.conversation === watched.id)).toBe(true);
    expect(entries.some((entry) => entry?.kind === "text" && entry.text === "你")).toBe(true);
    expect(running.conversations.detail(watched.id)?.entries.map((entry) => [entry.kind, entry.kind === "owner" ? entry.taken : null])).toEqual([
      ["owner", true],
      ["text", null],
    ]);
    expect(running.conversations.detail(watched.id)?.entries[1]).toMatchObject({ text: "你好！" });
  });

  it("publishes the global brain model to both the conversation list and unwatched sockets", async () => {
    const running = await start();
    const topic = running.conversations.create();
    const { socket, received } = await pageSocket(running);
    const brain = connect(running).link;
    const hasModel = (model: string | null, linked = true) => received.some((event) => event.type === "brain" && event.brain.model === model && event.brain.linked === linked);
    await until(() => hasModel(null), socket);
    const turn = { conversation: topic.id, turn: "model-turn" };
    brain.receive({ type: "turn.started", ...turn, provider: "gpt", model: "gpt-started", inputs: [] });
    await until(() => hasModel("gpt-started"), socket);
    brain.receive({ type: "provider.changed", ...turn, from: "gpt", to: "claude", model: "claude-fallback", reason: "quota" });
    await until(() => hasModel("claude-fallback"), socket);

    brain.receive({ type: "providers", model: "claude-actual", order: ["claude"], providers: [] });
    await until(() => hasModel("claude-actual"), socket);
    const response = await fetch(`${base(running)}/api/conversations`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
    expect(ConversationList.parse(await response.json()).brain).toEqual({ linked: true, model: "claude-actual" });
    const late = await pageSocket(running);
    await until(() => late.received.some((event) => event.type === "brain" && event.brain.model === "claude-actual"), late.socket);

    const beforeDetach = received.length;
    brain.detach();
    await until(() => received.slice(beforeDetach).some((event) => event.type === "brain" && !event.brain.linked && event.brain.model === null), socket);
    expect(running.conversations.brainStatus()).toEqual({ linked: false, model: null });
    connect(running);
    expect(running.conversations.brainStatus()).toEqual({ linked: true, model: null });
  });

  it("delivers a result as an entry the page watches and an input for the brain, and keeps it in the history for another model", async () => {
    const running = await start();
    const conversation = running.conversations.create();
    const ticket = openTicket(running, conversation.id);
    const { socket, received } = await pageSocket(running);
    const brain = await brainSocket(running);
    brain.socket.send(JSON.stringify({ type: "hello", protocol: 1, running: [] }));
    socket.send(JSON.stringify({ type: "watch", conversation: conversation.id }));
    await until(() => received.some((message) => message.type === "topic.detail"), socket);
    const id = running.conversations.deliver({
      ticket: ticket.id,
      title: { en: "Translate a notice", zh: "翻译一则通知" },
      text: "Hello, world.\n",
      files: [{ name: "notes.pdf", size: 4 }],
      prompt: `[hub] The result of writing ticket ${ticket.id} was delivered.`,
    });
    expect(id).toBe(conversation.id);
    await until(() => received.some((message) => message.type === "entry" && message.entry.kind === "delivery"), socket);
    const entry = running.conversations.entries(conversation.id).find((candidate) => candidate.kind === "delivery");
    expect(entry).toMatchObject({
      kind: "delivery",
      turn: null,
      ticket: ticket.id,
      title: { en: "Translate a notice", zh: "翻译一则通知" },
      text: "Hello, world.\n",
      files: [{ name: "notes.pdf", size: 4 }],
    });
    await new Promise<void>((resolve) => {
      const check = () => brain.received.some((message) => message.type === "input");
      if (check()) {
        resolve();
        return;
      }
      brain.socket.on("message", () => check() && resolve());
    });
    expect(brain.received.find((message) => message.type === "input")).toMatchObject({
      type: "input",
      conversation: conversation.id,
      input: { source: "hub", text: `[hub] The result of writing ticket ${ticket.id} was delivered.` },
    });
    brain.socket.send(JSON.stringify({ type: "prepare", request: "r-1", conversation: conversation.id, provider: "claude", fresh: false, exclude: [] }));
    await new Promise<void>((resolve) => {
      const check = () => brain.received.some((message) => message.type === "prepared");
      if (check()) {
        resolve();
        return;
      }
      brain.socket.on("message", () => check() && resolve());
    });
    const prepared = brain.received.find((message) => message.type === "prepared");
    expect(prepared?.type === "prepared" && prepared.history).toEqual([
      { kind: "notice", text: "任务：翻译一则通知" },
      { kind: "notice", text: expect.stringContaining(`The result of task ticket ${ticketReference(ticket)} (Translate a notice) was delivered`) },
    ]);
  });

  it("has a label for every state of a conversation and a turn", () => {
    for (const state of ConversationState.options) {
      expect(Object.hasOwn(messages, `conversation.state.${state}`), state).toBe(true);
    }
    for (const state of TurnState.options) {
      expect(Object.hasOwn(messages, `turn.state.${state}`), state).toBe(true);
    }
  });
});

describe("the topic stream", () => {
  it("migrates saved topics, histories and provider sessions with their original IDs and per-topic sequences", async () => {
    const earlier = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version < 29) });
    earlier.connection.exec(`
      INSERT INTO conversations (id, title, state, created_at, updated_at) VALUES
        ('first', 'First', 'idle', 100, 101), ('second', 'Second', 'idle', 100, 100), ('mixed', 'Mixed', 'idle', 100, 100);
      INSERT INTO turns (id, conversation_id, provider, model, state, started_at, ended_at)
        VALUES ('turn-1', 'first', 'claude', 'model', 'completed', 100, 101);
      INSERT INTO conversation_entries (id, conversation_id, seq, kind, turn_id, body, taken, created_at) VALUES
        ('one', 'first', 1, 'owner', 'turn-1', '{"text":"one"}', 1, 100),
        ('two', 'second', 1, 'owner', NULL, '{"text":"two"}', 1, 100),
        ('three', 'first', 2, 'text', 'turn-1', '{"text":"three"}', NULL, 101);
      INSERT INTO program_sessions (conversation_id, provider, session, through, updated_at)
        VALUES ('first', 'claude', 'saved-session', 2, 101);
      INSERT INTO tickets (id, form, repository, kind, title_en, title_zh, summary_en, summary_zh, state, conversation_id, created_at, updated_at) VALUES
        (1, 'task', 'owner/project', 'writing', 'Copy', '文案', 'Copy', '文案', 'pending', 'first', 100, 100),
        (2, 'task', 'Owner/Project', 'writing', 'Copy', '文案', 'Copy', '文案', 'pending', 'first', 100, 100),
        (3, 'task', 'owner/project', 'writing', 'Copy', '文案', 'Copy', '文案', 'pending', 'mixed', 100, 100),
        (4, 'task', NULL, 'writing', 'Copy', '文案', 'Copy', '文案', 'pending', 'mixed', 100, 100);
    `);
    earlier.close();
    const running = await start();
    expect(running.conversations.get("first")).toMatchObject({ title: "First", topicState: "active", repository: "Owner/Project" });
    expect(running.conversations.get("second")).toMatchObject({ repository: null });
    expect(running.conversations.get("mixed")).toMatchObject({ repository: null });
    expect(running.tickets.get(1)?.conversation).toBe("first");
    expect(running.conversations.detail("first")?.entries.map((entry) => entry.id)).toEqual(["one", "three"]);
    expect(running.conversations.stream().entries.map(({ position, entry }) => [position, entry.id, entry.seq])).toEqual([[1, "one", 1], [2, "two", 1], [3, "three", 2]]);
    const sent: HubToBrain[] = [];
    const brain = running.conversations.attach({ send: (message) => sent.push(message), close: () => undefined });
    brain.receive({ type: "hello", protocol: protocolVersion, running: [] });
    const next = running.conversations.send("first", "four");
    expect(next?.seq).toBe(3);
    brain.receive({ type: "prepare", request: "resume", conversation: "first", provider: "claude", fresh: false, exclude: [next?.id ?? ""] });
    expect(sent.at(-1)).toMatchObject({ type: "prepared", session: "saved-session", history: [] });
    expect(running.conversations.stream().entries.at(-1)).toMatchObject({ position: 4, entry: { id: next?.id } });
  });

  it("pages by stream position, filters by repository and creates a fresh topic when the brain is offline", async () => {
    const running = await start();
    const firstResponse = await streamRequest(running, "", { text: "First" });
    expect(firstResponse.status).toBe(202);
    const first = StreamEntry.parse(await firstResponse.json());
    expect(first.topic).toMatchObject({ title: "First", repository: null });
    const second = running.conversations.create();
    expect(openCodeTicket(running, second.id, "owner/project").conversation).toBe(second.id);
    const secondEntry = StreamEntry.parse(await (await streamRequest(running, "", { text: "Second", topic: second.id })).json());
    expect(secondEntry.topic).toEqual({ id: second.id, title: "Second", repository: "owner/project" });
    clock.advance(-10);
    const explicit = StreamEntry.parse(await (await streamRequest(running, "", { text: "Back to first", topic: first.topic.id })).json());
    expect(explicit.topic.id).toBe(first.topic.id);
    clock.advance(10);
    const implicit = StreamEntry.parse(await (await streamRequest(running, "", {
      text: "A separate project topic", scope: { kind: "repository", repository: "owner/project" },
    })).json());
    expect(implicit.topic).toMatchObject({ title: "A separate project topic", repository: "owner/project" });
    expect(implicit.topic.id).not.toBe(second.id);

    const latest = StreamPage.parse(await (await streamRequest(running, "?limit=2")).json());
    expect(latest.entries.map(({ position }) => position)).toEqual([3, 4]);
    expect(latest.before).toBe(3);
    const older = StreamPage.parse(await (await streamRequest(running, `?limit=2&before=${latest.before}`)).json());
    expect(older.entries.map(({ position }) => position)).toEqual([1, 2]);
    expect(older.before).toBeNull();
    const project = StreamPage.parse(await (await streamRequest(running, "?repository=OWNER%2FProject&limit=1")).json());
    expect(project.entries).toEqual([implicit]);
    expect(project.before).toBe(implicit.position);
    const olderProject = StreamPage.parse(await (await streamRequest(running, `?repository=owner%2Fproject&before=${project.before}`)).json());
    expect(olderProject.entries).toEqual([secondEntry]);
    const daily = StreamPage.parse(await (await streamRequest(running, "?repository=")).json());
    expect(daily.entries).toEqual([first, explicit]);
    expect((await streamRequest(running, "?repository=missing-owner")).status).toBe(400);
    expect((await streamRequest(running, "", { text: "Unknown", topic: "missing" })).status).toBe(404);

    running.database.connection.prepare("UPDATE conversations SET topic_state = 'archived' WHERE id = ?").run(second.id);
    expect((await streamRequest(running, "", { text: "Reopen", topic: second.id })).status).toBe(202);
    expect(running.conversations.get(second.id)?.topicState).toBe("active");
  });

  it("routes among eligible topics within scope and names a repository from topics and open tickets", async () => {
    const running = await start();
    const daily = running.conversations.create().id;
    running.conversations.send(daily, "Daily context");
    const project = openTicket(running, undefined, "owner/project").conversation!;
    const archived = openTicket(running, undefined, "owner/archive").conversation!;
    const ticketWithoutTopic = openTicket(running, undefined, "owner/tickets");
    running.database.connection.prepare("UPDATE tickets SET conversation_id = NULL WHERE id = ?").run(ticketWithoutTopic.id);
    running.database.connection.prepare("DELETE FROM conversations WHERE id = ?").run(ticketWithoutTopic.conversation);
    running.database.connection.prepare("UPDATE conversations SET topic_state = 'archived' WHERE id = ?").run(archived);
    const decisions = () => running.database.connection.prepare("SELECT scope, candidates, rule, topic, placed_in FROM routing_decisions ORDER BY rowid").all();

    const dailyReply = await running.conversations.sendToStream(undefined, "Another daily message", [], { scope: { kind: "daily" } });
    expect(dailyReply?.topic.id).toBe(daily);
    const projectReply = await running.conversations.sendToStream(undefined, "Continue", [], { scope: { kind: "repository", repository: "OWNER/Project" } });
    expect(projectReply?.topic.id).toBe(project);

    const codeReply = await running.conversations.sendToStream(undefined, "Work for owner/tickets", [], { scope: { kind: "code" } });
    expect(codeReply).toMatchObject({
      topic: { title: "Work for owner/tickets", repository: "owner/tickets" },
      entry: { text: "Work for owner/tickets" },
    });
    expect(codeReply?.entry).not.toHaveProperty("possibleMatch");
    const pending = await running.conversations.sendToStream(undefined, "Something unrelated", [], { scope: { kind: "code" } });
    expect(pending?.topic).toMatchObject({ title: "Something unrelated", repository: null, needsRepository: true });
    expect(decisions()).toEqual([
      { scope: "daily", candidates: 1, rule: "c", topic: daily, placed_in: daily },
      { scope: "repository", candidates: 1, rule: "b", topic: project, placed_in: project },
      { scope: "code", candidates: 0, rule: "d", topic: null, placed_in: codeReply?.topic.id },
      { scope: "code", candidates: 3, rule: "d", topic: null, placed_in: pending?.topic.id },
    ]);
    expect(running.conversations.stream(undefined, undefined, null).entries.map(({ topic }) => topic.id)).not.toContain(pending?.topic.id);
    expect(openTicket(running, pending?.topic.id).conversation).toBe(pending?.topic.id);
    expect(openTicket(running, daily, "owner/project").conversation).toBe(daily);
    expect(running.conversations.get(daily)?.repository).toBeNull();
  });

  it.each(["automatic", "reviewed"] as const)("reopens a topic archived an hour earlier through an %s send", async (send) => {
    const running = await start();
    const service = running.conversations;
    const { link } = connect(running);
    const topic = service.create().id;
    const text = "Prepare the release planning checklist";
    const owner = service.send(topic, text)!;
    const turn = { conversation: topic, turn: "before-archive" };
    link.receive({ type: "turn.started", ...turn, inputs: [owner.id], provider: "gpt", model: "model" });
    link.receive({ type: "turn.finished", ...turn, outcome: "completed", reason: null });
    clock.advance(2 * hour);
    service.archiveIdle();
    expect(service.get(topic)?.topicState).toBe("archived");
    clock.advance(hour);

    const scope = { kind: "daily" } as const;
    const preview = await service.previewStream({ text, attachmentNames: [], scope });
    expect(preview.proposal).toMatchObject({ decided: { topic, rule: "c" }, reopen: true });
    const sent = send === "automatic" ? await service.sendToStream(undefined, text, [], { scope })
      : await service.sendToStream(topic, text, [], { scope, proposal: preview.proposal });
    expect(sent?.topic.id).toBe(topic);
    expect(service.get(topic)?.topicState).toBe("active");
    expect(running.database.connection.prepare("SELECT archived_at FROM conversations WHERE id = ?").get(topic)).toEqual({ archived_at: null });
  });

  it("does not extend the archive window when an old topic is renamed or reopen an empty move source", async () => {
    const running = await start();
    const service = running.conversations;
    const old = service.create().id;
    const text = "Prepare the release planning checklist";
    service.send(old, text);
    service.archive(old);
    clock.advance(24 * hour + 1);
    service.rename(old, "Recently renamed");
    const source = service.create().id;
    const destination = service.create().id;
    const owner = service.send(source, text)!;
    service.move(owner.id, destination, source);
    const preview = await service.previewStream({ text, attachmentNames: [], scope: { kind: "daily" } });
    expect(preview.proposal).toMatchObject({ candidates: 1, decided: { topic: destination } });
  });

  it("joins an active repository topic at the cap in preview and on an automatic send", async () => {
    const running = await start();
    const service = running.conversations;
    const { messages } = connect(running);
    const scope = { kind: "repository", repository: "OWNER/Project" } as const;
    const create = (text: string) => service.sendToStream(undefined, text, [], { scope, newTopic: true });
    const text = "Prepare the release planning checklist";
    const archived = (await create(text))!.topic.id;
    service.archive(archived);
    const best = (await create("Release checklist for shipping"))!.topic.id;
    clock.advance(minute);
    await create("Database migration and backups");
    const recent = (await create("Typography and layout"))!.topic.id;
    await service.sendToStream(undefined, text, [], { scope: { kind: "repository", repository: "owner/unrelated" }, newTopic: true });

    const preview = await service.previewStream({ text, scope, attachmentNames: [] });
    expect(preview.proposal).toMatchObject({ repositoryCap: true, decided: { topic: best, best: archived } });
    const routed = (await service.sendToStream(undefined, text, [], { scope }))!;
    expect(routed).toMatchObject({ topic: { id: best }, entry: { placement: "router-joined" } });
    expect(messages.at(-1)).toMatchObject({ type: "input", input: { routing: { placement: "existing", repositoryCap: true } } });
    expect(service.get(archived)?.topicState).toBe("archived");
    expect(running.database.connection.prepare("SELECT repository_cap, topic, placed_in FROM routing_decisions WHERE entry = ?").get(routed.entry.id))
      .toEqual({ repository_cap: 1, topic: best, placed_in: best });
    clock.advance(minute);
    service.send(recent, "Latest activity");
    const unrelated = await service.sendToStream(undefined, "Quizzical wry foxes", [], { scope });
    expect(unrelated?.topic.id).toBe(recent);
    const explicit = await service.sendToStream(undefined, "An explicit new topic", [], { scope, newTopic: true, proposal: preview.proposal });
    expect(explicit).toMatchObject({ topic: { title: "An explicit new topic" }, entry: { placement: "owner" } });
  });

  it("uses the repository cap at placement time on overlapping automatic sends", async () => {
    const running = await start();
    const service = running.conversations;
    const scope = { kind: "repository", repository: "owner/project" } as const;
    await Promise.all(["Prepare the release", "Investigate backups", "Design the layout", "Try a new build"].map((text) => service.sendToStream(undefined, text, [], { scope })));
    expect(service.list().filter(({ repository, topicState }) => repository === scope.repository && topicState === "active")).toHaveLength(3);
    expect(running.database.connection.prepare("SELECT count(*) AS count FROM routing_decisions WHERE repository_cap = 1 AND rule = 'd'").get()).toEqual({ count: 1 });
  });

  it("hands a titled split to the best other active topic in a full repository", async () => {
    const running = await start();
    const service = running.conversations;
    const { link } = connect(running);
    const scope = { kind: "repository", repository: "owner/project" } as const;
    const routed = (await service.sendToStream(undefined, "Prepare the release planning checklist", [], { scope }))!;
    const source = routed.topic.id;
    const best = (await service.sendToStream(undefined, "Release planning checklist for shipping", [], { scope, newTopic: true }))!.topic.id;
    clock.advance(minute);
    await service.sendToStream(undefined, "Typography and layout", [], { scope, newTopic: true });
    const turn = { conversation: source, turn: "handover-at-cap" };
    link.receive({ type: "turn.started", ...turn, inputs: [routed.entry.id], provider: "gpt", model: "model" });
    expect(service.handover(source, turn.turn, { title: "A new title" })).toEqual({ ok: true, value: routed.entry.id });
    expect(service.entries(best)).toContainEqual(expect.objectContaining({ id: routed.entry.id }));
    expect(service.list()).toHaveLength(3);
    expect(running.database.connection.prepare("SELECT brain_moved_to, brain_repository_cap FROM routing_decisions WHERE entry = ?").get(routed.entry.id))
      .toEqual({ brain_moved_to: best, brain_repository_cap: 1 });
  });

  it("previews the fallback route for empty and attachment drafts without changing the database", async () => {
    const running = await start();
    const service = running.conversations;
    const topic = openTicket(running, undefined, "owner/project").conversation!;
    service.rename(topic, "Project planning");
    service.create();
    const scope = { kind: "repository", repository: "OWNER/Project" } as const;
    const changes = () => running.database.connection.prepare("SELECT total_changes() AS count").get();
    const before = changes();
    const preview = async (attachmentNames: string[]) => {
      const response = await streamRequest(running, "/preview", { scope, text: "", attachmentNames });
      expect(response.status).toBe(200);
      return StreamPreview.parse(await response.json());
    };

    expect(await preview([])).toMatchObject({
      title: "Project planning", proposal: { candidates: 1, decided: { configuration: "bigram", rule: "b", topic }, fallback: "model not configured" },
    });
    expect(await preview(["notes.txt"])).toMatchObject({
      title: null, proposal: { candidates: 1, decided: { configuration: "bigram", rule: "d", topic: null } },
    });
    expect(changes()).toEqual(before);
    expect((await streamRequest(running, "/preview", { scope, text: "", attachmentNames: [1] })).status).toBe(400);
  });

  it("sends the shown destination without rerouting and records both kinds of owner override", async () => {
    const running = await start();
    const service = running.conversations;
    const { messages } = connect(running);
    const scope = { kind: "repository", repository: "owner/project" } as const;
    const shown = openTicket(running, undefined, scope.repository).conversation!;
    const { proposal } = StreamPreview.parse(await (await streamRequest(running, "/preview", { text: "Yes", attachmentNames: [], scope })).json());
    expect(proposal.decided.topic).toBe(shown);
    clock.advance(1);
    const newer = openTicket(running, undefined, scope.repository).conversation!;
    const send = async (body: object) => {
      const response = await streamRequest(running, "", { text: "Yes\nNow", scope, ...body });
      expect(response.status).toBe(202);
      return StreamEntry.parse(await response.json());
    };
    const accepted = await send({ topic: shown, proposal });
    const changed = await send({ topic: newer, proposal });
    const opened = await send({ newTopic: true, proposal });
    const routed = await send({});
    expect(accepted).toMatchObject({ topic: { id: shown }, entry: { placement: "owner" } });
    expect(changed).toMatchObject({ topic: { id: newer }, entry: { placement: "owner" } });
    expect(opened).toMatchObject({ topic: { title: "Yes", repository: scope.repository }, entry: { placement: "owner" } });
    expect(opened.entry).not.toHaveProperty("possibleMatch");
    expect(routed).toMatchObject({ topic: { id: opened.topic.id }, entry: { placement: "router-joined" } });
    const inputs = messages.flatMap((message) => message.type === "input" ? [message.input] : []);
    expect(inputs.map(({ id }) => id)).toEqual([accepted.entry.id, changed.entry.id, opened.entry.id, routed.entry.id]);
    for (const input of inputs.slice(0, 3)) expect(input).not.toHaveProperty("routing");
    expect(inputs[3]?.routing).toEqual({ placement: "existing", rule: "b" });
    expect(running.database.connection.prepare("SELECT topic, placed_in, owner_changed, owner_placed, rule FROM routing_decisions ORDER BY rowid").all()).toEqual([
      { topic: shown, placed_in: shown, owner_changed: 0, owner_placed: 1, rule: "b" },
      { topic: shown, placed_in: newer, owner_changed: 1, owner_placed: 1, rule: "b" },
      { topic: shown, placed_in: opened.topic.id, owner_changed: 1, owner_placed: 1, rule: "b" },
      { topic: opened.topic.id, placed_in: opened.topic.id, owner_changed: 0, owner_placed: 0, rule: "b" },
    ]);
  });

  it("opens a new topic as previewed even when a matching topic becomes available before sending", async () => {
    const running = await start();
    const service = running.conversations;
    const { messages } = connect(running);
    const scope = { kind: "code" } as const;
    const { proposal } = await service.previewStream({ text: "Continue", attachmentNames: [], scope });
    expect(proposal.decided.topic).toBeNull();
    const existing = openTicket(running, undefined, "owner/project").conversation!;
    const response = await streamRequest(running, "", { text: "Continue", newTopic: true, proposal, scope });
    expect(response.status).toBe(202);
    const opened = StreamEntry.parse(await response.json());
    expect(opened.topic.id).not.toBe(existing);
    expect(opened).toMatchObject({ topic: { title: "Continue", repository: null, needsRepository: true }, entry: { placement: "owner" } });
    expect(messages.at(-1)).toMatchObject({ type: "input", input: { id: opened.entry.id } });
    expect(messages.at(-1)).not.toHaveProperty("input.routing");
    expect(running.database.connection.prepare("SELECT topic, placed_in, owner_changed, owner_placed FROM routing_decisions").get())
      .toEqual({ topic: null, placed_in: opened.topic.id, owner_changed: 0, owner_placed: 1 });
  });

  it.each(["archived", "merged"] as const)("refuses a shown destination that was %s without recording or placing the message", async (state) => {
    const running = await start();
    const service = running.conversations;
    const replacement = service.create().id;
    const shown = service.create().id;
    const scope = { kind: "daily" } as const;
    const request = { text: "Yes", attachmentNames: [], scope };
    const { proposal } = await service.previewStream(request);
    expect(proposal.decided.topic).toBe(shown);
    expect(state === "archived" ? service.archive(shown).ok : service.merge(shown, replacement).ok).toBe(true);
    const response = await streamRequest(running, "", { text: request.text, topic: shown, proposal, scope });
    expect(response.status).toBe(404);
    expect(service.stream().entries).toEqual([]);
    expect(running.database.connection.prepare("SELECT * FROM routing_decisions").all()).toEqual([]);
    expect((await service.previewStream(request)).proposal.decided.topic).toBe(replacement);
  });

  it("recovers a message recorded before routing completed", async () => {
    const first = await start();
    first.database.connection.prepare("INSERT INTO pending_topic_inputs (id, body, created_at) VALUES (?, ?, ?)").run(
      "pending", JSON.stringify({ message: "Saved before restart", attachments: [], scope: { kind: "code" } }), clock.now(),
    );
    await first.close();
    const running = await start();
    expect(running.conversations.stream().entries).toMatchObject([
      { topic: { title: "Saved before restart", needsRepository: true }, entry: { id: "pending", text: "Saved before restart", taken: false } },
    ]);
    expect(running.database.connection.prepare("SELECT * FROM pending_topic_inputs").all()).toEqual([]);
  });

  it("places a repeated send once, answers each repeat with the same entry, and refuses its id with other content", async () => {
    const running = await start();
    const service = running.conversations;
    const { messages } = connect(running);
    const topic = service.create().id;
    const other = service.create().id;
    const headers = { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json" };
    const post = (path: string, body: object) => fetch(`${base(running)}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    const twice = async (path: string, body: object) => {
      const answers = [await post(path, body), await post(path, body)];
      expect(answers.map(({ status }) => status)).toEqual([202, 202]);
      const [first, second] = await Promise.all(answers.map((answer) => answer.json()));
      expect(second).toEqual(first);
      return first as unknown;
    };
    const routed = randomUUID();
    const direct = randomUUID();
    const messagePath = `/api/conversations/${topic}/messages`;
    expect(StreamEntry.parse(await twice("/api/stream", { id: routed, text: "Hello" })).entry).toMatchObject({ id: routed, text: "Hello" });
    expect(EntryResponse.parse(await twice(messagePath, { id: direct, text: "Direct" })).entry)
      .toMatchObject({ id: direct, conversation: topic, text: "Direct" });
    const quoted = randomUUID();
    expect(StreamEntry.parse(await twice("/api/stream", { id: quoted, text: "Quoting", quotedMessage: direct })).entry).toMatchObject({ id: quoted, conversation: topic, quotedMessage: direct });
    service.tell(null, "A notice", "prompt");
    const notice = String(running.database.connection.prepare("SELECT id FROM conversation_entries WHERE kind = 'notice'").get()?.["id"]);
    for (const [path, body] of [
      [messagePath, { id: direct, text: "Changed" }],
      [messagePath, { id: direct, text: "Direct", quotedMessage: routed }],
      [`/api/conversations/${other}/messages`, { id: direct, text: "Direct" }],
      ["/api/stream", { id: direct, text: "Direct", topic: other }],
      ["/api/stream", { id: quoted, text: "Quoting" }],
      ["/api/stream", { id: routed, text: "Hello", quotedMessage: direct }],
      ["/api/stream", { id: notice, text: "A notice" }],
    ] as const) {
      expect((await post(path, body)).status).toBe(409);
    }
    for (const id of ["pending", routed.toUpperCase(), "00000000-0000-0000-0000-000000000000"]) {
      expect((await post("/api/stream", { id, text: "Hello" })).status).toBe(400);
    }
    const placed: string[] = [routed, direct, quoted];
    expect(running.database.connection.prepare(`SELECT id FROM conversation_entries WHERE kind = 'owner' ORDER BY stream_seq`).all().map(({ id }) => id)).toEqual(placed);
    expect(messages.flatMap((message) => message.type === "input" && placed.includes(message.input.id) ? [message.input.id] : [])).toEqual(placed);
  });

  it("answers a send repeated after a restart with the entry placed from its pending input", async () => {
    const first = await start();
    const id = randomUUID();
    first.database.connection.prepare("INSERT INTO pending_topic_inputs (id, body, created_at) VALUES (?, ?, ?)").run(
      id, JSON.stringify({ message: "Saved before restart", attachments: [], scope: { kind: "daily" } }), clock.now(),
    );
    await first.close();
    const running = await start();
    const again = await streamRequest(running, "", { id, text: "Saved before restart" });
    expect(again.status).toBe(202);
    expect(StreamEntry.parse(await again.json()).entry).toMatchObject({ id, text: "Saved before restart" });
    expect(running.conversations.stream().entries.map(({ entry }) => entry.id)).toEqual([id]);
    expect((await streamRequest(running, "", { id, text: "Something else" })).status).toBe(409);
  });

  it("watches all topics together, replays by global cursor and continues with deltas", async () => {
    const running = await start();
    const first = running.conversations.create().id;
    const second = running.conversations.create().id;
    running.conversations.send(first, "First");
    running.conversations.send(second, "Second");
    const { socket, received } = await pageSocket(running);
    socket.send(JSON.stringify({ type: "watch.stream" }));
    await until(() => received.some(({ type }) => type === "stream.page"), socket);
    expect(received.find(({ type }) => type === "stream.page")).toMatchObject({
      entries: [{ position: 1, topic: { id: first, title: "First" } }, { position: 2, topic: { id: second, title: "Second" } }],
    });
    const brain = running.conversations.attach({ send: () => undefined, close: () => undefined });
    brain.receive({ type: "hello", protocol: protocolVersion, running: [] });
    for (const conversation of [second, first]) {
      const turn = `turn-${conversation}`;
      brain.receive({ type: "turn.started", conversation, turn, provider: "claude", model: "model", inputs: [] });
      brain.receive({ type: "text", conversation, turn, block: "reply", delta: "Part one. " });
      brain.receive({ type: "text", conversation, turn, block: "reply", delta: "Part two." });
    }
    await until(() => received.filter(({ type }) => type === "delta").length === 2, socket);
    const live = received.filter((message) => message.type === "stream.entry");
    expect(live.map(({ position, topic }) => [position, topic.id])).toEqual([[3, second], [4, first]]);
    expect(received.filter((message) => message.type === "delta").map(({ conversation }) => conversation)).toEqual([second, first]);

    const resumed = await pageSocket(running);
    resumed.socket.send(JSON.stringify({ type: "watch.stream", after: 3 }));
    await until(() => resumed.received.some(({ type }) => type === "stream.entry"), resumed.socket);
    expect(resumed.received.filter((message) => message.type === "stream.entry")).toMatchObject([
      { position: 4, topic: { id: first }, entry: { text: "Part one. Part two." } },
    ]);
    expect(resumed.received.find(({ type }) => type === "turn")).toMatchObject({ turn: { conversation: first } });
  });

  it("pages and replays each subscription in its own scope, including a turn with no visible text yet", async () => {
    const running = await start();
    const daily = running.conversations.create().id;
    const project = openTicket(running, undefined, "owner/project").conversation!;
    const other = openTicket(running, undefined, "owner/other").conversation!;
    running.conversations.send(daily, "Earlier daily message");
    for (let index = 0; index < 52; index += 1) {
      running.conversations.send(project, `Repository message ${index}`);
    }
    running.conversations.send(other, "Other repository");
    const pending = await running.conversations.sendToStream(undefined, "Choose a repository", [], { scope: { kind: "code" } });
    const brain = running.conversations.attach({ send: () => undefined, close: () => undefined });
    brain.receive({ type: "hello", protocol: protocolVersion, running: [] });
    brain.receive({ type: "turn.started", conversation: project, turn: "working", provider: "claude", model: "model", inputs: [] });

    const { socket, received } = await pageSocket(running);
    socket.send(JSON.stringify({ type: "watch.stream", scope: { kind: "daily" }, subscription: 1 }));
    await until(() => received.some(({ type }) => type === "stream.page"), socket);
    expect(received.at(-1)).toMatchObject({
      type: "stream.page", subscription: 1, before: null, turns: [], entries: [{ topic: { id: daily } }],
    });
    socket.send(JSON.stringify({ type: "watch.stream", scope: { kind: "repository", repository: "OWNER/Project" }, subscription: 2 }));
    await until(() => received.some((message) => message.type === "stream.page" && message.subscription === 2), socket);
    const projectPage = received.find((message) => message.type === "stream.page" && message.subscription === 2);
    expect(projectPage?.type === "stream.page" && projectPage.entries).toHaveLength(50);
    expect(projectPage).toMatchObject({ before: 4, turns: [{ id: "working", conversation: project }] });

    socket.send(JSON.stringify({ type: "read.stream", before: 4 }));
    await until(() => received.filter((message) => message.type === "stream.page" && message.subscription === 2).length === 2, socket);
    expect(received.at(-1)).toMatchObject({
      type: "stream.page", subscription: 2, before: null, entries: [{ position: 2, topic: { id: project } }, { position: 3, topic: { id: project } }],
    });

    socket.send(JSON.stringify({ type: "watch.stream", after: 53, scope: { kind: "code" }, subscription: 3 }));
    await until(() => received.some((message) => message.type === "stream.page" && message.subscription === 3), socket);
    expect(received.at(-1)).toMatchObject({
      type: "stream.page", subscription: 3, resumed: true, entries: [{ topic: { id: other } }, { topic: { id: pending?.topic.id } }],
    });
    running.conversations.send(daily, "New daily message");
    running.conversations.send(project, "New project message");
    await until(() => received.some((message) => message.type === "stream.entry" && message.subscription === 3), socket);
    expect(received.flatMap((message) => message.type === "stream.entry" && message.subscription === 3 ? [message.topic.id] : []))
      .toEqual([project]);
  });

  it("persists topic ownership for old tickets and repairs, and routes new-model notices into one System topic", async () => {
    const running = await start();
    const topic = running.conversations.create("Project", false, { kind: "repository", repository: "owner/project" });
    const original = openTicket(running, topic.id, "owner/project");
    const unrelated = running.conversations.create();
    const conflicting = openTicket(running, topic.id, "owner/other");
    expect(original.conversation).toBe(topic.id);
    expect(conflicting).toMatchObject({ conversation: topic.id, repository: "owner/other" });
    expect(running.conversations.get(topic.id)?.repository).toBe("owner/project");
    running.conversations.tell(conflicting.id, "Cross-repository notice", "[hub] Cross-repository notice");
    const stream = (repository: string) => running.conversations.stream(undefined, undefined, repository).entries;
    expect(stream("owner/project")).toContainEqual(expect.objectContaining({ topic: expect.objectContaining({ id: topic.id }), entry: expect.objectContaining({ text: "Cross-repository notice" }) }));
    expect(stream("owner/other")).toEqual([]);
    expect(running.conversations.tell(original.id, "Ticket notice", "[hub] Ticket notice")).toBe(topic.id);
    expect(running.conversations.entries(unrelated.id)).toEqual([]);

    running.database.connection.prepare("UPDATE tickets SET conversation_id = NULL WHERE id = ?").run(original.id);
    const assigned = running.conversations.tell(original.id, "Legacy notice", "[hub] Legacy notice");
    expect(running.tickets.get(original.id)?.conversation).toBe(assigned);
    expect(running.conversations.get(assigned)).toMatchObject({ title: original.title.zh, repository: original.repository });
    expect(running.conversations.tell(original.id, "Another notice", "[hub] Another notice")).toBe(assigned);
    running.tickets.stop(original.id, { en: "Stopped", zh: "停止" });
    expect(running.tickets.repair(original.id, "owner", "Carry on")).toMatchObject({ ok: true, ticket: { conversation: assigned } });

    const report = (model: string) => MachineReport.parse({
      hostname: "pc", platform: "darwin", release: "", arch: "", user: "", slots: { total: 1, free: 1 },
      programs: [{ id: "codex", installed: true, path: "codex", version: "1.0.0", models: [{ id: model, efforts: ["high"] }], source: "program", problem: null }],
    });
    const runnerFor = (name: string, model: string) => {
      running.machines.add({ name, accessClientId: `${name}.access` });
      const machine = running.machines.get(name);
      if (machine === undefined) {
        throw new Error("Missing test machine");
      }
      running.runners.attach(machine, { send: () => undefined, close: () => undefined }).receive({
        type: "hello", protocol: protocolVersion, machine: report(model), works: [],
      });
    };
    runnerFor("pc", "old");
    expect(running.conversations.list().some(({ title }) => title === "System")).toBe(false);
    runnerFor("mac", "new");
    runnerFor("studio", "newer");
    const systems = running.conversations.list().filter(({ title }) => title === "System");
    expect(systems).toMatchObject([{ repository: null }]);
    expect(systems).toHaveLength(1);
    expect(running.conversations.entries(systems[0]?.id ?? "")).toMatchObject([
      { kind: "notice", text: expect.stringContaining("new") },
      { kind: "notice", text: expect.stringContaining("newer") },
    ]);
  });
});

describe("topic titles", () => {
  it("protects existing titles even when they match the opening message of a routed topic", async () => {
    const earlier = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version <= 38) });
    earlier.connection.exec(`
      INSERT INTO conversations (id, title, state, created_at, updated_at) VALUES
        ('existing', 'Opening line', 'idle', 100, 100), ('empty', '', 'idle', 100, 100);
      INSERT INTO conversation_entries (id, conversation_id, seq, kind, body, prompt, taken, created_at, stream_seq) VALUES
        ('opening', 'existing', 1, 'owner', '{"text":"Opening line"}', 'Opening line', 0, 100, 1);
      INSERT INTO routing_decisions (entry, decided_at, scope, candidates, configuration, rule, placed_in, owner_placed) VALUES
        ('opening', 100, 'daily', 0, 'bigram', 'd', 'existing', 0);
    `);
    earlier.close();
    const running = await start();
    const { conversations, database } = running;
    expect(database.connection.prepare("SELECT id, title_origin FROM conversations ORDER BY id").all()).toEqual([
      { id: "empty", title_origin: "automatic" }, { id: "existing", title_origin: "owner" },
    ]);
    const { link, messages } = connect(running);
    link.receive({ type: "turn.started", conversation: "existing", turn: "legacy", inputs: ["opening"], provider: "gpt", model: "model" });
    link.receive({ type: "prepare", request: "legacy", conversation: "existing", provider: "gpt", exclude: ["opening"], fresh: false });
    expect(messages.at(-1)).toMatchObject({ type: "prepared" });
    expect(messages.at(-1)).not.toHaveProperty("automaticTitle");
    expect(conversations.proposeTitle("existing", "legacy", "Other title")).toBe(false);
    expect(conversations.get("existing")?.title).toBe("Opening line");
  });

  it("tracks the origin of titles across topic creation paths", async () => {
    const running = await start();
    const service = running.conversations;
    const origin = (id: string) => running.database.connection.prepare("SELECT title_origin FROM conversations WHERE id = ?").get(id)?.["title_origin"];
    const routed = (await service.sendToStream(undefined, "Opening line\nSecond line", []))!;
    expect(routed.topic.title).toBe("Opening line");
    expect(origin(routed.topic.id)).toBe("automatic");
    const explicit = (await service.sendToStream(undefined, "Explicit topic", [], { newTopic: true }))!;
    expect(origin(explicit.topic.id)).toBe("automatic");
    const split = service.move(routed.entry.id, null);
    expect(split.ok && origin(split.value)).toBe("automatic");
    const direct = service.create();
    service.send(direct.id, "Direct message");
    expect(origin(direct.id)).toBe("automatic");
    const ticket = openTicket(running);
    expect(origin(running.tickets.topic(ticket.id))).toBe("owner");
    expect(origin(service.tell(null, "System notice", "System prompt"))).toBe("owner");
  });

  it.each(["failed", "interrupted"] as const)("discards the proposed title when the turn is %s and asks in the next turn", async (outcome) => {
    const running = await start();
    const { link, messages } = connect(running);
    const service = running.conversations;
    const first = (await service.sendToStream(undefined, "Opening line", []))!;
    const conversation = first.topic.id;
    link.receive({ type: "turn.started", conversation, turn: "first", inputs: [first.entry.id], provider: "gpt", model: "model" });
    expect(service.proposeTitle(conversation, "first", "Discard this title")).toBe(true);
    link.receive({ type: "turn.finished", conversation, turn: "first", outcome, reason: null });
    const next = service.send(conversation, "Try again")!;
    link.receive({ type: "turn.started", conversation, turn: "second", inputs: [next.id], provider: "gpt", model: "model" });
    link.receive({ type: "prepare", request: "second", conversation, provider: "gpt", exclude: [next.id], fresh: false });
    expect(messages.at(-1)).toMatchObject({ type: "prepared", automaticTitle: true });
    link.receive({ type: "turn.finished", conversation, turn: "second", outcome: "completed", reason: null });
    expect(service.get(conversation)?.title).toBe("Opening line");
  });
});

describe("topic context", () => {
  function connected(running: Hub) {
    const sent: HubToBrain[] = [];
    const link = running.conversations.attach({ send: (message) => sent.push(message), close: () => undefined });
    link.receive({ type: "hello", protocol: protocolVersion, running: [] });
    const prepare = (conversation: string, snapshot: boolean, exclude: string[] = []) => {
      link.receive({ type: "prepare", request: "seed", conversation, provider: "gpt", exclude, fresh: false, seed: snapshot });
      const result = sent.at(-1);
      if (result?.type !== "prepared") {
        throw new Error("The hub did not prepare the topic.");
      }
      return result;
    };
    const finish = (conversation: string, turn: string, input: string, answer: string) => {
      link.receive({ type: "turn.started", conversation, turn, inputs: [input], provider: "gpt", model: "model" });
      link.receive({ type: "text", conversation, turn, block: "answer", delta: answer });
      link.receive({ type: "turn.finished", conversation, turn, outcome: "completed", reason: null });
    };
    return { link, sent, prepare, finish };
  }

  async function readBoard(running: Hub) {
    let text = "";
    for (let offset: number | null = 0; offset !== null;) {
      const reply = await requestBrainTool(running, "read_topic_board", { offset, length: 200 });
      expect(reply.isError).toBe(false);
      const page = JSON.parse(reply.text) as { text: string; nextOffset: number | null };
      text += page.text;
      offset = page.nextOffset;
    }
    return (JSON.parse(text) as { id: string }[]).map(({ id }) => id);
  }

  it("seeds only active and recently archived or merged topics and counts the rest", async () => {
    const running = await start();
    const service = running.conversations;
    const { link, sent, prepare, finish } = connected(running);
    const db = running.database.connection;
    const day = 24 * hour;
    const talk = (title: string) => {
      const id = service.create(title).id;
      const message = service.send(id, title);
      finish(id, `turn-${title}`, message?.id ?? "", "Done.");
      return id;
    };
    const archive = (id: string) => expect(service.archive(id).ok).toBe(true);
    const merge = (source: string, destination: string) => {
      expect(service.merge(source, destination).ok).toBe(true);
      const id = sent.findLast((message) => message.type === "topic.gates")?.pending[0]?.merge ?? "";
      link.receive({ type: "topic.paused", conversation: source, merge: id });
      link.receive({ type: "topic.paused", conversation: destination, merge: id });
      expect(db.prepare("SELECT merged_into FROM conversations WHERE id = ?").get(source)).toEqual({ merged_into: destination });
    };
    const reader = talk("Reader");
    const longArchived = talk("Long archived");
    const longMerged = talk("Long merged");
    const revived = talk("Archived long ago and merged now");
    archive(longArchived);
    archive(revived);
    merge(longMerged, reader);
    clock.advance(1);
    const recentlyArchived = talk("Archived at the limit");
    archive(recentlyArchived);
    clock.advance(7 * day);
    merge(revived, reader);
    const active = talk("Active");
    const unused = service.create("Active and unused").id;
    const shell = service.create("Empty shell").id;
    service.writePromptNotice("moved-away", shell, "This message moved elsewhere.");
    archive(shell);
    const inbox = service.create("Inbox alert").id;
    service.writePromptNotice("alert", inbox, "The disk is nearly full.", undefined, "monitor");
    archive(inbox);
    const ticketed = service.create("Ticket only").id;
    openTicket(running, ticketed);
    db.prepare("UPDATE conversations SET topic_state = 'archived', updated_at = ? WHERE id = ?").run(clock.now(), ticketed);
    expect(service.rename(longArchived, "Changed last").ok).toBe(true);

    const listed = [reader, recentlyArchived, revived, active, unused, inbox, ticketed];
    const request = service.send(reader, "Read the board");
    const snapshot = prepare(reader, true);
    expect(snapshot.board?.map(({ id }) => id).sort()).toEqual([...listed].sort());
    expect(snapshot.seed?.boardOmitted).toBe(2);
    expect((await readBoard(running)).sort()).toEqual([...listed, longArchived, longMerged].sort());

    link.receive({ type: "session", conversation: reader, provider: "gpt", session: "saved" });
    finish(reader, "read", request?.id ?? "", "Read.");
    expect(prepare(reader, false).board?.map(({ id }) => id)).toEqual([reader]);
  });

  it("keeps the empty shell a handover leaves behind off the seed board and read_topic_board", async () => {
    const running = await start();
    const service = running.conversations;
    const { link, prepare } = connected(running);
    const routed = (await service.sendToStream(undefined, "Please carry this whole sentence over to the other topic", []))!;
    const source = routed.topic.id;
    const destination = service.create("Destination").id;
    const turn = { conversation: source, turn: "handover-turn" };
    link.receive({ type: "turn.started", ...turn, inputs: [routed.entry.id], provider: "gpt", model: "model" });
    link.receive({ type: "tool.started", ...turn, call: "handover", name: "handover", input: "{}" });
    expect(service.handover(source, turn.turn, destination, routed.entry.id).ok).toBe(true);
    link.receive({ type: "turn.finished", ...turn, outcome: "interrupted", reason: null });
    expect(service.get(source)).toMatchObject({ topicState: "archived", title: "Please carry this whole sentence over to the other topic" });

    const snapshot = prepare(destination, true);
    expect(snapshot.board?.map(({ id }) => id)).toEqual([destination]);
    expect(snapshot.seed?.boardOmitted).toBe(0);
    expect(await readBoard(running)).toEqual([destination]);
  });

  it("replays legacy placements without allowing an automatic handover of ambiguous input", async () => {
    const earlier = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version <= 37) });
    earlier.connection.exec(`
      INSERT INTO conversations (id, title, state, created_at, updated_at) VALUES
        ('source', 'Source', 'idle', 100, 100), ('target', 'Target', 'idle', 100, 100);
      INSERT INTO conversation_entries (id, conversation_id, seq, kind, body, prompt, taken, created_at, stream_seq) VALUES
        ('ambiguous', 'source', 1, 'owner', '{"text":"Pending request"}', 'Pending request', 0, 100, 1),
        ('changed', 'source', 2, 'owner', '{"text":"Explicit override"}', 'Explicit override', 0, 100, 2);
      INSERT INTO routing_decisions (entry, decided_at, scope, candidates, configuration, rule, topic, placed_in, owner_changed) VALUES
        ('ambiguous', 100, 'daily', 2, 'bigram', 'b', 'source', 'source', 0),
        ('changed', 100, 'daily', 2, 'bigram', 'b', 'target', 'source', 1);
    `);
    earlier.close();
    const running = await start();
    const { link, messages } = connect(running);
    const inputs = messages.flatMap((message) => message.type === "input" ? [message.input] : []);
    expect(inputs.map(({ id }) => id)).toEqual(["ambiguous", "changed"]);
    for (const input of inputs) expect(input).not.toHaveProperty("routing");
    expect(running.conversations.entries("source")).toMatchObject([
      { id: "ambiguous", placement: "router-joined" }, { id: "changed", placement: "owner" },
    ]);
    link.receive({ type: "turn.started", conversation: "source", turn: "legacy", inputs: ["ambiguous"], provider: "gpt", model: "model" });
    expect(running.conversations.handover("source", "legacy", "target")).toEqual({ ok: false, error: "conflict" });
    expect(running.database.connection.prepare("SELECT owner_placed FROM routing_decisions ORDER BY rowid").all())
      .toEqual([{ owner_placed: null }, { owner_placed: 1 }]);
  });

  it("hands a ticket question from a local project to the ticket topic and leaves a repository-only notice", async () => {
    const running = await start();
    const service = running.conversations;
    const scope = { kind: "repository", repository: "local:met" } as const;
    const source = service.create("Flows", false, scope).id;
    const ticket = openTicket(running, undefined, "owner/store");
    const destination = ticket.conversation!;
    service.archive(destination);
    const { link, messages } = connect(running);
    const project = await pageSocket(running);
    const all = await pageSocket(running);
    for (const [watch, subscriptionScope] of [[project, scope], [all, { kind: "code" }]] as const) {
      watch.socket.send(JSON.stringify({ type: "watch.stream", scope: subscriptionScope }));
      await until(() => watch.received.some(({ type }) => type === "stream.page"), watch.socket);
    }
    const aside = service.send(source, "Use the same wording as the other project in our flow.")!;
    const request = service.send(source, `Is ticket ${ticketReference(ticket)} still verifying?`)!;
    const turn = { conversation: source, turn: "ask-about-ticket" };
    link.receive({ type: "turn.started", ...turn, inputs: [aside.id, request.id], provider: "gpt", model: "model" });
    expect(service.handover(source, turn.turn, destination, aside.id)).toEqual({ ok: false, error: "conflict" });
    expect(service.handover(source, turn.turn, service.create("Other flow", false, scope).id)).toEqual({ ok: false, error: "conflict" });
    expect(service.handover(source, turn.turn, service.create("Daily").id)).toEqual({ ok: false, error: "conflict" });
    expect((await requestBrainTool(running, "read_ticket", { ticket: ticketReference(ticket) }, turn)).text).toContain(destination);
    expect((await requestBrainTool(running, "handover", { destination }, turn)).isError).toBe(false);
    expect(service.get(destination)?.topicState).toBe("active");
    const notice = service.entries(source).find((entry) => entry.kind === "notice")!;
    expect(notice).toMatchObject({ destination, destinationRepository: ticket.repository, text: expect.stringContaining("owner/store") });
    expect(service.entries(source).filter(({ kind }) => kind === "owner")).toEqual([expect.objectContaining({ id: aside.id })]);
    link.receive({ type: "turn.finished", ...turn, outcome: "interrupted", reason: null });
    link.receive({ type: "input.withdrawn", conversation: source, input: request.id });
    const delivered = messages.at(-1);
    expect(delivered).toMatchObject({ type: "input", conversation: destination, input: { entry: request.id, text: request.text } });
    if (delivered?.type !== "input") throw new Error("Expected delivery to the ticket topic");
    const reply = { conversation: destination, turn: "answer-ticket-question" };
    link.receive({ type: "turn.started", ...reply, inputs: [delivered.input.id], provider: "gpt", model: "model" });
    expect(service.handover(destination, reply.turn, source)).toEqual({ ok: false, error: "conflict" });
    link.receive({ type: "text", ...reply, block: "answer", delta: "Verification is in progress." });
    link.receive({ type: "turn.finished", ...reply, outcome: "completed", reason: null });
    await until(() => all.received.some((event) => event.type === "stream.entry" && event.entry.kind === "text" && event.topic.id === destination), all.socket);
    await until(() => project.received.some((event) => event.type === "stream.entry" && event.entry.id === notice.id), project.socket);
    expect(all.received.some((event) => event.type === "stream.entry" && event.entry.id === notice.id)).toBe(false);
    for (const page of [service.stream(undefined, 1, scope), service.streamAfter(0, scope)]) {
      expect(page.entries.map(({ entry }) => entry.id)).toContain(notice.id);
    }
    for (const aggregate of [undefined, { kind: "code" }] as const) {
      for (const page of [service.stream(undefined, undefined, aggregate), service.streamAfter(0, aggregate)]) {
        expect(page.entries.map(({ entry }) => entry.id)).not.toContain(notice.id);
        expect(page.entries.find(({ entry }) => entry.id === request.id)?.topic.id).toBe(destination);
      }
    }
    expect(service.move(request.id, source, destination)).toEqual({ ok: true, value: source });
    expect(running.database.connection.prepare("SELECT * FROM routing_decisions WHERE entry = ?").get(request.id)).toMatchObject({
      placed_in: source, owner_placed: 1, rule: null, configuration: null,
      brain_moved_to: destination, brain_moved_at: clock.now(), moved_to: source, brain_overridden: 1,
    });
  });

  it("sends the routing rule and a clipped candidate summary on first delivery and reconnect", async () => {
    const running = await start();
    const service = running.conversations;
    const { link, messages } = connect(running);
    const opened = (await service.sendToStream(undefined, "Initial topic", []))!;
    expect(messages.at(-1)).toMatchObject({ type: "input", input: { routing: { placement: "new", rule: "d" } } });
    expect(messages.at(-1)).not.toHaveProperty("input.routing.candidate");

    const topic = opened.topic.id;
    const first = service.send(topic, "Planning the release " + "🚀".repeat(170))!;
    const turn = { conversation: topic, turn: "summary-turn" };
    link.receive({ type: "turn.started", ...turn, inputs: [opened.entry.id, first.id], provider: "gpt", model: "model" });
    link.receive({ type: "text", ...turn, block: "answer", delta: "Confirmed " + "🌱".repeat(175) });
    link.receive({ type: "turn.finished", ...turn, outcome: "completed", reason: null });
    const second = service.send(topic, "Continue the release planning " + "🚀".repeat(170))!;
    const next = { conversation: topic, turn: "second-summary-turn" };
    link.receive({ type: "turn.started", ...next, inputs: [second.id], provider: "gpt", model: "model" });
    link.receive({ type: "text", ...next, block: "answer", delta: "Checklist " + "🌱".repeat(175) });
    link.receive({ type: "turn.finished", ...next, outcome: "completed", reason: null });

    const split = (await service.sendToStream(undefined, "Something entirely different", []))!;
    expect(split.entry).toMatchObject({ possibleMatch: topic });
    const delivered = messages.at(-1);
    expect(delivered).toMatchObject({
      type: "input", conversation: split.topic.id,
      input: { id: split.entry.id, routing: { placement: "new", rule: "d", candidate: { id: topic, title: "Initial topic" } } },
    });
    const routing = delivered?.type === "input" ? delivered.input.routing : undefined;
    const summary = routing?.placement === "new" ? routing.candidate?.summary ?? "" : "";
    const full = service.topics.summary(topic).replace(/\s+/gu, " ").trim();
    expect(summary).toBe([...full].slice(0, 319).join("") + "…");
    expect([...summary]).toHaveLength(320);
    const reconnected = connect(running);
    expect(reconnected.messages).toContainEqual(delivered);
    const splitTurn = { conversation: split.topic.id, turn: "split" };
    reconnected.link.receive({ type: "turn.started", ...splitTurn, inputs: [split.entry.id], provider: "gpt", model: "model" });
    expect(service.handover(split.topic.id, splitTurn.turn, topic)).toEqual({ ok: true, value: split.entry.id });
    expect(reconnected.messages.at(-1)).toEqual({ type: "input.withdraw", conversation: split.topic.id, input: split.entry.id });
    reconnected.link.receive({ type: "turn.finished", ...splitTurn, outcome: "interrupted", reason: null });
    reconnected.link.receive({ type: "input.withdrawn", conversation: split.topic.id, input: split.entry.id });
    expect(reconnected.messages.at(-1)).toMatchObject({ type: "input", conversation: topic, input: { entry: split.entry.id } });
    expect(reconnected.messages.at(-1)).not.toHaveProperty("input.routing");
  });

  it("seeds complete turns through 50, then the older summary and the newest 50 turns", async () => {
    const running = await start();
    const topic = running.conversations.create().id;
    const other = running.conversations.create().id;
    const own = openTicket(running, topic);
    const foreign = openTicket(running, other);
    const { link, prepare, finish } = connected(running);
    for (let index = 1; index <= 51; index += 1) {
      const entry = running.conversations.send(topic, `Request ${index}`);
      finish(topic, `turn-${index}`, entry?.id ?? "", `Result ${index}`);
      if (index === 50) {
        const result = prepare(topic, true).seed;
        expect(result).toMatchObject({ summary: "", olderTurns: 0 });
        expect(result?.turns).toHaveLength(50);
        expect(result?.turns[0]).toMatchObject([{ text: "任务：翻译一则通知" }, { text: "Request 1" }, { text: "Result 1" }]);
      }
    }
    const current = running.conversations.send(topic, "Current request");
    running.conversations.send(topic, "Still waiting");
    link.receive({ type: "turn.started", conversation: topic, turn: "current", provider: "gpt", model: "model", inputs: [current?.id ?? ""] });
    const result = prepare(topic, true, [current?.id ?? ""]).seed;
    expect(result?.olderTurns).toBe(1);
    expect(result?.summary).toContain("Request 1 — Result 1");
    expect(result?.turns).toHaveLength(50);
    expect(result?.turns[0]).toMatchObject([{ text: "Request 2" }, { text: "Result 2" }]);
    expect(result?.turns.at(-1)).toMatchObject([{ text: "Request 51" }, { text: "Result 51" }]);
    expect(result?.tickets).toEqual([{ own: true, line: expect.stringContaining(`ticket ${ticketReference(own)} `) }, { own: false, line: expect.stringContaining(`ticket ${ticketReference(foreign)} `) }]);
  });

  it("gives a saved session only the turns, notices and tickets it has not seen", async () => {
    const running = await start();
    const db = running.database.connection;
    const topic = running.conversations.create().id;
    const own = openTicket(running, topic);
    const foreign = openTicket(running);
    const { link, prepare } = connected(running);
    const texts = (prepared: ReturnType<typeof prepare>) => prepared.changes?.turns.flat().map((item) => "text" in item ? item.text : item.name);
    const begin = (turn: string, provider: "gpt" | "claude", input: string) =>
      link.receive({ type: "turn.started", conversation: topic, turn, provider, model: "model", inputs: [input] });
    const end = (turn: string, answer: string, applied = true) => {
      link.receive({ type: "text", conversation: topic, turn, block: "answer", delta: answer });
      link.receive({ type: "turn.finished", conversation: topic, turn, outcome: applied ? "completed" : "interrupted", reason: null, applied });
    };
    const notice = (id: string, hidden: number) => db.prepare(`INSERT INTO conversation_entries (id, conversation_id, seq, kind, body, created_at, hidden, stream_seq)
      VALUES (?, ?, (SELECT max(seq) + 1 FROM conversation_entries WHERE conversation_id = ?), 'notice', ?, 1, ?, (SELECT max(stream_seq) + 1 FROM conversation_entries))`)
      .run(id, topic, topic, JSON.stringify({ text: id }), hidden);

    const first = running.conversations.send(topic, "First request")!;
    begin("one", "gpt", first.id);
    const opening = prepare(topic, false, [first.id]);
    expect(opening.seed?.tickets).toHaveLength(2);
    expect(opening).not.toHaveProperty("changes");
    link.receive({ type: "session", conversation: topic, provider: "gpt", session: "saved" });
    const queued = running.conversations.send(topic, "Queued request")!;
    notice("Posted during the first turn", 0);
    notice("Hidden notice", 1);
    end("one", "First answer");

    const unchanged = prepare(topic, false, [queued.id]);
    expect(unchanged).toMatchObject({ session: "saved", history: [], memory: null, changes: { summary: "", olderTurns: 0, tickets: [] } });
    expect(unchanged).not.toHaveProperty("seed");
    expect(texts(unchanged)).toEqual(["Posted during the first turn"]);

    begin("two", "claude", queued.id);
    end("two", "Second answer");
    db.prepare("UPDATE tickets SET state = 'working' WHERE id = ?").run(own.id);
    db.prepare("UPDATE tickets SET state = 'stopped' WHERE id = ?").run(foreign.id);
    const third = running.conversations.send(topic, "Third request")!;
    begin("three", "gpt", third.id);
    const behind = prepare(topic, false, [third.id]);
    expect(texts(behind)).toEqual(["Queued request", "Posted during the first turn", "Second answer"]);
    expect(behind.changes?.tickets).toEqual([
      { own: true, line: expect.stringContaining(`ticket ${ticketReference(own)} [working]`) },
      { own: false, line: expect.stringContaining(`ticket ${ticketReference(foreign)} [stopped]`) },
    ]);
    end("three", "Partial answer", false);

    const fourth = running.conversations.send(topic, "Fourth request")!;
    begin("four", "gpt", fourth.id);
    const retried = prepare(topic, false, [fourth.id]);
    expect(texts(retried)).toEqual(["Queued request", "Posted during the first turn", "Second answer", "Third request", "Partial answer"]);
    expect(retried.changes?.tickets).toHaveLength(2);
    end("four", "Fourth answer");
    expect(prepare(topic, false).changes).toEqual({ summary: "", olderTurns: 0, boardOmitted: 0, turns: [], tickets: [] });
  });

  it("seeds a saved session again until a turn that carried the seed has been applied", async () => {
    const running = await start();
    const topic = running.conversations.create().id;
    running.memories.add("Write dates in full.");
    const { link, prepare, finish } = connected(running);
    const first = running.conversations.send(topic, "First request")!;
    link.receive({ type: "turn.started", conversation: topic, turn: "one", provider: "gpt", model: "model", inputs: [first.id] });
    prepare(topic, false, [first.id]);
    link.receive({ type: "session", conversation: topic, provider: "gpt", session: "saved" });
    link.receive({ type: "turn.finished", conversation: topic, turn: "one", outcome: "interrupted", reason: null, applied: false });
    const again = prepare(topic, false);
    expect(again).toMatchObject({ session: "saved", seed: { turns: [[{ text: "First request" }]] }, memory: { first: true } });
    expect(again).not.toHaveProperty("changes");
    finish(topic, "two", "", "Second answer");
    const resumed = prepare(topic, false);
    expect(resumed).toMatchObject({ session: "saved", changes: { turns: [] }, memory: null });
    expect(resumed).not.toHaveProperty("seed");
  });

  it("summarizes only unseen turns when a saved session is more than 50 turns behind", async () => {
    const running = await start();
    const topic = running.conversations.create().id;
    const { link, prepare, finish } = connected(running);
    const first = running.conversations.send(topic, "Seen request")!;
    prepare(topic, false, [first.id]);
    link.receive({ type: "session", conversation: topic, provider: "gpt", session: "saved" });
    finish(topic, "seen", first.id, "Seen answer");
    for (let index = 1; index <= 52; index += 1) {
      const entry = running.conversations.send(topic, `Request ${index}`)!;
      const turn = `turn-${index}`;
      link.receive({ type: "turn.started", conversation: topic, turn, provider: "claude", model: "model", inputs: [entry.id] });
      link.receive({ type: "text", conversation: topic, turn, block: "answer", delta: `Result ${index}` });
      link.receive({ type: "turn.finished", conversation: topic, turn, outcome: "completed", reason: null });
    }
    const changes = prepare(topic, false).changes;
    expect(changes).toMatchObject({ olderTurns: 2, summary: "- Request: Request 1 — Result 1\n- Request: Request 2 — Result 2" });
    expect(changes?.turns).toHaveLength(50);
    expect(changes?.turns[0]).toMatchObject([{ text: "Request 3" }, { text: "Result 3" }]);
  });

  it("tracks board changes by revision and resets the saved destination session on merge", async () => {
    const running = await start();
    const reader = running.conversations.create().id;
    const writer = running.conversations.create().id;
    const { link, prepare, finish } = connected(running);
    const read = running.conversations.send(reader, "Read the board");
    expect(prepare(reader, true).board?.map(({ id }) => id)).toEqual([writer, reader]);
    link.receive({ type: "session", conversation: reader, provider: "gpt", session: "saved" });
    finish(reader, "reader-1", read?.id ?? "", "");
    expect(prepare(reader, false).board).toEqual([expect.objectContaining({ id: reader, status: "" })]);

    const write = running.conversations.send(writer, "Other topic");
    finish(writer, "writer-1", write?.id ?? "", "Completed the release.\nSupporting details.");
    expect(prepare(reader, false).board).toContainEqual(expect.objectContaining({ id: writer, status: "Completed the release." }));
    finish(reader, "reader-2", "", "");
    expect(prepare(reader, false).board).toEqual([]);

    const db = running.database.connection;
    db.prepare("UPDATE conversations SET title = ?, topic_state = 'archived' WHERE id = ?").run("Renamed", writer);
    expect(prepare(reader, false).board).toEqual([expect.objectContaining({ id: writer, state: "archived", title: "Renamed" })]);
    db.prepare("UPDATE turns SET conversation_id = ? WHERE conversation_id = ?").run(reader, writer);
    db.prepare("UPDATE conversation_entries SET conversation_id = ?, seq = seq + 100 WHERE conversation_id = ?").run(reader, writer);
    db.prepare("UPDATE conversations SET merged_into = ? WHERE id = ?").run(reader, writer);
    const merged = prepare(reader, false);
    expect(merged.session).toBeNull();
    expect(merged.board).toContainEqual(expect.objectContaining({ id: writer, mergedInto: reader }));
    expect(merged.seed?.turns.flat()).toContainEqual(expect.objectContaining({ text: "Completed the release.\nSupporting details." }));
    expect(running.conversations.topics.summary(reader)).toContain("Completed the release.");
  });

  it("excludes history lookups from search before pagination while retaining other entries", async () => {
    const running = await start();
    const topic = running.conversations.create().id;
    const owner = running.conversations.send(topic, "A unique launch term")!;
    const db = running.database.connection;
    const insert = db.prepare(`INSERT INTO conversation_entries (id, conversation_id, seq, kind, turn_id, body, created_at, stream_seq)
      VALUES (?, ?, (SELECT coalesce(max(seq), 0) + 1 FROM conversation_entries WHERE conversation_id = ?), 'tool', 'turn', ?, 1,
        (SELECT coalesce(max(stream_seq), 0) + 1 FROM conversation_entries))`);
    const addTool = (id: string, name: string, input: string, output: string) => insert.run(id, topic, topic, JSON.stringify({ name, input, output, state: "done" }));
    addTool("command", "mcp__hub__run_command", "", "launch result");
    addTool("ticket", "mcp__hub__read_ticket", "", "launch ticket");
    for (const name of ["search_topic_history", "read_topic_history", "read_topic_board", "read_seed_material", "read_quote", "recall"]) {
      addTool(name, `mcp__hub__${name}`, "launch query", "launch result");
    }
    addTool("bare-search", "search_topic_history", "launch query", "");
    const search = (before = Number.MAX_SAFE_INTEGER, limit = 2) => running.conversations.topics.search("launch", topic, before, limit);
    const first = await search();
    expect(first.messages.map(({ id }) => id)).toEqual(["ticket", "command"]);
    expect(first.before).not.toBeNull();
    expect((await search(first.before!)).messages.map(({ id }) => id)).toEqual([owner.id]);
    expect((await search(Number.MAX_SAFE_INTEGER, 10)).messages.map(({ id }) => id)).toEqual(["ticket", "command", owner.id]);
    expect(running.conversations.topics.recent(topic, Number.MAX_SAFE_INTEGER, 1).messages[0]?.id).toBe("bare-search");
  });

  it("answers another request while a search over a large history is still running", async () => {
    const running = await start();
    const topic = running.conversations.create().id;
    running.database.connection.prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 30000)
      INSERT INTO conversation_entries (id, conversation_id, seq, kind, body, created_at, stream_seq)
      SELECT 'bulk-' || n, ?, n, 'text', json_object('text', n || hex(zeroblob(1000)), 'unsearched', 'needle'), 1, n FROM numbers`).run(topic);
    let finished = false;
    const search = running.conversations.topics.search("needle", null, Number.MAX_SAFE_INTEGER, 10).finally(() => {
      finished = true;
    });
    expect((await fetch(`${base(running)}${healthPath}`)).status).toBe(200);
    expect(finished).toBe(false);
    expect(await search).toEqual({ messages: [], before: null });
  });

  it("searches literal text, including what the stored record escapes", async () => {
    const running = await start();
    const topic = running.conversations.create().id;
    const text = 'Open "C:\\temp\\Notes" now,\nthen check the 日期 field';
    const entry = running.conversations.send(topic, text)!;
    const found = async (query: string) => (await running.conversations.topics.search(query, topic, Number.MAX_SAFE_INTEGER, 10)).messages.map(({ id }) => id);
    for (const query of ["日期", 'c:\\TEMP\\notes', '"C:', "now,\nthen", "CHECK THE"]) {
      expect(await found(query), query).toEqual([entry.id]);
    }
    for (const query of ["期日", 'C:\\\\temp', "now,\\nthen", '"text"']) {
      expect(await found(query), query).toEqual([]);
    }
    running.database.connection.prepare("UPDATE conversation_entries SET body = ? WHERE id = ?")
      .run(String.raw`{"text":"\u65e5\u671f\/time"}`, entry.id);
    expect(await found("日期")).toEqual([entry.id]);
    expect(await found("/time")).toEqual([entry.id]);
  });

  it("exposes board, archived history, search and complete omitted records through MCP", async () => {
    const running = await start();
    const topic = running.conversations.create().id;
    const { finish } = connected(running);
    const body = "Launch details 🚀 with the full numbered checklist.";
    const entry = running.conversations.send(topic, body);
    finish(topic, "launch", entry?.id ?? "", "The owner approved the launch.");
    running.database.connection.prepare("UPDATE conversations SET topic_state = 'archived' WHERE id = ?").run(topic);
    const ticket = openTicket(running);
    running.memories.add("你希望记录每次发布的时间。");

    const call = async (name: string, args: object) => {
      const response = await mcp(running, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
      expect(response.status).toBe(200);
      const payload = await response.json() as { result: { isError: boolean; content: { text: string }[] } };
      expect(payload.result.isError).toBe(false);
      return JSON.parse(payload.result.content[0]?.text ?? "");
    };

    expect(JSON.parse((await call("read_topic_board", {})).text)).toContainEqual(expect.objectContaining({ id: topic, state: "archived" }));
    const matching = await call("search_topic_history", { query: "LAUNCH", limit: 1 });
    expect(matching.messages).toEqual([expect.objectContaining({ topic, kind: "text" })]);
    expect((await call("search_topic_history", { query: "launch", before: matching.before })).messages[0]?.id).toBe(entry?.id);
    const recent = await call("read_topic_history", { topic, limit: 1 });
    expect(recent.messages).toEqual([expect.objectContaining({ preview: "The owner approved the launch." })]);
    expect((await call("read_topic_history", { topic, summary: true })).text).toContain("The owner approved the launch.");
    const firstPart = await call("read_topic_history", { message: entry?.id, length: 70 });
    const secondPart = await call("read_topic_history", { message: entry?.id, offset: firstPart.nextOffset });
    expect(JSON.parse(firstPart.text + secondPart.text).item.text).toBe(body);
    expect(secondPart.nextOffset).toBeNull();
    expect((await call("read_seed_material", { section: "tickets" })).text).toContain(`ticket ${ticketReference(ticket)} `);
    expect((await call("read_seed_material", { section: "memory" })).text).toContain("你希望记录每次发布的时间。");
  });
});

describe("topic corrections and archive policy", () => {
  it("keeps repository-less tasks and their repairs in the filing topic", async () => {
    const hub = await start();
    const daily = hub.conversations.create().id;
    const first = openTicket(hub, daily);
    const second = openTicket(hub, daily);
    expect([first.conversation, second.conversation]).toEqual([daily, daily]);
    expect(hub.conversations.entries(daily).filter((entry) => entry.kind === "notice" && entry.start === true)).toHaveLength(2);
    hub.tickets.stop(first.id, { en: "Stopped", zh: "停止" });
    const repair = hub.tickets.repair(first.id, "owner", "Continue");
    expect(repair).toMatchObject({ ok: true, ticket: { conversation: daily, repository: null } });
    const pending = (await hub.conversations.sendToStream(undefined, "A code request", [], { scope: { kind: "code" }, newTopic: true }))!.topic.id;
    const task = openTicket(hub, pending);
    expect(task.conversation).toBe(pending);
    expect(hub.conversations.get(pending)).toMatchObject({ repository: null, needsRepository: true });
    expect(hub.conversations.entries(pending).filter((entry) => entry.kind === "notice"))
      .toMatchObject([{ ticket: task.id, start: true }]);
    const project = hub.conversations.create().id;
    const repositoryTask = openTicket(hub, project, "owner/project");
    expect(repositoryTask.conversation).toBe(project);
    expect(hub.conversations.entries(project)).toEqual([]);
  });

  it("only lets code tickets claim daily conversations, even with existing tasks", async () => {
    const hub = await start();
    const service = hub.conversations;
    const topic = service.create().id;
    const entry = service.send(topic, "Repository discussion")!;
    const conflict = service.create().id;
    service.send(conflict, "Personal task");
    openTicket(hub, conflict);
    const { socket, received } = await pageSocket(hub);
    const revision = service.historyRevision();
    const other = openTicket(hub, conflict, "owner/project");
    expect(service.historyRevision()).toBe(revision);
    const ticket = openCodeTicket(hub, topic, "owner/project");
    expect(ticket.conversation).toBe(topic);
    expect(other.conversation).toBe(conflict);
    expect(service.get(conflict)?.repository).toBeNull();
    expect(service.historyRevision()).toBeGreaterThan(revision);
    expect(service.stream(undefined, undefined, { kind: "repository", repository: "owner/project" }).entries).toContainEqual(expect.objectContaining({ entry: expect.objectContaining({ id: entry.id }) }));
    expect(service.stream(undefined, undefined, { kind: "daily" }).entries).not.toContainEqual(expect.objectContaining({ entry: expect.objectContaining({ id: entry.id }) }));
    await until(() => received.some((message) => message.type === "conversation" && message.conversation.id === topic && message.conversation.repository === "owner/project"), socket);
  });

  it("moves topics through the brain tool and rejects conflicting and protected topics", async () => {
    const hub = await start();
    const service = hub.conversations;
    const { link } = connect(hub);
    const current = service.create().id;
    const input = service.send(current, "Move these topics")!;
    link.receive({ type: "turn.started", conversation: current, turn: "move-turn", provider: "gpt", model: "model", inputs: [input.id] });
    const topic = service.create().id;
    const entry = service.send(topic, "Project discussion")!;
    const conflict = service.create().id;
    openTicket(hub, conflict);
    const repositoryTopic = service.create().id;
    openCodeTicket(hub, repositoryTopic, "owner/project");
    const merged = service.create().id;
    hub.database.connection.prepare("UPDATE conversations SET merged_into = ? WHERE id = ?").run(topic, merged);
    const system = service.tell(null, "System notice", "System prompt");
    const { socket, received } = await pageSocket(hub);
    const call = async (target: string, repository: string | null) => {
      const response = await fetch(`${base(hub)}${brainToolsPath}`, {
        method: "POST",
        headers: { authorization: `Bearer ${brainToken()}`, "content-type": "application/json", "x-super-agent-conversation": current, "x-super-agent-turn": "move-turn" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "set_topic_repository", arguments: { topic: target, repository } } }),
      });
      return (await response.json() as { result: { isError: boolean; content: { text: string }[] } }).result;
    };
    expect(await call(topic, "owner/project")).toMatchObject({ isError: false });
    expect(service.get(topic)?.repository).toBe("owner/project");
    expect(service.stream(undefined, undefined, { kind: "repository", repository: "owner/project" }).entries).toContainEqual(expect.objectContaining({ entry: expect.objectContaining({ id: entry.id }) }));
    await until(() => received.some((message) => message.type === "conversation" && message.conversation.id === topic && message.conversation.repository === "owner/project"), socket);
    expect(await call(conflict, "owner/project")).toMatchObject({ isError: false });
    expect((await call(merged, "owner/project")).content[0]?.text).toContain("Merged");
    expect((await call(system, "owner/project")).content[0]?.text).toContain("System");
    expect((await call(repositoryTopic, null)).content[0]?.text).toContain("tickets");
    expect(await call(topic, null)).toMatchObject({ isError: false });
    expect(service.get(topic)?.repository).toBeNull();
  });

  it("archives eligible topics through the brain tool and reports each guarded topic", async () => {
    const hub = await start();
    const service = hub.conversations;
    const { link } = connect(hub);
    const current = service.create().id;
    const first = service.create().id;
    const second = service.create().id;
    const busy = service.create().id;
    const waiting = service.create().id;
    const archived = service.create().id;
    const merged = service.create().id;
    const system = service.tell(null, "System notice", "System prompt");
    const input = service.send(first, "Completed request")!;
    link.receive({ type: "turn.started", conversation: first, turn: "finished", provider: "gpt", model: "model", inputs: [input.id] });
    link.receive({ type: "text", conversation: first, turn: "finished", block: "answer", delta: "Saved answer" });
    link.receive({ type: "turn.finished", conversation: first, turn: "finished", outcome: "completed", reason: null });
    const busyInput = service.send(busy, "Working")!;
    link.receive({ type: "turn.started", conversation: busy, turn: "busy", provider: "gpt", model: "model", inputs: [busyInput.id] });
    service.send(waiting, "Waiting");
    service.archive(archived);
    hub.database.connection.prepare("UPDATE conversations SET merged_into = ? WHERE id = ?").run(second, merged);
    hub.database.connection.prepare("UPDATE turns SET topic_summary = NULL WHERE id = ?").run("finished");
    const { socket, received } = await pageSocket(hub);
    const topics = [first, second, current, busy, waiting, "unknown", archived, merged, system];
    const response = await fetch(`${base(hub)}${brainToolsPath}`, {
      method: "POST",
      headers: { authorization: `Bearer ${brainToken()}`, "content-type": "application/json", "x-super-agent-conversation": current, "x-super-agent-turn": "current-turn" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "archive_topics", arguments: { topics } } }),
    });
    const payload = await response.json() as { result: { content: { text: string }[] } };
    expect(JSON.parse(payload.result.content[0]!.text)).toEqual(topics.map((topic, index) => ({ topic, result: ["archived", "archived", "current topic", "turn running", "untaken entries", "not found", "already archived", "merged", "system topic"][index] })));
    expect(service.get(first)?.topicState).toBe("archived");
    expect(service.get(second)?.topicState).toBe("archived");
    expect(service.get(busy)?.topicState).toBe("active");
    expect(service.get(waiting)?.topicState).toBe("active");
    expect(hub.database.connection.prepare("SELECT topic_summary FROM turns WHERE id = ?").get("finished")?.["topic_summary"]).toContain("Saved answer");
    await until(() => received.some((message) => JSON.stringify(message).includes(first) && JSON.stringify(message).includes("archived")), socket);
  });

  it.each(["owner", "brain"] as const)("undoes a merge made by the %s and restores history and open ticket ownership", async (actor) => {
    const running = await start();
    const service = running.conversations;
    const { link, messages } = connect(running);
    const scope = { kind: "repository", repository: "owner/project" } as const;
    const ticket = openTicket(running, undefined, "owner/PROJECT");
    const source = ticket.conversation!;
    const sourceEntry = service.send(source, "Original source history")!;
    const sourceTurn = { conversation: source, turn: "origin" };
    link.receive({ type: "turn.started", ...sourceTurn, inputs: [sourceEntry.id], provider: "gpt", model: "test" });
    link.receive({ type: "turn.finished", ...sourceTurn, outcome: "completed", reason: null });
    const destination = openTicket(running, undefined, scope.repository).conversation!;
    const extra = openTicket(running, undefined, scope.repository).conversation!;
    service.archive(source);
    const sourceTitle = service.get(source)!.title;
    const archivedAt = clock.now();
    clock.advance(minute);

    if (actor === "owner") {
      expect((await topicRequest(running, source, "/merge", { destination })).status).toBe(200);
    } else {
      const current = startToolTurn(link, service.create().id);
      const result = await requestBrainTool(running, "merge_topics", { destination, sources: [source, extra] }, current);
      expect(result.isError).toBe(false);
      expect(JSON.parse(result.text)).toEqual([{ topic: source, result: "merge queued" }, { topic: extra, result: "merge queued" }]);
    }
    const merge = messages.findLast((message) => message.type === "topic.gates")?.pending[0]?.merge;
    expect(merge).toBeDefined();
    link.receive({ type: "topic.paused", conversation: destination, merge: merge! });
    link.receive({ type: "topic.paused", conversation: source, merge: merge! });
    if (actor === "brain") {
      expect(service.get(source)).toMatchObject({ id: source, mergePending: true });
      link.receive({ type: "topic.paused", conversation: extra, merge: merge! });
      expect(service.get(extra)?.id).toBe(destination);
    }
    expect(service.get(source)?.id).toBe(destination);
    expect(service.get(destination)?.mergedSources).toContainEqual({ id: source, title: sourceTitle });
    expect(service.entries(destination)).toContainEqual(expect.objectContaining({ id: sourceEntry.id }));
    expect(running.tickets.get(ticket.id)?.conversation).toBe(destination);
    expect(service.tell(ticket.id, "Report after the merge", "Read the report")).toBe(destination);
    const later = service.send(destination, "A new destination message")!;

    expect((await topicRequest(running, source, "/undo-merge", { destination })).status).toBe(200);
    const undo = messages.findLast((message) => message.type === "topic.gates")?.pending[0]?.merge;
    expect(undo).toBeDefined();
    link.receive({ type: "topic.paused", conversation: source, merge: undo! });
    link.receive({ type: "topic.paused", conversation: destination, merge: undo! });
    expect(service.get(source)).toMatchObject({ id: source, topicState: "archived" });
    expect(running.database.connection.prepare("SELECT archived_at FROM conversations WHERE id = ?").get(source)).toEqual({ archived_at: archivedAt });
    expect(service.entries(source)).toMatchObject([{ id: sourceEntry.id, seq: sourceEntry.seq }]);
    expect(service.turns(source)).toMatchObject([{ id: sourceTurn.turn, conversation: source }]);
    expect(service.entries(destination)).toMatchObject([{ text: "Report after the merge" }, { id: later.id }]);
    expect(service.get(destination)?.mergedSources?.some(({ id }) => id === source)).not.toBe(true);
    expect(running.tickets.get(ticket.id)?.conversation).toBe(source);
    expect(service.tell(ticket.id, "Report after undo", "Read the report")).toBe(source);
    expect((await topicRequest(running, source, "/undo-merge", { destination })).status).toBe(409);
  });

  it("reports completed quiet tidy merges and retains per-source undo", async () => {
    const running = await start();
    const service = running.conversations;
    const { link, messages } = connect(running);
    const source = service.create().id;
    const destination = service.create().id;
    service.tidyTopics("Review candidate topics");
    const input = messages.findLast((message) => message.type === "input");
    if (input?.type !== "input") throw new Error("Missing tidy input");
    const current = { conversation: input.conversation, turn: "tidy-turn" };
    link.receive({ type: "turn.started", ...current, inputs: [input.input.id], provider: "gpt", model: "test" });
    const result = await requestBrainTool(running, "merge_topics", { destination, sources: [source] }, current);
    expect(JSON.parse(result.text)).toEqual([{ topic: source, result: "merge queued" }]);
    const merge = messages.findLast((message) => message.type === "topic.gates")?.pending[0]?.merge;
    expect(merge).toBeDefined();
    link.receive({ type: "topic.paused", conversation: destination, merge: merge! });
    link.receive({ type: "topic.paused", conversation: source, merge: merge! });
    let tick = () => {};
    const tidy = createTopicTidy({ database: running.database, clock, conversations: service,
      ticker: (callback) => { tick = callback; return () => {}; } });
    try {
      expect(service.entries(current.conversation)).toContainEqual(expect.objectContaining({
        text: "话题「未命名话题」已合并到「未命名话题」",
        merged: { source: { topic: source, title: "未命名话题" }, destination: { topic: destination, title: "未命名话题" } },
      }));
      tick();
      expect(service.entries(current.conversation)).toHaveLength(1);
      expect(service.undoMerge(source, destination).ok).toBe(true);
      const undo = messages.findLast((message) => message.type === "topic.gates")?.pending[0]?.merge;
      link.receive({ type: "topic.paused", conversation: destination, merge: undo! });
      link.receive({ type: "topic.paused", conversation: source, merge: undo! });
      expect(service.get(source)?.id).toBe(source);
    } finally { tidy.close(); }
  });

  it("reports why each source was skipped and requires a valid idle destination and an active caller", async () => {
    const running = await start();
    const service = running.conversations;
    const { link } = connect(running);
    const current = startToolTurn(link, service.create().id);
    const destination = service.create().id;
    const valid = service.create().id;
    const busy = startToolTurn(link, service.create().id).conversation;
    const waiting = service.create().id;
    service.send(waiting, "Queued owner message");
    const system = service.tell(null, "System notice", "System prompt");
    const merged = service.create().id;
    const unresolved = (await service.sendToStream(undefined, "Unassigned repository", [], { newTopic: true, scope: { kind: "code" } }))!.topic.id;
    const foreign = openTicket(running, undefined, "owner/foreign").conversation!;
    const mixed = openTicket(running, undefined, "owner/mixed").conversation!;
    const db = running.database.connection;
    db.prepare("UPDATE conversations SET merged_into = ? WHERE id = ?").run(destination, merged);
    db.prepare("UPDATE conversations SET repository = NULL WHERE id = ?").run(mixed);
    const pending = service.create().id;
    expect(service.merge(pending, service.create().id).ok).toBe(true);
    const call = (target: string, sources: string[], caller = current) => requestBrainTool(running, "merge_topics", { destination: target, sources }, caller);

    for (const [target, reason] of [["missing", "not found"], [system, "system topic"], [busy, "turn running"], [waiting, "untaken entries"], [merged, "already merged"], [unresolved, "repository unresolved"], [pending, "merge pending"]]) {
      const reply = await call(target!, [valid]);
      expect(JSON.parse(reply.text)).toEqual([{ topic: valid, result: `destination ${reason}` }]);
    }
    expect((await call(destination, [valid], { ...current, turn: "missing" })).isError).toBe(true);
    const sources = [current.conversation, destination, system, busy, waiting, merged, unresolved, foreign, mixed, pending, "missing", valid, valid];
    const reply = await call(destination, sources);
    expect(reply.isError).toBe(false);
    expect(JSON.parse(reply.text)).toEqual(sources.map((topic, index) => ({ topic, result: [
      "current topic", "destination topic", "system topic", "turn running", "untaken entries", "already merged", "repository unresolved",
      "different repository", "open ticket in a different repository", "merge pending", "not found", "merge queued", "duplicate source",
    ][index] })));
  });

  it("archives idle topics with open tickets, saves a missing summary and wakes on each form of direct activity", async () => {
    const running = await start();
    const service = running.conversations;
    const { link, messages } = connect(running);
    const idle = service.create().id;
    const ticket = openTicket(running, idle);
    const owner = service.send(idle, "A searchable request")!;
    const inProgress = service.create().id;
    const inProgressInput = service.send(inProgress, "Still working")!;
    const pending = service.create().id;
    service.send(pending, "Waiting in the queue");
    const system = service.tell(null, "A system notice", "System prompt");
    const systemInput = service.entries(system)[0]!;
    for (const [topic, turn, input] of [[idle, "idle-turn", owner.id], [inProgress, "working-turn", inProgressInput.id], [system, "system-turn", systemInput.id]] as const) {
      link.receive({ type: "turn.started", conversation: topic, turn, provider: "gpt", model: "model", inputs: [input] });
      if (topic !== inProgress) {
        link.receive({ type: "text", conversation: topic, turn, block: "answer", delta: "Saved reply" });
        link.receive({ type: "turn.finished", conversation: topic, turn, outcome: "completed", reason: null });
      }
    }
    const db = running.database.connection;
    db.prepare("UPDATE turns SET topic_summary = NULL WHERE id = ?").run("idle-turn");
    clock.advance(7_199_999);
    service.archiveIdle();
    expect(service.get(idle)?.topicState).toBe("active");
    clock.advance(2);
    service.archiveIdle();
    expect(service.get(idle)?.topicState).toBe("archived");
    expect(service.get(pending)?.topicState).toBe("active");
    expect(service.get(inProgress)?.topicState).toBe("active");
    expect(service.get(system)).toMatchObject({ system: true, topicState: "active" });
    expect(service.list()).toContainEqual(expect.objectContaining({ id: idle, topicState: "archived" }));
    expect(running.tickets.get(ticket.id)?.conversation).toBe(idle);
    expect((await service.topics.search("searchable", idle, Number.MAX_SAFE_INTEGER, 5)).messages[0]?.id).toBe(owner.id);
    expect(db.prepare("SELECT topic_summary FROM turns WHERE id = ?").get("idle-turn")?.["topic_summary"]).toContain("Saved reply");

    const routed = await service.sendToStream(undefined, "Something new", []);
    expect(routed?.topic.id).not.toBe(idle);
    expect(db.prepare("SELECT candidates, rule FROM routing_decisions WHERE entry = ?").get(routed!.entry.id)).toEqual({ candidates: 3, rule: "d" });

    expect((await topicRequest(running, idle, "/rename", { title: "  New title  " })).status).toBe(200);
    expect(service.get(idle)).toMatchObject({ title: "New title", topicState: "archived" });
    service.send(idle, "A direct message");
    expect(service.get(idle)?.topicState).toBe("active");
    expect((await topicRequest(running, idle, "/archive", {})).status).toBe(200);
    expect(service.get(idle)?.topicState).toBe("archived");
    const quoted = await service.sendToStream(undefined, "Follow-up", [], { quotedMessage: owner.id });
    expect(quoted?.topic.id).toBe(idle);
    expect(service.get(idle)?.topicState).toBe("active");
    service.archive(idle);
    expect(service.tell(ticket.id, "Ticket notice", "Notice prompt")).toBe(idle);
    expect(service.get(idle)?.topicState).toBe("active");
  });

  it("sweeps automatically at a configured archive age", async () => {
    const running = await start(25);
    const topic = running.conversations.create().id;
    clock.advance(25);
    await expect.poll(() => running.conversations.get(topic)?.topicState, { interval: 10 }).toBe("archived");
  });

  it("counts a ticket notice as activity after the notice has been processed", async () => {
    const running = await start();
    const service = running.conversations;
    const { link } = connect(running);
    const topic = service.create().id;
    const ticket = openTicket(running, topic);
    clock.advance(3_600_000);
    service.tell(ticket.id, "Ticket update", "Read the update");
    const notice = service.entries(topic).at(-1)!;
    const turn = { conversation: topic, turn: "notice-turn" };
    link.receive({ type: "turn.started", ...turn, inputs: [notice.id], provider: "gpt", model: "model" });
    link.receive({ type: "turn.finished", ...turn, outcome: "completed", reason: null });

    clock.advance(3_600_001);
    service.archiveIdle();
    expect(service.get(topic)?.topicState).toBe("active");
    clock.advance(3_600_000);
    service.archiveIdle();
    expect(service.get(topic)?.topicState).toBe("archived");
  });

  it("archives the source as soon as its last queued owner message is moved", async () => {
    const { conversations: service } = await start();
    const source = service.create().id;
    const destination = service.create().id;
    const final = service.create().id;
    const owner = service.send(source, "Move this request")!;

    expect(service.move(owner.id, destination, source)).toEqual({ ok: true, value: destination });
    expect(service.get(source)?.topicState).toBe("archived");
    expect(service.entries(destination)).toMatchObject([{ id: owner.id, taken: false }]);
    expect(service.move(owner.id, final, destination)).toEqual({ ok: true, value: final });
    expect(service.get(destination)?.topicState).toBe("archived");
    expect(service.entries(final)).toMatchObject([{ id: owner.id, taken: false }]);
    service.send(source, "Reopen this topic");
    expect(service.get(source)?.topicState).toBe("active");
  });

  it.each(["none", "owner message", "open ticket", "queued notice"] as const)(
    "checks for an empty source when a handover's interrupted turn ends, with %s remaining",
    async (remaining) => {
      const running = await start();
      const service = running.conversations;
      const { link } = connect(running);
      const routed = (await service.sendToStream(undefined, "Try this request elsewhere", []))!;
      const source = routed.topic.id;
      const destination = service.create().id;
      const turn = { conversation: source, turn: "handover-turn" };
      const other = remaining === "owner message" ? service.send(source, "Keep this request") : undefined;
      if (remaining === "open ticket") openTicket(running, source);
      link.receive({ type: "turn.started", ...turn, inputs: [routed.entry.id, ...(other === undefined ? [] : [other.id])], provider: "gpt", model: "model" });
      link.receive({ type: "tool.started", ...turn, call: "handover", name: "handover", input: "{}" });
      if (remaining === "queued notice") service.writePromptNotice("scheduled", source, "Schedule notice", "Handle this notice");

      expect(service.handover(source, turn.turn, destination, routed.entry.id)).toEqual({ ok: true, value: routed.entry.id });
      expect(service.get(source)?.topicState).toBe("active");
      link.receive({ type: "turn.finished", ...turn, outcome: "interrupted", reason: null });
      expect(service.get(source)?.topicState).toBe(remaining === "none" ? "archived" : "active");
      expect(service.entries(source)).toContainEqual(expect.objectContaining({ kind: "tool", name: "handover" }));
    },
  );

  it("moves an idle input to a new topic atomically and rejects a repeated move from the old topic", async () => {
    const running = await start();
    const service = running.conversations;
    const { link, messages } = connect(running);
    const source = openTicket(running, undefined, "owner/project").conversation!;
    const attachment = { id: "a".repeat(32), name: "Planning.md", size: 1, mediaType: "text/markdown" };
    const owner = service.send(source, "", [attachment])!;
    const db = running.database.connection;
    db.exec("CREATE TEMP TRIGGER reject_move BEFORE UPDATE OF conversation_id ON conversation_entries BEGIN SELECT RAISE(ABORT, 'move failed'); END");
    expect(() => service.move(owner.id, null, source)).toThrow("move failed");
    expect(service.list().map(({ id }) => id)).toEqual([source]);
    expect(service.entries(source).at(-1)).toMatchObject({ id: owner.id });
    expect(db.prepare("SELECT * FROM topic_transfers").all()).toEqual([]);
    db.exec("DROP TRIGGER reject_move");

    const request = () => topicRequest(running, source, "/move", { message: owner.id, destination: null });
    const response = await request();
    expect(response.status).toBe(200);
    const { conversation: destination } = ConversationResponse.parse(await response.json());
    expect(destination).toMatchObject({ title: "Planning.md", repository: "owner/project", topicState: "active" });
    expect(service.get(source)?.topicState).toBe("active");
    expect(service.entries(source).some(({ id }) => id === owner.id)).toBe(false);
    expect(service.entries(destination.id)).toMatchObject([{ id: owner.id, placement: "owner", attachments: [attachment] }]);
    expect((await request()).status).toBe(409);
    expect(service.list()).toHaveLength(2);
    expect(messages).toContainEqual({ type: "input.withdraw", conversation: source, input: owner.id });
    expect(messages.some((message) => message.type === "input" && message.conversation === destination.id)).toBe(false);
    link.receive({ type: "input.withdrawn", conversation: source, input: owner.id });
    expect(messages.at(-1)).toMatchObject({ type: "input", conversation: destination.id, input: { entry: owner.id, attachments: [attachment] } });
  });

  it("withdraws a running routed input before the new topic can answer and records the correction", async () => {
    const running = await start();
    const service = running.conversations;
    const { link, messages } = connect(running);
    const source = service.create().id;
    const routed = (await service.sendToStream(undefined, "New work\nNow", []))!;
    const oldTurn = { conversation: source, turn: "old-turn" };
    link.receive({ type: "turn.started", ...oldTurn, inputs: [routed.entry.id], provider: "gpt", model: "model" });
    link.receive({ type: "text", ...oldTurn, block: "old", delta: "Earlier reply" });
    expect(routed).toMatchObject({ topic: { id: source }, entry: { placement: "router-joined" }, latestOwner: true });

    clock.advance(1);
    const moved = service.move(routed.entry.id, null, source);
    expect(moved).toMatchObject({ ok: true });
    if (!moved.ok) throw new Error("The hub did not move the input.");
    const destination = moved.value;
    const db = running.database.connection;
    expect(service.get(destination)).toMatchObject({ title: "New work", repository: null });
    expect(service.entries(source)).toMatchObject([{ text: "Earlier reply" }]);
    expect(service.stream().entries.find(({ entry }) => entry.id === routed.entry.id)).toMatchObject({
      position: routed.position, topic: { id: destination }, entry: { placement: "owner", taken: false },
    });
    expect(db.prepare("SELECT placed_in, moved_to, moved_at FROM routing_decisions WHERE entry = ?").get(routed.entry.id))
      .toEqual({ placed_in: source, moved_to: destination, moved_at: clock.now() });
    expect(db.prepare("SELECT ticket_writes_revoked FROM turns WHERE id = ?").get(oldTurn.turn)).toEqual({ ticket_writes_revoked: 1 });
    expect(messages.at(-1)).toEqual({ type: "input.withdraw", conversation: source, input: routed.entry.id });
    expect(messages.some((message) => message.type === "input" && message.conversation === destination)).toBe(false);

    link.receive({ type: "turn.finished", ...oldTurn, outcome: "interrupted", reason: null });
    link.receive({ type: "input.withdrawn", conversation: source, input: routed.entry.id });
    const delivered = messages.at(-1);
    expect(delivered).toMatchObject({ type: "input", conversation: destination, input: { entry: routed.entry.id, text: "New work\nNow" } });
    if (delivered?.type !== "input") throw new Error("The hub did not deliver the input.");
    expect(delivered.input.id).not.toBe(routed.entry.id);
    const newTurn = { conversation: destination, turn: "new-turn" };
    link.receive({ type: "turn.started", ...newTurn, inputs: [delivered.input.id], provider: "gpt", model: "model" });
    link.receive({ type: "text", ...newTurn, block: "answer", delta: "New topic reply" });
    link.receive({ type: "turn.finished", ...newTurn, outcome: "completed", reason: null });
    expect(service.detail(source)?.turns).toMatchObject([{ state: "interrupted" }]);
    expect(service.detail(destination)).toMatchObject({ turns: [{ state: "completed" }], entries: [{ id: routed.entry.id, taken: true }, { text: "New topic reply" }] });
  });

  it("uses the original routing scope to choose a repository for a split", async () => {
    const running = await start();
    const service = running.conversations;
    const other = openTicket(running, undefined, "team/other").conversation!;
    const source = openTicket(running, undefined, "team/alpha").conversation!;
    const code = { kind: "code" } as const;
    const repository = { kind: "repository", repository: "team/alpha" } as const;
    for (const [text, scope, from, target] of [
      ["Check other", code, other, { repository: "team/other" }],
      ["Review", code, source, { repository: null, needsRepository: true }],
      ["Check other", repository, source, { repository: "team/alpha" }],
    ] as const) {
      service.send(source, "Keep the source recent");
      const routed = (await service.sendToStream(undefined, text, [], { scope }))!;
      expect(routed).toMatchObject({ topic: { id: from }, entry: { placement: "router-joined" } });
      const moved = service.move(routed.entry.id, null, from);
      expect(moved.ok && service.get(moved.value)).toMatchObject(target);
      clock.advance(1);
    }
    expect(service.get(other)?.repository).toBe("team/other");
  });

  it("marks only the latest joined owner entry in a stream page even when a moved older entry is outside the page", async () => {
    const running = await start();
    const service = running.conversations;
    const first = (await service.sendToStream(undefined, "Open the topic", []))!;
    expect(first.entry).toMatchObject({ placement: "router-opened" });
    const other = service.create().id;
    const older = service.send(other, "Older owner message")!;
    clock.advance(1);
    service.send(first.topic.id, "Keep this topic active");
    const joined = (await service.sendToStream(undefined, "Continue", []))!;
    expect(joined).toMatchObject({ topic: { id: first.topic.id }, entry: { placement: "router-joined" }, latestOwner: true });
    expect(service.detail(other)?.entries).toMatchObject([{ placement: "owner" }]);
    expect(service.move(older.id, first.topic.id).ok).toBe(true);
    expect(service.stream(Number.MAX_SAFE_INTEGER, 1).entries).toMatchObject([{ entry: { id: joined.entry.id }, latestOwner: false }]);
  });

  it("replays a queued withdrawal after restart and refreshes old history for scoped stream clients", async () => {
    const first = await start();
    const { messages: before } = connect(first);
    const source = first.conversations.create().id;
    const destination = openTicket(first, undefined, "owner/project").conversation!;
    const entry = first.conversations.send(source, "Move to code")!;
    const position = first.conversations.stream().entries[0]?.position;
    expect(first.conversations.move(entry.id, destination)).toEqual({ ok: true, value: destination });
    first.conversations.send(destination, "Later message");
    expect(before.filter((message) => message.type === "input")).toHaveLength(1);
    await first.close();

    const second = await start();
    const { link, messages } = connect(second);
    expect(messages).toContainEqual({ type: "input.withdraw", conversation: source, input: entry.id });
    expect(messages.some((message) => message.type === "input")).toBe(false);
    link.receive({ type: "input.withdrawn", conversation: source, input: entry.id });
    const queued = messages.filter((message) => message.type === "input");
    expect(queued).toMatchObject([
      { conversation: destination, input: { entry: entry.id, text: "Move to code" } },
      { conversation: destination, input: { text: "Later message" } },
    ]);
    expect(queued[0]?.input.id).not.toBe(entry.id);
    expect(second.conversations.stream().entries.find((item) => item.entry.id === entry.id)?.position).toBe(position);

    const { socket, received } = await pageSocket(second);
    socket.send(JSON.stringify({ type: "watch.stream", scope: { kind: "daily" }, after: position, revision: 0, subscription: 3 }));
    await until(() => received.some((message) => message.type === "stream.page"), socket);
    expect(received.find((message) => message.type === "stream.page")).toMatchObject({ reset: true, revision: 1, entries: [], subscription: 3 });
  });

  it("redirects a watched topic and transfers ticket links while preserving the selected project", async () => {
    const running = await start();
    const service = running.conversations;
    const sourceTicket = openTicket(running, undefined, "owner/old");
    const source = sourceTicket.conversation!;
    const destination = openTicket(running, undefined, "owner/new").conversation!;
    const { socket, received } = await pageSocket(running);
    socket.send(JSON.stringify({ type: "watch", conversation: source }));
    await until(() => received.some((message) => message.type === "topic.detail"), socket);
    expect((await topicRequest(running, source, "/merge", { destination })).status).toBe(200);
    await until(() => received.some((message) => message.type === "topic.detail" && message.conversation.id === destination), socket);
    expect(received).toContainEqual(expect.objectContaining({ type: "topic.detail", requested: source, conversation: expect.objectContaining({ id: destination, repository: "owner/new" }) }));
    expect(service.list().map(({ id }) => id)).not.toContain(source);
    expect(running.tickets.get(sourceTicket.id)).toMatchObject({ conversation: destination, repository: "owner/old" });
    expect(service.tell(sourceTicket.id, "A notice after merging", "Notice prompt")).toBe(destination);

    const oldLink = await topicRequest(running, source);
    expect(await oldLink.json()).toMatchObject({ conversation: { id: destination, repository: "owner/new" } });
    const notice = service.entries(destination)[0]!;
    expect(service.send(source, "Reply using the old address", [], notice.id)).toMatchObject({ conversation: destination, quotedMessage: notice.id });
  });
});

describe("topic windows", () => {
  const bodyMarker = "BODY-OF-A-TOOL-CALL";
  const largeOutput = `${bodyMarker} `.repeat(2_000);
  type Link = ReturnType<typeof connect>["link"];

  function work(link: Link, conversation: string, turn: string, fields: { inputs?: string[]; text?: string; tools?: number; finish?: boolean }) {
    link.receive({ type: "turn.started", conversation, turn, provider: "claude", model: "m", inputs: fields.inputs ?? [] });
    for (let index = 0; index < (fields.tools ?? 0); index += 1) {
      const call = `${turn}-${index}`;
      link.receive({ type: "tool.started", conversation, turn, call, name: "run_command", input: JSON.stringify({ command: `build ${call}`, script: largeOutput }) });
      link.receive({ type: "tool.finished", conversation, turn, call, output: largeOutput, ok: true });
    }
    if (fields.text !== undefined) link.receive({ type: "text", conversation, turn, block: "reply", delta: fields.text });
    if (fields.finish !== false) link.receive({ type: "turn.finished", conversation, turn, outcome: "completed", reason: null });
  }

  function fill(running: Hub, link: Link, conversation: string, rounds: number, tools = 0, first = 0) {
    return Array.from({ length: rounds }, (_, index) => {
      const round = first + index;
      const { id } = running.conversations.send(conversation, `Request ${round}`)!;
      work(link, conversation, `${conversation}-${round}`, { inputs: [id], text: `Reply ${round}`, tools });
      return id;
    });
  }

  it("sends one bounded window without tool bodies however long the topic is", async () => {
    const running = await start();
    const service = running.conversations;
    const { link } = connect(running);
    const sizes: number[] = [];
    for (const rounds of [60, 260]) {
      const topic = service.create().id;
      fill(running, link, topic, rounds, 2);
      expect(service.entries(topic)).toHaveLength(rounds * 4);
      const { socket, received } = await pageSocket(running);
      socket.send(JSON.stringify({ type: "watch", conversation: topic }));
      await until(() => received.some((message) => message.type === "topic.detail"), socket);
      const detail = received.find((message) => message.type === "topic.detail")!;
      expect(received.filter((message) => message.type === "entry")).toEqual([]);
      expect(detail.entries).toHaveLength(topicWindowSize);
      expect(detail.entries.at(-1)).toMatchObject({ kind: "text", text: `Reply ${rounds - 1}` });
      expect(detail.turns).toHaveLength(topicWindowSize / 2);
      const response = await fetch(`${base(running)}/api/conversations/${topic}`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
      const body = await response.text();
      expect(body).not.toContain(bodyMarker);
      expect(JSON.stringify(received)).not.toContain(bodyMarker);
      sizes.push(body.length);
    }
    expect(service.stream().entries.some(({ entry }) => entry.kind === "tool")).toBe(true);
    expect(JSON.stringify(service.stream())).not.toContain(bodyMarker);
    expect(sizes[1]! - sizes[0]!).toBeLessThan(topicWindowSize * 20);
  });

  it("pages back to the first entry without gaps or repeats, over the socket and over HTTP", async () => {
    const running = await start();
    const service = running.conversations;
    const topic = service.create().id;
    fill(running, connect(running).link, topic, 90);
    const { socket, received } = await pageSocket(running);
    socket.send(JSON.stringify({ type: "watch", conversation: topic }));
    await until(() => received.some((message) => message.type === "topic.detail"), socket);
    const detail = received.find((message) => message.type === "topic.detail")!;
    const headers = { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) };
    let { entries, before } = detail;
    let pages = 0;
    while (before !== null) {
      const through: number = before;
      socket.send(JSON.stringify({ type: "read.topic", conversation: topic, before: through }));
      await until(() => received.some((message) => message.type === "topic.page" && message.through === through), socket);
      const page = received.find((message) => message.type === "topic.page" && message.through === through);
      if (page?.type !== "topic.page") throw new Error("Missing page");
      expect(page.entries.length).toBeLessThanOrEqual(topicWindowSize * 2);
      const { type: _, conversation: __, through: ___, ...window } = page;
      expect(await (await fetch(`${base(running)}/api/conversations/${topic}?before=${through}`, { headers })).json()).toEqual(window);
      entries = [...page.entries, ...entries];
      before = page.before;
      pages += 1;
    }
    expect(pages).toBe(3);
    expect(entries).toEqual(service.entries(topic));
    for (const before of ["0", "x", "-1"]) {
      expect((await fetch(`${base(running)}/api/conversations/${topic}?before=${before}`, { headers })).status).toBe(400);
    }
  });

  it("starts a window with the turn it would cut, unless that turn is too long", async () => {
    const running = await start();
    const service = running.conversations;
    const { link } = connect(running);
    const replies = (topic: string, turn: string, count: number) => {
      link.receive({ type: "turn.started", conversation: topic, turn, provider: "claude", model: "m", inputs: [] });
      for (let block = 0; block < count; block += 1) link.receive({ type: "text", conversation: topic, turn, block: `${block}`, delta: `${turn} ${block}` });
      link.receive({ type: "turn.finished", conversation: topic, turn, outcome: "completed", reason: null });
    };
    const short = service.create().id;
    fill(running, link, short, 1);
    replies(short, "short", topicWindowSize + 10);
    expect(service.detail(short)?.entries[0]).toMatchObject({ text: "short 0" });
    const long = service.create().id;
    replies(long, "long", topicWindowSize * 3);
    const window = service.detail(long)!;
    expect(window.entries).toHaveLength(topicWindowSize * 2);
    expect(service.topicPage(long, window.before!)).toMatchObject({ before: null, entries: { length: topicWindowSize } });
  });

  it("reaches back to a linked entry, and keeps what a page has loaded when the topic's history changes", async () => {
    const running = await start();
    const service = running.conversations;
    const { link, messages } = connect(running);
    const topic = service.create().id;
    const requests = fill(running, link, topic, 80);
    const linked = service.detail(topic, requests[10])!;
    expect(linked.entries).toEqual(service.entries(topic).slice(20));
    expect(service.detail(topic, "missing")?.entries).toHaveLength(topicWindowSize);
    const { socket, received } = await pageSocket(running);
    const details = () => received.filter((message) => message.type === "topic.detail");
    socket.send(JSON.stringify({ type: "watch", conversation: topic }));
    await until(() => details().length === 1, socket);
    socket.send(JSON.stringify({ type: "read.topic", conversation: topic, before: details()[0]!.before, from: requests[10] }));
    await until(() => received.some((message) => message.type === "topic.page"), socket);
    const other = service.create().id;
    service.send(other, "Joined later");
    expect((await topicRequest(running, other, "/merge", { destination: topic })).status).toBe(200);
    const merge = messages.findLast((message) => message.type === "topic.gates")!.pending[0]!.merge;
    for (const conversation of [other, topic]) link.receive({ type: "topic.paused", conversation, merge });
    await until(() => details().length === 2, socket);
    expect(details()[1]!.entries[0]).toMatchObject({ id: requests[10] });
  });

  it("carries what still waits for the owner and the words of a quoted message from before the window", async () => {
    const running = await start();
    const service = running.conversations;
    const { link } = connect(running);
    const topic = service.create().id;
    const turn = startToolTurn(link, topic);
    const card = (prompt: string) => service.askOwner(topic, turn.turn, [{ id: "q", prompt, required: true, multiple: false, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }])!;
    const withdrawn = card("Withdrawn");
    expect(await requestBrainTool(running, "withdraw_question", { card: withdrawn, reason: "Settled" }, turn)).toMatchObject({ isError: false });
    link.receive({ type: "turn.finished", ...turn, outcome: "completed", reason: null });
    const [first] = fill(running, link, topic, 40);
    const waiting = startToolTurn(link, topic);
    const open = service.askOwner(topic, waiting.turn, [{ id: "q", prompt: "Which plan?", required: true, multiple: false, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }])!;
    link.receive({ type: "turn.finished", ...waiting, outcome: "completed", reason: null });
    expect(service.detail(topic)).toMatchObject({ pending: [], entries: expect.arrayContaining([expect.objectContaining({ id: open })]) });
    for (let index = 0; index < topicWindowSize; index += 1) work(link, topic, `later-${index}`, { text: `Later ${index}` });
    const detail = service.detail(topic)!;
    expect(detail.pending).toMatchObject([{ id: open, answer: null }]);
    expect(detail.entries.map(({ id }) => id)).not.toContain(open);
    service.send(topic, "About the first one", [], first);
    expect(service.detail(topic)?.entries.at(-1)).toMatchObject({ quotedMessage: first, quotedText: "Request 0" });
    expect(service.stream().entries.at(-1)?.entry).toMatchObject({ quotedText: "Request 0" });
  });

  describe("resumed from a page's cache", () => {
    const resumeAt = (detail: ConversationDetail, open: string[] = []): TopicResume => ({
      revision: detail.revision!, after: detail.entries.at(-1)?.seq ?? 0, before: detail.before, start: detail.entries[0]!.id, open,
    });

    it("sends nothing it already has, then only what came after it and what was still open", async () => {
      const running = await start();
      const service = running.conversations;
      const { link } = connect(running);
      const topic = service.create().id;
      fill(running, link, topic, 60, 1);
      const settled = service.detail(topic)!;
      expect(service.resume(topic, resumeAt(settled))).toMatchObject({ conversation: { id: topic }, entries: [], pending: [] });

      const { id: request } = service.send(topic, "Still going")!;
      work(link, topic, "live", { inputs: [request], text: "One", finish: false });
      const live = service.detail(topic)!;
      const text = live.entries.at(-1)!;
      link.receive({ type: "text", conversation: topic, turn: "live", block: "reply", delta: " two" });
      link.receive({ type: "turn.finished", conversation: topic, turn: "live", outcome: "completed", reason: null });
      fill(running, link, topic, 1, 0, 60);
      const { socket, received } = await pageSocket(running);
      socket.send(JSON.stringify({ type: "watch", conversation: topic, snapshot: true, resume: resumeAt(live, [text.id, "live"]) }));
      await until(() => received.some((message) => message.type === "topic.resumed"), socket);
      const resumed = received.find((message) => message.type === "topic.resumed")!;
      expect(resumed.entries).toMatchObject([{ id: text.id, text: "One two" }, { text: "Request 60" }, { text: "Reply 60" }]);
      expect(resumed.turns.find(({ id }) => id === "live")).toMatchObject({ state: "completed" });
      expect(received.some((message) => message.type === "topic.detail")).toBe(false);
      service.send(topic, "Watched");
      await until(() => received.some((message) => message.type === "entry" && message.entry.kind === "owner" && message.entry.text === "Watched"), socket);
    });

    it("sends the latest window instead when more came than a window holds, or when the topic's own history changed", async () => {
      const running = await start();
      const service = running.conversations;
      const { link, messages } = connect(running);
      const [topic, other, unrelated] = [service.create().id, service.create().id, service.create().id];
      for (const id of [topic, other, unrelated]) fill(running, link, id, 2);
      const before = resumeAt(service.detail(topic)!);
      const untouched = resumeAt(service.detail(unrelated)!);
      expect((await topicRequest(running, other, "/merge", { destination: topic })).status).toBe(200);
      const merge = messages.findLast((message) => message.type === "topic.gates")!.pending[0]!.merge;
      for (const conversation of [other, topic]) link.receive({ type: "topic.paused", conversation, merge });
      expect(service.resume(topic, before)).toBeUndefined();
      expect(service.resume(other, { ...before, start: undefined })).toBeUndefined();
      expect(service.resume(unrelated, untouched)).toMatchObject({ entries: [] });
      const { socket, received } = await pageSocket(running);
      socket.send(JSON.stringify({ type: "watch", conversation: topic, snapshot: true, resume: before }));
      await until(() => received.some((message) => message.type === "topic.detail"), socket);
      expect(received.find((message) => message.type === "topic.detail")!.entries).toHaveLength(8);
      const merged = resumeAt(service.detail(topic)!);
      fill(running, link, unrelated, topicWindowSize, 0, 2);
      expect(service.resume(unrelated, untouched)).toBeUndefined();
      expect(service.resume(topic, merged)).toMatchObject({ entries: [] });
    });

    it("restarts a stored stream from its latest page when too much came since", async () => {
      const running = await start();
      const service = running.conversations;
      const { link } = connect(running);
      const topic = service.create().id;
      fill(running, link, topic, 1);
      const revision = service.historyRevision();
      const after = service.stream(undefined, undefined, { kind: "daily" }).entries.at(-1)!.position;
      const { socket, received } = await pageSocket(running);
      const watch = (subscription: number) => socket.send(JSON.stringify({ type: "watch.stream", after, scope: { kind: "daily" }, subscription, revision, bounded: true }));
      const page = async (subscription: number) => {
        watch(subscription);
        const found = () => received.find((message) => message.type === "stream.page" && message.subscription === subscription);
        await until(() => found() !== undefined, socket);
        return found();
      };
      fill(running, link, topic, 2, 0, 1);
      expect(await page(1)).toMatchObject({ resumed: true, entries: { length: 4 } });
      fill(running, link, topic, 40, 0, 3);
      expect(await page(2)).toMatchObject({ reset: true, entries: { length: 50 } });
    });

    it("answers an unchanged topic list with its revision alone", async () => {
      const running = await start();
      const service = running.conversations;
      const kept = service.create("Kept").id;
      const read = async (query = "") => ConversationList.parse(await (await fetch(`${base(running)}/api/conversations?all=1${query}`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } })).json());
      const first = await read();
      expect(first.conversations).toHaveLength(1);
      expect(await read(`&since=${first.revision}`)).toMatchObject({ since: first.revision, revision: first.revision, conversations: [], removed: [] });
      service.rename(kept, "Renamed");
      const added = service.create("Added").id;
      const next = await read(`&since=${first.revision}`);
      expect(new Set(next.conversations.map(({ id }) => id))).toEqual(new Set([kept, added]));
    });
  });

  it("opens a tool call in full and streams its output only to the pages that opened it", async () => {
    const running = await start();
    const { link } = connect(running);
    const topic = running.conversations.create().id;
    const scope = { conversation: topic, turn: "live" };
    link.receive({ type: "turn.started", ...scope, provider: "claude", model: "m", inputs: [] });
    const input = JSON.stringify({ command: "pnpm test", cwd: "packages/hub" });
    link.receive({ type: "tool.started", ...scope, call: "c", name: "run_command", input });
    link.receive({ type: "tool.output", ...scope, call: "c", delta: "one\n" });
    const summary = running.conversations.detail(topic)!.entries.at(-1)!;
    expect(summary).toMatchObject({ kind: "tool", input: "pnpm test", output: "", summary: true });
    const reader = await pageSocket(running);
    const other = await pageSocket(running);
    for (const { socket, received } of [reader, other]) {
      socket.send(JSON.stringify({ type: "watch", conversation: topic }));
      await until(() => received.some((message) => message.type === "topic.detail"), socket);
    }
    const opened = () => reader.received.filter((message) => message.type === "tool").map(({ entry }) => entry);
    reader.socket.send(JSON.stringify({ type: "watch.tool", conversation: topic, entry: summary.id }));
    await until(() => opened().length === 1, reader.socket);
    expect(opened()[0]).toMatchObject({ input, output: "one\n", state: "running" });
    link.receive({ type: "tool.output", ...scope, call: "c", delta: "two\n" });
    await until(() => reader.received.some((message) => message.type === "delta" && message.field === "output" && message.text === "two\n"), reader.socket);
    link.receive({ type: "tool.finished", ...scope, call: "c", output: "one\ntwo\nthree\n", ok: true });
    await until(() => opened().length === 2, reader.socket);
    expect(opened()[1]).toMatchObject({ output: "one\ntwo\nthree\n", state: "done" });
    await until(() => other.received.some((message) => message.type === "entry" && message.entry.kind === "tool" && message.entry.state === "done"), other.socket);
    expect(other.received.filter((message) => message.type === "tool" || message.type === "delta")).toEqual([]);
    expect(JSON.stringify(other.received)).not.toContain("three");
  });
});

describe("question cards", () => {
  const questions = [
    { id: "scope", prompt: "选择范围", required: true, multiple: false, options: [{ id: "a", label: "甲", recommended: true }, { id: "b", label: "乙" }] },
    { id: "extras", prompt: "选择附加项", required: false, multiple: true, options: [{ id: "x", label: "一" }, { id: "y", label: "二" }] },
  ];
  it("dismisses silently and preserves settled answers on repeated requests", async () => {
    const running = await start();
    const service = running.conversations;
    const topic = service.create().id;
    const sent: HubToBrain[] = [];
    const brain = service.attach({ send: (message) => sent.push(message), close: () => undefined });
    brain.receive({ type: "hello", protocol: protocolVersion, running: [] });
    const scope = startToolTurn(brain, topic);
    const old = service.askOwner(topic, scope.turn, questions)!;
    service.withdrawQuestion(old, "Resolved");
    const card = service.askOwner(topic, scope.turn, questions)!;
    brain.receive({ type: "turn.finished", ...scope, outcome: "completed", reason: null });
    const headers = { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json" };
    const dismiss = (id: string, conversation = topic) => fetch(`${base(running)}/api/conversations/${conversation}/questions/dismiss`, {
      method: "POST", headers, body: JSON.stringify({ id }),
    });
    expect((await dismiss(card, service.create().id)).status).toBe(404);
    sent.length = 0;
    const answer = { kind: "dismissed", at: clock.now() };
    expect(await (await dismiss(card)).json()).toMatchObject({ answer });
    clock.advance(100);
    expect(await (await dismiss(card)).json()).toMatchObject({ answer });
    expect(await (await dismiss(old)).json()).toMatchObject({ answer: { kind: "withdrawn" } });
    expect(service.entries(topic).some((entry) => entry.kind === "owner")).toBe(false);
    expect(service.get(topic)?.pendingQuestions).toBeUndefined();
    expect(service.get(topic)?.preview?.awaitingAnswer).toBe(false);
    expect(service.listOpenQuestions(Number.MAX_SAFE_INTEGER, 10).questions).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("sends structured answers in the same topic, with notes supplementing options, and rejects a second submission", async () => {
    const running = await start();
    const topic = running.conversations.create();
    const sent: HubToBrain[] = [];
    const brain = running.conversations.attach({ send: (message) => sent.push(message), close: () => undefined });
    brain.receive({ type: "hello", protocol: protocolVersion, running: [] });
    const turn = { conversation: topic.id, turn: "question-turn" };
    brain.receive({ type: "turn.started", ...turn, provider: "gpt", model: "test", inputs: [] });
    const response = await fetch(`${base(running)}${brainToolsPath}`, { method: "POST", headers: { authorization: `Bearer ${brainToken()}`, "content-type": "application/json", "x-super-agent-conversation": topic.id, "x-super-agent-turn": turn.turn }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_owner", arguments: { questions } } }) });
    expect(await response.json()).toMatchObject({ result: { isError: false } });
    const card = running.conversations.entries(topic.id).find((entry) => entry.kind === "question");
    expect(card?.kind === "question" && card.questions).toHaveLength(2);
    const headers = { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json" };
    const incomplete = await fetch(`${base(running)}/api/conversations/${topic.id}/questions`, { method: "POST", headers, body: JSON.stringify({ id: card!.id, answers: [] }) });
    expect(incomplete.status).toBe(409);
    const answer = { card: card!.id, answers: [{ question: "scope", options: ["a"], text: "只改首页" }, { question: "extras", options: ["x", "y"], text: "分开提交" }] };
    const request = () => fetch(`${base(running)}/api/conversations/${topic.id}/questions`, { method: "POST", headers, body: JSON.stringify({ id: answer.card, answers: answer.answers }) });
    expect((await request()).status).toBe(202);
    expect((await request()).status).toBe(409);
    expect(running.conversations.entries(topic.id).find((entry) => entry.id === card?.id)).toMatchObject({ answer: { kind: "card", answers: answer.answers } });
    const message = "选择范围：甲（补充：只改首页）\n选择附加项：一、二（补充：分开提交）";
    expect(sent).toContainEqual(expect.objectContaining({ type: "input", conversation: topic.id, input: expect.objectContaining({ text: `${message}\n[hub] Structured question answers: ${JSON.stringify(answer)}`, questionResponse: answer }) }));
    expect(running.conversations.entries(topic.id).at(-1)).toMatchObject({ kind: "owner", text: message });
  });

  it("validates options even with notes and accepts a custom answer on its own", async () => {
    const running = await start();
    const service = running.conversations;
    const topic = service.create();
    const brain = service.attach({ send: () => undefined, close: () => undefined });
    brain.receive({ type: "hello", protocol: protocolVersion, running: [] });
    brain.receive({ type: "turn.started", conversation: topic.id, turn: "t", provider: "gpt", model: "test", inputs: [] });
    const card = service.askOwner(topic.id, "t", questions)!;
    const submit = (options: string[], text: string) => service.answerQuestions(topic.id, card, [
      { question: "scope", options, text }, { question: "extras", options: ["x", "y"], text: "" },
    ]);
    expect(submit([], "  ")).toBeUndefined();
    expect(submit(["unknown"], "备注")).toBeUndefined();
    expect(submit(["a", "b"], "备注")).toBeUndefined();
    expect(submit([], " 自己写 ")).toMatchObject({ text: "选择范围：自己写\n选择附加项：一、二" });
    expect(service.entries(topic.id).find((entry) => entry.id === card)).toMatchObject({ answer: { answers: [
      { question: "scope", options: [], text: "自己写" }, { question: "extras", options: ["x", "y"], text: "" },
    ] } });
  });

  it("keeps earlier cards open when a later card is answered", async () => {
    const running = await start();
    const topic = running.conversations.create();
    const brain = running.conversations.attach({ send: () => undefined, close: () => undefined });
    brain.receive({ type: "hello", protocol: protocolVersion, running: [] });
    brain.receive({ type: "turn.started", conversation: topic.id, turn: "t", provider: "gpt", model: "test", inputs: [] });
    const first = running.conversations.askOwner(topic.id, "t", questions)!;
    const second = running.conversations.askOwner(topic.id, "t", questions)!;
    expect(running.conversations.get(topic.id)?.pendingQuestions?.map((entry) => entry.id)).toEqual([second, first]);
    expect(running.conversations.answerQuestions(topic.id, second, [{ question: "scope", options: ["a"], text: "" }])).toMatchObject({ text: "选择范围：甲\n选择附加项：未作答" });
    expect(running.conversations.entries(topic.id).find((entry) => entry.id === first)).toMatchObject({ answer: null });
    expect(running.conversations.get(topic.id)?.pendingQuestions?.map((entry) => entry.id)).toEqual([first]);
    running.conversations.send(topic.id, "回复第一张");
    expect(running.conversations.get(topic.id)?.pendingQuestions).toBeUndefined();
    expect(running.conversations.entries(topic.id).find((entry) => entry.id === first)).toMatchObject({ answer: { kind: "message", text: "回复第一张" } });
  });

  it("marks the card answered when the owner replies in the composer", async () => {
    const running = await start();
    const topic = running.conversations.create();
    const brain = running.conversations.attach({ send: () => undefined, close: () => undefined });
    brain.receive({ type: "hello", protocol: protocolVersion, running: [] });
    brain.receive({ type: "turn.started", conversation: topic.id, turn: "t", provider: "gpt", model: "test", inputs: [] });
    const id = running.conversations.askOwner(topic.id, "t", questions)!;
    running.conversations.send(topic.id, "我想换一个方案");
    expect(running.conversations.entries(topic.id).find((entry) => entry.id === id)).toMatchObject({ answer: { kind: "message", text: "我想换一个方案" } });
    expect(running.conversations.answerQuestions(topic.id, id, [])).toBeUndefined();
  });

  it("finds and withdraws a stale card across topics and updates the watching page", async () => {
    const running = await start();
    const service = running.conversations;
    const stale = service.create("旧话题").id;
    const current = service.create("当前话题").id;
    const brain = service.attach({ send: () => undefined, close: () => undefined });
    brain.receive({ type: "hello", protocol: protocolVersion, running: [] });
    const old = startToolTurn(brain, stale);
    const card = service.askOwner(stale, old.turn, questions)!;
    brain.receive({ type: "turn.finished", ...old, outcome: "completed", reason: null });
    const scope = startToolTurn(brain, current);
    const answered = service.askOwner(current, scope.turn, questions)!;
    service.send(current, "已经回答");
    const newest = service.askOwner(current, scope.turn, questions)!;
    const call = (name: string, args: Record<string, unknown>) => requestBrainTool(running, name, args, scope);
    const list = async (args = {}) => JSON.parse((await call("list_open_questions", args)).text) as { questions: { card: string }[]; before: number | null };
    const first = await list({ limit: 1 });
    expect(first).toMatchObject({ questions: [{ card: newest, topic: current }], before: expect.any(Number) });
    expect(await list({ limit: 1, before: first.before })).toMatchObject({
      questions: [{ card, topic: stale, title: "旧话题", prompt: "选择范围" }], before: null,
    });
    expect(service.get(stale)).toMatchObject({ pendingQuestions: [{ id: card }], preview: { awaitingAnswer: true } });

    const { socket, received } = await pageSocket(running);
    socket.send(JSON.stringify({ type: "watch", conversation: stale }));
    await until(() => received.some((message) => message.type === "topic.detail" && message.conversation.id === stale), socket);
    const reason = "这项工作已经完成";
    const answer = { kind: "withdrawn", reason, at: clock.now() };
    expect(await call("withdraw_question", { card, reason: " " })).toMatchObject({ isError: true });
    expect(await requestBrainTool(running, "withdraw_question", { card, reason })).toMatchObject({ isError: true, text: expect.stringContaining("active topic turn") });
    expect(await call("withdraw_question", { card: "missing", reason })).toEqual({ isError: true, text: "No such question card." });
    expect(await call("withdraw_question", { card: answered, reason })).toMatchObject({ isError: true, text: expect.stringContaining("already has an answer") });
    expect(await call("withdraw_question", { card, reason: `  ${reason}  ` })).toMatchObject({ isError: false });
    await until(() => received.some((message) => message.type === "entry" && message.entry.id === card && message.entry.kind === "question" && message.entry.answer?.kind === "withdrawn"), socket);
    expect(received).toContainEqual(expect.objectContaining({ type: "entry", entry: expect.objectContaining({ id: card, answer }) }));
    expect(received).toContainEqual(expect.objectContaining({ type: "conversation", conversation: expect.objectContaining({ id: stale, preview: expect.objectContaining({ awaitingAnswer: false }) }) }));
    expect(service.get(stale)?.pendingQuestions).toBeUndefined();
    expect((await list()).questions.map((question) => question.card)).toEqual([newest]);

    const response = await fetch(`${base(running)}/api/conversations/${stale}/questions`, {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json" },
      body: JSON.stringify({ id: card, answers: [{ question: "scope", options: ["a"], text: "" }] }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "conflict" });
    expect(service.entries(stale)).toHaveLength(1);
    service.send(stale, "继续下一件事");
    expect(service.entries(stale).find((entry) => entry.id === card)).toMatchObject({ answer });
    expect(await call("withdraw_question", { card, reason: "其他原因" })).toMatchObject({ isError: true, text: expect.stringContaining("was withdrawn") });
  });
});

it("hides only the built-in runner after restart and reconnect while NAS lists both machines", async () => {
  const nas = await start();
  const { machine } = nas.machines.add({ name: "local", accessClientId: "local.access" });
  nas.machines.add({ name: "pc", accessClientId: "pc.access" });
  const listed = (running: Hub) => running.conversations.list().filter((topic) => topic.machine);
  const original = listed(nas);
  expect(original.map((topic) => topic.machine?.name).sort()).toEqual(["local", "pc"]);
  const id = original.find((topic) => topic.machine?.name === "local")!.id;
  await nas.close();

  const local = await start(undefined, "local");
  const names = () => listed(local).map((topic) => topic.machine?.name);
  expect(names()).toEqual(["pc"]);
  expect(local.conversations.get(id)?.machine?.name).toBe("local");
  for (let attempt = 0; attempt < 2; attempt++) {
    const link = local.runners.attach(machine, { send: () => undefined, close: () => undefined });
    link.receive({ type: "hello", protocol: protocolVersion, works: [], machine: MachineReport.parse({
      hostname: "local", platform: "win32", release: "11", arch: "x64", user: "owner",
      slots: { total: 1, free: 1 }, machineChat: true, programs: [],
    }) });
    expect(local.runners.statuses().find((runner) => runner.name === "local")?.online).toBe(true);
    expect(names()).toEqual(["pc"]);
    link.closed();
    expect(names()).toEqual(["pc"]);
  }
});

it("keeps machine topics outside brain routing, preserves sessions and hands repository edits to the brain", async () => {
  const { conversations, runners, machines, settings, attachments, memories, tickets } = await start(1);
  const { machine } = machines.add({ name: "pc", accessClientId: "pc.access" });
  machines.add({ name: "phone", accessClientId: "phone.access", system: "android" });
  const [offline] = conversations.list();
  const id = offline!.id;
  expect(conversations.list().filter((topic) => topic.machine)).toHaveLength(1);
  expect(offline?.machine).toMatchObject({ name: "pc", online: false });
  expect(conversations.send(id, "offline")).toBeUndefined();
  expect(conversations.entries(id)).toEqual([]);
  const inputs: import("@super-agent2/protocol").MachineInput[] = [];
  const link = runners.attach(machine, { send: (message) => {
    if (message.type === "machine.input") inputs.push(message);
  }, close: () => undefined });
  link.receive({ type: "hello", protocol: protocolVersion, works: [], machine: MachineReport.parse({
    hostname: "pc", platform: "win32", release: "11", arch: "x64", user: "owner", slots: { total: 1, free: 0 }, machineChat: true,
    programs: ["codex", "claude"].map((engine) => ({ id: engine, installed: true, path: engine, version: "1", models: [{ id: engine, efforts: ["high"] }], source: "program", problem: null })),
  }) });
  settings.setOrder("worker", ["claude", "gpt", "deepseek"]);
  memories.add("Use a quiet fan profile");
  expect(conversations.get(id)?.machine).toMatchObject({ engine: "claude", online: true });
  conversations.send(id, "Windows version?");
  const first = inputs[0]!;
  expect(first.context).toContain("Use a quiet fan profile");
  expect(first.engine).toBe("claude");
  const brainMessages: HubToBrain[] = [];
  const brain = conversations.attach({ send: (message) => brainMessages.push(message), close: () => undefined });
  brain.receive({ type: "hello", protocol: protocolVersion, running: [] });
  expect(conversations.get(id)?.state).toBe("working");
  const reply = (event: import("@super-agent2/protocol").MachineReply["event"]) => link.receive({ type: "machine.event", event });
  const scope = { conversation: id, turn: first.turn };
  reply({ ...scope, type: "session", session: "persistent" });
  reply({ ...scope, type: "text", block: "1", delta: "Windows " });
  reply({ ...scope, type: "text", block: "1", delta: "11" });
  reply({ ...scope, type: "turn.finished", outcome: "completed", reason: null });
  expect(conversations.entries(id).at(-1)).toMatchObject({ text: "Windows 11" });
  clock.advance(5 * hour);
  conversations.archiveIdle();
  expect(conversations.get(id)?.topicState).toBe("active");
  expect(conversations.archive(id).ok).toBe(false);
  expect(conversations.rename(id, "other").ok).toBe(false);
  const ordinary = conversations.create("Ordinary");
  expect(conversations.merge(id, ordinary.id).ok).toBe(false);
  expect(conversations.merge(ordinary.id, id).ok).toBe(false);
  expect((await conversations.topics.search("Windows", null, Number.MAX_SAFE_INTEGER, 10)).messages).toEqual([]);
  expect(conversations.topics.board().some((topic) => topic.id === id)).toBe(false);
  expect(conversations.stream().entries).toEqual([]);
  conversations.send(id, "edition?");
  expect(inputs.at(-1)?.session).toBe("persistent");
  expect(conversations.switchMachine(id, "codex")).toBeUndefined();
  conversations.interrupt(id);
  expect(conversations.switchMachine(id, "codex")?.machine?.engine).toBe("codex");
  const file = await attachments.copy({ name: "issue.txt", size: 3, mediaType: "text/plain" }, Buffer.from("bug"));
  conversations.send(id, "Fix a repository", [file]);
  const last = inputs.at(-1)!;
  expect(last).toMatchObject({ engine: "codex", session: null, attachments: [file] });
  expect(last.summary).toContain("Windows 11");
  expect(brainMessages.filter((message) => message.type === "input")).toEqual([]);
  expect(tickets.list({})).toEqual([]);
  reply({ type: "handoff", conversation: id, turn: last.turn, text: "Fix a repository" });
  const handoff = brainMessages.find((message) => message.type === "input");
  expect(handoff?.input).toMatchObject({ attachments: [{ id: file.id }], needsRepository: true });
  expect(conversations.entries(id).at(-1)).toMatchObject({ kind: "notice", destination: handoff?.conversation });
  link.closed();
  expect(conversations.get(id)).toMatchObject({ state: "idle", machine: { online: false } });
  runners.revoke("pc");
  expect(conversations.list().some((topic) => topic.id === id)).toBe(false);
});
