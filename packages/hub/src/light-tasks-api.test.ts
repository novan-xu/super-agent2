import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fetchingArticleReason, startingEngineTable, filePartBytes, protocolVersion, PushPayload, ticketReference, type BrainInput, type HubToRunner, type MachineReport, type WorkEvent } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import type { BrainLink } from "./conversations.js";
import type { Hub } from "./hub.js";
import { createPushDevice, receivePush } from "./push-device.js";
import { generateVapidKeys } from "./push.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { requestBrainTool, requestBrainToolContent } from "./testing/brain-tools.js";
import { startTestHub } from "./testing/http.js";

const writing = {
  title: { en: "Write an email", zh: "写一封邮件" },
  summary: { en: "Draft a thank-you email", zh: "起草感谢邮件" },
  task: "Write a short thank-you email in English.",
  kind: "writing",
  reason: { en: "A short draft", zh: "简短的草稿" },
};
const operation = {
  ...writing,
  title: { en: "Save the video", zh: "保存视频" },
  task: "Find or ingest the given video and wait for the job in Agent_wring.",
  kind: "operation",
  mode: "agent_wring",
};
const article = {
  ...writing,
  title: { en: "Write an article from the video", zh: "根据视频写文章" },
  task: "Search Agent_wring first, read relevant passages and the article guide, and save the finished HTML with save_article.",
  mode: "agent_wring",
};
const product = "cc992985d3ce4559";
const otherProduct = "3e6ebf3ab533a184";
const savedHtml = '<!doctype html><html lang="zh-CN"><title>文章</title><p>原文</p></html>';
const report = { en: "Done", zh: "已完成" };
const mac: MachineReport = {
  hostname: "mac", platform: "darwin", arch: "arm64", release: "1", user: "owner", slots: { total: 2, free: 2 },
  programs: [
    { id: "antigravity", installed: true, path: "agy", version: "1", models: startingEngineTable.antigravity.map(({ model, effort }) => ({ id: model, efforts: [effort] })), source: "program", problem: null },
    { id: "dsh", installed: true, path: "dsh", version: "1", models: [{ id: startingEngineTable.dsh.standard.model, efforts: [startingEngineTable.dsh.standard.effort] }], source: "program", problem: null },
    { id: "codex", installed: true, path: "codex", version: "1", models: [{ id: startingEngineTable.codex.standard.model, efforts: [startingEngineTable.codex.standard.effort] }], source: "program", problem: null },
    { id: "claude", installed: true, path: "claude", version: "1", models: [{ id: startingEngineTable.claude.standard.model, efforts: [startingEngineTable.claude.standard.effort] }], source: "program", problem: null },
  ],
  allowances: [],
};

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub;
let tickWork: () => void;
let articleServer: Server;
let wringUrl: string;
let replyArticle: RequestListener;
let articleWaits: number[];
let onArticleWait: () => void;
let articleRequests: { path: string | undefined; authorization: string | undefined }[];
let pushes: Buffer[];
const vapid = generateVapidKeys();

async function startHub() {
  hub = await startTestHub({
    config: { ...testConfig(dataDir), workerSilenceMinutes: 3, vapid }, keySource: staticKeySource(keySet(key)), clock,
    pushFetch: (_input, init) => { pushes.push(Buffer.from(init?.body as Uint8Array)); return Promise.resolve(new Response(null, { status: 201 })); },
    workTicker: (tick) => {
      tickWork = tick;
      return () => undefined;
    },
    articleWait: async (milliseconds) => {
      articleWaits.push(milliseconds);
      onArticleWait();
    },
    environment: {
      HUB_EXTRA_MCP_SERVERS: JSON.stringify([{ name: "agent_wring", url: wringUrl, secret: "WRING_TOKEN", brain: true, workers: true }]),
      WRING_TOKEN: "example-token",
    },
  });
}

beforeEach(async () => {
  articleWaits = [];
  onArticleWait = () => undefined;
  dataDir = mkdtempSync(join(tmpdir(), "hub-light-tasks-"));
  key = await signingKey("key-1");
  clock = new TestClock();
  articleRequests = [];
  pushes = [];
  replyArticle = (_request, response) => response.writeHead(404).end();
  articleServer = createServer((request, response) => {
    articleRequests.push({ path: request.url, authorization: request.headers.authorization });
    replyArticle(request, response);
  });
  await new Promise<void>((resolve) => articleServer.listen(0, "127.0.0.1", resolve));
  const address = articleServer.address();
  if (address === null || typeof address === "string") throw new Error("Could not start the test article server");
  wringUrl = `http://127.0.0.1:${address.port}/library/mcp/`;
  await startHub();
});

afterEach(async () => {
  await hub?.close();
  await new Promise<void>((resolve) => {
    articleServer.close(() => resolve());
    articleServer.closeAllConnections();
  });
  rmSync(dataDir, { recursive: true, force: true });
});

function connectBrain() {
  const inputs: (BrainInput & { conversation: string })[] = [];
  const link = hub.conversations.attach({
    send: (message) => { if (message.type === "input") inputs.push({ ...message.input, conversation: message.conversation }); }, close: () => undefined,
  });
  link.receive({ type: "hello", protocol: protocolVersion, running: [] });
  return { link, inputs };
}

function turn(brain: BrainLink, conversation: string, inputs: string[] = []) {
  const scope = { conversation, turn: randomUUID() };
  brain.receive({ type: "turn.started", ...scope, provider: "gpt", model: "test", inputs });
  return {
    scope,
    call: (name: string, args: Record<string, unknown>) => requestBrainTool(hub, name, args, scope),
    finish: () => brain.receive({ type: "turn.finished", ...scope, outcome: "completed", reason: null }),
  };
}

function owner(topic: string, message: string): string {
  const entry = hub.conversations.send(topic, message);
  if (entry === undefined) throw new Error("The test owner message was not stored");
  return entry.id;
}

async function agreed(brain: BrainLink, topic: string, args: Record<string, unknown> = writing) {
  const request = turn(brain, topic, [owner(topic, "帮我处理这件事")]);
  const result = await request.call("open_task_ticket", args);
  expect(result.isError, result.text).toBe(false);
  request.finish();
  const ticket = hub.tickets.list().find((candidate) => candidate.conversation === topic && candidate.directDelivery !== undefined);
  if (ticket === undefined) throw new Error("The light task was not opened");
  return ticket;
}

function connectRunner(report = mac) {
  hub.machines.add({ name: report.hostname, accessClientId: `${report.hostname}.access` });
  const machine = hub.machines.get(report.hostname);
  if (machine === undefined) throw new Error("The test machine was not stored");
  const sent: HubToRunner[] = [];
  const runner = hub.runners.attach(machine, { send: (message) => void sent.push(message), close: () => undefined });
  runner.receive({ type: "hello", protocol: protocolVersion, machine: report, works: [] });
  const sequences = new Map<string, number>();
  const show = (ticket: number, attempt: number, event: WorkEvent) => {
    const key = `${ticket}:${attempt}`;
    const seq = (sequences.get(key) ?? 0) + 1;
    sequences.set(key, seq);
    runner.receive({ type: "work.event", ticket, attempt, seq, at: clock.now(), event });
  };
  return { sent, runner, show };
}

const transferPath = "/api/transfer";

