import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttachmentUpload, brainToolsPath, conversationHeader, defaultMachineLoadSettings, defaultProgramAutoUpdate, EntryResponse, type HubToBrain, type HubToRunner, MachineReport, protocolVersion, scheduleDefinition, startingEngineTable, ticketReference, turnHeader, type ProgramUpdates, type RunningTurn } from "@super-agent2/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { BrainLink } from "./conversations.js";
import type { Hub } from "./hub.js";
import { createOwnerActions, type OwnerActionContext } from "./owner-actions.js";
import { ownerConfirmation } from "./owner-confirmation.js";
import { assertion, keySet, signingKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { attachBrain, requestBrainTool } from "./testing/brain-tools.js";
import { startTestHub } from "./testing/http.js";
import { publishTransfer, transferStore } from "./transfer.js";

const library = "novan-xu/owner-action-modules";
const key = await signingKey("owner-actions");
let directory: string;
let hub: Hub;
let clock: TestClock;
let brain: BrainLink;
let token: string;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "owner-actions-"));
  clock = new TestClock();
  hub = await startTestHub({
    config: testConfig(directory),
    clock,
    keySource: staticKeySource(keySet(key)),
    moduleForge: () => ({
      repository: async (name) => ({ full_name: name, owner: { login: "novan-xu" }, archived: false, pushed_at: null, default_branch: "main" }),
      createRepository: async () => { throw new Error("The fixture repository already exists"); },
      putFile: async () => undefined,
      tags: async () => [],
      tree: async () => [],
      fileText: async () => null,
      createIssue: async () => { throw new Error("Unexpected issue creation"); },
    }),
  });
  brain = attachBrain(hub);
  token = await assertion({ key, clock });
});

afterEach(async () => {
  await hub?.close();
  rmSync(directory, { recursive: true, force: true });
});

