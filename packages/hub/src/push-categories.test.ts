import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultPushCategorySettings, EntryResponse, type MachineReport, protocolVersion, PushPayload, SettingsSnapshot, ticketAddress } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Hub } from "./hub.js";
import { createPushDevice, type PushDevice, receivePush } from "./push-device.js";
import { generateVapidKeys } from "./push.js";
import { ownerStopReason } from "./server.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { attachBrain, callBrainTool, requestBrainTool } from "./testing/brain-tools.js";
import { fakeTarget, testCredentials, waitForState } from "./testing/commands.js";
import { startTestHub } from "./testing/http.js";

const keys = generateVapidKeys();
const title = { en: "Parse dates", zh: "解析日期" };
const report: MachineReport = {
  hostname: "pc", platform: "win32", release: "1", arch: "x64", user: "owner", slots: { total: 2, free: 2 }, allowances: [],
  programs: [{ id: "codex", installed: true, path: "codex", version: "1", models: [{ id: "model", efforts: ["high"] }], source: "program", problem: null }],
};

let directory: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub | undefined;
let bodies: Buffer[];
let device: PushDevice;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "push-categories-"));
  clock = new TestClock();
  key = await signingKey("push-categories");
  bodies = [];
  device = createPushDevice();
});

afterEach(async () => {
  await hub?.close();
  hub = undefined;
  rmSync(directory, { recursive: true, force: true });
});

async function start(): Promise<Hub> {
  hub = await startTestHub({
    config: { ...testConfig(directory), projectFolders: ["/srv/projects"], vapid: keys }, clock, keySource: staticKeySource(keySet(key)),
    targets: [fakeTarget("hub")], credentials: testCredentials,
    pushFetch: (_input, init) => { bodies.push(Buffer.from(init?.body as Uint8Array)); return Promise.resolve(new Response(null, { status: 201 })); },
  });
  expect(hub.push?.subscribe({ endpoint: "http://127.0.0.1:9/device", keys: { p256dh: device.p256dh, auth: device.auth }, applicationServerKey: keys.publicKey }, "http://localhost")).toBe("saved");
  return hub;
}

async function received(running: Hub): Promise<PushPayload[]> {
  await running.push?.idle();
  return bodies.map((body) => PushPayload.parse(JSON.parse(receivePush(device, body)))).sort((one, other) => one.tag.localeCompare(other.tag));
}