async function get(path: string, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${hub.address.port}${path}`, {
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), ...headers },
  });
}

function entries(topic: string, project?: string) {
  return hub.conversations.stream(Number.MAX_SAFE_INTEGER, 50, project === undefined ? { kind: "daily" } : { kind: "repository", repository: project }).entries
    .filter((item) => item.topic.id === topic).map((item) => item.entry);
}

describe("light tasks", () => {
  it("queues a light task on its pinned machine until the load clears", async () => {
    const { runner, sent } = connectRunner();
    const sample = (gpuPercent: number) => {
      runner.receive({ type: "report", machine: { ...mac, load: { cpuPercent: 65, ownCpuPercent: 30, gpuPercent, sampledAt: clock.now() } } });
      clock.advance(30_000);
    };
    for (let index = 0; index < 5; index++) sample(95);
    const { link } = connectBrain();
    const topic = hub.conversations.create().id;
    const request = turn(link, topic, [owner(topic, "用 Mac 写一封感谢邮件")]);
    const result = await request.call("start_light_task", { ...writing, machine: "mac" });
    expect(result).toMatchObject({ isError: false, text: expect.stringContaining("mac is under high load") });
    request.finish();
    const ticket = hub.tickets.list().find((candidate) => candidate.directDelivery !== undefined)!;
    expect(ticket).toMatchObject({ machinePinned: true, work: { machine: "mac", state: "queued", attempt: 1 } });
    expect(sent.filter((message) => message.type === "work.task")).toEqual([]);
    for (let index = 0; index < 11; index++) sample(12);
    expect(sent.filter((message) => message.type === "work.task")).toMatchObject([{ task: { ticket: ticket.id, light: true, attempt: 1 } }]);
  });

  it("requires an owner message in the active turn and starts multiple distinct requests without confirmation", async () => {
    const { link } = connectBrain();
    const topic = hub.conversations.create().id;
    const synthetic = turn(link, topic);
    expect(await synthetic.call("start_light_task", writing)).toMatchObject({ isError: true, text: expect.stringContaining("owner message") });
    synthetic.finish();
    const request = turn(link, topic, [owner(topic, "处理两件事")]);
    expect((await request.call("start_light_task", writing)).isError).toBe(false);
    expect((await request.call("start_light_task", writing)).isError).toBe(false);
    expect((await request.call("start_light_task", { ...writing, task: "Write another email." })).isError).toBe(false);
    request.finish();
    expect(hub.tickets.list()).toHaveLength(2);
    expect(entries(topic).map((entry) => entry.kind)).toEqual(["owner"]);
  });

  it("starts daily writing in a repository topic and delivers there without moving it", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const repository = "owner/repository";
    const topic = hub.conversations.create("Writing", false, { kind: "repository", repository }).id;
    const ticket = await agreed(link, topic);
    expect(ticket).toMatchObject({ state: "working", conversation: topic, repository: null });
    expect(run.sent.filter((message) => message.type === "work.task")).toMatchObject([{ task: { ticket: ticket.id } }]);
    run.show(ticket.id, 1, { kind: "delivered", text: "A draft.", files: [], report });
    expect(entries(topic, repository).at(-1)).toMatchObject({ kind: "delivery", text: "A draft." });
    expect(entries(topic)).toEqual([]);
    expect(hub.conversations.get(topic)?.repository).toBe(repository);
  });

  it.each([undefined, "owner/repository", "owner/elsewhere"])("keeps a repository task in its original topic (%s) and waits for Start", async (topicRepository) => {
    const project = "owner/repository";
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    if (topicRepository !== undefined) {
      const scope = turn(link, topic, [owner(topic, "看看这个仓库")]);
      expect((await scope.call("set_topic_repository", { repository: topicRepository.toUpperCase() })).isError).toBe(false);
      scope.finish();
    }
    const request = turn(link, topic, [owner(topic, "处理仓库配置")]);
    const tool = topicRepository === "owner/elsewhere" ? "open_task_ticket" : "start_light_task";
    expect((await request.call(tool, { ...operation, mode: "transfer", project })).isError).toBe(false);
    expect((await request.call(tool, { ...operation, mode: "transfer", project })).isError).toBe(false);
    request.finish();
    expect(hub.conversations.get(topic)?.repository?.toLowerCase()).toBe(topicRepository);
    expect(run.sent.some((message) => message.type === "work.task")).toBe(false);
    const cards = hub.chains.cards();
    expect(cards).toHaveLength(1);
    const chains = cards.map(({ ticket, fingerprint }) => ({ ticket: ticket.id, fingerprint }));
    expect(await hub.chains.starter.start({ assertion: await assertion({ key, clock }), chains })).toMatchObject({ ok: true });
    await hub.chains.idle();
    const sends = run.sent.filter((message) => message.type === "work.task");
    expect(sends).toMatchObject([{ task: { checkout: null, deploys: false, engine: "codex", environment: {} } }]);
    const started = sends[0]!.task.ticket;
    expect(hub.tickets.get(started)).toMatchObject({ project, repository: null, conversation: topic });
    run.show(started, 1, { kind: "question", id: randomUUID(), text: "Which service?" });
    const card = hub.conversations.get(topic)?.pendingQuestions?.[0];
    expect(card?.questions).toMatchObject([{ prompt: "Which service?", options: [] }]);
    const answers = [{ question: "worker", options: [], text: "Search" }];
    expect(hub.conversations.answerQuestions(topic, card!.id, answers)).toMatchObject({ text: "Search" });
    expect(hub.conversations.answerQuestions(topic, card!.id, answers)).toBeUndefined();
    expect(hub.conversations.get(topic)?.pendingQuestions).toBeUndefined();
    expect(run.sent.filter((message) => message.type === "work.message")).toMatchObject([{ ticket: started, from: "owner", text: "Search" }]);
    run.show(started, 1, { kind: "delivered", text: "Configuration checked.", files: [], report });
    expect(entries(topic, topicRepository).at(-1)).toMatchObject({ kind: "delivery", text: "Configuration checked." });
    expect(hub.conversations.get(topic)?.repository?.toLowerCase()).toBe(topicRepository);
    expect(await (await get("/api/tickets")).json()).toEqual({ tickets: [] });
    expect(hub.waiting.cards()).toEqual([]);
  });

  const device = { serial: "abc", model: "Nothing", state: "device" } as const;
  const mini = { ...mac, hostname: "mini", slots: { total: 2, free: 1 }, phones: [device] };

  it("prefers the USB host over a freer machine, preserves pins and retries on a report", async () => {
    const { link } = connectBrain();
    const air = connectRunner();
    const host = connectRunner(mini);
    const first = await agreed(link, hub.conversations.create().id, { ...writing, phone: true });
    expect(first).toMatchObject({ phone: true, machine: "mini", work: { state: "preparing", phoneSerial: "abc" } });
    expect(host.sent.filter((msg) => msg.type === "work.task")).toMatchObject([{ task: { phoneSerial: "abc" } }]);
    const pinned = await agreed(link, hub.conversations.create().id, { ...writing, machine: "mac", task: "Install over USB with adb" });
    expect(pinned).toMatchObject({ phone: true, machine: "mac", work: { state: "queued", reason: "The phone is not attached to mac" } });
    air.runner.receive({ type: "report", machine: { ...mac, phones: [device] } });
    expect(hub.tickets.get(pinned.id)?.work?.reason).toBe(`The phone is in use by ticket ${ticketReference(first)}`);
    expect(air.sent.some((msg) => msg.type === "work.task")).toBe(false);
    host.show(first.id, 1, { kind: "delivered", text: "Done", files: [], report });
    expect(hub.tickets.get(pinned.id)?.work?.state).toBe("preparing");
    expect(air.sent.filter((msg) => msg.type === "work.task")).toMatchObject([{ task: { ticket: pinned.id, phoneSerial: "abc" } }]);
  });

  it("waits through unauthorized and offline reports and reroutes a stale start without failing", async () => {
    const { link } = connectBrain();
    const air = connectRunner();
    const host = connectRunner({ ...mini, phones: [{ ...device, state: "unauthorized" }] });
    const ticket = await agreed(link, hub.conversations.create().id, { ...writing, phone: true });
    const missing = "No machine reports the phone attached over USB";
    expect(ticket).toMatchObject({ state: "waiting", machine: null, startBlock: { en: missing } });
    host.runner.receive({ type: "report", machine: { ...mini, phones: [{ ...device, state: "offline" }] } });
    await hub.chains.idle();
    expect(hub.tickets.get(ticket.id)?.state).toBe("waiting");
    host.runner.receive({ type: "report", machine: mini });
    await hub.chains.idle();
    expect(hub.tickets.get(ticket.id)).toMatchObject({ machine: "mini", work: { state: "preparing", phoneSerial: "abc" } });
    host.runner.receive({ type: "report", machine: { ...mini, phones: [] } });
    host.runner.receive({ type: "work.deferred", ticket: ticket.id, attempt: 1 });
    expect(hub.tickets.get(ticket.id)?.work).toMatchObject({ state: "queued", reason: missing });
    air.runner.receive({ type: "report", machine: { ...mac, phones: [device] } });
    expect(hub.tickets.get(ticket.id)).toMatchObject({ machine: "mac", work: { state: "preparing", attempt: 1, reason: null } });
    expect(air.sent.filter((msg) => msg.type === "work.task")).toMatchObject([{ task: { ticket: ticket.id, phoneSerial: "abc" } }]);
  });

  it("holds phone-app work while only a desktop is online, then dispatches it to the phone", async () => {
    const { link } = connectBrain();
    const desktop = connectRunner();
    const ticket = await agreed(link, hub.conversations.create().id, { ...operation, phone: true, platform: "android", ownerEngine: "claude" });
    expect(ticket).toMatchObject({ state: "waiting", machine: null, platform: "android" });
    const phone = connectRunner({ ...mac, hostname: "phone", platform: "android" });
    await hub.chains.idle();
    expect(desktop.sent.some((message) => message.type === "work.task")).toBe(false);
    expect(phone.sent.filter((message) => message.type === "work.task")).toMatchObject([{ task: { ticket: ticket.id, engine: "claude" } }]);
  });

  it.each([undefined, "claude"] as const)("runs an operation using the worker order or the owner's engine %s", async (ownerEngine) => {
    const { link } = connectBrain();
    const run = connectRunner();
    hub.settings.setOrder("worker", ["deepseek", "gpt", "claude"]);
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic, { ...operation, engine: "codex", ownerEngine });
    expect(ticket).toMatchObject({ engine: ownerEngine ?? "dsh", brainEngine: null, chosenBy: { engine: ownerEngine === undefined ? "default" : "owner" } });
    expect(run.sent.filter((message) => message.type === "work.task")).toMatchObject([{ task: { engine: ownerEngine ?? "dsh" } }]);
  });

  it("records the brain's machine choice for daily work", async () => {
    const { link } = connectBrain();
    connectRunner();
    const topic = hub.conversations.create().id;
    const request = turn(link, topic, [owner(topic, "处理这个任务")]);
    const result = await request.call("start_light_task", { ...operation, machine: "mac", machineReason: operation.summary });
    expect(result.isError, result.text).toBe(false);
    request.finish();
    expect(hub.tickets.list()[0]).toMatchObject({ machine: "mac", chosenBy: { machine: "brain" }, brainMachine: { constraint: "soft" } });
  });

  it("holds an explicitly requested light-task engine through a worker quota failure", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const request = turn(link, topic, [owner(topic, "请用 mac 上的 Claude")]);
    expect(await request.call("start_light_task", { ...operation, machine: "unknown" })).toMatchObject({ isError: true, text: expect.stringContaining("not registered") });
    const result = await request.call("start_light_task", { ...operation, machine: "mac", ownerEngine: "claude" });
    expect(result).toMatchObject({ isError: false, text: expect.stringContaining("machine mac and engine claude") });
    request.finish();
    const ticket = hub.tickets.list()[0]!;
    expect(ticket).toMatchObject({ machine: "mac", requiredMachine: "mac", engine: "claude", enginePin: "claude" });
    run.show(ticket.id, 1, { kind: "unavailable", category: "limit", reason: "Claude quota reached", until: clock.now() + 10_000, unsent: [] });
    expect(hub.tickets.get(ticket.id)?.work).toMatchObject({ state: "unavailable", engine: "claude" });
    expect(run.sent.filter((message) => message.type === "work.task")).toHaveLength(1);
    clock.advance(11_000);
    tickWork();
    expect(run.sent.filter((message) => message.type === "work.task")).toMatchObject([{ task: { engine: "claude" } }, { task: { engine: "claude" } }]);
  });

  it("accepts a light task with a project alongside unrelated daily work", async () => {
    const { link } = connectBrain();
    const topic = hub.conversations.create().id;
    const request = turn(link, topic, [owner(topic, "处理这些工作")]);
    expect((await request.call("open_task_ticket", { title: writing.title, summary: writing.summary, task: writing.task, kind: "writing" })).isError).toBe(false);
    expect((await request.call("start_light_task", { ...operation, project: "owner/repository" })).isError).toBe(false);
    request.finish();
    expect(hub.conversations.get(topic)?.repository).toBeNull();
  });

  it("moves a topic with labeled and unlabeled light tasks, but refuses a conflicting code ticket", async () => {
    const { link } = connectBrain();
    const topic = hub.conversations.create().id;
    const request = turn(link, topic, [owner(topic, "处理这些工作")]);
    expect((await request.call("start_light_task", writing)).isError).toBe(false);
    expect((await request.call("start_light_task", { ...operation, project: "owner/old" })).isError).toBe(false);

    for (const repository of ["owner/old", null, "owner/new"]) {
      expect((await request.call("set_topic_repository", { repository })).isError).toBe(false);
      expect(hub.conversations.get(topic)?.repository).toBe(repository);
    }

    const repository = "owner/old";
    hub.tickets.open({
      repository, conversation: topic, kind: "feature", title: writing.title, summary: writing.summary,
      issues: [{ repository, number: 1, url: `https://github.com/${repository}/issues/1`, title: writing.title, summary: writing.summary }],
    });
    expect(await request.call("set_topic_repository", { repository: null })).toMatchObject({ isError: true, text: expect.stringContaining("tickets") });
    expect(hub.conversations.get(topic)?.repository).toBe("owner/new");
    request.finish();
  });

  it("waits offline, starts once when a runner returns, and delivers text to the topic and transfer", async () => {
    const { link } = connectBrain();
    const topic = hub.conversations.create().id;
    const answer = turn(link, topic, [owner(topic, "帮我写邮件")]);
    expect(await answer.call("start_light_task", writing)).toMatchObject({ isError: false, text: expect.stringContaining("is waiting") });
    expect((await answer.call("start_light_task", writing)).isError).toBe(false);
    answer.finish();
    expect(hub.tickets.list()).toMatchObject([{ directDelivery: "transfer", state: "waiting" }]);
    const run = connectRunner();
    await hub.chains.idle();
    const calls = run.sent.filter((message) => message.type === "work.task");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.task).toMatchObject({ light: true, checkout: null, engine: "antigravity", model: "gemini-4-hydrogen", effort: "high" });
    const started = calls[0];
    if (started === undefined) throw new Error("The worker was not started");
    const ticket = started.task.ticket;
    expect(await (await get("/api/tickets?scope=open")).json()).toMatchObject({ tickets: [{ id: ticket, directDelivery: "transfer", state: "working" }] });
    expect(hub.waiting.cards()).toEqual([]);
    run.show(ticket, 1, { kind: "phase", phase: "started", detail: "The worker started" });
    run.show(ticket, 1, { kind: "text", block: "progress", delta: "Internal worker output" });
    run.show(ticket, 1, { kind: "delivered", text: "Thank you for your help.", files: [], report });
    expect(entries(topic).map((entry) => entry.kind)).toEqual(["owner", "delivery"]);
    expect(entries(topic).at(-1)).toMatchObject({ kind: "delivery", light: true, text: "Thank you for your help." });
    expect(hub.waiting.cards()).toEqual([]);
    expect(await (await get("/api/tickets")).json()).toEqual({ tickets: [] });
    expect(hub.tickets.history().tickets).toMatchObject([{ id: ticket, state: "delivered" }]);
    expect(await (await get(transferPath)).json()).toMatchObject({ items: [{ title: writing.title.zh, text: "Thank you for your help." }] });
  });

  it("starts on Hydrogen, continues on Flash, and falls back to code only after both hit quota", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const ticket = await agreed(link, hub.conversations.create().id);
    await hub.chains.idle();
    const starts = () => run.sent.filter((message) => message.type === "work.task").map((message) => message.task);
    expect(starts()).toMatchObject([{ attempt: 1, engine: "antigravity", model: "gemini-4-hydrogen", effort: "high" }]);
    run.show(ticket.id, 1, { kind: "phase", phase: "started", detail: "The worker started" });
    run.show(ticket.id, 1, { kind: "session", session: "hydrogen-session" });
    run.show(ticket.id, 1, { kind: "text", block: "draft", delta: "The first draft" });
    run.show(ticket.id, 1, { kind: "unavailable", category: "limit", reason: "Gemini quota reached", until: null, unsent: [] });
    expect(starts()[1]).toMatchObject({ attempt: 2, engine: "antigravity", model: "gemini-3.8-flash", effort: "high", session: null, takeover: true, note: expect.stringContaining("The first draft") });
    expect(hub.defaults.unavailable()).toEqual([]);
    expect(hub.defaults.resolve(ticket)).toMatchObject({ engine: "antigravity", model: "gemini-3.8-flash" });

    run.show(ticket.id, 2, { kind: "phase", phase: "started", detail: "The worker started" });
    run.show(ticket.id, 2, { kind: "unavailable", category: "limit", reason: "Gemini quota reached", until: null, unsent: [] });
    expect(starts()[2]).toMatchObject({ attempt: 3, engine: "codex", model: startingEngineTable.codex.standard.model });
    expect(hub.defaults.resolve(ticket)).toMatchObject({ engine: "codex" });
    expect(hub.tickets.get(ticket.id)).toMatchObject({ state: "working", machine: "mac", round: 0 });
    expect(hub.tickets.switches(ticket.id)).toMatchObject([
      { kind: "switched", from: "antigravity", fromModel: "gemini-4-hydrogen", to: "antigravity", model: "gemini-3.8-flash", machine: "mac", reason: "Gemini quota reached" },
      { kind: "switched", from: "antigravity", fromModel: "gemini-3.8-flash", to: "codex", machine: "mac", reason: "Gemini quota reached" },
    ]);
  });

  it("renders delivered ticket HTML through the isolated route", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic);
    const html = "<style>body { background: rgb(1, 2, 3) }</style>中文";
    const bytes = Buffer.from(html);
    run.show(ticket.id, 1, { kind: "delivered", text: "The page is ready.", textZh: "页面已准备好。", files: [{ name: "page.html", size: bytes.length, mediaType: "text/html" }], report });
    run.runner.receive({ type: "work.file.part", ticket: ticket.id, attempt: 1, name: "page.html", offset: 0, data: bytes.toString("base64"), problem: null });
    const response = await get(`/api/tickets/${ticket.id}/files/page.html/render`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    expect(await response.text()).toBe(html);
    expect(await (await get(transferPath)).json()).toMatchObject({ items: [{ text: "页面已准备好。", files: [{ name: "page.html" }] }] });
    expect((await get(`/api/tickets/${ticket.id}/files/missing.html/render`)).status).toBe(404);
  });

  it("lets the brain inspect a light task image and pass the original to a worker", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic);
    const reference = ticketReference(ticket);
    const name = "design.png";
    const data = await sharp({ create: { width: 9600, height: 2400, channels: 4, background: "#6410ad50" } }).png().toBuffer();
    const file = { name, size: data.length, mediaType: "image/png" };
    const smallPng = await sharp({ create: { width: 24, height: 6, channels: 3, background: "#6410ad" } }).png().toBuffer();
    const small = { name: "thumbnail (1).png", size: smallPng.length, mediaType: "image/png" };
    run.show(ticket.id, 1, { kind: "delivered", text: "Design ready.", files: [file, small], report });
    const early = turn(link, topic);
    const list = { ticket: reference };
    const read = { ...list, name };
    expect(JSON.parse((await early.call("list_ticket_files", list)).text)).toEqual({ files: [], total: 0, nextOffset: null });
    expect((await early.call("read_ticket_file", read)).isError).toBe(true);
    early.finish();
    run.runner.receive({ type: "work.file.part", ticket: ticket.id, attempt: 1, name, offset: 0, data: data.toString("base64"), problem: null });
    run.runner.receive({ type: "work.file.part", ticket: ticket.id, attempt: 1, name: small.name, offset: 0, data: smallPng.toString("base64"), problem: null });

    const delivery = entries(topic).at(-1)!;
    const followUp = hub.conversations.send(topic, "检查这个设计。", [], delivery.id)!;
    const review = turn(link, topic, [followUp.id]);
    expect(hub.conversations.readQuote(topic, delivery.id, 0)?.text).toContain(`task ticket ${reference}`);
    expect(JSON.parse((await review.call("list_ticket_files", list)).text)).toEqual({ files: [{ ...file, attempt: 1, path: `/api/tickets/${ticket.id}/files/design.png` }, { ...small, attempt: 1, path: `/api/tickets/${ticket.id}/files/thumbnail%20%281%29.png` }], total: 2, nextOffset: null });
    const thumbnail = await requestBrainToolContent(hub, "read_ticket_file", { ...list, name: small.name }, review.scope);
    expect(thumbnail).toMatchObject({ isError: false, content: [expect.anything(), { type: "image", mimeType: "image/png", data: smallPng.toString("base64") }] });
    const result = await requestBrainToolContent(hub, "read_ticket_file", read, review.scope);
    expect(result.isError).toBe(false);
    const [description, image] = result.content;
    if (description?.type !== "text" || image?.type !== "image") throw new Error("Expected text metadata and an image content block");
    const preview = Buffer.from(image.data, "base64");
    expect(image.mimeType).toBe("image/webp");
    expect(preview.length).toBeLessThanOrEqual(20 * 1024 * 1024);
    expect(await sharp(preview).metadata()).toMatchObject({ format: "webp", width: 8000, height: 2000, hasAlpha: true });
    const details = JSON.parse(description.text);
    expect(details).toMatchObject({
      file: { ...file, attempt: 1 },
      originalDimensions: { width: 9600, height: 2400 },
      returnedDimensions: { width: 8000, height: 2000 },
      compressed: true, attachment: file,
    });
    expect(readFileSync(details.path)).toEqual(data);
    expect(Buffer.from(await (await get(`/api/tickets/${ticket.id}/files/${name}`)).arrayBuffer())).toEqual(data);

    const resultForWorker = await review.call("start_light_task", {
      ...writing, material: [{ name: "design.png", source: "Light task design original", attachment: details.attachment.id }],
    });
    expect(resultForWorker.isError, resultForWorker.text).toBe(false);
    expect(run.sent.filter(({ type }) => type === "work.task").at(-1)).toMatchObject({
      task: { materials: [{ name: "design.png", attachment: details.attachment }] },
    });
    review.finish();
  });

  it("pages delivered Markdown and JSON as UTF-8 and handles documents and unknown formats", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic);
    const markdown = `${"x".repeat(51_199)}🖼️\n${"y".repeat(48_797)}`;
    const json = JSON.stringify({ design: markdown });
    const pdf = Buffer.from("%PDF-1.7\n");
    const content = [
      { name: "notes.md", mediaType: "text/markdown", data: Buffer.from(markdown) },
      { name: "design.json", mediaType: "application/json", data: Buffer.from(json) },
      { name: "README.log", mediaType: "application/octet-stream", data: Buffer.from("Job done.\n") },
      { name: "manual.pdf", mediaType: "application/pdf", data: pdf },
      { name: "design.pen", mediaType: "application/octet-stream", data: Buffer.from([0xff, 0xe0]) },
      ...Array.from({ length: 46 }, (_, index) => ({ name: `part-${index}.txt`, mediaType: "text/plain", data: Buffer.alloc(0) })),
    ];
    run.show(ticket.id, 1, { kind: "delivered", text: null, files: content.map(({ name, mediaType, data }) => ({ name, mediaType, size: data.length })), report: { ...report, en: "R".repeat(100_000) } });
    for (const { name, data } of content.filter(({ data }) => data.length > 0)) {
      run.runner.receive({ type: "work.file.part", ticket: ticket.id, attempt: 1, name, offset: 0, data: data.toString("base64"), problem: null });
    }
    const review = turn(link, topic);
    const list = { ticket: ticket.code };
    const first = JSON.parse((await review.call("list_ticket_files", list)).text);
    const second = JSON.parse((await review.call("list_ticket_files", { ...list, offset: first.nextOffset })).text);
    expect(first).toMatchObject({ total: 51, nextOffset: 50 });
    expect(first.files).toHaveLength(50);
    expect(second).toMatchObject({ total: 51, nextOffset: null });
    expect([...first.files, ...second.files].map(({ name }) => name)).toEqual(content.map(({ name }) => name).sort());

    const read = async (name: string, offset?: number) => {
      const result = await review.call("read_ticket_file", { ...list, name, offset });
      expect(result.isError, result.text).toBe(false);
      return JSON.parse(result.text);
    };
    for (const [name, expected, nextOffset] of [["notes.md", markdown, 51_199], ["design.json", json, 51_200]] as const) {
      const page = await read(name);
      expect(page).toMatchObject({ kind: "text", offset: 0, nextOffset });
      const next = await read(name, page.nextOffset);
      expect(next).toMatchObject({ kind: "text", offset: nextOffset, nextOffset: null });
      expect(page.text + next.text).toBe(expected);
    }
    const firstReport = (await review.call("read_ticket", list)).text;
    const offset = Number(/offset=(\d+)/.exec(firstReport)?.[1]);
    expect(offset).toBe(64_000);
    const rest = (await review.call("read_ticket", { ...list, offset })).text;
    expect(firstReport.slice(0, offset) + rest).toContain("R".repeat(100_000));
    link.receive({ type: "providers", order: ["gpt"], providers: [
      { provider: "gpt", model: "test", inputCapacity: 1_000_000, effort: "high", available: true, until: null },
    ] });
    expect(await read("notes.md")).toMatchObject({ text: markdown, nextOffset: null });
    expect((await review.call("read_ticket", list)).text).toContain("R".repeat(100_000));
    expect(await read("part-0.txt")).toMatchObject({ kind: "text", text: "", nextOffset: null });
    expect(await read("README.log")).toMatchObject({ kind: "text", text: "Job done.\n", nextOffset: null });
    const document = await read("manual.pdf");
    expect(document).toMatchObject({ kind: "attachment", attachment: { name: "manual.pdf", mediaType: "application/pdf" } });
    expect(readFileSync(document.path)).toEqual(pdf);
    const copy = JSON.parse((await review.call("read_ticket_file", { ...list, name: "notes.md", as_attachment: true })).text);
    expect(readFileSync(copy.path, "utf8")).toBe(markdown);
    hub.database.connection.prepare("INSERT INTO ticket_files (ticket_id, name, size, media_type, data) VALUES (?, ?, ?, ?, ?)")
      .run(ticket.id, "legacy.txt", 4, "text/plain", Buffer.from("Kept"));
    expect(await read("legacy.txt")).toMatchObject({ kind: "text", file: { attempt: null }, text: "Kept", nextOffset: null });
    expect(await read("design.pen")).toEqual({ kind: "metadata", file: { name: "design.pen", size: 2, mediaType: "application/octet-stream", attempt: 1 } });
    expect(await review.call("read_ticket_file", { ...list, name: "missing.md" })).toMatchObject({ isError: true, text: expect.stringContaining("No delivered file") });
    expect((await review.call("read_ticket_file", { ...list, name: "../notes.md" })).isError).toBe(true);
    expect(await review.call("list_ticket_files", { ticket: "ZZ-2000-01-01" })).toEqual({ isError: true, text: "There is no ticket ZZ-2000-01-01." });
    review.finish();
  });

  it("stores a file larger than 100 MiB and over 30 files together in transfer and the reply", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic);
    const bytes = 100 * 1024 * 1024 + 1;
    const file = { name: "large.bin", size: bytes, mediaType: "application/octet-stream" };
    const files = [file, ...Array.from({ length: 30 }, (_, index) => ({ ...file, name: `empty-${index}.bin`, size: 0 }))];
    run.show(ticket.id, 1, { kind: "delivered", text: "Files are ready.", textZh: "文件已准备好。", files, report });
    const fullPart = Buffer.alloc(filePartBytes, 42).toString("base64");
    for (let offset = 0; offset < bytes; offset += filePartBytes) {
      expect(run.sent.at(-1)).toMatchObject({ type: "work.file", name: file.name, offset });
      run.runner.receive({
        type: "work.file.part", ticket: ticket.id, attempt: 1, name: file.name, offset,
        data: bytes - offset < filePartBytes ? Buffer.alloc(bytes - offset, 42).toString("base64") : fullPart, problem: null,
      });
    }
    const delivery = entries(topic).at(-1);
    expect(delivery).toMatchObject({ kind: "delivery", light: true, text: "Files are ready.", files: [{ name: file.name, size: bytes }, ...files.slice(1).map(({ name, size }) => ({ name, size }))] });
    const transfer = await (await get(transferPath)).json() as { items: { title: string; files: { id: string }[] }[] };
    expect(transfer.items).toMatchObject([{ title: writing.title.zh, text: "文件已准备好。", files }]);
    const id = transfer.items[0]?.files[0]?.id;
    for (const url of [`${transferPath}/files/${id}`, `/api/tickets/${ticket.id}/files/${file.name}`]) {
      const response = await get(url, { range: `bytes=${bytes - 1}-${bytes - 1}` });
      expect(response.status).toBe(206);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.of(42));
    }
  });

  it("accepts a spoken stop in its topic and ends the worker with one reply", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic);
    const args = { ticket: ticketReference(ticket), reason: { en: "Stopped", zh: "已停止。" } };
    const stop = turn(link, topic, [owner(topic, "不用了，停一下")]);
    expect((await stop.call("read_ticket", { ticket: args.ticket })).isError).toBe(false);
    expect((await stop.call("stop_ticket", args)).isError).toBe(false);
    stop.finish();
    expect(hub.tickets.get(ticket.id)?.state).toBe("stopped");
    expect(run.sent).toContainEqual({ type: "work.stop", ticket: ticket.id, save: false, remove: true, reportCleanup: true });
    expect(entries(topic).filter((entry) => entry.kind === "notice")).toMatchObject([{ text: "任务「写一封邮件」已停止。" }]);
  });

  it("pushes a delivered light task and a worker question only while their categories are on, and not a spoken stop", async () => {
    const device = createPushDevice();
    expect(hub.push?.subscribe({ endpoint: "http://127.0.0.1:9/device", keys: { p256dh: device.p256dh, auth: device.auth }, applicationServerKey: vapid.publicKey }, "http://localhost")).toBe("saved");
    const received = async () => {
      await hub.push?.idle();
      return pushes.map((body) => PushPayload.parse(JSON.parse(receivePush(device, body)))).sort((one, other) => one.tag.localeCompare(other.tag));
    };
    const { link } = connectBrain();
    const run = connectRunner();
    hub.settings.setPushCategories({ lightTasks: false, questions: false });
    const quiet = await agreed(link, hub.conversations.create().id);
    run.show(quiet.id, 1, { kind: "phase", phase: "started", detail: "Started" });
    run.show(quiet.id, 1, { kind: "question", id: randomUUID(), text: "收件人是谁？" });
    run.show(quiet.id, 1, { kind: "delivered", text: "Thank you.", files: [], report });
    expect(await received()).toEqual([]);
    hub.settings.setPushCategories({ lightTasks: true, questions: true });
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic);
    run.show(ticket.id, 1, { kind: "phase", phase: "started", detail: "Started" });
    run.show(ticket.id, 1, { kind: "question", id: randomUUID(), text: "收件人是谁？" });
    run.show(ticket.id, 1, { kind: "delivered", text: "Thank you.", textZh: "感谢你的帮助。", files: [], report });
    const [question, delivery] = entries(topic).filter((entry) => entry.kind === "question" || entry.kind === "delivery");
    expect(await received()).toEqual([
      { title: "写一封邮件", body: "感谢你的帮助。", url: `/conversations/${topic}?scope=daily&entry=${delivery?.id}`, tag: `light:${ticket.id}` },
      { title: "有问题等你回答", body: "收件人是谁？", url: `/conversations/${topic}?scope=daily&entry=${question?.id}`, tag: `question:${question?.id}` },
    ]);
    const stopped = hub.conversations.create().id;
    const spoken = await agreed(link, stopped);
    const stop = turn(link, stopped, [owner(stopped, "不用了，停一下")]);
    expect((await stop.call("read_ticket", { ticket: ticketReference(spoken) })).isError).toBe(false);
    expect((await stop.call("stop_ticket", { ticket: ticketReference(spoken), reason: { en: "Stopped", zh: "已停止。" } })).isError).toBe(false);
    stop.finish();
    expect(await received()).toHaveLength(2);
  });

  it("runs Agent_wring on the worker and only replies with the library result", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic, operation);
    expect(run.sent).toContainEqual(expect.objectContaining({
      type: "work.task", task: expect.objectContaining({ ticket: ticket.id, engine: "codex", extraMcp: [expect.objectContaining({ name: "agent_wring" })] }),
    }));
    const libraryReport = { en: "Saved Example Video in Agent_wring", zh: "已在 Agent_wring 保存 Example Video。" };
    run.show(ticket.id, 1, {
      kind: "delivered", text: "Video is available.", textZh: "视频可在资料库中查看。", report: libraryReport,
      files: [{ name: "library-export.md", size: 5, mediaType: "text/markdown" }],
    });
    expect(run.sent.some((message) => message.type === "work.file")).toBe(false);
    const delivery = entries(topic).at(-1)!;
    expect(delivery).toMatchObject({ kind: "delivery", text: "Video is available.", textZh: "视频可在资料库中查看。", report: libraryReport, files: [] });
    expect(hub.conversations.get(topic)?.preview?.text).toBe("视频可在资料库中查看。");
    hub.conversations.send(topic, "继续整理", [], delivery.id);
    expect(hub.conversations.readQuote(topic, delivery.id, 0)?.text).toBe("Video is available.");
    expect(await (await get(transferPath)).json()).toMatchObject({ items: [] });
    expect(articleRequests).toEqual([]);
  });

  it("delivers oversized Agent_wring operation text as the two result files", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic, operation);
    const textFiles = { en: "result.en.md", zh: "result.zh.md" };
    const results = [{ name: textFiles.en, body: "Result" }, { name: textFiles.zh, body: "结果" }];
    const files = results.map(({ name, body }) => ({ name, size: Buffer.byteLength(body), mediaType: "text/markdown" }));
    run.show(ticket.id, 1, { kind: "delivered", text: null, textFiles, files: [{ name: "draft.md", size: 5, mediaType: "text/markdown" }, ...files], report });
    for (const { name, body } of results) {
      expect(run.sent.filter(message => message.type === "work.file").at(-1)).toMatchObject({ name });
      run.runner.receive({ type: "work.file.part", ticket: ticket.id, attempt: 1, name, offset: 0, data: Buffer.from(body).toString("base64"), problem: null });
    }
    expect(entries(topic).at(-1)).toMatchObject({ kind: "delivery", text: null, files: files.map(({ name, size }) => ({ name, size })), report });
    expect(await (await get(transferPath)).json()).toMatchObject({ items: [{ text: report.zh, files }] });
  });

  it("writes Agent_wring articles on the ordered Antigravity models and hands off to a code engine when the provider is out", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic, article);
    await hub.chains.idle();
    const assignment = { task: article.task, agentWringArticle: true, extraMcp: [{ name: "agent_wring", url: wringUrl, token: "example-token" }] };
    const starts = () => run.sent.filter((message) => message.type === "work.task").map((message) => message.task);
    expect(starts()).toMatchObject([{ ...assignment, attempt: 1, engine: "antigravity", model: "gemini-4-hydrogen", effort: "high" }]);
    run.show(ticket.id, 1, { kind: "unavailable", category: "limit", reason: "Gemini quota reached", until: null, unsent: [] });
    expect(starts()[1]).toMatchObject({ ...assignment, attempt: 2, engine: "antigravity", model: "gemini-3.8-flash", effort: "high" });
    run.show(ticket.id, 2, { kind: "unavailable", category: "problem", reason: "Sign in required", until: null, unsent: [] });
    expect(starts()[2]).toMatchObject({ ...assignment, attempt: 3, engine: "codex" });
  });

  function articleDelivery(ticket: number) {
    return new Promise<void>((resolve, reject) => {
      const unsubscribe = hub.tickets.subscribe(updated => {
        if (updated.id !== ticket || (updated.state !== "delivered" && updated.work?.state !== "failed")) return;
        clearTimeout(timeout);
        unsubscribe();
        if (updated.state === "delivered") resolve();
        else reject(new Error(updated.work?.reason ?? "Article delivery failed"));
      });
      const timeout = setTimeout(() => {
        unsubscribe();
        reject(new Error(`Timed out waiting for article delivery on ticket ${ticket}`));
      }, 30_000);
    });
  }

  it.each(["done", "failed"] as const)("delivers unsaved HTML to the topic and transfer for a %s article", async (outcome) => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic, article);
    const file = { name: "a.html", size: 5, mediaType: "text/html" };
    run.show(ticket.id, 1, { kind: "delivered", outcome, text: null, report, files: [file] });
    expect(run.sent.at(-1)).toMatchObject({ type: "work.file", name: file.name });
    run.runner.receive({ type: "work.file.part", ticket: ticket.id, attempt: 1, name: file.name, offset: 0, data: Buffer.from("draft").toString("base64"), problem: null });
    expect(hub.tickets.get(ticket.id)).toMatchObject(outcome === "done" ? { state: "delivered" } : { work: { state: "failed", failure: "task-failed" } });
    expect(entries(topic).at(-1)).toMatchObject({ kind: "delivery", files: [{ name: file.name }] });
    const transfer = await (await get(transferPath)).json() as { items: { files: { id: string }[] }[] };
    expect(transfer.items).toMatchObject([{ files: [{ name: file.name }] }]);
    expect(await (await get(transferPath + "/files/" + transfer.items[0]?.files[0]?.id)).text()).toBe("draft");
    expect(await (await get(`/api/tickets/${ticket.id}/files/a.html`)).text()).toBe("draft");
    expect(articleRequests).toEqual([]);
  });

  it("rejects completed articles without products or files", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const ticket = await agreed(link, hub.conversations.create().id, article);
    run.show(ticket.id, 1, { kind: "delivered", text: null, report, files: [] });
    expect(hub.tickets.get(ticket.id)?.work?.reason).toContain("product IDs or files");
  });

  it("keeps both pages when a saved product shares a runner file name", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const ticket = await agreed(link, hub.conversations.create().id, article);
    const name = `${product}.html`;
    replyArticle = (_request, response) => response.writeHead(200, { "content-type": "text/html" }).end(savedHtml);
    const published = articleDelivery(ticket.id);
    run.show(ticket.id, 1, { kind: "delivered", products: [product], text: null, report, files: [{ name, size: 5, mediaType: "text/html" }] });
    run.runner.receive({ type: "work.file.part", ticket: ticket.id, attempt: 1, name, offset: 0, data: Buffer.from("draft").toString("base64"), problem: null });
    await published;
    expect(await (await get(`/api/tickets/${ticket.id}/files/${name}`)).text()).toBe("draft");
    expect(await (await get(`/api/tickets/${ticket.id}/files/${product}%20(2).html`)).text()).toBe(savedHtml);
  });

  it("retries a transient fetch and delivers only the saved HTML in the topic and transfer", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic, article);
    replyArticle = (_request, response) => {
      if (articleRequests.length === 1) response.writeHead(503).end();
      else response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(savedHtml);
    };
    const published = articleDelivery(ticket.id);
    run.show(ticket.id, 1, { kind: "delivered", products: [product], text: "Worker summary", report, files: [] });

    const name = `${product}.html`;
    const size = Buffer.byteLength(savedHtml);
    await published;
    expect(entries(topic).at(-1)).toMatchObject({
      kind: "delivery", light: true, title: article.title, text: null, report: null, files: [{ name, size }],
    });
    expect(hub.tickets.get(ticket.id)).toMatchObject({ state: "delivered", report });
    expect(run.sent.some((message) => message.type === "work.file")).toBe(false);
    const request = { path: `/library/products/${product}/article.html`, authorization: "Bearer example-token" };
    expect(articleRequests).toEqual([request, request]);
    const transfer = await (await get(transferPath)).json() as { items: { files: { id: string }[] }[] };
    expect(transfer.items).toMatchObject([{ title: article.title.zh, text: "", files: [{ name, size }] }]);
    const id = transfer.items[0]?.files[0]?.id;
    for (const path of [`/api/tickets/${ticket.id}/files/${name}`, `${transferPath}/files/${id}`]) {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(savedHtml));
    }
    const preview = await get(`/api/tickets/${ticket.id}/files/${name}/render`);
    expect(preview.status).toBe(200);
    expect(await preview.text()).toBe(savedHtml);
  });

  it("delivers duplicate UTF-8 article names separately and serves downloads and previews", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic, article);
    const name = "文章：标题.html";
    replyArticle = (_request, response) => response.writeHead(200, {
      "content-type": "text/html",
      "content-disposition": `inline; filename="fallback.html"; filename*=UTF-8''${encodeURIComponent(name)}`,
    }).end(savedHtml);
    const published = articleDelivery(ticket.id);
    run.show(ticket.id, 1, { kind: "delivered", products: [product, otherProduct], text: null, report, files: [] });
    const names = [name, "文章：标题 (2).html"];
    await published;
    expect(entries(topic).at(-1)).toMatchObject({ files: names.map((fileName) => ({ name: fileName })) });
    for (const fileName of names) {
      const path = `/api/tickets/${ticket.id}/files/${encodeURIComponent(fileName)}`;
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-disposition")).toBe(`attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
      expect(await response.text()).toBe(savedHtml);
      const preview = await get(`${path}/render`);
      expect(preview.status).toBe(200);
      expect(await preview.text()).toBe(savedHtml);
    }
  });

  it.each([20, 65])("delivers a %i MiB saved article to the topic and transfer list", async (megabytes) => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic, article);
    const name = `${product}.html`;
    const page = Buffer.from(savedHtml);
    const padding = Buffer.alloc(1024 * 1024, 0x20);
    const size = megabytes * padding.length;
    replyArticle = (_request, response) => {
      const chunks = function* () {
        yield page;
        for (let index = 1; index < megabytes; index += 1) yield padding;
        yield padding.subarray(page.length);
      };
      response.writeHead(200, { "content-type": "text/html" });
      void pipeline(Readable.from(chunks()), response).catch(error => response.destroy(error));
    };
    const published = articleDelivery(ticket.id);
    run.show(ticket.id, 1, { kind: "delivered", products: [product], text: null, report, files: [] });
    await published;
    expect(entries(topic).at(-1)).toMatchObject({ kind: "delivery", files: [{ name, size }] });
    const transfer = await (await get(transferPath)).json() as { items: { files: { id: string }[] }[] };
    expect(transfer.items).toMatchObject([{ files: [{ name, size }] }]);
    const id = transfer.items[0]?.files[0]?.id;
    for (const path of [`/api/tickets/${ticket.id}/files/${name}`, `${transferPath}/files/${id}`]) {
      const download = await get(path, { Range: `bytes=0-${page.length - 1}` });
      expect(download.headers.get("content-range")).toBe(`bytes 0-${page.length - 1}/${size}`);
      expect(await download.text()).toBe(savedHtml);
      const preview = await get(`${path}/render`);
      if (megabytes === 20) {
        expect(preview.status).toBe(200);
        expect(preview.headers.get("content-length")).toBe(String(size));
        await preview.body?.cancel();
      } else {
        expect(preview.status).toBe(404);
        await preview.body?.cancel();
      }
    }
  });

  it("delivers an article after Agent_wring answers 503 for 30 seconds, without sending a worker again", async () => {
    const { link, inputs } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic, article);
    let down = 30_000;
    replyArticle = (_request, response) => {
      if (down > 0) response.writeHead(503).end();
      else response.writeHead(200, { "content-type": "text/html" }).end(savedHtml);
    };
    const seen: unknown[] = [];
    onArticleWait = () => {
      down -= articleWaits.at(-1)!;
      seen.push(hub.tickets.get(ticket.id)?.work);
      clock.advance(6 * 60_000);
      tickWork();
    };
    run.show(ticket.id, 1, { kind: "phase", phase: "started", detail: "Started" });
    const published = articleDelivery(ticket.id);
    run.show(ticket.id, 1, { kind: "delivered", products: [product], text: null, report, files: [] });
    await published;
    expect(articleWaits).toEqual([5_000, 10_000, 20_000]);
    expect(seen[0]).toMatchObject({ attempt: 1, state: "running", reason: fetchingArticleReason });
    expect(inputs.filter(({ text }) => text.includes("has been silent"))).toEqual([]);
    expect(hub.tickets.get(ticket.id)).toMatchObject({ state: "delivered", work: { attempt: 1, state: "finished", reason: null } });
    expect(run.sent.filter((message) => message.type === "work.task")).toHaveLength(1);
    expect(await (await get(`/api/tickets/${ticket.id}/files/${product}.html`)).text()).toBe(savedHtml);
  });

  it("keeps fetching through an outage that drops the connection, at most five minutes apart, and stops with the ticket", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const ticket = await agreed(link, hub.conversations.create().id, article);
    replyArticle = (_request, response) => {
      response.destroy();
    };
    const stopped = Promise.withResolvers<void>();
    onArticleWait = () => {
      if (articleWaits.length === 9) {
        hub.tickets.stop(ticket.id, { en: "Stopped", zh: "停止" });
        stopped.resolve();
      }
    };
    run.show(ticket.id, 1, { kind: "delivered", products: [product], text: null, report, files: [] });
    await stopped.promise;
    expect(articleWaits).toEqual([5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000]);
    expect(hub.tickets.get(ticket.id)).toMatchObject({ state: "stopped", work: { attempt: 1, state: "stopped" } });
  });

  it("fails on the first 404 without delivering a partial result", async () => {
    const { link, inputs } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic, article);
    replyArticle = (request, response) => {
      if (request.url === `/library/products/${product}/article.html`) response.writeHead(200, { "content-type": "text/html" }).end(savedHtml);
      else response.writeHead(404).end();
    };
    run.show(ticket.id, 1, { kind: "delivered", products: [product, otherProduct], text: "Worker summary", report, files: [] });

    const reason = `Agent_wring article ${otherProduct} could not be fetched: HTTP 404`;
    await expect.poll(() => hub.tickets.get(ticket.id), { timeout: 5_000 }).toMatchObject({
      work: { state: "failed", failure: "lost", reason: expect.stringContaining(reason) },
    });
    expect(inputs.at(-1)?.text).toContain(reason);
    expect(inputs.at(-1)?.text).toContain("guide_ticket");
    expect(articleRequests.map(({ path }) => path)).toEqual([product, otherProduct].map((id) => `/library/products/${id}/article.html`));
    expect(articleWaits).toEqual([]);
    expect(entries(topic).map((entry) => entry.kind)).toEqual(["owner"]);
    expect(await (await get(transferPath)).json()).toMatchObject({ items: [] });
    expect((await get(`/api/tickets/${ticket.id}/files/${product}.html`)).status).toBe(404);
  });

  it("rejects an older runner's article hand-back without a product ID", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic, article);
    run.show(ticket.id, 1, { kind: "delivered", text: "Worker summary", report, files: [] });

    expect(hub.tickets.get(ticket.id)).toMatchObject({ work: { state: "failed", reason: expect.stringContaining("product IDs") } });
    expect(entries(topic).map((entry) => entry.kind)).toEqual(["owner"]);
    expect(articleRequests).toEqual([]);
  });

  it("resumes the stored hand-back after a hub restart and delivers all saved articles without a runner", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic, article);
    replyArticle = (_request, response) => {
      response.writeHead(200, { "content-type": "text/html" }).write("Partial HTML");
    };
    run.show(ticket.id, 1, { kind: "delivered", products: [product, otherProduct], text: null, report, files: [] });
    await expect.poll(() => articleRequests.length).toBe(1);
    await hub.close();

    replyArticle = (_request, response) => response.writeHead(200, { "content-type": "text/html" }).end(savedHtml);
    await startHub();
    await expect.poll(() => entries(topic).filter((entry) => entry.kind === "delivery"), { timeout: 5_000 }).toMatchObject([{
      files: [product, otherProduct].map((id) => ({ name: `${id}.html`, size: Buffer.byteLength(savedHtml) })), text: null, report: null,
    }]);
    expect(hub.tickets.get(ticket.id)).toMatchObject({ state: "delivered", work: { attempt: 1, state: "finished" } });
    expect(await (await get(`/api/tickets/${ticket.id}/files/${product}.html`)).text()).toBe(savedHtml);
  });

  it("shows a worker question in the topic and on the board and forwards the owner's answer once", async () => {
    const { link, inputs } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic);
    const internal = { ticket: ticketReference(ticket) };
    const question = "邮件收件人是谁？";
    run.show(ticket.id, 1, { kind: "phase", phase: "started", detail: "Started" });
    run.show(ticket.id, 1, { kind: "question", id: randomUUID(), text: question });
    expect(entries(topic).at(-1)).toMatchObject({ kind: "question", questions: [{ prompt: question }] });
    const silenceInputs = () => inputs.filter(({ text }) => text.includes("has been silent"));
    clock.advance(6 * 60_000);
    tickWork();
    expect(silenceInputs()).toEqual([]);
    const empty = turn(link, topic);
    expect((await empty.call("answer_light_task", internal)).isError).toBe(true);
    empty.finish();
    const attachment = await hub.attachments.copy({ name: "note.txt", size: 4, mediaType: "text/plain" }, Buffer.from("note"));
    const reply = hub.conversations.send(topic, "给 Maya", [attachment]);
    const answer = turn(link, topic, [reply!.id]);
    expect(inputs.at(-1)?.text).toContain(question);
    const response = await answer.call("answer_worker", internal);
    expect(response.isError, response.text).toBe(false);
    expect((await answer.call("answer_light_task", internal)).isError).toBe(true);
    answer.finish();
    expect(run.sent.filter((message) => message.type === "work.message")).toMatchObject([{ from: "owner", text: "给 Maya", attachments: [attachment] }]);
    expect(hub.attachments.granted(ticket.id, attachment.id)).toBe(true);
    run.show(ticket.id, 1, { kind: "phase", phase: "turn", detail: "Writing the email" });
    clock.advance(3 * 60_000);
    tickWork();
    expect(silenceInputs()).toMatchObject([{ conversation: topic, text: expect.stringContaining("has been silent for 3 minutes") }]);
    expect(hub.conversations.get(topic)?.pendingQuestions).toBeUndefined();
  });

  it("relays the owner's answer from the turn that resumes the one a brain restart cut off", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic);
    run.show(ticket.id, 1, { kind: "phase", phase: "started", detail: "Started" });
    run.show(ticket.id, 1, { kind: "question", id: randomUUID(), text: "Who receives the email?" });
    turn(link, topic, [owner(topic, "To Maya")]);

    const restarted = connectBrain();
    const resume = turn(restarted.link, topic, [restarted.inputs.at(-1)!.id]);
    const response = await resume.call("answer_worker", { ticket: ticketReference(ticket) });
    expect(response.isError, response.text).toBe(false);
    expect(run.sent.filter((message) => message.type === "work.message")).toMatchObject([{ from: "owner", text: "To Maya" }]);
  });

  it("delivers one instruction to the worker when the owner dismisses its question", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic);
    run.show(ticket.id, 1, { kind: "question", id: randomUUID(), text: "Continue?" });
    const id = hub.conversations.get(topic)?.pendingQuestions?.[0]?.id;
    const headers = { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json" };
    const dismiss = () => fetch(`http://127.0.0.1:${hub.address.port}/api/conversations/${topic}/questions/dismiss`, {
      method: "POST", headers, body: JSON.stringify({ id }),
    });
    expect(await (await dismiss()).json()).toMatchObject({ answer: { kind: "dismissed" } });
    expect((await dismiss()).ok).toBe(true);
    expect(hub.conversations.get(topic)?.pendingQuestions).toBeUndefined();
    expect(run.sent.filter((message) => message.type === "work.message")).toMatchObject([{
      ticket: ticket.id, from: "owner", text: expect.stringContaining("Continue with your best judgment and record the choice as a decision"),
    }]);
  });

  it("retires a stopped worker question and rejects a late board answer", async () => {
    const { link } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic);
    run.show(ticket.id, 1, { kind: "question", id: randomUUID(), text: "Continue?" });
    const card = hub.conversations.get(topic)?.pendingQuestions?.[0];
    expect(card?.questions[0]?.prompt).toBe("Continue?");
    expect(hub.conversations.withdrawQuestion(card!.id, "Dismiss")).toBe("worker");
    hub.tickets.stop(ticket.id, report);
    expect(hub.conversations.get(topic)?.pendingQuestions).toBeUndefined();
    expect(hub.conversations.answerQuestions(topic, card!.id, [{ question: "worker", options: [], text: "Yes" }])).toBeUndefined();
    expect(run.sent.some((message) => message.type === "work.message")).toBe(false);
  });

  it("clears a pending worker question when a brain message reaches the worker", async () => {
    const { link, inputs } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic);
    run.show(ticket.id, 1, { kind: "phase", phase: "started", detail: "Started" });
    run.show(ticket.id, 1, { kind: "question", id: randomUUID(), text: "Ready?" });
    const guidance = turn(link, topic);
    const response = await guidance.call("message_worker", { ticket: ticketReference(ticket), text: "Yes" });
    expect(response.isError, response.text).toBe(false);
    guidance.finish();
    const message = run.sent.find((item) => item.type === "work.message");
    if (message?.type !== "work.message") throw new Error("Missing worker message");
    run.show(ticket.id, 1, { kind: "message", id: message.id, from: "brain", text: "Yes", delivery: "steered" });
    const next = turn(link, topic, [owner(topic, "Continue")]);
    expect(inputs.at(-1)?.text).not.toContain("Ready?");
    expect((await next.call("answer_light_task", { ticket: ticketReference(ticket) })).isError).toBe(true);
    next.finish();
  });

  it("guides three rounds privately and publishes a single final failure line", async () => {
    const { link, inputs } = connectBrain();
    const run = connectRunner();
    const topic = hub.conversations.create().id;
    const ticket = await agreed(link, topic);
    const reference = ticketReference(ticket);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      run.show(ticket.id, attempt, { kind: "delivered", outcome: "failed", text: null, files: [], report: { en: "No result", zh: "没有结果" } });
      if (attempt === 4) break;
      const input = inputs.at(-1);
      if (input === undefined) throw new Error("The hub did not ask the brain to guide the retry");
      expect(input.text).toContain("guide_ticket");
      expect(entries(topic).map((entry) => entry.kind)).toEqual(["owner"]);
      const guidance = turn(link, topic, [input.id]);
      link.receive({ type: "text", ...guidance.scope, block: "internal", delta: "Internal failure detail" });
      expect((await guidance.call("read_ticket", { ticket: reference })).isError).toBe(false);
      const retry = await guidance.call("guide_ticket", { ticket: reference, guidance: { en: "Try using the available material", zh: "使用现有材料重试" } });
      expect(retry.isError, retry.text).toBe(false);
      guidance.finish();
    }
    expect(hub.tickets.get(ticket.id)).toMatchObject({ state: "stopped", round: 3 });
    expect(entries(topic).filter((entry) => entry.kind === "notice")).toMatchObject([{ text: "任务「写一封邮件」未能完成。" }]);
    expect(hub.conversations.detail(topic)?.turns).toHaveLength(1);
    expect(hub.waiting.cards()).toEqual([]);
  });
});