const origin = () => `http://127.0.0.1:${hub.address.port}`;
const owner = (path: string, method = "GET", body?: unknown) => fetch(origin() + path, {
  method,
  headers: { "Cf-Access-Jwt-Assertion": token, origin: origin(), "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

function turn(conversation: string, inputs: string[] = []): RunningTurn {
  const turn = randomUUID();
  brain.receive({ type: "turn.started", conversation, turn, provider: "gpt", model: "test", inputs });
  return { conversation, turn };
}

async function ownerTurn(words: string): Promise<RunningTurn> {
  const topic = hub.conversations.create().id;
  const response = await owner(`/api/conversations/${topic}/messages`, "POST", { text: words });
  expect(response.status).toBe(202);
  return turn(topic, [EntryResponse.parse(await response.json()).entry.id]);
}

async function toolNames(scope: RunningTurn): Promise<string[]> {
  const response = await fetch(origin() + brainToolsPath, {
    method: "POST",
    headers: {
      authorization: `Bearer ${readFileSync(join(directory, "brain.token"), "utf8").trim()}`, "content-type": "application/json",
      [conversationHeader]: scope.conversation, [turnHeader]: scope.turn,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const { result } = await response.json() as { result: { tools: { name: string }[] } };
  return result.tools.map(({ name }) => name);
}

const pathExamples: Record<string, string> = {
  ticket: "23", decision: "7", entry: "4", revision: "2", proposal: "0", project: "local:rhino", machine: "mini",
  topic: randomUUID(), flow: randomUUID(), approval: randomUUID(), schedule: randomUUID(), call: randomUUID(),
  source: randomUUID(), todo: randomUUID(), memory: "2", command: "command-1", file: "a".repeat(32),
};

const examplePath = (path: string) => path.replace(/:([a-z]+)/g, (_, name: string) => pathExamples[name]!);

function succeeding(answers: Record<string, unknown>, member: string): unknown {
  return new Proxy(() => undefined, {
    get: (_, key) => key === "then" ? undefined : key === "ok" ? true : succeeding(answers, `${member}.${String(key)}`),
    apply: () => member in answers ? answers[member] : succeeding(answers, `${member}()`),
  });
}

async function call(scope: RunningTurn, tool: string, action: string, args: Record<string, unknown> = {}) {
  const result = await requestBrainTool(hub, tool, { action, ownerRequested: true, ...args }, scope);
  expect(result.isError, result.text).toBe(false);
  return JSON.parse(result.text);
}

async function refuse(scope: RunningTurn, tool: string, action: string, args: Record<string, unknown> = {}, error = "not_found") {
  const result = await requestBrainTool(hub, tool, { action, ownerRequested: true, ...args }, scope);
  expect(result, result.text).toMatchObject({ isError: true, text: expect.stringContaining(error) });
}

it("registers each HTTP write once as an available brain tool or as an explicit owner gate", async () => {
  const scope = await ownerTurn("Show which actions you can take for me.");
  const tools = await toolNames(scope);
  const actions = createOwnerActions({
    database: hub.database, commands: hub.commands, verify: async () => ({ ok: false, reason: "Fixture" }), admit: () => false,
  }, () => undefined, { deviceTransfer: true, transfer: true });
  const paths = new Set<string>();
  const gates: string[] = [];
  const toolGroups = new Set<string>();
  for (const route of actions.routes) {
    const key = `${route.method} ${route.path}`;
    expect(paths.has(key), key).toBe(false);
    paths.add(key);
    expect(actions.match({ method: route.method, pathname: examplePath(route.path) })?.route, key).toBe(route);
    if (route.gate !== undefined) {
      expect(route.gate.reason.trim(), key).not.toBe("");
      expect(route.tool, key).toBeUndefined();
      gates.push(`${key} ${route.gate.name}`);
    } else {
      expect(route.tool, key).toBeDefined();
      expect(tools, key).toContain(route.tool);
      toolGroups.add(route.tool!);
    }
  }
  expect(gates).toEqual([
    "POST /api/chains/start start-card",
    "PUT /api/memories/:memory memory-confirmation",
    "DELETE /api/memories/:memory memory-confirmation",
    "POST /api/memories/suggestions/:memory/confirm memory-confirmation",
    "POST /api/memories/suggestions/:memory/decline memory-confirmation",
    "POST /api/commands/:command/release held-command",
    "POST /api/commands/:command/refuse held-command",
  ]);
  for (const tool of toolGroups) {
    expect(await requestBrainTool(hub, tool, { action: "unknown" }, scope)).toMatchObject({
      isError: true, text: expect.stringContaining("ownerRequested: true"),
    });
  }
  const background = turn(hub.conversations.create().id);
  expect(await toolNames(background)).toEqual(tools);
  await refuse(background, "hub_settings", "refresh_allowance", {}, "active owner turn");
  expect((await owner("/api/settings", "PUT", {})).status).toBe(404);
});

it("runs every write without an owner gate for the brain as it does for the page", async () => {
  const repository = "novan-xu/parity";
  const choice = { provider: "gpt", model: "gpt-next", effort: "high" };
  const answers = {
    "tickets.get": { lane: { batch: "next" } },
    flowAction: true,
    "repositories.setContributor": "changed",
    "push.subscribe": "saved",
    "inbox.create": {},
    "conversations.providers": { providers: [{ ...choice, available: true, until: null }] },
    "localProjects.active": { id: "local:rhino", name: "Rhino", path: "/Projects/rhino", machines: null, active: true },
    "runners.statuses": [{
      name: "mini", online: true,
      report: { localProjectScaffold: true, localProjectChanges: true, localProjects: [{ id: "local:rhino", path: "/Projects/rhino", reachable: true }] },
    }],
    "runners.scaffold": { state: "created" },
    "runners.changeProject": { state: "changed" },
    "runners.updatePrograms": [],
    "runners.settledUpdates": [],
  };
  const services = new Proxy({ database: hub.database }, {
    get: (real, key) => key in real ? real[key as keyof typeof real] : succeeding(answers, String(key)),
  }) as unknown as Parameters<typeof createOwnerActions>[0];
  const actions = createOwnerActions(services, () => undefined, { deviceTransfer: true, transfer: true });

  const file = { name: "parity.txt", size: 1, mediaType: "text/plain" };
  const chunk = { offset: 0, data: Buffer.from("a").toString("base64") };
  const todo = { anchor: randomUUID(), side: "before" };
  const message = { text: "Check the plan", brainChoice: choice };
  const inputs: Record<string, unknown> = {
    "ticket_action.move_lane": { batch: "next" },
    "ticket_action.choose": { ticket: 23 },
    "ticket_action.answer": { at: 1, answer: "resume" },
    "ticket_action.message": { text: "Hello" },
    "ticket_action.review_decision": { verdict: "ok" },
    "ticket_action.decide_adoption_plan": { approved: true },
    "repository_settings.pin": { repository, pinned: true },
    "repository_settings.alias": { repository, alias: "Parity" },
    "repository_settings.contributor": { repository, contributor: true },
    "repository_settings.order": { repositories: [] },
    "repository_settings.account": { repository, account: "novan-xu" },
    "repository_settings.add": { repository },
    "flow_action.pin": { project: repository, pinned: true },
    "flow_action.order": { projects: [] },
    "flow_action.set_sync": { enabled: true },
    "flow_action.create": { project: null, definition: {} },
    "flow_action.layout": { node: "start", position: { x: 0, y: 0 } },
    "flow_action.propose_revision": { definition: {} },
    "flow_action.import_revision": {},
    "flow_action.decide_approval": { approved: true },
    "flow_action.decide_proposal": { accept: true },
    "module_library.configure": { library },
    "module_library.promote": { flow: randomUUID(), node: "start" },
    "hub_settings.todo_reminders": { enabled: true },
    "hub_settings.push_categories": { inbox: true },
    "hub_settings.hidden_levels": { provider: "gpt", hidden: [] },
    "hub_settings.ticktick_sync": { enabled: true },
    "hub_settings.machine_load": defaultMachineLoadSettings,
    "hub_settings.auto_update": { openApps: "wait" },
    "hub_settings.brain_default": choice,
    "hub_settings.brain_order": { order: ["gpt", "claude", "deepseek"] },
    "hub_settings.worker_order": { order: ["gpt", "claude", "deepseek"] },
    "hub_settings.engine_table": { table: startingEngineTable },
    "hub_settings.add_machine": { name: "air", system: "macos" },
    "hub_settings.machine_allowance": { mode: "off" },
    "hub_settings.create_local_project": { name: "Rhino", path: "/Projects/rhino" },
    "hub_settings.edit_local_project": { name: "Rhino" },
    "hub_settings.add_local_workstream": { name: "Review" },
    "hub_settings.set_local_sources": { sources: [] },
    "todo_action.create": { title: "A note", notes: "", list: null, date: null, time: null },
    "todo_action.edit": { title: "Updated" },
    "todo_action.reorder": todo,
    "todo_action.create_list": { name: "Review" },
    "todo_action.edit_list": { name: "Review" },
    "todo_action.reorder_list": todo,
    "topic_action.open_flow_conversation": { project: null },
    "topic_action.rename": { title: "Decisions" },
    "topic_action.merge": { destination: randomUUID() },
    "topic_action.undo_merge": { destination: randomUUID() },
    "topic_action.move_message": { message: randomUUID(), destination: null },
    "topic_action.machine_engine": { engine: "codex" },
    "topic_action.retry_waiting": { brainChoice: choice },
    "topic_action.dismiss_question": { id: "card" },
    "topic_action.answer_question": { id: "card", answers: [] },
    "topic_action.send_in_topic": message,
    "topic_action.send_to_stream": message,
    "remember_owner.add": { text: "Use the green checklist." },
    "device_action.create_inbox_source": { name: "Phone" },
    "device_action.subscribe_push": { endpoint: "https://push.example/1", keys: { p256dh: "key", auth: "key" }, applicationServerKey: "key" },
    "device_action.unsubscribe_push": { endpoint: "https://push.example/1" },
    "device_action.stage_file": file,
    "device_action.upload_chunk": chunk,
    "transfer_action.stage_file": file,
    "transfer_action.upload_chunk": chunk,
    "transfer_action.publish": { text: "For review", device: "phone", files: [] },
  };
  const targets: Record<string, () => Record<string, unknown>> = {
    "transfer_action.upload_chunk": () => ({ file: transferStore(hub.database).create(file).attachment.id }),
    "transfer_action.delete": () => {
      publishTransfer(hub.database, { text: "For review", device: "phone", files: [] }, () => undefined);
      return { entry: Number(hub.database.connection.prepare("SELECT max(seq) AS seq FROM transfer_entries").get()!["seq"]) };
    },
  };
  const shared = { owner: "owner@example.test", origin: "https://hub.example" };
  const page = { ...shared, source: "page", proof: undefined } as unknown as OwnerActionContext;
  const delegated: OwnerActionContext = { ...shared, source: "brain", turn: { conversation: randomUUID(), id: randomUUID(), available: () => true } };

  for (const route of actions.routes.filter((item) => item.gate === undefined)) {
    const name = `${route.tool}.${route.action}`;
    const run = async (context: OwnerActionContext) => {
      const target = targets[name]?.() ?? actions.match({ method: route.method, pathname: examplePath(route.path) })!.target;
      const input = inputs[name] ?? {};
      if (context.source === "page") return (await route.run(target, input, context)).status;
      const reply = await actions.call(route.tool!, { ...target, action: route.action, ownerRequested: true, input }, context);
      expect(reply.status, name).toBeLessThan(400);
      return reply.status;
    };
    const status = await run(page);
    expect(status, `${name} needs an example input that succeeds`).toBeLessThan(400);
    expect(await run(delegated), `${name} refuses the brain`).toBe(status);
  }
});

it("changes the default brain model, a message's model and a machine chat's program only at the owner's request", async () => {
  const sent: HubToBrain[] = [];
  brain = hub.conversations.attach({ send: (message) => sent.push(message), close: () => undefined });
  brain.receive({ type: "hello", protocol: protocolVersion, running: [] });
  brain.receive({ type: "providers", order: ["gpt"], providers: [
    { provider: "gpt", model: "gpt-base", effort: "medium", models: [{ id: "gpt-next", efforts: ["high"] }], available: true, until: null },
  ] });
  hub.machines.add({ name: "pc", accessClientId: "pc.access" });
  hub.runners.attach(hub.machines.active("pc")!, { send: () => undefined, close: () => undefined }).receive({
    type: "hello", protocol: protocolVersion, works: [], machine: MachineReport.parse({
      hostname: "pc", platform: "win32", release: "11", arch: "x64", user: "owner", slots: { total: 1, free: 1 }, machineChat: true,
      programs: ["codex", "claude"].map((id) => ({ id, installed: true, path: id, version: "1", models: [{ id, efforts: ["high"] }], source: "program", problem: null })),
    }),
  });
  const scope = await ownerTurn("Change the default brain model, ask the other topic on it, and use Codex on the pc chat.");
  const listed = await requestBrainTool(hub, "read_hub_state", { section: "machine_chats" }, scope);
  const { chats } = JSON.parse(listed.text) as { chats: { topic: string; name: string }[] };
  expect(chats).toMatchObject([{ name: "pc", engines: expect.arrayContaining(["codex", "claude"]), pinned: false }]);
  const chat = chats[0]!.topic;
  const ordinary = hub.conversations.create().id;
  const choice = { provider: "gpt", model: "gpt-next", effort: "high" };
  const unknown = { ...choice, model: "gpt-missing" };
  const changes = [
    ["hub_settings", "brain_default", { input: choice }],
    ["topic_action", "send_in_topic", { topic: ordinary, input: { text: "Check the plan", brainChoice: choice } }],
    ["topic_action", "machine_engine", { topic: chat, input: { engine: "codex" } }],
  ] as const;

  const unasked = turn(hub.conversations.create().id);
  for (const [tool, action, args] of changes) {
    await refuse(unasked, tool, action, args, "active owner turn");
    await refuse(scope, tool, action, { ...args, ownerRequested: false }, "ownerRequested: true");
  }
  expect(sent.filter((message) => message.type === "defaults" || (message.type === "input" && message.conversation === ordinary))).toEqual([]);
  expect(hub.conversations.get(chat)?.machine?.pinned).toBe(false);

  await refuse(scope, "hub_settings", "brain_default", { input: unknown }, 'offers no model \\"gpt-missing\\". It offers: ');
  await refuse(scope, "hub_settings", "brain_default", { input: { ...choice, effort: "low" } }, "It offers: high.");
  await refuse(scope, "hub_settings", "brain_default", { input: { ...choice, provider: "claude" } }, "reports no provider claude");
  await refuse(scope, "topic_action", "send_in_topic", { topic: ordinary, input: { text: "Check", brainChoice: unknown } }, "offers no model");
  await refuse(scope, "topic_action", "send_in_topic", { topic: randomUUID(), input: { text: "Check" } }, "no topic with this ID");
  await refuse(scope, "topic_action", "send_in_topic", { topic: ordinary, input: { text: "Check", attachments: ["0".repeat(32)] } }, "There is no attachment");
  await refuse(scope, "topic_action", "send_in_topic", { topic: chat, input: { text: "Check" } }, "Only the owner");
  await refuse(scope, "topic_action", "machine_engine", { topic: chat, input: { engine: "dsh" } }, "does not offer dsh");
  await refuse(scope, "topic_action", "machine_engine", { topic: ordinary, input: { engine: "codex" } }, "not a machine chat");
  await refuse(scope, "topic_action", "machine_engine", { topic: randomUUID(), input: { engine: "codex" } }, "no topic with this ID");

  expect(await call(scope, "hub_settings", "brain_default", { input: choice }))
    .toMatchObject({ applies: expect.stringContaining("this turn keeps its current model"), brain: { providers: [choice] } });
  expect(await (await owner("/api/settings")).json()).toMatchObject({ brain: { providers: [choice] } });
  expect(sent).toContainEqual({ type: "defaults", defaults: [choice] });
  const message = await call(scope, "topic_action", "send_in_topic", changes[1][2]);
  await expect.poll(() => sent.find((item) => item.type === "input" && item.conversation === ordinary))
    .toMatchObject({ input: { id: message.entry.id, brainChoice: choice } });
  const relayed = turn(ordinary, [message.entry.id]);
  for (const [tool, action, args] of changes) await refuse(relayed, tool, action, args, "active owner turn");
  expect(await call(scope, "topic_action", "machine_engine", changes[2][2]))
    .toMatchObject({ conversation: { machine: { engine: "codex", pinned: true } } });
});

it("changes ticket choices, repository and local project settings, and direct memories", async () => {
  const scope = await ownerTurn("Change these ticket, repository and hub settings and store my note.");
  const title = { en: "Review the sample", zh: "检查示例" };
  const ticket = hub.tickets.open({ form: "task", kind: "writing", title, summary: title, issues: [], repository: null, task: { task: title.en, materials: [] } });
  expect(await requestBrainTool(hub, "read_ticket", { ticket: ticketReference(ticket) }, scope))
    .toMatchObject({ isError: false, text: expect.stringContaining(`Hub ticket ID: ${ticket.id}`) });
  expect(await call(scope, "ticket_action", "choose", { input: { ticket: ticket.id } })).toMatchObject({ tickets: [{ id: ticket.id }] });
  await refuse(scope, "ticket_action", "reassign", { ticket: ticket.id + 1000, input: {} });
  const repository = "novan-xu/parity";
  hub.repositories.link(repository, "novan-xu");
  await call(scope, "repository_settings", "pin", { input: { repository, pinned: true } });
  await call(scope, "repository_settings", "alias", { input: { repository, alias: "Parity" } });
  expect(await call(scope, "repository_settings", "contributor", { input: { repository, contributor: true } }))
    .toMatchObject({ repositories: expect.arrayContaining([expect.objectContaining({ repository, contributor: true })]) });
  expect(hub.repositories.isContributor(repository)).toBe(true);
  expect(await (await owner("/api/settings")).json()).toEqual(hub.settings.snapshot());
  await refuse(scope, "repository_settings", "pin", { input: { repository: "novan-xu/missing", pinned: true } });
  const load = { ...defaultMachineLoadSettings, gpuHigh: 60, gpuLow: 25 };
  expect(await call(scope, "hub_settings", "machine_load", { input: load })).toMatchObject({ machineLoad: load });
  expect(hub.settings.snapshot().machineLoad).toEqual(load);
  expect(hub.settings.snapshot().programAutoUpdate).toEqual(defaultProgramAutoUpdate);
  expect(await call(scope, "hub_settings", "auto_update", { input: { openApps: "wait" } })).toMatchObject({ programAutoUpdate: { ...defaultProgramAutoUpdate, openApps: "wait" } });
  expect((await owner("/api/settings/program-auto-update", "PUT", { cli: false })).status).toBe(200);
  expect(hub.settings.snapshot().programAutoUpdate).toEqual({ ...defaultProgramAutoUpdate, cli: false, openApps: "wait" });
  for (const change of [{}, { idleMinutes: 1 }, { openApps: "force" }, { phones: true }]) expect((await owner("/api/settings/program-auto-update", "PUT", change)).status).toBe(400);
  hub.machines.add({ name: "air", accessClientId: "air.access" });
  const storage = { projectsDir: "/Projects", repositoryLocations: [{ repository, path: "/dev/parity" }] };
  await call(scope, "hub_settings", "machine_storage", { machine: "air", input: storage });
  expect(hub.machines.active("air")?.storage).toEqual(storage);
  await call(scope, "hub_settings", "machine_storage", { machine: "air", input: { projectsDir: "/Projects" } });
  expect(hub.machines.active("air")?.storage).toEqual({ projectsDir: "/Projects" });
  await call(scope, "hub_settings", "machine_allowance", { machine: "air", input: { mode: "off" } });
  expect(hub.settings.snapshot().machines).toContainEqual(expect.objectContaining({ name: "air", allowanceMode: "off" }));
  await refuse(scope, "hub_settings", "machine_allowance", { machine: "air", input: { mode: "always" } }, "bad_request");
  await refuse(scope, "hub_settings", "openai_budget", { input: { budget: 22 } }, "bad_request");
  const project = await call(scope, "hub_settings", "create_local_project", { input: { name: "Rhino", path: join(directory, "rhino") } });
  expect(hub.localProjects.get(project.project.id)).toMatchObject({ name: "Rhino" });
  await refuse(scope, "hub_settings", "deactivate_local_project", { project: "local:missing" });
  await call(scope, "remember_owner", "add", { input: { text: "Use the green checklist." } });
  expect(hub.memories.snapshot().memories).toEqual(expect.arrayContaining([expect.objectContaining({ text: "Use the green checklist." })]));
  await refuse(scope, "remember_owner", "add", { input: { text: "" } }, "bad_request");
});

it("updates the programs of every reachable machine from the page and waits for the result for the brain", async () => {
  for (const name of ["pc", "mini", "old", "away"]) hub.machines.add({ name, accessClientId: `${name}.access` });
  const base = (platform: MachineReport["platform"]): MachineReport => ({
    hostname: "host", platform, release: "1", arch: "x64", user: "owner", slots: { total: 1, free: 1 }, programs: [], allowances: [],
  });
  const updates = (finished: string | null, state: "unchecked" | "updated"): ProgramUpdates => ({
    state: "idle", requested: finished, finished, at: finished === null ? null : 1,
    entries: [{ kind: "cli", program: "codex", name: "Codex", version: "2.0.0", available: "2.0.0", state, reason: null, route: "npm", at: 1 }],
  });
  const sent: Record<string, HubToRunner[]> = {};
  const attach = (name: string, report: MachineReport, answer: boolean) => {
    const link: import("./runners.js").RunnerLink = hub.runners.attach(hub.machines.active(name)!, {
      send: (message) => {
        (sent[name] ??= []).push(message);
        if (message.type === "programs.update" && answer) queueMicrotask(() => link.receive({ type: "report", machine: { ...report, programUpdates: updates(message.id, "updated") } }));
      },
      close: () => undefined,
    });
    link.receive({ type: "hello", protocol: protocolVersion, machine: report, works: [] });
  };
  attach("pc", { ...base("win32"), programUpdates: updates(null, "unchecked") }, true);
  attach("mini", { ...base("darwin"), programUpdates: updates(null, "unchecked") }, false);
  attach("old", base("darwin"), true);
  const requests = (name: string) => (sent[name] ?? []).filter((message) => message.type === "programs.update");
  const all = await owner("/api/program-updates", "POST", {});
  expect(all.status).toBe(200);
  const { machines } = await all.json() as { machines: { name: string; status: string }[] };
  expect(machines.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
    { name: "away", status: "offline" }, { name: "mini", status: "sent" }, { name: "old", status: "outdated" }, { name: "pc", status: "sent" },
  ]);
  expect(requests("old")).toEqual([]);
  expect(requests("pc")).toEqual([{ type: "programs.update", id: expect.any(String) }]);
  expect((await owner("/api/program-updates", "POST", { machine: "pc", quit: ["claude"] })).status).toBe(200);
  expect(requests("pc").at(-1)).toMatchObject({ quit: ["claude"] });
  expect((await owner("/api/program-updates", "POST", { machine: "missing" })).status).toBe(404);
  expect((await owner("/api/program-updates", "POST", { quit: ["claude"] })).status).toBe(400);
  const pending = await hub.runners.settledUpdates([{ name: "mini", id: (requests("mini")[0] as { id: string }).id }], 10);
  expect(pending).toEqual([expect.objectContaining({ name: "mini", finished: false })]);
  const scope = await ownerTurn("Update the CLIs on pc.");
  const result = await call(scope, "hub_settings", "update_programs", { input: { machine: "pc" } });
  expect(result.report).toBe("pc: finished\n- Codex (CLI) 2.0.0: updated, via npm");
  expect(requests("pc")).toHaveLength(3);
});

it("confirms and discards revisions with the same checks and audit as the page", async () => {
  const scope = await ownerTurn("Confirm the first schedule and discard the second.");
  const definition = scheduleDefinition({ title: "Checklist", instruction: "Read the checklist.", recurrence: { cron: "0 9 * * 1" } });
  const first = hub.flows.create(null, definition, "brain");
  const second = hub.flows.create(null, { ...definition, title: "Other schedule" }, "brain");
  const listed = await requestBrainTool(hub, "read_hub_state", { section: "flows" }, scope);
  expect(listed).toMatchObject({ isError: false, text: expect.stringContaining(first.id) });
  expect(await requestBrainTool(hub, "read_hub_state", { section: "runs", flow: randomUUID() }, scope))
    .toMatchObject({ isError: true, text: expect.stringContaining("not_found") });
  expect(await call(scope, "flow_action", "confirm", { flow: first.id, revision: 1 })).toMatchObject({ flow: { confirmedRevision: 1, pending: 0 } });
  expect(hub.flows.revision(first.id, 1)).toMatchObject({ confirmedAt: clock.now(), origin: "brain", confirmedBy: testConfig(directory).ownerEmail });
  hub.database.connection.prepare("INSERT INTO schedule_proposal_flows (proposal, flow) VALUES (?, ?)").run(second.id, second.id);
  expect(await call(scope, "flow_action", "discard_legacy_schedule", { input: { proposal: second.id } })).toMatchObject({ flow: { pending: 0 } });
  await refuse(scope, "flow_action", "confirm", { flow: randomUUID(), revision: 1 });
  await refuse(scope, "flow_action", "confirm", { flow: first.id, revision: 1 }, "conflict");
  await refuse(scope, "module_library", "refresh", {}, "conflict");
  expect(await call(scope, "module_library", "configure", { input: { library } })).toMatchObject({ library: { library, modules: [] } });
  expect(await call(scope, "module_library", "refresh")).toMatchObject({ library: { library } });
  await refuse(scope, "module_library", "promote", { input: { flow: randomUUID(), node: "absent", id: "absent" } });
});

it("edits to-dos and relays messages without creating new owner authorization", async () => {
  const scope = await ownerTurn("Move my reminder and relay this message to a new topic.");
  const list = await call(scope, "todo_action", "create_list", { input: { name: "Review" } });
  const todo = await call(scope, "todo_action", "create", { input: { title: "A note", notes: "", list: null, date: null, time: null } });
  expect(await call(scope, "todo_action", "edit", { todo: todo.id, input: { title: "Updated", notes: "Read the file", list: list.id } }))
    .toMatchObject({ title: "Updated", notes: "Read the file", list: list.id });
  await refuse(scope, "todo_action", "delete", { todo: randomUUID() });
  const target = await call(scope, "topic_action", "create", { input: { title: "Intermediate" } });
  const topic = target.conversation.id;
  expect(await call(scope, "topic_action", "rename", { topic, input: { title: "Decisions" } })).toMatchObject({ conversation: { title: "Decisions" } });
  await refuse(scope, "topic_action", "rename", { topic: randomUUID(), input: { title: "Missing" } });
  const sent = await call(scope, "topic_action", "send_in_topic", { topic, input: { text: "Refresh the allowance." } });
  const relayed = turn(topic, [sent.entry.id]);
  await refuse(relayed, "hub_settings", "refresh_allowance", {}, "active owner turn");
  expect(ownerConfirmation(hub.database).turnAfter({ conversation: topic, id: relayed.turn, available: () => true }, 0)).toBe(false);
  const handoff = await call(scope, "todo_action", "handoff", { todo: todo.id });
  const [handoffEntry] = hub.conversations.entries(handoff.topic);
  const handedOff = turn(handoff.topic, [handoffEntry!.id]);
  expect(await toolNames(handedOff)).toContain("classify_topic");
  await refuse(handedOff, "hub_settings", "refresh_allowance", {}, "classify_topic");
  expect(await requestBrainTool(hub, "classify_topic", { kind: "daily" }, handedOff)).toMatchObject({ isError: false });
  await refuse(handedOff, "hub_settings", "refresh_allowance", {}, "active owner turn");
  await call(scope, "todo_action", "delete", { todo: todo.id });
  expect(hub.todos.get(todo.id)).toBeUndefined();
});

it("uploads an attachment, publishes an independent copy, and deletes the transfer entry", async () => {
  const scope = await ownerTurn("Make this file available on the transfer page.");
  const bytes = Buffer.from("Transfer parity");
  const staged = AttachmentUpload.parse(await call(scope, "device_action", "stage_file", { input: { name: "parity.txt", size: bytes.length, mediaType: "text/plain" } }));
  await refuse(scope, "device_action", "upload_chunk", { file: "0".repeat(32), input: { offset: 0, data: bytes.toString("base64") } });
  await call(scope, "device_action", "upload_chunk", { file: staged.attachment.id, input: { offset: 0, data: bytes.toString("base64") } });
  await refuse(scope, "transfer_action", "publish_attachments", { input: { attachments: ["0".repeat(32)] } });
  await call(scope, "transfer_action", "publish_attachments", { input: { attachments: [staged.attachment.id], text: "For review" } });
  const transfer = await (await owner("/api/transfer")).json() as { items: { seq: number; text: string; files: { id: string }[] }[] };
  expect(transfer.items).toMatchObject([{ text: "For review", files: [{ name: "parity.txt" }] }]);
  const entry = transfer.items[0]!;
  expect(await (await owner(`/api/transfer/files/${entry.files[0]!.id}`)).text()).toBe(bytes.toString());
  await call(scope, "transfer_action", "delete", { entry: entry.seq });
  await refuse(scope, "transfer_action", "delete", { entry: entry.seq });
  expect(hub.attachments.complete(staged.attachment.id)).toBe(true);
});
