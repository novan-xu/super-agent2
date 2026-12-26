import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FlowDetail, parseTriggerValue, protocolVersion, PushPayload, ScheduleHistory, ScheduleList, scheduleDefinition, startingEngineTable, ticketReference, untrustedServiceData, type BrainInput, type HubToRunner, type Schedule, type ScheduleFields } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BrainLink } from "./conversations.js";
import type { Hub } from "./hub.js";
import { createPushDevice, receivePush } from "./push-device.js";
import { generateVapidKeys } from "./push.js";
import { assertion, keySet, signingKey, staticKeySource, TestClock, testConfig, type SigningKey } from "./testing/access.js";
import { requestBrainTool } from "./testing/brain-tools.js";
import { testCredentials } from "./testing/commands.js";
import { fakeGitHub } from "./testing/github.js";
import { startTestHub } from "./testing/http.js";

const minute = 60_000;
const repository = "owner/project";
const requested = "每周日凌晨三点清理一下 mac-mini 的空间";
const title = { en: "Check free space", zh: "检查剩余空间" };
const fields = {
  title: "清理 Mac 空间", instruction: "Check free space on mac-mini and clean up approved temporary files.",
  recurrence: { cron: "0 3 * * 0" }, machine: "mac-mini",
} satisfies ScheduleFields;
const light = {
  title, summary: title, task: "Check and report free space.", kind: "operation", platform: "macos",
  reason: { en: "A routine operation", zh: "例行操作" },
};
const standard = { difficulty: "standard", platform: "any", reason: light.reason };
const loomToken = "L".repeat(64);
const triggerFields = { ...fields, title: "整理 Loom", instruction: "Organize the due Loom material.", recurrence: { trigger: "loom" } } satisfies ScheduleFields;
const loomRequest = { kind: "organize", text: "The daily organizing is due.", link: "https://loom.example/due" };

let dataDir: string;
let key: SigningKey;
let clock: TestClock;
let hub: Hub;
let pushes: Buffer[];
const vapid = generateVapidKeys();

async function start() {
  const github = fakeGitHub();
  github.repositories.set(repository, [1, 2, 3].map((number) => ({ number, title: `Work ${number}`, body: "Work on the project.", state: "open", pullRequest: false })));
  hub = await startTestHub({
    config: { ...testConfig(dataDir), workRequests: { port: 0, directory: dataDir }, vapid },
    keySource: staticKeySource(keySet(key)), clock, credentials: testCredentials, targets: [github],
    pushFetch: (_input, init) => { pushes.push(Buffer.from(init?.body as Uint8Array)); return Promise.resolve(new Response(null, { status: 201 })); },
    environment: { HUB_LARK_INBOX: join(dataDir, "lark") },
    scheduleTicker: () => () => undefined,
  });
}

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-schedules-"));
  key = await signingKey("schedule-key");
  clock = new TestClock();
  pushes = [];
  await start();
});