async function owner(running: Hub, path: string, method = "GET", body?: unknown): Promise<Response> {
  const origin = `http://127.0.0.1:${running.address.port}`;
  return fetch(`${origin}${path}`, {
    method,
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), origin, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function openTicket(running: Hub, zh = title.zh) {
  const named = { ...title, zh };
  return running.tickets.open({ form: "task", kind: "writing", title: named, summary: named, issues: [], repository: null, task: { task: named.en, materials: [] } });
}

describe("push categories", () => {
  it("keeps one installation-wide setting, all on by default, that the page and the brain can change", async () => {
    let running = await start();
    expect(SettingsSnapshot.parse(await (await owner(running, "/api/settings")).json()).pushCategories).toEqual(defaultPushCategorySettings);
    const changed = await owner(running, "/api/settings/push-categories", "PUT", { tickets: false, inbox: false });
    expect(changed.status).toBe(200);
    expect(SettingsSnapshot.parse(await changed.json()).pushCategories).toEqual({ ...defaultPushCategorySettings, tickets: false, inbox: false });
    expect((await owner(running, "/api/settings/push-categories", "PUT", {})).status).toBe(400);
    expect((await owner(running, "/api/settings/push-categories", "PUT", { mail: false })).status).toBe(400);
    expect((await owner(running, "/api/settings/push-categories", "PUT", { tickets: "off" })).status).toBe(400);
    await running.close();
    running = await start();
    expect(running.settings.snapshot().pushCategories).toEqual({ ...defaultPushCategorySettings, tickets: false, inbox: false });
    const topic = running.conversations.create().id;
    const sent = await owner(running, `/api/conversations/${topic}/messages`, "POST", { text: "Turn ticket notifications back on." });
    const brain = attachBrain(running);
    const scope = { conversation: topic, turn: randomUUID() };
    brain.receive({ type: "turn.started", ...scope, provider: "gpt", model: "test", inputs: [EntryResponse.parse(await sent.json()).entry.id] });
    const result = await requestBrainTool(running, "hub_settings", { action: "push_categories", ownerRequested: true, input: { tickets: true } }, scope);
    expect(result.isError, result.text).toBe(false);
    expect(running.settings.snapshot().pushCategories).toEqual({ ...defaultPushCategorySettings, inbox: false });
  });

  it("sends a finished ticket only while 工单完成 is on, and not for the owner's own stop or a ticket that never started", async () => {
    const running = await start();
    running.settings.setPushCategories({ tickets: false });
    const quiet = openTicket(running, "安静的工单");
    running.tickets.move(quiet.id, "working");
    running.tickets.move(quiet.id, "delivered");
    expect(await received(running)).toEqual([]);
    running.settings.setPushCategories({ tickets: true });
    const done = openTicket(running);
    running.tickets.move(done.id, "working");
    running.tickets.move(done.id, "delivered");
    const stopped = openTicket(running, "被停止的工单");
    running.tickets.move(stopped.id, "working");
    running.tickets.stop(stopped.id, { en: "The worker gave up", zh: "工人放弃了" });
    const owned = openTicket(running, "主人停止的工单");
    running.tickets.move(owned.id, "working");
    running.tickets.stop(owned.id, ownerStopReason);
    running.tickets.stop(openTicket(running, "没开始的工单").id, { en: "Not needed", zh: "不需要了" });
    expect(await received(running)).toEqual([
      { title: `工单 ${done.code}`, body: "已交付：解析日期", url: ticketAddress(done.id), tag: `ticket:${done.id}` },
      { title: `工单 ${stopped.code}`, body: "已停止：被停止的工单", url: ticketAddress(stopped.id), tag: `ticket:${stopped.id}` },
    ]);
  });

  it("sends a question card only while 问题卡片 is on, linking to the card", async () => {
    const running = await start();
    const topic = running.conversations.create().id;
    const questions = (prompt: string) => [{ id: "when", prompt, options: [{ id: "today", label: "今天" }, { id: "later", label: "以后" }] }];
    running.settings.setPushCategories({ questions: false });
    expect((await callBrainTool(running, "ask_owner", { questions: questions("先做哪件？") }, topic)).isError).toBe(false);
    expect(await received(running)).toEqual([]);
    running.settings.setPushCategories({ questions: true });
    expect((await callBrainTool(running, "ask_owner", { questions: questions("什么时候发布？") }, topic)).isError).toBe(false);
    const card = running.conversations.entries(topic).findLast((entry) => entry.kind === "question");
    expect(await received(running)).toEqual([
      { title: "有问题等你回答", body: "什么时候发布？", url: `/conversations/${topic}?scope=daily&entry=${card?.id}`, tag: `question:${card?.id}` },
    ]);
  });

  it("sends a held command only while 等你处理 is on, without catching up on what waited while it was off", async () => {
    const running = await start();
    running.settings.setPushCategories({ waiting: false });
    const first = running.commands.start({ target: "hub", command: "gh repo delete novan-xu/one --yes", cwd: "/srv/projects/app" });
    await waitForState(running.commands, first.id, "held");
    expect(await received(running)).toEqual([]);
    running.settings.setPushCategories({ waiting: true });
    const second = running.commands.start({ target: "hub", command: "gh repo delete novan-xu/two --yes", cwd: "/srv/projects/app" });
    await waitForState(running.commands, second.id, "held");
    expect((await received(running)).map((payload) => payload.tag)).toEqual([`hold:${second.id}`]);
  });

  it("sends system notices only while 系统消息 is on, for problems and recoveries", async () => {
    const running = await start();
    running.machines.add({ name: "pc", accessClientId: "pc-client" });
    const machine = running.machines.active("pc");
    if (machine === undefined) throw new Error("Machine missing");
    running.runners.attach(machine, { send: () => undefined, close: () => undefined }).receive({ type: "hello", protocol: protocolVersion, machine: report, works: [] });
    running.settings.setPushCategories({ system: false });
    running.defaults.markUnavailable("codex", "expired login", clock.now() + 3600000, "problem");
    expect(await received(running)).toEqual([]);
    running.settings.setPushCategories({ system: true });
    clock.advance(1);
    running.defaults.recovered("codex", clock.now());
    const sent = await received(running);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: "系统消息", body: expect.stringContaining("恢复"), url: expect.stringMatching(/^\/conversations\/.+entry=/) });
  });

  it("sends inbox messages and transfers only while 收件和传输 is on", async () => {
    const running = await start();
    const topic = running.conversations.create().id;
    running.settings.setPushCategories({ inbox: false });
    running.push?.inbox("Mail", "A new message", topic);
    running.push?.transfer("Phone", ["photo.jpg"], 1);
    expect(await received(running)).toEqual([]);
    running.settings.setPushCategories({ inbox: true });
    running.push?.inbox("Mail", "A new message", topic);
    running.push?.transfer("Phone", ["photo.jpg"], 2);
    expect((await received(running)).map((payload) => payload.title).sort()).toEqual(["Mail", "Phone"]);
  });
});
