import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  allowanceFrom,
  AllowanceReport,
  type AllowanceReading,
  brainToolsPath,
  defaultMachineLoadSettings,
  type MachineReport,
  ReassignOptions,
  protocolVersion,
  PushPayload,
  ServerMessage,
  type StartCard,
  TicketList,
  unknownAllowance,
  type WaitingCard,
  WaitingList,
  topicWindowSize,
} from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachBrain, callBrainTool, requestBrainTool, startToolTurn } from "./testing/brain-tools.js";
import WebSocket from "ws";
import type { Hub } from "./hub.js";
import { createPushDevice, receivePush } from "./push-device.js";
import { generateVapidKeys, type VapidKeys } from "./push.js";
import { allowancePath, chainChoicePath, chainStartPath, engineTablePath } from "./server.js";
import { assertion, keySet, personClaims, serviceClaims, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { testCredentials } from "./testing/commands.js";
import { type FakeGitHub, fakeGitHub } from "./testing/github.js";
import { startTestHub } from "./testing/http.js";
import type { TicketWork } from "./tickets.js";

const sandbox = "novan-xu/super-agent-sandbox";
const other = "novan-xu/other-sandbox";

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let github: FakeGitHub;
let vapid: VapidKeys;
let hub: Hub | undefined;
const sockets: WebSocket[] = [];
const pushes: Buffer[] = [];

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-chains-api-"));
  clock = new TestClock();
  key = await signingKey("key-1");
  github = fakeGitHub();
  github.repositories.set(sandbox, []);
  github.repositories.set(other, []);
  vapid = generateVapidKeys();
  pushes.splice(0);
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.terminate();
  }
  await hub?.close();
  hub = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

const begun: number[] = [];
const reassigned: string[] = [];

const work: TicketWork = {
  begin: (ticket) => {
    begun.push(ticket.id);
  },
  stop: () => undefined,
  reassign: (ticket) => {
    reassigned.push(`${ticket.id} ${ticket.machine ?? ""} ${ticket.engine ?? ""} ${ticket.model ?? ""} ${ticket.effort ?? ""}`);
  },
};

function machineReport(platform: MachineReport["platform"], allowances: readonly AllowanceReading[] = []): MachineReport {
  return {
    hostname: "test-machine",
    platform,
    release: "1",
    arch: "x64",
    user: "owner",
    slots: { total: 2, free: 2 },
    programs: [
      {
        id: "codex",
        installed: true,
        path: "codex",
        version: "1",
        models: [
          { id: "gpt-6.1-sol", efforts: ["medium", "high"] },
          { id: "gpt-6.1-terra", efforts: ["high"] },
          { id: "gpt-6-luna", efforts: ["medium"] },
        ],
        source: "program",
        problem: null,
      },
      {
        id: "claude",
        installed: true,
        path: "claude",
        version: "1",
        models: [
          { id: "claude-opus-5-5", efforts: ["high", "max"] },
          { id: "claude-sonnet-5-5", efforts: ["high"] },
        ],
        source: "program",
        problem: null,
      },
      { id: "dsh", installed: true, path: "dsh", version: "1", models: [{ id: "deepseek-flash", efforts: ["low", "high", "max"] }], source: "configuration", problem: null },
    ],
    allowances: [...allowances],
  };
}

const sent: unknown[] = [];

function connect(running: Hub, name: string, report: MachineReport): void {
  if (running.machines.get(name) === undefined) {
    running.machines.add({ name, accessClientId: `${name}.access` });
  }
  const machine = running.machines.get(name);
  if (machine === undefined) {
    throw new Error("machine missing");
  }
  running.runners.attach(machine, { send: (message) => void sent.push(message), close: () => undefined }).receive({ type: "hello", protocol: protocolVersion, machine: report, works: [] });
}

async function stateDefaults(running: Hub): Promise<void> {
  const pending = running.tickets.list({ open: true }).filter((ticket) => ticket.state === "pending" && ticket.difficultyReason === null);
  if (pending.length === 0) {
    return;
  }
  const stated = await callBrainTool(running, "choose_defaults", {
    chains: pending.map((ticket) => ({
      ticket: ticket.code,
      kind: ticket.kind,
      issues: ticket.issues.map((issue) => ({ number: issue.number, difficulty: "standard" })),
      reason: { en: "Bounded work in one module", zh: "限定在一个模块里的工作" },
      platform: "windows",
    })),
  });
  expect(stated.isError, stated.text).toBe(false);
}

async function start(): Promise<Hub> {
  begun.splice(0);
  reassigned.splice(0);
  hub = await startTestHub({
    config: { ...testConfig(dataDir), vapid },
    keySource: staticKeySource(keySet(key)),
    clock,
    targets: [github],
    credentials: testCredentials,
    ticketWork: work,
    pushFetch: (_input, init) => {
      pushes.push(Buffer.from(init?.body as Uint8Array));
      return Promise.resolve(new Response(null, { status: 201 }));
    },
  });
  connect(hub, "pc", machineReport("win32"));
  return hub;
}

function base(running: Hub): string {
  return `http://127.0.0.1:${running.address.port}`;
}

function brainToken(): string {
  return readFileSync(join(dataDir, "brain.token"), "utf8").trim();
}

async function fileIssue(running: Hub, title: string, zh: string, repository = sandbox): Promise<void> {
  const filed = await callBrainTool(running, "file_issue", {
    repository,
    title: { en: title, zh },
    summary: { en: `${title}.`, zh: `${zh}。` },
    body: `## Goal\n\n${title}.`,
    kind: "feature",
  });
  expect(filed.isError).toBe(false);
}