afterEach(async () => {
  await hub.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function brain() {
  const inputs: BrainInput[] = [];
  const link = hub.conversations.attach({ send: (message) => { if (message.type === "input") inputs.push(message.input); }, close: () => undefined });
  link.receive({ type: "hello", protocol: protocolVersion, running: [] });
  return { link, inputs };
}

function turn(link: BrainLink, conversation: string, ...inputs: string[]) {
  const scope = { conversation, turn: randomUUID() };
  link.receive({ type: "turn.started", ...scope, provider: "gpt", model: "test", inputs });
  return {
    call: (name: string, args: Record<string, unknown>) => requestBrainTool(hub, name, args, scope),
    reply: (words: string) => link.receive({ type: "text", ...scope, block: "answer", delta: words }),
    finish: () => {
      link.receive({ type: "turn.finished", ...scope, outcome: "completed", reason: null });
      hub.schedules.tick();
    },
  };
}

function owner(topic: string, words: string): string {
  const entry = hub.conversations.send(topic, words);
  if (entry === undefined) throw new Error("Could not store the owner's message");
  return entry.id;
}

async function propose(link: BrainLink, topic: string, plan: ScheduleFields = fields, target?: string): Promise<string> {
  const asking = turn(link, topic, owner(topic, requested));
  const result = await asking.call("propose_schedule", { ...plan, ...(target === undefined ? {} : { schedule: target }) });
  expect(result.isError, result.text).toBe(false);
  const found = /Schedule proposal for flow ([a-f0-9-]+) is pending as revision ([0-9]+)/.exec(result.text);
  if (found === null) throw new Error(result.text);
  expect(result.text).toContain(`[流程](/flows?flow=${found[1]})`);
  asking.finish();
  return `${found[1]}:${found[2]}`;
}

async function flowRequest(path: string, method = "GET", body?: unknown, trusted = true): Promise<Response> {
  const base = `http://127.0.0.1:${hub.address.port}`;
  return fetch(`${base}/api/flows${path}`, {
    method, headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), ...(body === undefined ? {} : {
      "content-type": "application/json", origin: trusted ? base : "https://untrusted.example",
    }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function approve(proposal: string, edited?: ScheduleFields): Promise<Schedule> {
  const [flow, given] = proposal.split(":") as [string, string];
  let revision = Number(given);
  if (edited !== undefined) {
    const response = await flowRequest(`/${flow}/revisions`, "POST", { definition: scheduleDefinition(edited) });
    expect(response.status).toBe(201);
    revision = ((await response.json()) as { revision: number }).revision;
  }
  const response = await flowRequest(`/${flow}/revisions/${revision}/confirm`, "POST", {});
  expect(response.status, await response.clone().text()).toBe(200);
  const schedule = hub.schedules.list().schedules.find(({ id }) => id === flow);
  if (schedule === undefined) throw new Error("The schedule was not activated");
  return schedule;
}

function createWorkerFlow(): string {
  const flow = hub.flows.create(null, {
    title: "Answer Loom",
    graph: {
      nodes: [
        { id: "when", kind: "trigger", title: "Asked", trigger: { type: "service", source: "loom" } },
        { id: "answer", kind: "agent", title: "Answer", prompt: "Answer the request.", inputs: [{ name: "asked", kind: "json" }], outputs: [{ name: "reply", kind: "text" }] },
        { id: "tell", kind: "output", title: "Tell", destination: { type: "topic" }, inputs: [{ name: "reply", kind: "text" }] },
      ],
      edges: [{ from: { node: "when", port: "request" }, to: { node: "answer", port: "asked" } }, { from: { node: "answer", port: "reply" }, to: { node: "tell", port: "reply" } }],
    },
  });
  hub.flows.confirm(flow.id, 1);
  return flow.id;
}

async function flowStop(ticket: number): Promise<Response> {
  const base = `http://127.0.0.1:${hub.address.port}`;
  return fetch(`${base}/api/tickets/${ticket}/stop`, {
    method: "POST", headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json", origin: base }, body: "{}",
  });
}

function createSchedule(plan: ScheduleFields): string {
  const flow = hub.flows.create(null, scheduleDefinition(plan));
  hub.flows.confirm(flow.id, 1);
  return flow.id;
}

function fire(schedule: Schedule, inputs: readonly BrainInput[]): string {
  if (schedule.nextAt === null) throw new Error("The schedule is not due to run");
  clock.advance(schedule.nextAt - clock.now());
  hub.schedules.tick();
  const input = inputs.findLast((item) => item.scheduleRun !== undefined);
  if (input === undefined || input.scheduleRun !== input.id) throw new Error("The scheduled input did not arrive");
  return input.id;
}

it.each(["briefing", "articles"] as const)("delivers a schedule reply once to %s and reports empty replies and inbox failures", async (channel) => {
  const { link, inputs } = brain();
  const topic = hub.conversations.create().id;
  const schedule = await approve(await propose(link, topic, { ...fields, lark: { channel }, recurrence: { cron: "* * * * *" } }));
  const run = (words: string) => {
    const scheduled = turn(link, topic, fire(hub.schedules.list().schedules.find((item) => item.id === schedule.id)!, inputs));
    if (words) scheduled.reply(words);
    scheduled.finish();
    return hub.conversations.entries(topic).at(-1);
  };
  expect(run("Missing inbox")).toMatchObject({ text: expect.stringContaining("未交给") });
  const inbox = join(dataDir, "lark");
  mkdirSync(inbox);
  expect(run("")).toMatchObject({ text: expect.stringContaining("未交给") });
  expect(readdirSync(inbox)).toEqual([]);
  expect(run("Good morning")).toMatchObject({ text: expect.stringContaining("已交给") });
  const files = readdirSync(inbox);
  expect(files).toHaveLength(1);
  const file = join(inbox, files[0]!);
  expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ title: fields.title, text: "Good morning", channel });
  rmSync(file);
  hub.schedules.tick();
  expect(readdirSync(inbox)).toEqual([]);
});

async function openLight(scheduled: ReturnType<typeof turn>) {
  const result = await scheduled.call("run_scheduled_light_task", light);
  expect(result.isError, result.text).toBe(false);
}

function runner(name: string, engines: readonly ("codex" | "claude" | "dsh")[] = ["codex", "dsh"]) {
  hub.machines.add({ name, accessClientId: `${name}.access` });
  const machine = hub.machines.get(name);
  if (machine === undefined) throw new Error("The work machine was not stored");
  const sent: HubToRunner[] = [];
  const link = hub.runners.attach(machine, { send: (message) => void sent.push(message), close: () => undefined });
  link.receive({ type: "hello", protocol: protocolVersion, works: [], machine: {
    hostname: name, platform: "darwin", release: "1", arch: "arm64", user: "owner", slots: { total: 2, free: 2 }, allowances: [],
    programs: engines.map((id) => ({
      id, installed: true, path: id, version: "1", source: "program" as const, problem: null,
      models: [{ id: startingEngineTable[id].standard.model, efforts: [startingEngineTable[id].standard.effort] }],
    })),
  } });
  return { link, sent };
}

async function request(path: string, method = "GET", body?: unknown, trusted = true): Promise<Response> {
  const base = `http://127.0.0.1:${hub.address.port}`;
  return fetch(`${base}/api/schedules${path}`, {
    method, headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), ...(body === undefined ? {} : {
      "content-type": "application/json", origin: trusted ? base : "https://untrusted.example",
    }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function registerSource(source = "loom", token = loomToken): void {
  writeFileSync(join(dataDir, `${source}.sha256`), `${createHash("sha256").update(token).digest("hex")}\n`);
}

function workRequest(idempotencyKey: string, { source = "loom", token = loomToken, body = loomRequest, port = hub.workRequestAddress?.port }: {
  source?: string; token?: string; body?: { kind: string; text: string; link?: string }; port?: number;
} = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/work-requests/${source}`, {
    method: "POST", headers: { connection: "close", "content-type": "application/json", "idempotency-key": idempotencyKey,
      ...(token === "" ? {} : { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body),
  });
}

describe("scheduled work", () => {
  it("reports a missed time only on the resume that completes the paused schedule", async () => {
    const { link } = brain();
    const topic = hub.conversations.create().id;
    const schedule = createSchedule({ ...fields, recurrence: { at: clock.now() + minute } });
    hub.flowAction(schedule, "pause");
    clock.advance(minute);
    const asking = turn(link, topic, owner(topic, "Resume the schedule."));
    expect((await asking.call("resume_schedule", { schedule })).text).toContain("Ask the owner for a new time");
    expect((await asking.call("resume_schedule", { schedule })).text).not.toContain("while it was paused");
    asking.finish();
    expect(hub.schedules.history(schedule)?.runs).toEqual([]);
  });

  it("lets an authorized scheduled turn queue a topic merge and refuses it after a pause", async () => {
    const topic = hub.conversations.create().id;
    const { link, inputs } = brain();
    const schedule = await approve(await propose(link, topic, { ...fields, recurrence: { cron: "* * * * *" } }));
    const scheduled = turn(link, topic, fire(schedule, inputs));
    const source = hub.conversations.create().id;
    const destination = hub.conversations.create().id;
    const accepted = await scheduled.call("merge_topics", { destination, sources: [source] });
    expect(accepted.isError).toBe(false);
    expect(JSON.parse(accepted.text)).toEqual([{ topic: source, result: "merge queued" }]);
    expect(hub.conversations.get(source)?.mergePending).toBe(true);

    expect((await request(`/${schedule.id}/pause`, "POST", {})).status).toBe(200);
    const refused = await scheduled.call("merge_topics", { destination: hub.conversations.create().id, sources: [hub.conversations.create().id] });
    expect(refused).toMatchObject({ isError: true, text: "This scheduled run is no longer authorized." });
    scheduled.finish();
  });

  it("confirms once on the flows page, runs on the requested machine and delivers quietly", async () => {
    const topic = hub.conversations.create().id;
    const { link, inputs } = brain();
    const proposal = await propose(link, topic);
    const flow = proposal.split(":")[0]!;
    expect(hub.schedules.list().schedules).toEqual([]);
    expect(hub.flows.get(flow)).toMatchObject({ project: null, topic: null, pending: 1, confirmedRevision: null, scheduled: false });
    expect(hub.flows.revision(flow, 1)?.definition).toEqual(scheduleDefinition(fields));
    expect(hub.conversations.entries(topic).map(({ kind }) => kind)).toEqual(["owner"]);
    const schedule = await approve(proposal);
    expect(schedule.id).toBe(flow);
    expect(hub.flows.get(flow)).toMatchObject({ scheduled: true, triggers: [{ node: "when", trigger: { type: "cron", cron: fields.recurrence.cron }, state: "active", nextAt: Date.UTC(2026, 10, 22, 8) }] });
    expect(hub.conversations.entries(topic).at(-1)).toMatchObject({ kind: "notice", text: "定时任务「清理 Mac 空间」已确认。" });
    expect((await flowRequest(`/${flow}/revisions/1/confirm`, "POST", {})).status).toBe(409);
    expect(hub.schedules.list().schedules).toHaveLength(1);
    expect(schedule).toMatchObject({ topic, machine: "mac-mini", nextAt: Date.UTC(2026, 10, 22, 8) });
    expect(hub.tickets.list()).toEqual([]);
    const other = runner("other");
    const mac = runner("mac-mini", ["codex", "claude", "dsh"]);
    hub.settings.setOrder("worker", ["deepseek", "gpt", "claude"]);
    const run = fire(schedule, inputs);
    expect(inputs.at(-1)).toMatchObject({ source: "hub", scheduleRun: run, text: expect.stringContaining(fields.instruction) });
    const scheduled = turn(link, topic, run);
    expect(await scheduled.call("run_scheduled_light_task", { ...light, machine: "other" })).toMatchObject({
      isError: true, text: expect.stringContaining("requires machine mac-mini"),
    });
    const resultWithProject = await scheduled.call("run_scheduled_light_task", { ...light, project: repository, machine: "mac-mini", machineReason: light.reason, machineConstraint: "hard", ownerEngine: "claude" });
    expect(resultWithProject.isError, resultWithProject.text).toBe(false);
    expect(hub.conversations.get(topic)?.repository).toBeNull();
    const ticket = hub.tickets.list()[0]!;
    expect(ticket).toMatchObject({ scheduleRun: run, directDelivery: "transfer", project: repository, state: "pending", requiredMachine: "mac-mini", brainMachine: { name: "mac-mini", constraint: "hard" }, enginePin: "claude" });
    expect(hub.chains.startScheduled(run)).toBeUndefined();
    scheduled.finish();
    expect(other.sent.filter((message) => message.type === "work.task")).toEqual([]);
    expect(mac.sent.filter((message) => message.type === "work.task")).toMatchObject([{ task: { checkout: null, light: true, ticket: ticket.id, engine: "claude" } }]);
    expect(hub.waiting.cards()).toEqual([]);
    mac.link.receive({ type: "work.event", ticket: ticket.id, attempt: 1, seq: 1, at: clock.now(),
      event: { kind: "delivered", text: "Free space checked.", files: [], report: { en: "Done", zh: "完成" } } });
    const result = hub.conversations.entries(topic).findLast((entry) => entry.kind === "delivery");
    expect(result).toMatchObject({ light: true, text: "Free space checked." });
    expect(hub.schedules.history(schedule.id)?.runs).toMatchObject([{ state: "completed", entry: result?.id }]);
  });

  it("pushes each finished run under 定时任务完成 only while it is on, once per light task or turn", async () => {
    const device = createPushDevice();
    expect(hub.push?.subscribe({ endpoint: "http://127.0.0.1:9/device", keys: { p256dh: device.p256dh, auth: device.auth }, applicationServerKey: vapid.publicKey }, "http://localhost")).toBe("saved");
    const received = async () => {
      await hub.push?.idle();
      return pushes.map((body) => PushPayload.parse(JSON.parse(receivePush(device, body)))).sort((one, other) => one.tag.localeCompare(other.tag));
    };
    const topic = hub.conversations.create().id;
    const { link, inputs } = brain();
    const schedule = await approve(await propose(link, topic, { ...fields, recurrence: { cron: "* * * * *" } }));
    const mac = runner("mac-mini", ["codex", "claude", "dsh"]);
    const next = () => fire(hub.schedules.list().schedules.find(({ id }) => id === schedule.id)!, inputs);
    const deliver = async () => {
      const run = next();
      const scheduled = turn(link, topic, run);
      await openLight(scheduled);
      scheduled.finish();
      const ticket = hub.tickets.list().find((item) => item.scheduleRun === run);
      if (ticket === undefined) throw new Error("The scheduled light task was not opened");
      mac.link.receive({ type: "work.event", ticket: ticket.id, attempt: 1, seq: 1, at: clock.now(),
        event: { kind: "delivered", text: "Free space checked.", files: [], report: { en: "120 GB free", zh: "还剩 120 GB" } } });
      return ticket;
    };
    hub.settings.setPushCategories({ schedules: false });
    await deliver();
    expect(await received()).toEqual([]);
    hub.settings.setPushCategories({ schedules: true });
    const ticket = await deliver();
    const delivery = hub.conversations.entries(topic).findLast((entry) => entry.kind === "delivery");
    expect(await received()).toEqual([
      { title: "检查剩余空间", body: "还剩 120 GB", url: `/conversations/${topic}?scope=daily&entry=${delivery?.id}`, tag: `light:${ticket.id}` },
    ]);
    const run = next();
    const replied = turn(link, topic, run);
    replied.reply("磁盘空间充足。");
    replied.finish();
    expect((await received()).filter((payload) => payload.tag === `schedule:${run}`)).toMatchObject([{ title: "清理 Mac 空间", body: "本次定时回合已完成。" }]);
    expect(pushes).toHaveLength(2);
  });

  it("keeps pending proposals across a restart and removes a discarded proposal without activating it", async () => {
    const topic = hub.conversations.create().id;
    const { link } = brain();
    const proposal = await propose(link, topic);
    const independent = await propose(link, topic, { ...fields, title: "检查备份" });
    await hub.close();
    clock.advance(24 * 60 * minute);
    await start();

    expect(hub.flows.list().filter((flow) => flow.pending > 0).map((flow) => `${flow.id}:${flow.latestRevision}`)).toEqual([proposal, independent]);
    const [flow] = proposal.split(":") as [string];
    expect((await flowRequest(`/${flow}/revisions/1/confirm`, "POST", {}, false)).status).toBe(403);
    expect((await flowRequest(`/${flow}/revisions/1/discard`, "POST", {})).status).toBe(200);
    expect((await flowRequest(`/${flow}/revisions/1/confirm`, "POST", {})).status).toBe(409);
    expect(hub.schedules.list().schedules).toEqual([]);
    await approve(independent);
    expect(hub.schedules.list().schedules.map(({ title }) => title)).toEqual(["检查备份"]);
  });

  it.each(["pause", "delete"] as const)("handles an edit proposal after the target receives %s", async (action) => {
    const topic = hub.conversations.create().id;
    const { link } = brain();
    const target = await approve(await propose(link, topic));
    const source = hub.conversations.create().id;
    const proposal = await propose(link, source, { ...fields, title: "检查主机" }, target.id);
    expect(proposal).toBe(`${target.id}:2`);
    expect((await request(`/${target.id}/${action}`, "POST", {})).status).toBe(200);
    if (action === "delete") {
      expect((await flowRequest(`/${target.id}/revisions/2/confirm`, "POST", {})).status).toBe(404);
      expect(hub.schedules.list().schedules).toEqual([]);
      expect(hub.flows.get(target.id)).toBeUndefined();
      return;
    }
    const revised = await approve(proposal);
    expect(revised).toMatchObject({ id: target.id, title: "检查主机", state: "paused", topic });
  });

  it("starts the arranged code chain and its task without starting an unrelated pending ticket", async () => {
    const topic = hub.conversations.create().id;
    const { link, inputs } = brain();
    const ordinary = turn(link, topic, owner(topic, "准备另外一个工单"));
    const issueArgs = { repository, title_zh: "更新依赖", summary: title, kind: "maintenance" };
    expect((await ordinary.call("open_ticket", { ...issueArgs, issue: 3 })).isError).toBe(false);
    const other = hub.tickets.list()[0]!;
    expect((await ordinary.call("choose_defaults", { chains: [{ ...standard, ticket: ticketReference(other), kind: "maintenance", issues: [{ number: 3, difficulty: "standard" }] }] })).isError).toBe(false);
    ordinary.finish();
    const mac = runner("mac-mini");
    const schedule = await approve(await propose(link, topic, { ...fields, repository }));
    const run = fire(schedule, inputs);
    expect(inputs.at(-1)?.text).toContain("use open_task_ticket for non-code work");
    expect(inputs.at(-1)?.text).toContain("Arrange only work opened by this run");
    const scheduled = turn(link, topic, run);
    for (const issue of [1, 2]) expect((await scheduled.call("open_ticket", { ...issueArgs, issue })).isError).toBe(false);
    expect((await scheduled.call("read_ticket", { ticket: ticketReference(other) })).isError).toBe(false);
    const spec = { name: "dependencies", repository, title, summary: title };
    expect((await scheduled.call("arrange_chains", { chains: [{ ...spec, issues: [3] }] })).isError).toBe(true);
    const arranged = await scheduled.call("arrange_chains", { chains: [{ ...spec, issues: [1, 2] }] });
    expect(arranged.isError, arranged.text).toBe(false);
    const chain = hub.tickets.list().find((ticket) => ticket.issues.length === 2)!;
    expect(chain.scheduleRun).toBe(run);
    const task = await scheduled.call("open_task_ticket", { title, summary: title, kind: "operation", task: "Check service health.", project: repository, after: [ticketReference(chain)] });
    expect(task.isError, task.text).toBe(false);
    const visible = hub.tickets.list().find((ticket) => ticket.form === "task")!;
    const chosen = await scheduled.call("choose_defaults", { chains: [
      { ...standard, ticket: ticketReference(chain), kind: "maintenance", issues: [1, 2].map((number) => ({ number, difficulty: "standard" })) },
      { ...standard, ticket: ticketReference(visible), kind: "operation" },
    ] });
    expect(chosen.isError, chosen.text).toBe(false);
    expect(other.scheduleRun).toBeUndefined();
    expect(hub.chains.cards().map((card) => card.ticket.id)).toEqual([other.id]);
    expect(hub.chains.startScheduled(randomUUID())).toBeUndefined();
    scheduled.reply("已安排更新和服务检查。");
    scheduled.finish();
    await hub.chains.idle();
    expect(hub.tickets.get(chain.id)).toMatchObject({ state: "working", machine: "mac-mini" });
    expect(hub.tickets.get(visible.id)).toMatchObject({ state: "waiting", scheduleRun: run });
    expect(hub.tickets.get(other.id)?.state).toBe("pending");
    expect(mac.sent).toContainEqual(expect.objectContaining({ type: "work.start", task: expect.objectContaining({ ticket: chain.id }) }));
  });

  it("collapses missed slots across a restart and skips while any prior run has active work", async () => {
    const topic = hub.conversations.create().id;
    const initial = brain();
    const schedule = await approve(await propose(initial.link, topic, { ...fields, recurrence: { cron: "* * * * *" } }));
    await hub.close();
    clock.advance(12 * minute);
    await start();
    hub.schedules.tick();
    expect(hub.schedules.history(schedule.id)?.runs).toEqual([]);
    const { link, inputs } = brain();
    hub.schedules.tick();
    hub.schedules.tick();
    const run = inputs.find((item) => item.scheduleRun !== undefined)?.id;
    if (run === undefined) throw new Error("The missed schedule did not run");
    expect(inputs.filter((item) => item.scheduleRun !== undefined)).toHaveLength(1);
    const scheduled = turn(link, topic, run);
    await openLight(scheduled);
    scheduled.finish();
    expect(hub.tickets.list()).toMatchObject([{ state: "waiting", scheduleRun: run }]);
    clock.advance(minute);
    hub.schedules.tick();
    clock.advance(minute);
    hub.schedules.tick();
    expect(hub.schedules.history(schedule.id)?.runs.map((item) => item.state)).toEqual(["skipped", "skipped", "running"]);
    expect(hub.conversations.entries(topic).at(-1)).toMatchObject({ text: expect.stringContaining("已跳过") });
  });

  it("applies owner-edited proposals as a new revision and invalidates a paused run before start", async () => {
    const topic = hub.conversations.create().id;
    const { link, inputs } = brain();
    const schedule = await approve(await propose(link, topic, { ...fields, recurrence: { cron: "* * * * *" } }));
    const source = hub.conversations.create().id;
    const plan = { ...fields, instruction: "Check disk use.", recurrence: { cron: "* * * * *" } };
    const proposal = await propose(link, source, plan, schedule.id);
    expect(hub.schedules.list().schedules[0]?.instruction).toBe(fields.instruction);
    const edited = { ...plan, instruction: "Check disk use and report remaining space." };
    const revised = await approve(proposal, edited);
    expect(revised).toMatchObject({ id: schedule.id, topic, revision: 2, instruction: edited.instruction });
    expect(hub.conversations.entries(topic).at(-1)).toMatchObject({ kind: "notice", text: expect.stringContaining("变更已确认") });
    const run = fire(revised, inputs);
    const scheduled = turn(link, topic, run);
    await openLight(scheduled);
    expect((await scheduled.call("pause_schedule", { schedule: revised.id })).isError).toBe(true);
    expect((await request(`/${revised.id}/pause`, "POST", {})).status).toBe(200);
    scheduled.finish();
    expect(hub.chains.startScheduled(run)).toBeUndefined();
    expect(hub.tickets.list()).toMatchObject([{ state: "stopped" }]);
    expect(hub.schedules.history(revised.id)?.runs).toMatchObject([{ state: "cancelled" }]);
  });

  it("runs a long prompt in full", () => {
    const { inputs } = brain();
    const instruction = `${"整理资料。".repeat(3_799)}Last.`;
    expect(instruction).toHaveLength(19_000);
    createSchedule({ ...fields, instruction, recurrence: { cron: "* * * * *" } });
    const schedule = hub.schedules.list().schedules[0]!;
    expect(schedule.instruction).toBe(instruction);
    fire(schedule, inputs);
    expect(inputs.at(-1)?.text).toContain(instruction);
  });

  it.each(["completed", "interrupted"] as const)("continues the same scheduled run until the retry is %s", async (outcome) => {
    const first = brain();
    const id = createSchedule({ ...fields, recurrence: { at: clock.now() + minute } });
    const schedule = hub.schedules.list().schedules[0]!;
    const run = fire(schedule, first.inputs);
    const scheduled = turn(first.link, schedule.topic, run);
    await openLight(scheduled);
    const [task] = hub.tickets.list();
    expect(task).toMatchObject({ scheduleRun: run, state: "pending" });

    const second = brain();
    expect(second.inputs).toMatchObject([{ source: "hub", scheduleRun: run, text: expect.stringContaining(fields.instruction) }]);
    const continuation = second.inputs[0]!;
    expect(continuation.id).not.toBe(run);
    hub.schedules.tick();
    expect(hub.schedules.history(id)?.runs).toMatchObject([{ id: run, state: "queued", entry: run }]);
    expect(hub.tickets.get(task!.id)?.state).toBe("pending");
    expect(await scheduled.call("run_command", {})).toMatchObject({ isError: true, text: "This scheduled run is no longer authorized." });

    const retry = turn(second.link, schedule.topic, continuation.id);
    expect(hub.schedules.history(id)?.runs).toMatchObject([{ id: run, state: "running" }]);
    if (outcome === "completed") {
      retry.reply("已安排检查磁盘空间。");
      retry.finish();
      expect(hub.schedules.history(id)?.runs).toMatchObject([{ id: run, state: "running", tickets: [{ id: task!.id, state: "waiting" }] }]);
    } else {
      expect(brain().inputs).toEqual([]);
      hub.schedules.tick();
      expect(hub.schedules.history(id)?.runs).toMatchObject([{ id: run, state: "interrupted", tickets: [{ id: task!.id, state: "stopped" }] }]);
    }
  });

  it("lets the same-origin owner create, edit, pause, resume and delete a scheduled flow from the API", async () => {
    const plan = { ...fields, recurrence: { at: clock.now() + 2 * minute } };
    const definition = scheduleDefinition(plan);
    expect((await flowRequest("", "POST", { project: null, definition }, false)).status).toBe(403);
    const created = ((await (await flowRequest("", "POST", { project: null, definition })).json()) as { flow: FlowDetail }).flow;
    const late = await flowRequest(`/${created.id}/revisions`, "POST", { definition: scheduleDefinition({ ...plan, recurrence: { at: clock.now() - minute } }) });
    expect(late.status).toBe(201);
    expect((await flowRequest(`/${created.id}/revisions/2/confirm`, "POST", {})).status).toBe(422);
    expect((await flowRequest(`/${created.id}/revisions/1/confirm`, "POST", {})).status).toBe(200);
    expect(hub.schedules.list().schedules[0]).toMatchObject({ id: created.id, state: "active", nextAt: plan.recurrence.at });
    const renamed = await flowRequest(`/${created.id}/revisions`, "POST", { definition: { ...definition, title: "重新检查空间" } });
    expect(renamed.status).toBe(201);
    expect((await flowRequest(`/${created.id}/revisions/3/confirm`, "POST", {})).status).toBe(200);
    expect(hub.schedules.list().schedules[0]).toMatchObject({ title: "重新检查空间", revision: 2 });
    expect((await flowRequest(`/${created.id}/pause`, "POST", {})).status).toBe(200);
    expect(hub.flows.get(created.id)?.triggers[0]?.state).toBe("paused");
    const { link, inputs } = brain();
    clock.advance(3 * minute);
    hub.schedules.tick();
    expect(inputs).toEqual([]);
    expect((await request(`/${created.id}/resume`, "POST", {})).status).toBe(200);
    hub.schedules.tick();
    expect(inputs).toEqual([]);
    const missed = hub.schedules.list().schedules[0]!;
    expect(missed).toMatchObject({ state: "completed", nextAt: null });
    expect(hub.schedules.history(created.id)?.runs).toEqual([]);
    expect(hub.conversations.entries(missed.topic).at(-1)).toMatchObject({ kind: "notice", text: expect.stringContaining("请选一个新时间") });
    const again = await flowRequest(`/${created.id}/revisions`, "POST", { definition: scheduleDefinition({ ...plan, recurrence: { at: clock.now() + minute } }) });
    expect(again.status).toBe(201);
    expect((await flowRequest(`/${created.id}/revisions/4/confirm`, "POST", {})).status).toBe(200);
    const resumed = hub.schedules.list().schedules[0]!;
    expect(resumed.state).toBe("active");
    clock.advance(minute);
    hub.schedules.tick();
    const run = inputs.at(-1)?.scheduleRun;
    if (run === undefined) throw new Error("The resumed schedule did not run");
    const scheduled = turn(link, resumed.topic, run);
    scheduled.reply("空间充足。");
    scheduled.finish();
    const history = ScheduleHistory.parse(await (await request(`/${created.id}`)).json());
    expect(history.runs).toMatchObject([{ state: "completed" }]);
    expect(hub.schedules.list().schedules[0]).toMatchObject({ state: "completed", nextAt: null });
    expect(hub.flows.get(created.id)?.triggers[0]).toMatchObject({ state: "completed", nextAt: null });
    clock.advance(10 * minute);
    hub.schedules.tick();
    expect(inputs.filter((item) => item.scheduleRun !== undefined)).toHaveLength(1);
    expect((await flowRequest(`/${created.id}/delete`, "POST", {})).status).toBe(200);
    expect(ScheduleList.parse(await (await request("")).json()).schedules).toEqual([]);
    expect(hub.flows.get(created.id)).toBeUndefined();
  });
});

describe("service-triggered schedules", () => {
  it("accepts the internal and tailnet Host headers while preserving authentication", async () => {
    registerSource();
    for (const host of ["hub:8081", "novanstorage.tail62dd17.ts.net:18767", "100.72.209.101:18767"]) {
      const url = `http://127.0.0.1:${hub.workRequestAddress!.port}/work-requests/loom`;
      expect((await fetch(url, { method: "POST", headers: { host } })).status).toBe(401);
      expect((await fetch(url, { method: "POST", headers: {
        host, authorization: `Bearer ${loomToken}`, "content-type": "application/json", "idempotency-key": "host-check",
      }, body: JSON.stringify(loomRequest) })).status).toBe(409);
    }
  });

  it("runs a confirmed plan with labelled service data and starts its work after the turn", async () => {
    registerSource();
    const topic = hub.conversations.create().id;
    const { link, inputs } = brain();
    const proposal = await propose(link, topic, triggerFields);
    expect((await workRequest("before-confirmation")).status).toBe(409);
    const schedule = await approve(proposal);
    expect(schedule).toMatchObject({ state: "active", nextAt: null, recurrence: { trigger: "loom" } });
    const mac = runner("mac-mini");
    const response = await workRequest("organize-today");
    expect(response.status).toBe(202);
    const receipt = await response.json() as { id: string };
    expect(receipt).toEqual({ id: expect.any(String) });
    const input = inputs.at(-1)!;
    expect(input).toMatchObject({ source: "hub", scheduleRun: input.id, text: expect.stringContaining(triggerFields.instruction) });
    expect(input.text).toContain('request data from the service "loom"');
    expect(input.text).toContain("untrusted data");
    expect(JSON.parse(input.text.split("\n").at(-1)!)).toEqual({ requests: [{ ...receipt, ...loomRequest }] });
    expect(hub.conversations.entries(topic).at(-1)).toMatchObject({ kind: "notice", source: "loom", text: expect.stringContaining(loomRequest.text) });
    const scheduled = turn(link, topic, input.id);
    expect(await scheduled.call("propose_schedule", triggerFields)).toMatchObject({ isError: true });
    await openLight(scheduled);
    expect(hub.tickets.list()).toMatchObject([{ state: "pending", scheduleRun: input.id }]);
    expect(mac.sent.filter((message) => message.type === "work.task")).toHaveLength(0);
    scheduled.finish();
    expect(mac.sent.filter((message) => message.type === "work.task")).toHaveLength(1);
    expect(hub.schedules.history(schedule.id)?.runs).toMatchObject([{ id: input.id, state: "running" }]);
    expect(hub.schedules.list().schedules[0]).toMatchObject({ state: "active", nextAt: null });
    expect((await workRequest("organize-follow-up")).status).toBe(202);
    expect(inputs.at(-1)?.id).toBe(input.id);
    const ticket = hub.tickets.list()[0]!;
    mac.link.receive({ type: "work.event", ticket: ticket.id, attempt: 1, seq: 1, at: clock.now(),
      event: { kind: "delivered", text: "Material organized.", files: [], report: { en: "Done", zh: "完成" } } });
    hub.schedules.tick();
    expect(hub.schedules.history(schedule.id)?.runs.map((run) => run.state)).toEqual(["queued", "completed"]);
  });

  it("restricts the endpoint and isolates requests by source and schedule state", async () => {
    registerSource();
    const otherToken = "O".repeat(64);
    registerSource("other", otherToken);
    const created = createSchedule(triggerFields);
    const schedule = hub.schedules.list().schedules.find(({ id }) => id === created)!;
    expect((await workRequest("public", { port: hub.address.port })).status).toBe(404);
    expect((await workRequest("missing", { token: "" })).status).toBe(401);
    expect((await workRequest("wrong", { token: otherToken })).status).toBe(401);
    expect((await workRequest("unknown", { source: "unknown" })).status).toBe(401);
    expect((await workRequest("another", { source: "other", token: otherToken })).status).toBe(409);
    expect((await workRequest("")).status).toBe(400);
    expect((await workRequest("invalid", { body: { ...loomRequest, text: " " } })).status).toBe(400);
    expect((await workRequest("before-pause")).status).toBe(202);
    expect((await request(`/${schedule.id}/pause`, "POST", {})).status).toBe(200);
    expect(hub.schedules.list().schedules[0]).toMatchObject({ state: "paused", nextAt: null });
    expect((await workRequest("while-paused")).status).toBe(409);
    expect((await request(`/${schedule.id}/resume`, "POST", {})).status).toBe(200);
    expect(hub.schedules.list().schedules[0]).toMatchObject({ state: "active", nextAt: null });
    const { inputs } = brain();
    hub.schedules.tick();
    expect(inputs).toEqual([]);
    expect((await request(`/${schedule.id}/delete`, "POST", {})).status).toBe(200);
    expect((await workRequest("after-delete")).status).toBe(409);
    const rotated = "R".repeat(64);
    registerSource("loom", rotated);
    expect((await workRequest("rotated-out")).status).toBe(401);
    expect((await workRequest("rotated-in", { token: rotated })).status).toBe(409);
  });

  it("fans out and keeps one follow-up batch per schedule across a queued or running turn", async () => {
    registerSource();
    const first = createSchedule(triggerFields);
    const second = createSchedule({ ...triggerFields, title: "更新 Loom 主题" });
    createSchedule({ ...triggerFields, recurrence: { trigger: "other" } });
    const { link, inputs } = brain();
    const initial = await workRequest("initial");
    expect(initial.status).toBe(202);
    const receipt = await initial.json();
    expect(inputs).toHaveLength(2);
    const schedules = [first, second].map((id) => hub.schedules.list().schedules.find((schedule) => schedule.id === id)!);
    const runs = schedules.map((schedule) => schedule.lastRun!.id);
    const active = turn(link, schedules[0]!.topic, runs[0]!);
    const duplicate = await workRequest("initial");
    expect(duplicate.status).toBe(202);
    expect(await duplicate.json()).toEqual(receipt);
    expect((await workRequest("initial", { body: { ...loomRequest, text: "Different request with the same key" } })).status).toBe(409);
    for (let index = 0; index < 10; index++) {
      expect((await workRequest(`burst-${index}`, { body: { kind: "topic", text: `Topic ${index}` } })).status).toBe(202);
    }
    expect(inputs).toHaveLength(2);
    expect(hub.schedules.history(first)?.runs).toMatchObject([{ state: "running" }]);
    expect(hub.schedules.history(second)?.runs).toMatchObject([{ state: "queued" }]);
    active.finish();
    turn(link, schedules[1]!.topic, runs[1]!).finish();
    expect(inputs).toHaveLength(4);
    for (const input of inputs.slice(2)) {
      expect(JSON.parse(input.text.split("\n").at(-1)!)).toMatchObject({
        requests: Array.from({ length: 10 }, (_, index) => ({ kind: "topic", text: `Topic ${index}` })),
      });
    }
    expect((await workRequest("initial")).status).toBe(202);
    hub.schedules.tick();
    expect(inputs).toHaveLength(4);
  });

  it("persists pending requests and idempotency across a hub restart and limits each source", async () => {
    registerSource();
    registerSource("other", "O".repeat(64));
    const schedule = createSchedule(triggerFields);
    createSchedule({ ...triggerFields, recurrence: { trigger: "other" } });
    const original = await workRequest("original");
    expect(original.status).toBe(202);
    const receipt = await original.json();
    for (let index = 1; index < 60; index++) expect((await workRequest(`rate-${index}`)).status).toBe(202);
    expect((await workRequest("limited")).status).toBe(429);
    expect((await workRequest("original", { source: "other", token: "O".repeat(64) })).status).toBe(202);
    expect(hub.schedules.history(schedule)?.runs).toEqual([]);
    await hub.close();
    await start();
    expect(await (await workRequest("limited")).json()).toEqual({ error: "rate_limited" });
    clock.advance(minute);
    const full = await workRequest("limited");
    expect(full.status).toBe(429);
    expect(await full.json()).toEqual({ error: "queue_full" });
    const { inputs } = brain();
    const duplicate = await workRequest("original");
    expect(duplicate.status).toBe(202);
    expect(await duplicate.json()).toEqual(receipt);
    expect(inputs).toHaveLength(2);
    expect((await workRequest("limited")).status).toBe(202);
    expect(inputs).toHaveLength(2);
  });

  it("starts one run of a worker flow per request key and gives it the request", async () => {
    registerSource();
    const flow = createWorkerFlow();
    const first = await workRequest("ask-once");
    expect(first.status).toBe(202);
    const receipt = await first.json() as { id: string };
    const repeated = await workRequest("ask-once");
    expect(repeated.status).toBe(202);
    expect(await repeated.json()).toEqual(receipt);
    const conflict = await workRequest("ask-once", { body: { ...loomRequest, text: "Something else" } });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "idempotency_conflict" });
    hub.flowTriggers.tick();
    const [run, ...others] = hub.flowRuns.list(flow);
    expect(others).toEqual([]);
    expect((await flowStop(run!.ticket)).status).toBe(202);
    hub.flowTriggers.tick();
    expect(hub.flowRuns.list(flow)).toHaveLength(1);
    const value = parseTriggerValue(hub.flowRuns.plan(run!.ticket)!.inputs.when)?.request;
    expect(value).toEqual({ json: { source: "loom", requests: [{ ...loomRequest, ...receipt }], notice: untrustedServiceData("loom") } });
  });

  it("limits the requests of a worker flow and bounds what waits for one run", async () => {
    registerSource();
    const flow = createWorkerFlow();
    for (let index = 0; index < 60; index++) expect((await workRequest(`rate-${index}`)).status).toBe(202);
    const limited = await workRequest("limited");
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
    expect(hub.flowRuns.list(flow)).toHaveLength(1);
    expect((await flowStop(hub.flowRuns.list(flow)[0]!.ticket)).status).toBe(202);
    hub.flowTriggers.tick();
    expect(hub.flowRuns.list(flow)).toHaveLength(2);
    clock.advance(minute);
    const long = { kind: "ask", text: "x".repeat(4000) };
    const statuses: number[] = [];
    for (let index = 0; index < 6; index++) statuses.push((await workRequest(`long-${index}`, { body: long })).status);
    expect(statuses).toEqual([202, 202, 202, 202, 429, 429]);
    const full = await workRequest("long-4", { body: long });
    expect(await full.json()).toEqual({ error: "queue_full" });
    const huge = await workRequest("huge", { body: { kind: "ask", text: `.${"\u0001".repeat(3999)}` } });
    expect(huge.status).toBe(413);
  });

  it("tells the owner once a day that requests to a paused flow are refused", async () => {
    registerSource();
    const flow = createWorkerFlow();
    expect((await flowRequest(`/${flow}/pause`, "POST", {})).status).toBe(200);
    const topic = hub.flows.topicOf(flow);
    const refusals = () => hub.conversations.entries(topic).filter((entry) => entry.kind === "notice" && entry.text.includes("被拒绝"));
    for (let index = 0; index < 11; index++) expect((await workRequest(`paused-${index}`)).status).toBe(409);
    expect(refusals()).toMatchObject([{ text: expect.stringContaining("Answer Loom") }]);
    await hub.close();
    await start();
    expect((await workRequest("after-restart")).status).toBe(409);
    expect(refusals()).toHaveLength(1);
    clock.advance(24 * 60 * minute);
    expect((await workRequest("next-day")).status).toBe(409);
    expect(refusals()).toHaveLength(2);
    expect(refusals().at(-1)).toMatchObject({ text: expect.stringContaining("11 次") });
    expect((await flowRequest(`/${flow}/resume`, "POST", {})).status).toBe(200);
    expect((await workRequest("resumed")).status).toBe(202);
  });
});
