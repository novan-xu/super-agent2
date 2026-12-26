import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttachmentUpload, brainToolsPath, conversationHeader, defaultMachineLoadSettings, defaultProgramAutoUpdate, EntryResponse, type HubToRunner, type MachineReport, protocolVersion, scheduleDefinition, ticketReference, turnHeader, type ProgramUpdates, type RunningTurn } from "@super-agent2/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { BrainLink } from "./conversations.js";
import type { Hub } from "./hub.js";
import { createOwnerActions } from "./owner-actions.js";
import { ownerConfirmation } from "./owner-confirmation.js";
import { assertion, keySet, signingKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { attachBrain, requestBrainTool } from "./testing/brain-tools.js";
import { startTestHub } from "./testing/http.js";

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
  const examples: Record<string, string> = {
    ticket: "23", decision: "7", entry: "4", revision: "2", proposal: "0", project: "local:rhino", machine: "mini",
    topic: randomUUID(), flow: randomUUID(), approval: randomUUID(), schedule: randomUUID(), call: randomUUID(),
    source: randomUUID(), todo: randomUUID(), memory: "2", command: "command-1", file: "a".repeat(32),
  };
  const gates: string[] = [];
  const toolGroups = new Set<string>();
  for (const route of actions.routes) {
    const key = `${route.method} ${route.path}`;
    expect(paths.has(key), key).toBe(false);
    paths.add(key);
    const pathname = route.path.replace(/:([a-z]+)/g, (_, name: string) => examples[name]!);
    expect(actions.match({ method: route.method, pathname })?.route, key).toBe(route);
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