interface StartCall {
  readonly token?: string | null;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

async function startCall(running: Hub, call: StartCall): Promise<Response> {
  const headers = new Headers({ origin: base(running), "content-type": "application/json", ...call.headers });
  const proof = call.token === undefined ? await assertion({ key, clock }) : call.token;
  if (proof !== null) {
    headers.set("Cf-Access-Jwt-Assertion", proof);
  }
  return fetch(`${base(running)}${chainStartPath}`, { method: "POST", headers, body: call.body ?? "{}" });
}

async function waitingCards(running: Hub): Promise<WaitingCard[]> {
  const response = await fetch(`${base(running)}/api/waiting`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
  return WaitingList.parse(await response.json()).cards;
}

async function startCards(running: Hub): Promise<StartCard[]> {
  return (await waitingCards(running)).flatMap((card) => (card.kind === "start" ? [card] : []));
}

async function startBody(running: Hub, ...tickets: number[]): Promise<string> {
  await stateDefaults(running);
  const cards = await startCards(running);
  return JSON.stringify({
    chains: tickets.map((ticket) => ({ ticket, fingerprint: cards.find((card) => card.ticket.id === ticket)?.fingerprint ?? "" })),
  });
}

async function fileThree(running: Hub): Promise<void> {
  await fileIssue(running, "Parse dates", "解析日期");
  await fileIssue(running, "Parse times", "解析时间");
  await fileIssue(running, "Write the guide", "写使用说明");
  const arranged = await callBrainTool(running, "arrange_chains", {
    chains: [
      { name: "parser", repository: sandbox, issues: [1, 2], title: { en: "Parse dates and times", zh: "解析日期和时间" }, summary: { en: "Both change the parser.", zh: "两件都改解析器。" } },
      { name: "guide", repository: sandbox, issues: [3] },
    ],
  });
  expect(arranged.isError).toBe(false);
  expect(arranged.text).toContain("Chain parser is ticket AA-2026-11-17");
  expect(arranged.text).toContain("Chain guide is ticket AC-2026-11-17");
  expect(arranged.text).toContain("Closed as joined into other chains: ticket AB-2026-11-17.");
}

class Inbox {
  readonly messages: ServerMessage[] = [];
  private readonly wakers = new Set<() => void>();

  constructor(socket: WebSocket) {
    socket.on("message", (data) => {
      this.messages.push(ServerMessage.parse(JSON.parse(String(data))));
      for (const wake of [...this.wakers]) {
        wake();
      }
    });
  }

  until(predicate: () => boolean): Promise<void> {
    return new Promise((resolve) => {
      const check = () => {
        if (predicate()) {
          this.wakers.delete(check);
          resolve();
        }
      };
      this.wakers.add(check);
      check();
    });
  }

  lastCards(): readonly WaitingCard[] {
    return this.messages.flatMap((message) => (message.type === "waiting" ? [message.cards] : [])).at(-1) ?? [];
  }

  ticketState(id: number): string | undefined {
    return this.messages.flatMap((message) => (message.type === "ticket" && message.ticket.id === id ? [message.ticket.state] : [])).at(-1);
  }
}

async function page(running: Hub): Promise<Inbox> {
  const socket = new WebSocket(`ws://127.0.0.1:${running.address.port}/ws`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
  sockets.push(socket);
  const inbox = new Inbox(socket);
  await inbox.until(() => inbox.messages.some((message) => message.type === "tickets"));
  return inbox;
}

describe("conversation chain cards", () => {
  it("writes one card for a turn and starts its recorded arrangement", async () => {
    const running = await start();
    const topic = running.conversations.create().id;
    const brain = attachBrain(running);
    const turn = startToolTurn(brain, topic);
    const filed = await requestBrainTool(running, "file_issue", {
      repository: sandbox, title: { en: "Update parser", zh: "更新解析器" },
      summary: { en: "Update the parser", zh: "更新解析器" }, body: "## Goal\n\nUpdate the parser.", kind: "feature",
    }, turn);
    expect(filed.isError, filed.text).toBe(false);
    const arranged = await requestBrainTool(running, "arrange_chains", { chains: [{ name: "one", repository: sandbox, issues: [1] }] }, turn);
    expect(arranged.isError, arranged.text).toBe(false);
    const ticket = running.tickets.list({ open: true })[0]!;
    const defaults = { chains: [{ ticket: ticket.code, kind: "feature", issues: [{ number: 1, difficulty: "standard" }], reason: { en: "A small change", zh: "小改动" }, platform: "windows" }] };
    expect((await requestBrainTool(running, "choose_defaults", defaults, turn)).isError).toBe(false);
    brain.receive({ type: "turn.finished", ...turn, outcome: "completed", reason: null });
    const entries = running.conversations.detail(topic)?.entries.filter((entry) => entry.kind === "chains") ?? [];
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    if (entry?.kind !== "chains") throw new Error("missing chains entry");
    expect(entry.chains).toEqual([{ ticket: ticket.id, fingerprint: (await cardOf(running, ticket.id)).fingerprint }]);
    for (let index = 0; index < topicWindowSize; index += 1) running.conversations.send(topic, `Later ${index}`);
    expect(running.conversations.detail(topic)?.pending).toEqual([entry]);
    expect((await startCall(running, { body: JSON.stringify({ chains: entry.chains }) })).status).toBe(202);
    expect(running.conversations.detail(topic)?.pending).toEqual([]);
  });
});

describe("chains from filing to start", () => {
  it("makes three issues two chains, shows them as start cards, and one start begins both", async () => {
    const running = await start();
    const inbox = await page(running);
    await fileThree(running);
    await inbox.until(() => inbox.lastCards().filter((card) => card.kind === "start").length === 2);
    const cards = await startCards(running);
    const shown = cards.map((card) => [card.ticket.id, card.ticket.issues.map((issue) => issue.title.zh), card.before, card.startable]);
    expect(shown.sort()).toEqual([
      [1, ["解析日期", "解析时间"], [], true],
      [3, ["写使用说明"], [], true],
    ]);
    const response = await startCall(running, { body: await startBody(running, 1, 3) });
    expect(response.status).toBe(202);
    const started = TicketList.parse(await response.json());
    expect(started.tickets.map((ticket) => [ticket.id, ticket.state])).toEqual([
      [1, "working"],
      [3, "working"],
    ]);
    await inbox.until(() => inbox.ticketState(1) === "working" && inbox.ticketState(3) === "working" && inbox.lastCards().length === 0);
    await running.chains.idle();
    expect(begun.sort()).toEqual([1, 3]);
    expect((await callBrainTool(running, "read_ticket", { ticket: "aa" })).text).toContain("pending -> working");
  });

  it("counts pending chains as waiting for the owner, and sends one notification when new chains are ready", async () => {
    const running = await start();
    const device = createPushDevice();
    const subscribed = await fetch(`${base(running)}/api/push/subscription`, {
      method: "POST",
      headers: { origin: base(running), "content-type": "application/json", "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) },
      body: JSON.stringify({ endpoint: "http://127.0.0.1:9/device", keys: { p256dh: device.p256dh, auth: device.auth }, applicationServerKey: vapid.publicKey }),
    });
    expect(subscribed.status).toBe(200);
    await fileIssue(running, "Parse dates", "解析日期");
    await fileIssue(running, "Parse times", "解析时间");
    await running.push?.idle();
    expect(await waitingCards(running)).toHaveLength(2);
    const payloads = pushes.map((body) => PushPayload.parse(JSON.parse(receivePush(device, body))));
    expect(payloads.length).toBeGreaterThanOrEqual(1);
    expect(payloads.length).toBeLessThanOrEqual(2);
    expect(payloads[0]).toMatchObject({ title: "等你", body: "有新的工单可以开始", tag: "start" });
    const before = pushes.length;
    await callBrainTool(running, "arrange_chains", { chains: [{ name: "a", repository: sandbox, issues: [1] }, { name: "b", repository: sandbox, issues: [2], after: ["a"] }] });
    await running.push?.idle();
    expect(pushes.length).toBe(before);
  });

  it("refuses an arrangement with a cycle, and changes nothing", async () => {
    const running = await start();
    await fileIssue(running, "Parse dates", "解析日期");
    await fileIssue(running, "Parse times", "解析时间");
    const cards = await startCards(running);
    const refused = await callBrainTool(running, "arrange_chains", {
      chains: [
        { name: "a", repository: sandbox, issues: [1], after: ["b"] },
        { name: "b", repository: sandbox, issues: [2], after: ["a"] },
      ],
    });
    expect(refused).toEqual({ isError: true, text: "Nothing was changed: it has a cycle: chain a waits for chain b waits for chain a" });
    expect(await startCards(running)).toEqual(cards);
    const missing = await callBrainTool(running, "arrange_chains", { chains: [{ name: "a", repository: sandbox, issues: [1, 5], title: { en: "x", zh: "某事" }, summary: { en: "x", zh: "某事" } }] });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain("#5");
    expect(await startCards(running)).toEqual(cards);
  });

  it("cuts a chain between two repositories, and the second begins by itself when the first merges", async () => {
    const running = await start();
    const inbox = await page(running);
    await fileIssue(running, "Add the endpoint", "加接口");
    await fileIssue(running, "Call the endpoint", "调用接口", other);
    const arranged = await callBrainTool(running, "arrange_chains", {
      chains: [
        { name: "server", repository: sandbox, issues: [1] },
        { name: "client", repository: other, issues: [1], after: ["server"] },
      ],
    });
    expect(arranged.text).toContain("Chain client is ticket AB-2026-11-17 in novan-xu/other-sandbox: #1; after ticket AA-2026-11-17.");
    const cards = await startCards(running);
    expect(cards.find((card) => card.ticket.id === 2)).toMatchObject({ before: [{ id: 1, title: { zh: "加接口" }, state: "pending" }], startable: false });
    expect((await startCall(running, { body: await startBody(running, 1) })).status).toBe(202);
    expect(running.tickets.get(2)?.state).toBe("waiting");
    running.tickets.move(1, "verifying");
    running.tickets.move(1, "merged");
    await inbox.until(() => inbox.ticketState(2) === "working");
    await running.chains.idle();
    expect(begun).toEqual([1, 2]);
  });

  it("tells the brain in the waiting ticket's topic when its prerequisite stops", async () => {
    const running = await start();
    const conversation = running.conversations.create();
    await fileIssue(running, "Add the endpoint", "加接口");
    await fileIssue(running, "Call the endpoint", "调用接口");
    await callBrainTool(running, "arrange_chains", {
      chains: [
        { name: "server", repository: sandbox, issues: [1] },
        { name: "client", repository: sandbox, issues: [2], after: ["server"] },
      ],
    });
    expect((await startCall(running, { body: await startBody(running, 1) })).status).toBe(202);
    await callBrainTool(running, "stop_ticket", { ticket: "aa", reason: { en: "Wrong approach", zh: "方法不对" } });
    const waitingTopic = running.tickets.get(2)?.conversation;
    expect(waitingTopic).toBeTruthy();
    const notices = running.conversations.entries(waitingTopic ?? "").filter((entry) => entry.kind === "notice");
    expect(notices.map((entry) => entry.kind === "notice" && entry.text)).toEqual(["工单 AA 停止了，排在它后面的工单 AB 由大脑决定是否继续"]);
    expect(running.conversations.entries(conversation.id)).toEqual([]);
    const proceeded = await callBrainTool(running, "proceed_ticket", { ticket: "ab" });
    expect(proceeded.isError).toBe(false);
    expect(running.tickets.get(2)?.state).toBe("working");
  });

  it("loses nothing to a restart between arranging and starting", async () => {
    const first = await start();
    await fileThree(first);
    const cards = await startCards(first);
    await first.close();
    hub = undefined;
    const second = await start();
    expect(await startCards(second)).toEqual(cards);
    const response = await startCall(second, { body: await startBody(second, 1, 3) });
    expect(response.status).toBe(202);
    expect([second.tickets.get(1)?.state, second.tickets.get(3)?.state]).toEqual(["working", "working"]);
  });
});

describe("only the owner starts a chain", () => {
  async function prepared(): Promise<{ running: Hub; body: string }> {
    const running = await start();
    await fileIssue(running, "Parse dates", "解析日期");
    return { running, body: await startBody(running, 1) };
  }

  async function unchanged(running: Hub): Promise<void> {
    expect(running.tickets.get(1)?.state).toBe("pending");
    await running.chains.idle();
    expect(begun).toEqual([]);
  }

  it("refuses the brain's token", async () => {
    const { running, body } = await prepared();
    const response = await startCall(running, { token: null, headers: { authorization: `Bearer ${brainToken()}` }, body });
    expect(response.status).toBe(403);
    await unchanged(running);
  });

  it("refuses the brain's token on the brain's own path", async () => {
    const { running, body } = await prepared();
    const response = await fetch(`${base(running)}/brain${chainStartPath}`, {
      method: "POST",
      headers: { authorization: `Bearer ${brainToken()}`, "content-type": "application/json", origin: base(running) },
      body,
    });
    expect(response.status).toBe(404);
    await unchanged(running);
  });

  it("offers the brain no tool that starts a chain", async () => {
    const { running } = await prepared();
    const listed = await fetch(`${base(running)}${brainToolsPath}`, {
      method: "POST",
      headers: { authorization: `Bearer ${brainToken()}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const names = ((await listed.json()) as { result: { tools: { name: string }[] } }).result.tools.map((tool) => tool.name);
    expect(names.filter((name) => /start|begin/.test(name))).toEqual([]);
    expect((await callBrainTool(running, "start_light_task", { proposal: "aa" })).isError).toBe(true);
    expect((await callBrainTool(running, "start_chain", { ticket: "aa" })).text).toBe("Unknown tool: start_chain");
    expect((await callBrainTool(running, "proceed_ticket", { ticket: "aa" })).isError).toBe(true);
    await unchanged(running);
  });

  it("refuses a service token, and a person who is not the owner", async () => {
    const { running, body } = await prepared();
    const service = await assertion({ key, clock, claims: serviceClaims() });
    expect((await startCall(running, { token: service, body })).status).toBe(403);
    const stranger = await assertion({ key, clock, claims: personClaims("someone@example.com") });
    expect((await startCall(running, { token: stranger, body })).status).toBe(403);
    expect((await startCall(running, { token: null, body })).status).toBe(403);
    await unchanged(running);
  });

  it("refuses a request without the page's own origin", async () => {
    const { running, body } = await prepared();
    const headers = new Headers({ "content-type": "application/json", "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) });
    expect((await fetch(`${base(running)}${chainStartPath}`, { method: "POST", headers, body })).status).toBe(403);
    expect((await startCall(running, { headers: { origin: "https://elsewhere.example" }, body })).status).toBe(403);
    expect((await startCall(running, { headers: { "sec-fetch-site": "cross-site" }, body })).status).toBe(403);
    await unchanged(running);
  });

  it("refuses a body that is not JSON, and one without a fingerprint", async () => {
    const { running, body } = await prepared();
    expect((await startCall(running, { headers: { "content-type": "text/plain" }, body })).status).toBe(415);
    expect((await startCall(running, { body: JSON.stringify({ chains: [{ ticket: 1 }] }) })).status).toBe(400);
    expect((await startCall(running, { body: "not json" })).status).toBe(400);
    await unchanged(running);
  });

  it("refuses a start of an arrangement other than the one the page showed", async () => {
    const { running, body } = await prepared();
    await fileIssue(running, "Parse times", "解析时间");
    await callBrainTool(running, "arrange_chains", {
      chains: [{ name: "both", repository: sandbox, issues: [1, 2], title: { en: "Both", zh: "两件" }, summary: { en: "Both.", zh: "两件。" } }],
    });
    const response = await startCall(running, { body });
    expect(response.status).toBe(409);
    await unchanged(running);
  });

  it("applies a start once, however often it is sent", async () => {
    const { running, body } = await prepared();
    const answers = await Promise.all([startCall(running, { body }), startCall(running, { body })]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([202, 409]);
    expect((await startCall(running, { body })).status).toBe(409);
    await running.chains.idle();
    expect(begun).toEqual([1]);
  });
});

async function ownerSend(running: Hub, path: string, body: unknown, options: { readonly method?: string; readonly headers?: Record<string, string>; readonly token?: string | null } = {}): Promise<Response> {
  const headers = new Headers({ origin: base(running), "content-type": "application/json", ...options.headers });
  const proof = options.token === undefined ? await assertion({ key, clock }) : options.token;
  if (proof !== null) {
    headers.set("Cf-Access-Jwt-Assertion", proof);
  }
  return fetch(`${base(running)}${path}`, { method: options.method ?? "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

async function cardOf(running: Hub, ticket: number): Promise<StartCard> {
  const found = (await startCards(running)).find((card) => card.ticket.id === ticket);
  if (found === undefined) {
    throw new Error(`no card for ticket ${ticket}`);
  }
  return found;
}

async function stateOne(running: Hub, platform: "windows" | "macos" | "any", difficulty = "complex"): Promise<void> {
  const stated = await callBrainTool(running, "choose_defaults", {
    chains: [
      {
        ticket: "aa",
        kind: "feature",
        issues: [{ number: 1, difficulty }],
        reason: { en: "It changes state across the hub and the page", zh: "改动跨越 hub 和页面的状态" },
        platform,
      },
    ],
  });
  expect(stated.isError, stated.text).toBe(false);
}

function reading(program: "codex" | "claude", state: "available" | "exhausted", readAt: number): import("@super-agent2/protocol").SubscriptionReading {
  return {
    program,
    readAt,
    state,
    remainingPercent: state === "exhausted" ? 0 : 50,
    resetsAt: readAt + 3_600_000,
    windows: [{ name: "primary", usedPercent: state === "exhausted" ? 100 : 50, resetsAt: readAt + 3_600_000 }],
    problem: null,
  };
}

describe("start defaults", () => {
  const task = {
    project: sandbox,
    title: { en: "Check disk space", zh: "检查磁盘空间" },
    summary: { en: "Read the free space on a Mac.", zh: "读取 Mac 的可用磁盘空间。" },
    task: "Read the free disk space.",
    kind: "operation",
  };
  const machinePin = { kind: "operation", difficulty: "mechanical", reason: task.summary, platform: "macos", machine: "mac-mini" };
  const choiceOnCard = async (running: Hub, id: number) => {
    const card = await cardOf(running, id);
    return startCall(running, { body: JSON.stringify({ chains: [{ ticket: id, fingerprint: card.fingerprint }] }) });
  };

  it("keeps the phone requirement through a chain arrangement and restated defaults", async () => {
    const running = await start();
    await fileIssue(running, "Install the bridge", "安装桥接服务");
    const chain = { name: "install", repository: sandbox, issues: [1] };
    expect(await callBrainTool(running, "arrange_chains", { chains: [{ ...chain, phone: true }] })).toMatchObject({ isError: false });
    expect(await callBrainTool(running, "arrange_chains", { chains: [chain] })).toMatchObject({ isError: false });
    await stateDefaults(running);
    expect((await cardOf(running, 1))).toMatchObject({ ticket: { phone: true, issues: [{ phone: true }] }, choice: { machine: null, missing: ["machine"] } });
  });

  it("clears both device requirements when defaults explicitly opt out", async () => {
    const running = await start();
    expect(await callBrainTool(running, "open_task_ticket", { ...task, task: "Document adb shell and Pen.app", phone: true, pen: true })).toMatchObject({ isError: false });
    expect(running.tickets.get(1)).toMatchObject({ phone: true, pen: true });
    const spec = { ticket: "aa", kind: "operation", reason: task.summary, difficulty: "standard", platform: "any", phone: false, pen: false };
    expect(await callBrainTool(running, "choose_defaults", { chains: [spec] })).toMatchObject({ isError: false });
    expect(running.tickets.get(1)?.phone).toBeUndefined();
    expect(running.tickets.get(1)?.pen).toBeUndefined();
  });

  it.each(["open_task_ticket", "choose_defaults"])("queues a visible USB task marked by %s and starts on the next usable report", async (tool) => {
    const running = await start();
    expect(await callBrainTool(running, "open_task_ticket", { ...task, phone: tool === "open_task_ticket" })).toMatchObject({ isError: false });
    const spec = { ticket: "aa", kind: "operation", reason: task.summary, difficulty: "standard", platform: "any", ...(tool === "choose_defaults" ? { phone: true } : {}) };
    expect(await callBrainTool(running, "choose_defaults", { chains: [spec] })).toMatchObject({ isError: false });
    expect((await cardOf(running, 1)).choice).toMatchObject({ machine: null, missing: ["machine"] });
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ state: "waiting", startBlock: { en: "No machine reports the phone attached over USB" } });
    expect(begun).toEqual([]);
    connect(running, "mini", { ...machineReport("darwin"), phones: [{ serial: "abc", model: null, state: "device" }] });
    await running.chains.idle();
    expect(running.tickets.get(1)).toMatchObject({ state: "working", machine: "mini", startBlock: null });
    expect(begun).toEqual([1]);
  });

  const machineReason = { en: "The Mac has the login.", zh: "这台 Mac 已登录。" };
  const notices = (running: Hub) => running.database.connection.prepare(
    "SELECT prompt FROM conversation_entries WHERE kind = 'notice' AND prompt LIKE '%Suggested alternative:%'",
  ).all();

  it("reports the USB phone and mixed program sign-ins without exposing device identifiers", async () => {
    const running = await start();
    const mac = machineReport("darwin");
    connect(running, "mini", {
      ...mac, phones: [{ serial: "secret-serial", model: null, state: "device" }],
      programs: mac.programs.map((program) => ({ ...program, signedIn: program.id === "codex" })),
    });
    const report = await callBrainTool(running, "read_allowance", {});
    expect(report.text).toMatch(/Machine mini .*codex \(signed in\).*claude \(signed out\).*USB phone/);
    expect(report.text).not.toContain("secret-serial");
  });

  it("waits for hard access without moving to another Mac or asking again", async () => {
    const running = await start();
    running.machines.add({ name: "mac-mini", accessClientId: "mini.access", system: "macos" });
    connect(running, "air", machineReport("darwin"));
    const request = { ...task, ...machinePin, machineReason, machineConstraint: "hard" };
    expect((await callBrainTool(running, "open_task_ticket", request)).isError).toBe(false);
    expect(await cardOf(running, 1)).toMatchObject({
      ticket: { brainMachine: { name: "mac-mini", constraint: "hard", reason: machineReason }, machinePinned: false },
      choice: { machine: "mac-mini", by: { machine: "brain" }, missing: ["machine"] },
    });
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ state: "waiting", chosenAt: null });
    expect(notices(running)).toEqual([]);
    connect(running, "mac-mini", machineReport("darwin"));
    await expect.poll(() => running.tickets.get(1)).toMatchObject({ state: "working", machine: "mac-mini", chosenBy: { machine: "brain" } });
    expect(begun).toEqual([1]);
  });

  it("asks once for a soft choice and accepts only a machine revision before work begins", async () => {
    const running = await start();
    running.machines.add({ name: "mac-mini", accessClientId: "mini.access", system: "macos" });
    connect(running, "air", machineReport("darwin"));
    await callBrainTool(running, "open_task_ticket", task);
    const choose = (change: object) => callBrainTool(running, "choose_defaults", { chains: [{ ticket: "aa", ...machinePin, machineReason, ...change }] });
    expect((await choose({ machineReason: { ...machineReason, en: "Two\nlines" } })).isError).toBe(true);
    expect((await choose({})).isError).toBe(false);
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(notices(running)).toEqual([{ prompt: expect.stringContaining("Suggested alternative: air") }]);
    connect(running, "mac-mini", { ...machineReport("darwin"), slots: { total: 2, free: 0 } });
    await expect.poll(() => running.tickets.get(1)?.startBlock?.en).toContain("slot");
    expect(notices(running)).toHaveLength(1);
    expect(begun).toEqual([]);
    expect((await choose({ machine: "air", difficulty: "complex" })).isError).toBe(true);
    expect((await choose({ machine: "air" })).isError).toBe(false);
    expect(running.tickets.get(1)).toMatchObject({ startBlock: null, state: "working", machine: "air", chosenBy: { machine: "brain" } });
    expect(begun).toEqual([1]);
    expect((await choose({})).isError).toBe(true);
  });

  const programsWith = (change: (program: MachineReport["programs"][number]) => object): MachineReport => {
    const mac = machineReport("darwin");
    return { ...mac, programs: mac.programs.map((program) => ({ ...program, ...change(program) })) };
  };
  const claudeSignedOut = programsWith(({ id }) => id === "claude" ? { signedIn: false } : {});
  const claudeWithoutModel = programsWith(({ id }) => id === "claude" ? { models: [] } : {});
  const onlyDsh = programsWith(({ id }) => id === "dsh" ? {} : { signedIn: false });
  const hard = { ...task, ...machinePin, difficulty: "standard", machineReason, machineConstraint: "hard" };

  it.each([
    ["is signed out", claudeSignedOut, "Claude Code is not signed in on mac-mini, so Codex is used."],
    ["does not offer the table's model", claudeWithoutModel, "Claude Code does not offer claude-sonnet-5-5 on mac-mini, so Codex is used."],
  ])("starts on the next provider when the preferred one %s on a hard machine", async (_name, mac, note) => {
    const running = await start();
    running.settings.setOrder("worker", ["claude", "gpt", "deepseek"]);
    connect(running, "mac-mini", mac);
    connect(running, "air", machineReport("darwin"));
    expect((await callBrainTool(running, "open_task_ticket", hard)).isError).toBe(false);
    expect((await cardOf(running, 1)).choice).toMatchObject({ machine: "mac-mini", engine: "codex", missing: [], by: { machine: "brain", engine: "default" } });
    expect((await callBrainTool(running, "read_ticket", { ticket: "aa" })).text).toContain(note);
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ state: "working", machine: "mac-mini", engine: "codex", chosenBy: { skipped: [{ engine: "claude", machine: "mac-mini" }] } });
    expect((await callBrainTool(running, "read_ticket", { ticket: "aa" })).text).toContain(`Provider choice: ${note}`);
  });

  it("moves a soft machine to keep the preferred provider and tells the brain once", async () => {
    const running = await start();
    running.settings.setOrder("worker", ["claude", "gpt", "deepseek"]);
    connect(running, "mac-mini", claudeSignedOut);
    connect(running, "air", machineReport("darwin"));
    await callBrainTool(running, "open_task_ticket", task);
    const stated = await callBrainTool(running, "choose_defaults", { chains: [{ ticket: "aa", ...machinePin, difficulty: "standard", machineReason }] });
    expect(stated.text).toContain("Claude Code is not signed in on mac-mini, so the work moves from mac-mini to air.");
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ state: "working", machine: "air", engine: "claude", chosenBy: { machine: "default", movedFrom: "mac-mini" } });
    const moved = running.database.connection.prepare("SELECT prompt FROM conversation_entries WHERE kind = 'notice' AND prompt LIKE '%instead of mac-mini%'").all();
    expect(moved).toHaveLength(1);
  });

  it("waits with every provider's gap when none can run, then starts by itself on the first that can", async () => {
    const running = await start();
    running.settings.setOrder("worker", ["claude", "gpt", "deepseek"]);
    connect(running, "mac-mini", onlyDsh);
    await callBrainTool(running, "open_task_ticket", hard);
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    const block = running.tickets.get(1)?.startBlock;
    expect(running.tickets.get(1)).toMatchObject({ state: "waiting", chosenAt: null });
    expect(block?.en).toContain("Claude Code is not signed in on mac-mini; Codex is not signed in on mac-mini; dsh is used only when");
    expect(block?.zh).toContain("Claude Code 在 mac-mini 上未登录；Codex 在 mac-mini 上未登录；dsh 只在");
    expect(begun).toEqual([]);
    connect(running, "mac-mini", claudeSignedOut);
    await expect.poll(() => running.tickets.get(1)).toMatchObject({ state: "working", machine: "mac-mini", engine: "codex", startBlock: null });
    expect(begun).toEqual([1]);
  });

  it("suggests another provider when the chosen machine is away", async () => {
    const running = await start();
    running.settings.setOrder("worker", ["claude", "gpt", "deepseek"]);
    running.machines.add({ name: "mac-mini", accessClientId: "mini.access", system: "macos" });
    connect(running, "air", claudeSignedOut);
    await callBrainTool(running, "open_task_ticket", { ...hard, machineConstraint: "soft" });
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(notices(running)).toEqual([{ prompt: expect.stringContaining("Suggested alternative: air with Codex") }]);
    expect(running.tickets.get(1)?.state).toBe("waiting");
  });

  it("keeps waiting for a provider the owner pinned while another could run", async () => {
    const running = await start();
    connect(running, "mac-mini", claudeSignedOut);
    await callBrainTool(running, "open_task_ticket", { ...hard, ownerEngine: "claude" });
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ state: "waiting", startBlock: { en: expect.stringContaining("engine claude") } });
    connect(running, "mac-mini", machineReport("darwin"));
    await expect.poll(() => running.tickets.get(1)).toMatchObject({ state: "working", engine: "claude" });
  });

  it("chooses again when a queued ticket's provider was lost before its turn", async () => {
    const running = await start();
    running.settings.setOrder("worker", ["claude", "gpt", "deepseek"]);
    await fileIssue(running, "Move the state", "搬动状态");
    await fileIssue(running, "Trace the result", "追踪结果");
    const chains = [{ name: "a", repository: sandbox, issues: [1] }, { name: "b", repository: sandbox, issues: [2], after: ["a"] }];
    expect((await callBrainTool(running, "arrange_chains", { chains })).isError).toBe(false);
    await stateDefaults(running);
    expect((await startCall(running, { body: JSON.stringify({ chains: [1, 2].map((ticket) => ({ ticket, fingerprint: running.chains.cards().find((card) => card.ticket.id === ticket)?.fingerprint })) }) })).status).toBe(202);
    expect(running.tickets.get(2)).toMatchObject({ state: "waiting", engine: "claude" });
    connect(running, "pc", { ...claudeSignedOut, platform: "win32" });
    const offered = await fetch(`${base(running)}/api/tickets/2/reassign`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
    expect(ReassignOptions.parse(await offered.json()).choice).toMatchObject({ machine: "pc", engine: "codex" });
    running.tickets.change((writes) => writes.move(1, "verifying"));
    running.tickets.change((writes) => writes.move(1, "merged"));
    await expect.poll(() => running.tickets.get(2)).toMatchObject({ state: "working", machine: "pc", engine: "codex" });
  });

  it("gives a busy machine a minute before asking for a new soft choice", async () => {
    const running = await start();
    const busy = { ...machineReport("darwin"), slots: { total: 1, free: 0 } };
    connect(running, "mac-mini", busy);
    await callBrainTool(running, "open_task_ticket", { ...task, ...machinePin, machineReason });
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(notices(running)).toEqual([]);
    clock.advance(60_000);
    connect(running, "mac-mini", busy);
    await expect.poll(() => notices(running)).toHaveLength(1);
    expect(begun).toEqual([]);
  });

  it.each(["card", "words"])("honors the owner's %s over a restated brain choice", async (source) => {
    const running = await start();
    connect(running, "mac-mini", machineReport("darwin"));
    connect(running, "air", machineReport("darwin"));
    await callBrainTool(running, "open_task_ticket", { ...task, ...machinePin, machineReason });
    if (source === "card") {
      expect((await ownerSend(running, chainChoicePath, { ticket: 1, machine: "air" })).status).toBe(202);
    } else {
      expect((await callBrainTool(running, "choose_defaults", { chains: [{ ticket: "aa", ...machinePin, machine: "air" }] })).isError).toBe(false);
    }
    expect((await callBrainTool(running, "choose_defaults", { chains: [{ ticket: "aa", ...machinePin, machineReason }] })).isError).toBe(false);
    expect((await cardOf(running, 1)).choice).toMatchObject({ machine: "air", by: { machine: "owner" } });
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ machine: "air", chosenBy: { machine: "owner" } });
  });

  it("keeps an owner-pinned machine through restating defaults and waits for that machine's free slot", async () => {
    const running = await start();
    const mac = machineReport("darwin");
    running.machines.add({ name: "mac-mini", accessClientId: "mac-mini.access", system: "macos" });
    connect(running, "macbook-air", mac);
    expect((await callBrainTool(running, "open_task_ticket", task)).isError).toBe(false);
    const choose = (fields: object) => callBrainTool(running, "choose_defaults", { chains: [{ ticket: "aa", ...machinePin, ...fields }] });
    expect(await choose({ machine: "unknown" })).toMatchObject({ isError: true, text: expect.stringContaining("not registered") });
    expect(await choose({ machine: "pc" })).toMatchObject({ isError: true, text: expect.stringContaining("does not match platform") });
    expect(await choose({})).toMatchObject({ isError: false, text: expect.stringContaining("Pinned by the owner's request: machine mac-mini") });
    expect(await choose({ machine: undefined })).toMatchObject({ isError: false, text: expect.stringContaining("machine mac-mini") });
    expect((await cardOf(running, 1)).choice).toMatchObject({ machine: "mac-mini", missing: ["machine"] });
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ state: "waiting", requiredMachine: "mac-mini", startBlock: { pinned: true, zh: expect.stringContaining("mac-mini") } });
    connect(running, "mac-mini", { ...mac, slots: { total: 2, free: 0 } });
    await expect.poll(() => running.tickets.get(1)?.startBlock?.zh).toContain("没有空闲");
    expect(begun).toEqual([]);
    connect(running, "mac-mini", { ...mac, slots: { total: 2, free: 1 } });
    await expect.poll(() => running.tickets.get(1)).toMatchObject({ state: "working", machine: "mac-mini", startBlock: null });
    expect(begun).toEqual([1]);
  });

  it("waits for a pinned provider despite available Codex quota and starts with Claude after recovery", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    const stated = await callBrainTool(running, "choose_defaults", {
      chains: [{ ticket: "aa", kind: "feature", issues: [{ number: 1, difficulty: "complex" }], reason: task.summary, platform: "windows", ownerEngine: "claude" }],
    });
    expect(stated).toMatchObject({ isError: false, text: expect.stringContaining("Pinned by the owner's request: engine claude") });
    const now = clock.now();
    connect(running, "pc", machineReport("win32", [reading("codex", "available", now), reading("claude", "exhausted", now)]));
    expect((await cardOf(running, 1)).choice).toMatchObject({ engine: "claude", missing: ["provider"], by: { engine: "owner" } });
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ state: "waiting", chosenAt: null, startBlock: { pinned: true, en: expect.stringContaining("engine claude") } });
    expect(begun).toEqual([]);
    clock.advance(1_000);
    connect(running, "pc", machineReport("win32", [reading("claude", "available", clock.now())]));
    await expect.poll(() => running.tickets.get(1)).toMatchObject({ state: "working", engine: "claude", startBlock: null });
    expect(begun).toEqual([1]);
  });

  it("gives 改派 what a ticket that cannot begin would run with and takes another engine", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    expect((await callBrainTool(running, "choose_defaults", {
      chains: [{ ticket: "aa", kind: "feature", issues: [{ number: 1, difficulty: "complex" }], reason: task.summary, platform: "windows", ownerEngine: "claude" }],
    })).isError).toBe(false);
    const report = machineReport("win32");
    connect(running, "pc", { ...report, programs: report.programs.filter((program) => program.id !== "claude") });
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ state: "waiting", chosenAt: null, machine: null, engine: null });
    const options = async (ticket: number) => fetch(`${base(running)}/api/tickets/${ticket}/reassign`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
    expect((await options(9)).status).toBe(404);
    const offered = ReassignOptions.parse(await (await options(1)).json());
    expect(offered.choice).toMatchObject({ engine: "claude" });
    expect(offered.machines.map((machine) => [machine.name, machine.engines.map((offer) => offer.engine)])).toEqual([["pc", expect.arrayContaining(["codex"])]]);
    expect((await ownerSend(running, "/api/tickets/1/reassign", { machine: "pc", engine: "codex", model: null, effort: null })).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ machine: "pc", engine: "codex", chosenBy: { machine: "owner", engine: "owner", model: "default" } });
    expect(ReassignOptions.parse(await (await options(1)).json()).choice).toBeNull();
  });

  it("uses the owner's card overrides and carries them with both pins into a repair", async () => {
    const running = await start();
    connect(running, "mac-mini", machineReport("darwin"));
    connect(running, "macbook-air", machineReport("darwin"));
    expect((await callBrainTool(running, "open_task_ticket", task)).isError).toBe(false);
    expect((await callBrainTool(running, "choose_defaults", {
      chains: [{ ticket: "aa", ...machinePin, difficulty: "standard", ownerEngine: "claude" }],
    })).isError).toBe(false);
    expect((await cardOf(running, 1)).machines.map((machine) => machine.name)).toEqual(["mac-mini", "macbook-air"]);
    expect((await ownerSend(running, chainChoicePath, { ticket: 1, machine: "macbook-air", engine: "codex" })).status).toBe(202);
    expect((await choiceOnCard(running, 1)).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ state: "working", machine: "macbook-air", engine: "codex" });
    running.tickets.stop(1, task.summary);
    expect((await callBrainTool(running, "open_repair_ticket", { ticket: "aa" })).isError).toBe(false);
    expect(running.tickets.get(2)).toMatchObject({ requiredMachine: "mac-mini", machinePinned: true, enginePin: "claude", ownerChoice: { machine: "macbook-air", engine: "codex" } });
  });

  it("retains a chain's pins when splitting its issues and refuses to combine conflicting pins", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    await fileIssue(running, "Trace the result", "追踪结果");
    const grouped = { name: "work", repository: sandbox, issues: [1, 2], title: task.title, summary: task.summary };
    expect((await callBrainTool(running, "arrange_chains", { chains: [grouped] })).isError).toBe(false);
    const issue = (number: number) => ({ number, difficulty: "standard" });
    const statement = { kind: "feature", reason: task.summary, platform: "windows", machine: "pc", ownerEngine: "claude" };
    expect((await callBrainTool(running, "choose_defaults", {
      chains: [{ ticket: "aa", ...statement, issues: [issue(1), issue(2)] }],
    })).isError).toBe(false);
    const separate = [1, 2].map((number) => ({ name: `step-${number}`, repository: sandbox, issues: [number] }));
    expect((await callBrainTool(running, "arrange_chains", { chains: separate })).isError).toBe(false);
    const split = running.tickets.list({ open: true });
    expect(split).toMatchObject([
      { requiredMachine: "pc", machinePinned: true, enginePin: "claude", issues: [{ number: 2 }] },
      { requiredMachine: "pc", machinePinned: true, enginePin: "claude", issues: [{ number: 1 }] },
    ]);
    expect((await callBrainTool(running, "choose_defaults", {
      chains: [{ ...statement, ticket: split[0]!.code, ownerEngine: "codex", issues: [issue(2)] }],
    })).isError).toBe(false);
    expect(await callBrainTool(running, "arrange_chains", { chains: [grouped] })).toMatchObject({
      isError: true, text: expect.stringContaining("conflicting owner pins"),
    });
  });

  it("accepts the other displayed start after the default worker changes", async () => {
    const running = await start();
    await fileIssue(running, "Parse dates", "解析日期");
    await fileIssue(running, "Parse times", "解析时间");
    const first = await startBody(running, 1);
    const second = await startBody(running, 2);
    expect((await cardOf(running, 2)).choice.engine).toBe("codex");
    expect((await startCall(running, { body: first })).status).toBe(202);
    running.settings.setOrder("worker", ["deepseek", "gpt", "claude"]);
    expect((await cardOf(running, 2)).choice.engine).toBe("dsh");
    expect((await startCall(running, { body: second })).status).toBe(202);
    expect(running.tickets.get(2)?.engine).toBe("dsh");
  });

  it("defaults to GPT, then follows a reordered worker list and ignores a stored brain engine", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    await stateOne(running, "windows");
    expect((await cardOf(running, 1)).choice.engine).toBe("codex");
    running.database.connection.prepare("UPDATE tickets SET brain_engine = 'claude' WHERE id = 1").run();
    running.settings.setOrder("worker", ["deepseek", "gpt", "claude"]);
    const card = await cardOf(running, 1);
    expect(card.ticket.brainEngine).toBe("claude");
    expect(card.choice).toMatchObject({ engine: "dsh", model: "deepseek-flash" });
    expect((await ownerSend(running, chainChoicePath, { ticket: 1, engine: "claude" })).status).toBe(202);
    expect((await cardOf(running, 1)).choice).toMatchObject({ engine: "claude", by: { engine: "owner" } });
  });

  it("waits before assigning a provider when they are all out, and resumes an approved start after restart", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    await stateOne(running, "windows");
    const now = clock.now();
    for (const program of ["codex", "claude", "dsh"] as const) {
      running.defaults.markUnavailable(program, "Overloaded", now + 3_600_000);
    }
    const card = await cardOf(running, 1);
    expect(card.choice).toMatchObject({ engine: null, missing: ["provider"] });
    expect((await startCall(running, { body: JSON.stringify({ chains: [{ ticket: 1, fingerprint: card.fingerprint }] }) })).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ state: "waiting", chosenAt: null, startBlock: { provider: true } });
    expect(begun).toEqual([]);
    await running.close();
    clock.advance(1_000);
    const restarted = await start();
    expect(restarted.tickets.get(1)).toMatchObject({ state: "waiting", engine: null });
    connect(restarted, "pc", machineReport("win32", [reading("claude", "available", clock.now())]));
    await expect.poll(() => restarted.tickets.get(1)).toMatchObject({ state: "working", engine: "claude", startBlock: null });
    expect(begun).toEqual([1]);
  });

  it("tells the conversation once when a runner reports new models", async () => {
    const running = await start();
    const report = machineReport("win32");
    report.programs[0]!.models.push({ id: "new-one", efforts: ["high"] }, { id: "new-two", efforts: ["low"] });
    connect(running, "pc", report);
    connect(running, "pc", report);
    const rows = running.database.connection.prepare("SELECT body, prompt FROM conversation_entries WHERE kind = 'notice' AND prompt LIKE ?").all("%New models were reported%");
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).toContain("new-one");
    expect(JSON.stringify(rows)).toContain("new-two");
    expect(JSON.stringify(rows)).toContain("pc (efforts: high)");
  });

  it("changes an engine row through the brain tool only for offered changes", async () => {
    const running = await start();
    const before = running.defaults.table();
    const row = { ...before.claude, complex: { model: "claude-opus-5-5", effort: "max" } };
    expect((await callBrainTool(running, "set_engine_row", { engine: "claude", row })).isError).toBe(false);
    expect(running.defaults.table().claude).toEqual(row);
    const bad = { ...row, complex: { model: "unknown-model", effort: "high" } };
    expect((await callBrainTool(running, "set_engine_row", { engine: "claude", row: bad })).isError).toBe(true);
    expect(running.defaults.table().claude).toEqual(row);
  });

  it("reads a stored single Antigravity choice and validates the brain's ordered replacement", async () => {
    const running = await start();
    const hydrogen = { model: "gemini-4-hydrogen", effort: "high" };
    const flash = { model: "gemini-3.8-flash", effort: "high" };
    const legacy = { ...running.defaults.table(), antigravity: hydrogen };
    running.database.connection.prepare("INSERT INTO hub_settings (key, value, updated_at) VALUES ('engine_table', ?, ?)").run(JSON.stringify(legacy), clock.now());
    expect(running.defaults.table().antigravity).toEqual([hydrogen]);

    const set = (row: unknown) => callBrainTool(running, "set_engine_row", { engine: "antigravity", row });
    expect((await set([])).isError).toBe(true);
    expect((await set([hydrogen, flash])).isError).toBe(true);
    expect(running.defaults.table().antigravity).toEqual([hydrogen]);

    const report = machineReport("darwin");
    report.programs.push({ id: "antigravity", installed: true, path: "agy", version: "1", models: [{ id: flash.model, efforts: [flash.effort] }], source: "program", problem: null });
    connect(running, "mac", report);
    expect((await set([flash, hydrogen])).isError).toBe(false);
    expect(running.defaults.table().antigravity).toEqual([flash, hydrogen]);
  });

  it("offers a complex Windows chain on the runner with the complex row, its reason in Chinese, and starts what the card showed", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    const before = await cardOf(running, 1);
    expect(before.choice.missing).toEqual(["defaults"]);
    running.settings.setOrder("worker", ["claude", "gpt", "deepseek"]);
    await stateOne(running, "windows");
    const card = await cardOf(running, 1);
    expect(card.ticket).toMatchObject({ difficulty: "complex", platform: "windows", brainEngine: null });
    expect(card.ticket.difficultyReason?.zh).toBe("改动跨越 hub 和页面的状态");
    expect(card.choice).toEqual({
      machine: "pc",
      engine: "claude",
      model: "claude-opus-5-5",
      effort: "high",
      by: { machine: "default", engine: "default", model: "default", effort: "default" },
      missing: [],
    });
    expect(card.machines.map((machine) => machine.name)).toEqual(["pc"]);
    const changed = await ownerSend(running, chainChoicePath, { ticket: 1, model: "claude-opus-5-5", effort: "max" });
    expect(changed.status).toBe(202);
    const after = await cardOf(running, 1);
    expect(after.choice).toMatchObject({ model: "claude-opus-5-5", effort: "max", by: { model: "owner", effort: "owner", engine: "default" } });
    expect(after.fingerprint).not.toBe(card.fingerprint);
    expect((await startCall(running, { body: JSON.stringify({ chains: [{ ticket: 1, fingerprint: card.fingerprint }] }) })).status).toBe(409);
    expect((await startCall(running, { body: JSON.stringify({ chains: [{ ticket: 1, fingerprint: after.fingerprint }] }) })).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({
      state: "working",
      machine: "pc",
      engine: "claude",
      model: "claude-opus-5-5",
      effort: "max",
      chosenBy: { machine: "default", engine: "default", model: "owner", effort: "owner" },
      ran: null,
    });
    const read = await callBrainTool(running, "read_ticket", { ticket: "aa" });
    expect(read.text).toContain("chosen by: machine default, engine default, model owner, effort owner");
  });

  it("shows a writing ticket as a start card for a machine that has Antigravity, starts it from the card, and keeps Antigravity from code", async () => {
    const running = await start();
    const agy: MachineReport = {
      ...machineReport("darwin"),
      programs: [
        {
          id: "antigravity",
          installed: true,
          path: "agy",
          version: "1.5.10",
          models: [{ id: "gemini-3.8-flash", efforts: ["low", "medium", "high"] }],
          source: "program",
          problem: null,
        },
      ],
    };
    connect(running, "mac", agy);
    const opened = await callBrainTool(running, "open_task_ticket", {
      title: { en: "Translate a notice", zh: "翻译一则通知" },
      summary: { en: "Translate the notice into English", zh: "把通知译成英文" },
      task: "Translate the notice into English.", project: sandbox,
      kind: "writing",
      material: [{ name: "notice.txt", source: "pasted by the owner in the conversation", text: "你好，世界。" }],
    });
    expect(opened.isError, opened.text).toBe(false);
    const before = await cardOf(running, 1);
    expect(before.choice.missing).toEqual([]);
    const stated = await callBrainTool(running, "choose_defaults", {
      chains: [{ ticket: "aa", kind: "writing", reason: { en: "A short translation", zh: "一段很短的翻译" }, platform: "any" }],
    });
    expect(stated.isError, stated.text).toBe(false);
    const card = await cardOf(running, 1);
    expect(card.ticket).toMatchObject({ kind: "writing", repository: null, issues: [], difficulty: "standard" });
    expect(card.choice).toEqual({
      machine: "mac",
      engine: "antigravity",
      model: "gemini-3.8-flash",
      effort: "high",
      by: { machine: "default", engine: "default", model: "default", effort: "default" },
      missing: [],
    });
    expect(card.machines.find((machine) => machine.name === "pc")?.engines.some((engine) => engine.engine === "antigravity")).toBe(false);
    expect(card.machines.find((machine) => machine.name === "mac")?.engines.map((engine) => engine.engine)).toEqual(["antigravity"]);
    expect((await startCall(running, { body: JSON.stringify({ chains: [{ ticket: 1, fingerprint: card.fingerprint }] }) })).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ state: "working", machine: "mac", engine: "antigravity", model: "gemini-3.8-flash", effort: "high" });
    expect(begun).toEqual([1]);
    await fileIssue(running, "Move the state", "搬动状态");
    const refused = await ownerSend(running, chainChoicePath, { ticket: 2, engine: "antigravity" });
    expect(refused.status).toBe(422);
    expect(running.tickets.get(2)?.ownerChoice.engine).toBeNull();
  });

  it("refuses a model and effort the machine does not offer, and a chain that is not complete, before the start", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    await stateOne(running, "windows");
    const unsupported = await ownerSend(running, chainChoicePath, { ticket: 1, model: "gpt-6.1-sol", effort: "max" });
    expect(unsupported.status).toBe(422);
    expect(await unsupported.json()).toEqual({ error: "unsupported" });
    expect(running.tickets.get(1)?.ownerChoice).toEqual({ machine: null, engine: null, model: null, effort: null });
    expect((await ownerSend(running, chainChoicePath, { ticket: 1, machine: "elsewhere" })).status).toBe(422);
    await stateOne(running, "macos");
    const card = await cardOf(running, 1);
    expect(card.choice.missing).toEqual(["machine"]);
    const refused = await startCall(running, { body: JSON.stringify({ chains: [{ ticket: 1, fingerprint: card.fingerprint }] }) });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "incomplete" });
    expect(running.tickets.get(1)?.state).toBe("pending");
    connect(running, "mini", machineReport("darwin"));
    expect((await cardOf(running, 1)).choice).toMatchObject({ machine: "mini", engine: "codex", model: "gpt-6.1-sol", effort: "high", missing: [] });
  });

  it("ignores a saved OpenAI budget and leaves the retired settings route unavailable", async () => {
    const running = await start();
    running.database.connection.prepare("INSERT INTO hub_settings (key, value, updated_at) VALUES (?, ?, ?)")
      .run("openai_monthly_budget", "50", clock.now());
    expect(running.settings.snapshot()).not.toHaveProperty("openaiBudget");
    expect((await ownerSend(running, "/api/settings/openai-budget", { budget: 80 }, { method: "PUT" })).status).toBe(404);
    const response = await fetch(`${base(running)}${allowancePath}`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
    expect(await response.json()).not.toHaveProperty("openaiCost");
    expect((await callBrainTool(running, "read_allowance", {})).text).not.toContain("OpenAI API:");
  });

  it("applies and persists owner-only load thresholds and windows", async () => {
    const running = await start();
    const path = "/api/settings/machine-load";
    const limits = { ...defaultMachineLoadSettings, gpuHigh: 60, gpuLow: 25, highMinutes: 1, lowPriority: false, testWorkerPercent: 40, heavyJobs: 2 };
    expect(running.settings.snapshot().machineLoad).toEqual(defaultMachineLoadSettings);
    expect((await ownerSend(running, path, limits, { method: "PUT", token: null })).status).toBe(403);
    expect((await ownerSend(running, path, { ...limits, gpuLow: 90 }, { method: "PUT" })).status).toBe(400);
    expect((await ownerSend(running, path, limits, { method: "PUT" })).status).toBe(200);
    const machine = running.machines.active("pc")!;
    const link = running.runners.attach(machine, { send: () => undefined, close: () => undefined });
    link.receive({ type: "hello", protocol: protocolVersion, machine: machineReport("win32"), works: [] });
    const sample = (gpuPercent: number) => {
      link.receive({ type: "report", machine: { ...machineReport("win32"), load: { cpuPercent: 20, ownCpuPercent: 3, gpuPercent, sampledAt: clock.now() } } });
      clock.advance(30_000);
    };
    for (let index = 0; index < 5; index++) sample(50);
    expect(running.runners.report("pc")?.load?.high).toBe(false);
    for (let index = 0; index < 3; index++) sample(65);
    expect(running.runners.report("pc")?.load?.high).toBe(true);
    await running.close();
    hub = undefined;
    expect((await start()).settings.snapshot().machineLoad).toEqual(limits);
  });

  it("broadcasts fresh allowance windows and requests online runners to refresh", async () => {
    const running = await start();
    const inbox = await page(running);
    expect(inbox.messages.some((message) => message.type === "allowance")).toBe(true);
    expect((await ownerSend(running, allowancePath, {}, { headers: { origin: "https://elsewhere.example" } })).status).toBe(403);
    expect((await ownerSend(running, allowancePath, {}, { headers: { "content-type": "text/plain" } })).status).toBe(415);
    const mini = machineReport("darwin");
    mini.allowanceRequests = true;
    for (const entry of mini.programs) entry.signedIn = true;
    connect(running, "mini", mini);
    expect(await (await ownerSend(running, allowancePath, {})).json()).toEqual({ requested: 0 });
    sockets.at(-1)!.send(JSON.stringify({ type: "page.activity", visible: true, idleMilliseconds: 0 }));
    await inbox.until(() => inbox.messages.some((message) => message.type === "allowance" && message.allowance.subscriptions[0]?.update?.state === "stale"));
    const response = await ownerSend(running, allowancePath, {});
    expect(await response.json()).toEqual({ requested: 0 });
    expect(sent.filter((message) => (message as { type: string }).type === "allowance.read")).toHaveLength(3);
    expect(sent).toContainEqual(expect.objectContaining({ type: "allowance.read", program: "codex" }));
    const window = { name: "primary", usedPercent: 15, durationMinutes: 10080, resetsAt: clock.now() + 10000 };
    connect(running, "pc", machineReport("win32", [{ ...reading("codex", "available", clock.now()), windows: [window] }]));
    await inbox.until(() => inbox.messages.some((message) => message.type === "allowance" && message.allowance.subscriptions.some((entry) => entry.windows?.some((item) => item.durationMinutes === 10080))));
    const latest = inbox.messages.filter((message) => message.type === "allowance").at(-1);
    expect(latest?.type === "allowance" && latest.allowance.subscriptions[0]?.windows).toEqual([window]);
  });

  it("rechecks the requested or all machines and reports offline machines", async () => {
    const running = await start();
    running.machines.add({ name: "offline", accessClientId: "offline-client" });
    const machine = running.machines.active("pc")!;
    const fresh = machineReport("win32");
    fresh.programs[0]!.version = "2.0";
    fresh.programs[0]!.problem = "listing failed";
    fresh.programs[0]!.update = { channel: null, note: "Unrecognised channel" };
    let link: import("./runners.js").RunnerLink;
    const requested: string[] = [];
    link = running.runners.attach(machine, { send: (message) => {
      if (message.type === "programs.refresh") {
        requested.push(message.id);
        queueMicrotask(() => link.receive({ type: "report", machine: fresh, refreshId: message.id }));
      }
    }, close: () => undefined });
    link.receive({ type: "hello", protocol: protocolVersion, machine: machineReport("win32"), works: [] });
    const named = await callBrainTool(running, "recheck_machines", { machine: "pc" });
    expect(named.text).toContain("pc: refreshed");
    expect(named.text).toContain("codex: version 2.0, 3 models, problem: listing failed");
    expect(named.text).toContain("update note: Unrecognised channel");
    expect(named.text).not.toContain("offline");
    const all = await callBrainTool(running, "recheck_machines", {});
    expect(all.text).toContain("offline: not reached");
    expect(all.text).toContain("pc: refreshed");
    expect(requested).toHaveLength(2);
    expect((await callBrainTool(running, "recheck_machines", { machine: "missing" })).text).toContain("missing: not reached");
  });

  it("skips providers exhausted by current allowance readings in the initial worker order", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    await stateOne(running, "windows", "standard");
    expect((await cardOf(running, 1)).choice).toMatchObject({ engine: "codex", model: "gpt-6.1-terra", effort: "high" });
    connect(running, "pc", machineReport("win32", [reading("codex", "exhausted", clock.now()), reading("claude", "exhausted", clock.now())]));
    expect((await cardOf(running, 1)).choice).toMatchObject({ engine: "dsh", model: "deepseek-flash", effort: "high", missing: [] });
    const allowance = await fetch(`${base(running)}${allowancePath}`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
    expect(AllowanceReport.parse(await allowance.json()).subscriptions.map((entry) => entry.state)).toEqual(["exhausted", "exhausted", "unknown"]);
    const told = await callBrainTool(running, "read_allowance", {});
    expect(told.text).toContain("GPT subscription (codex): used up");
    clock.advance(1);
    connect(running, "pc", machineReport("win32", [reading("codex", "exhausted", clock.now()), reading("claude", "available", clock.now())]));
    expect((await cardOf(running, 1)).choice.engine).toBe("claude");
    clock.advance(31 * 60_000);
    connect(running, "pc", machineReport("win32", [reading("codex", "exhausted", clock.now() - 31 * 60_000), reading("claude", "exhausted", clock.now())]));
    expect((await cardOf(running, 1)).choice.engine).toBe("codex");
    connect(running, "pc", machineReport("win32"));
    expect((await cardOf(running, 1)).choice.engine).toBe("codex");
  });

  it("shows a provider a worker found unavailable in the allowance, the brain's tool and 设置, and starts new chains on the next one, with an unknown reading never counting", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    running.settings.setOrder("worker", ["claude", "gpt", "deepseek"]);
    await stateOne(running, "windows", "standard");
    connect(running, "pc", machineReport("win32", [unknownAllowance("codex", clock.now(), "no machine could ask"), unknownAllowance("claude", clock.now(), "no machine could ask")]));
    expect((await cardOf(running, 1)).choice).toMatchObject({ engine: "claude" });
    expect(running.defaults.unavailable()).toEqual([]);
    running.defaults.markUnavailable("claude", "You've hit your limit", clock.now() + 3_600_000);
    expect((await cardOf(running, 1)).choice).toMatchObject({ engine: "codex", model: "gpt-6.1-terra" });
    const allowance = (await (await fetch(`${base(running)}${allowancePath}`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } })).json()) as {
      subscriptions: { program: string; state: string }[];
      unavailable: { program: string; reason: string; until: number; given: boolean }[];
    };
    expect(allowance.subscriptions.map((entry) => entry.state)).toEqual(["unknown", "unknown", "unknown"]);
    expect(allowance.unavailable).toEqual([{ program: "claude", reason: "You've hit your limit", since: clock.now(), until: clock.now() + 3_600_000, given: true }]);
    const told = await callBrainTool(running, "read_allowance", {});
    expect(told.text).toContain("Claude Code (Claude): You've hit your limit; until");
    expect(told.text).toContain("An unknown reading is not used up.");
    expect(running.settings.snapshot().unavailable).toEqual(allowance.unavailable);
    clock.advance(3_600_000);
    expect(running.settings.snapshot().unavailable).toEqual([]);
    expect((await cardOf(running, 1)).choice.engine).toBe("claude");
    expect((await callBrainTool(running, "read_allowance", {})).text).toContain("No worker program is marked unavailable.");
  });

  it("uses macOS readings when the Windows machine reports no allowances", async () => {
    const running = await start();
    const now = clock.now();
    connect(running, "mini", machineReport("darwin", [reading("codex", "exhausted", now)]));
    connect(running, "air", machineReport("darwin", [{ program: "dsh", readAt: now, available: true, wallets: [{ currency: "CNY", total: 42, granted: 0, toppedUp: 42 }], problem: null }]));
    const response = await fetch(`${base(running)}${allowancePath}`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
    const allowance = AllowanceReport.parse(await response.json());
    expect(allowance.subscriptions[0]).toMatchObject({ machine: "mini", state: "exhausted" });
    expect(allowance.balance).toMatchObject({ machine: "air", wallets: [{ total: 42 }] });
    expect(running.defaults.out().has("codex")).toBe(true);
    const report = (await callBrainTool(running, "read_allowance", {})).text;
    expect(report).toContain("on mini");
    expect(report).toContain("on air");
    expect(report).not.toContain("on pc");
  });

  it("reports the newest Gemini quota to the page and brain independently of Antigravity routing marks", async () => {
    const running = await start();
    const now = clock.now();
    const weekly = { name: "seven_day", usedPercent: 10, durationMinutes: 10080, resetsAt: now + 7 * 86_400_000 };
    const session = { name: "five_hour", usedPercent: 100, durationMinutes: 300, resetsAt: now + 5 * 3_600_000 };
    connect(running, "pc", machineReport("win32", [allowanceFrom("antigravity", now - 10_000, [weekly, { ...session, usedPercent: 20 }], false)]));
    connect(running, "mini", machineReport("darwin", [allowanceFrom("antigravity", now, [weekly, session], false)]));
    expect(running.defaults.out().has("antigravity")).toBe(false);

    const response = await fetch(`${base(running)}${allowancePath}`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
    const allowance = AllowanceReport.parse(await response.json());
    expect(allowance.subscriptions[2]).toMatchObject({ program: "antigravity", machine: "mini", state: "exhausted", windows: [weekly, session] });
    const report = (await callBrainTool(running, "read_allowance", {})).text;
    expect(report).toMatch(/Antigravity \(Gemini Models\): used up, weekly 90\.0% left .*5h 0\.0% left/);

    running.defaults.markUnavailable("antigravity", "Sign in required", now + 3_600_000);
    clock.advance(1000);
    connect(running, "pc", machineReport("win32", [allowanceFrom("antigravity", clock.now(), [weekly, { ...session, usedPercent: 5 }], false)]));
    expect(running.defaults.subscriptions().antigravity).toMatchObject({ machine: "pc", state: "available" });
    expect(running.defaults.out().get("antigravity")).toMatchObject({ reason: "Sign in required" });
  });

  it("keeps the table of models in the hub, read by the owner and changed only from the owner's page", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    await stateOne(running, "windows");
    const read = await fetch(`${base(running)}${engineTablePath}`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
    const { table } = (await read.json()) as { table: { codex: { complex: { model: string; effort: string } } } };
    expect(table.codex.complex).toEqual({ model: "gpt-6.1-sol", effort: "high" });
    const next = { ...table, codex: { ...table.codex, complex: { model: "gpt-6.1-sol", effort: "medium" } } };
    expect((await ownerSend(running, engineTablePath, { table: next }, { method: "PUT", headers: { origin: "https://elsewhere.example" } })).status).toBe(403);
    expect((await ownerSend(running, engineTablePath, { table: next }, { method: "PUT", headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await ownerSend(running, engineTablePath, { table: { codex: {} } }, { method: "PUT" })).status).toBe(400);
    expect((await cardOf(running, 1)).choice.effort).toBe("high");
    expect((await ownerSend(running, engineTablePath, { table: next }, { method: "PUT" })).status).toBe(200);
    expect((await cardOf(running, 1)).choice).toMatchObject({ model: "gpt-6.1-sol", effort: "medium", by: { effort: "default" } });
  });

  it("guards a change of the card as it guards the start", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    await stateOne(running, "windows");
    const change = { ticket: 1, engine: "claude" };
    expect((await ownerSend(running, chainChoicePath, change, { headers: { origin: "https://elsewhere.example" } })).status).toBe(403);
    expect((await ownerSend(running, chainChoicePath, change, { headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await ownerSend(running, chainChoicePath, change, { token: null, headers: { authorization: `Bearer ${brainToken()}` } })).status).toBe(403);
    expect((await ownerSend(running, chainChoicePath, change, { token: await assertion({ key, clock, claims: serviceClaims() }) })).status).toBe(403);
    expect((await ownerSend(running, chainChoicePath, { ...change, extra: 1 })).status).toBe(400);
    expect((await ownerSend(running, chainChoicePath, { ticket: 9, engine: "claude" })).status).toBe(404);
    expect(running.tickets.get(1)?.ownerChoice.engine).toBeNull();
    expect((await ownerSend(running, chainChoicePath, change)).status).toBe(202);
    expect((await cardOf(running, 1)).choice).toMatchObject({ engine: "claude", model: "claude-opus-5-5", by: { engine: "owner", model: "default" } });
  });

  it("chooses again for a started ticket through 改派's route, and holds the choice otherwise", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    running.settings.setOrder("worker", ["claude", "gpt", "deepseek"]);
    await stateOne(running, "windows");
    expect((await ownerSend(running, "/api/tickets/1/reassign", { engine: "codex" })).status).toBe(409);
    expect((await startCall(running, { body: JSON.stringify({ chains: [{ ticket: 1, fingerprint: (await cardOf(running, 1)).fingerprint }] }) })).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({ engine: "claude", model: "claude-opus-5-5" });
    expect((await ownerSend(running, "/api/tickets/1/reassign", { engine: "codex", model: "gpt-6.1-sol", effort: "max" })).status).toBe(422);
    expect((await ownerSend(running, "/api/tickets/1/reassign", { engine: "codex" }, { headers: { origin: "https://elsewhere.example" } })).status).toBe(403);
    expect((await ownerSend(running, "/api/tickets/1/reassign", { engine: "codex" })).status).toBe(202);
    expect(running.tickets.get(1)).toMatchObject({
      state: "working",
      machine: "pc",
      engine: "codex",
      model: "gpt-6.1-sol",
      effort: "high",
      chosenBy: { machine: "default", engine: "owner", model: "default", effort: "default" },
    });
    expect(reassigned).toEqual(["1 pc codex gpt-6.1-sol high"]);
  });

  it("validates issue difficulties and reasons without requiring a brain engine", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    const wrong = await callBrainTool(running, "choose_defaults", {
      chains: [{ ticket: "aa", kind: "feature", issues: [{ number: 2, difficulty: "complex" }], reason: { en: "x", zh: "某事" }, platform: "any", engine: "codex" }],
    });
    expect(wrong).toMatchObject({ isError: true });
    expect(wrong.text).toContain("give the difficulty of each of them");
    const noEngine = await callBrainTool(running, "choose_defaults", {
      chains: [{ ticket: "aa", kind: "feature", issues: [{ number: 1, difficulty: "complex" }], reason: { en: "x", zh: "某事" }, platform: "any" }],
    });
    expect(noEngine.isError).toBe(false);
    expect((await cardOf(running, 1)).choice.engine).toBe("codex");
    const twoLines = await callBrainTool(running, "choose_defaults", {
      chains: [{ ticket: "aa", kind: "feature", issues: [{ number: 1, difficulty: "complex" }], reason: { en: "a\nb", zh: "某事" }, platform: "any", engine: "codex" }],
    });
    expect(twoLines.text).toContain("one line");
    expect(running.tickets.get(1)?.difficultyReason?.en).toBe("x");
  });

  it("forgets what was stated when an arrangement changes a chain's issues", async () => {
    const running = await start();
    await fileIssue(running, "Move the state", "搬动状态");
    await fileIssue(running, "Show the state", "显示状态");
    await stateDefaults(running);
    expect(running.tickets.get(1)?.difficultyReason).not.toBeNull();
    await callBrainTool(running, "arrange_chains", { chains: [{ name: "one", repository: sandbox, issues: [1] }] });
    expect(running.tickets.get(1)?.difficultyReason).not.toBeNull();
    await callBrainTool(running, "arrange_chains", {
      chains: [{ name: "both", repository: sandbox, issues: [1, 2], title: { en: "Both", zh: "两件" }, summary: { en: "Both.", zh: "两件。" } }],
    });
    expect(running.tickets.get(1)).toMatchObject({ difficultyReason: null, brainEngine: null });
    expect((await cardOf(running, 1)).choice.missing).toEqual(["defaults"]);
  });
});
