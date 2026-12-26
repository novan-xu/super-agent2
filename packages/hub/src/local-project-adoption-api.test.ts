import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  adoptionDecisionText, type AdoptionPlan, type HubToRunner, type LocalProjectAdoptionStarted, type MachineReport, protocolVersion, startingEngineTable, type WorkEvent,
} from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Hub } from "./hub.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { attachBrain, requestBrainTool, startOwnerTurn } from "./testing/brain-tools.js";
import { startTestHub } from "./testing/http.js";

const path = "V:\\Jobs\\MET agent";
const id = "local:met-facade";

const mac: MachineReport = {
  hostname: "mac", platform: "darwin", arch: "arm64", release: "1", user: "owner", slots: { total: 2, free: 2 },
  programs: (["codex", "claude"] as const).map((program) => ({
    id: program, installed: true, path: program, version: "1",
    models: [{ id: startingEngineTable[program].standard.model, efforts: [startingEngineTable[program].standard.effort] }],
    source: "program" as const, problem: null,
  })),
  allowances: [],
};

const plan: AdoptionPlan = {
  summary: { en: "One stone workstream.", zh: "一条石材工作线。" },
  workstreams: [{ id: "stone", name: "Stone surfaces", path: "02_Stone" }],
  moves: [{ from: "model.3dm", to: "_archive/02_Stone/model.3dm" }],
  replaced: [],
  deletions: [{ path: "model.3dmbak", reason: "A stray backup." }],
  documents: [],
  sources: [],
  absolutePaths: [],
};

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub;
let tickWork: () => void;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-adoption-"));
  key = await signingKey("key-1");
  clock = new TestClock();
  hub = await startTestHub({
    config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock,
    workTicker: (tick) => {
      tickWork = tick;
      return () => undefined;
    },
  });
});

afterEach(async () => {
  await hub?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown): Promise<Response> {
  const base = `http://127.0.0.1:${hub.address.port}`;
  return fetch(`${base}${route}`, {
    method,
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json", origin: base },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function connectRunner() {
  hub.machines.add({ name: "mac", accessClientId: "mac.access" });
  const machine = hub.machines.get("mac")!;
  const sent: HubToRunner[] = [];
  const runner = hub.runners.attach(machine, { send: (message) => void sent.push(message), close: () => undefined });
  runner.receive({ type: "hello", protocol: protocolVersion, machine: { ...mac, localProjects: [{ id, path, reachable: true }] }, works: [] });
  let seq = 0;
  const show = (ticket: number, event: WorkEvent) => {
    seq += 1;
    runner.receive({ type: "work.event", ticket, attempt: 1, seq, at: clock.now(), event });
  };
  return { sent, show };
}

async function adopt(): Promise<LocalProjectAdoptionStarted["adoption"]> {
  const response = await call("POST", "/api/local-projects", { name: "MET facade", path, adopt: true });
  expect(response.status).toBe(202);
  return ((await response.json()) as LocalProjectAdoptionStarted).adoption;
}

describe("adopting a folder through the API", () => {
  it("opens an adoption ticket, relays the owner's decision and registers the project once the folder is adopted", async () => {
    const { sent, show } = connectRunner();
    const adoption = await adopt();
    expect(adoption).toMatchObject({ id, name: "MET facade", path });
    expect(hub.localProjects.get(id)).toBeUndefined();
    const ticket = hub.tickets.get(adoption.ticket);
    expect(ticket).toMatchObject({ form: "task", project: id, state: "working" });
    expect(sent.filter((message) => message.type === "projects.set").at(-1)).toEqual({ type: "projects.set", projects: [{ id, path }] });

    tickWork();
    const task = sent.find((message) => message.type === "work.task");
    expect(task?.type === "work.task" ? task.task : undefined).toMatchObject({ adoption: { id, name: "MET facade", path } });
    expect(task?.type === "work.task" ? task.task.localProject : "missing").toBeUndefined();

    show(adoption.ticket, { kind: "phase", phase: "started", detail: "started" });
    const plan1 = "00000000-0000-4000-8000-0000000000a1";
    show(adoption.ticket, { kind: "adoption.plan", id: plan1, project: id, counts: { files: 2, bytes: 10, moved: 1, unchanged: 0, replaced: 0, deleted: 1, deletedBytes: 5, documents: 0 }, plan });
    expect(hub.tickets.get(adoption.ticket)?.approval).toEqual({ kind: "adoption", id: plan1 });
    expect(hub.waiting.cards()).toMatchObject([{ kind: "approval", key: `approval:${plan1}`, request: { type: "adoption", project: id, summary: plan.summary, workstreams: ["02_Stone"], counts: { deleted: 1 } } }]);
    expect((await call("POST", `/api/tickets/${adoption.ticket}/adoption/00000000-0000-4000-8000-0000000000ff`, { approved: true })).status).toBe(404);
    const declined = await call("POST", `/api/tickets/${adoption.ticket}/adoption/${plan1}`, { approved: false, comment: "Keep the backup." });
    expect(declined.status).toBe(202);
    expect(hub.waiting.cards()).toEqual([]);
    const text = adoptionDecisionText(plan1, { approved: false, comment: "Keep the backup." });
    expect(sent.some((message) => message.type === "work.message" && message.text === text && message.from === "owner")).toBe(true);
    show(adoption.ticket, { kind: "message", id: "m1", from: "owner", text, delivery: "steered" });
    expect((await call("POST", `/api/tickets/${adoption.ticket}/adoption/${plan1}`, { approved: true })).status).toBe(409);

    const plan2 = "00000000-0000-4000-8000-0000000000a2";
    show(adoption.ticket, { kind: "adoption.plan", id: plan2, project: id, counts: { files: 2, bytes: 10, moved: 2, unchanged: 0, replaced: 0, deleted: 0, deletedBytes: 0, documents: 0 }, plan });
    expect(hub.waiting.cards()).toMatchObject([{ key: `approval:${plan2}` }]);
    expect((await call("POST", `/api/tickets/${adoption.ticket}/adoption/${plan2}`, { approved: true })).status).toBe(202);
    expect(hub.waiting.cards()).toEqual([]);
    expect(sent).toContainEqual(expect.objectContaining({ type: "work.message", text: adoptionDecisionText(plan2, { approved: true }) }));
    show(adoption.ticket, { kind: "adoption.adopted", project: id });
    show(adoption.ticket, { kind: "delivered", outcome: "done", text: null, files: [], report: { en: "Adopted.", zh: "已接管。" } });
    expect(hub.localProjects.get(id)).toMatchObject({ id, name: "MET facade", path, active: true });
    expect(hub.tickets.get(adoption.ticket)?.state).toBe("delivered");
  });

  it("takes the ticket lock for a plan the brain decides, refusing it until the turn has read the current ticket", async () => {
    const { sent, show } = connectRunner();
    const adoption = await adopt();
    tickWork();
    show(adoption.ticket, { kind: "phase", phase: "started", detail: "started" });
    const planId = "00000000-0000-4000-8000-0000000000a1";
    show(adoption.ticket, { kind: "adoption.plan", id: planId, project: id, counts: { files: 2, bytes: 10, moved: 1, unchanged: 0, replaced: 0, deleted: 1, deletedBytes: 5, documents: 0 }, plan });
    const scope = await startOwnerTurn(hub, attachBrain(hub), call, "Approve the adoption plan.");
    const read = () => requestBrainTool(hub, "read_ticket", { ticket: adoption.reference }, scope);
    const decide = () => requestBrainTool(hub, "ticket_action", { action: "decide_adoption_plan", ownerRequested: true, ticket: adoption.ticket, approval: planId, input: { approved: true } }, scope);
    const messages = () => sent.filter((message) => message.type === "work.message");

    expect(await read()).toMatchObject({ isError: false });
    expect((await call("POST", `/api/tickets/${adoption.ticket}/messages`, { text: "Keep the backup.", attachments: [] })).status).toBe(202);
    expect(await decide()).toMatchObject({ isError: true, text: expect.stringContaining("changed since") });
    expect(messages()).toHaveLength(1);
    expect(await read()).toMatchObject({ isError: false });
    expect(await decide()).toMatchObject({ isError: false });
    expect(messages()).toHaveLength(2);
  });

  it("refuses a second adoption of the same folder while one is open, and adopt together with scaffold", async () => {
    connectRunner();
    await adopt();
    const again = await call("POST", "/api/local-projects", { name: "Other name", path, adopt: true });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { reason: string }).reason).toContain("is already being adopted");
    expect((await call("POST", "/api/local-projects", { name: "Both", path: "V:\\Jobs\\Both", adopt: true, scaffold: true })).status).toBe(400);
  });

  it("leaves the project unregistered when the owner stops the adoption", async () => {
    const { sent } = connectRunner();
    const adoption = await adopt();
    expect((await call("POST", `/api/tickets/${adoption.ticket}/stop`, {})).status).toBe(202);
    expect(hub.localProjects.get(id)).toBeUndefined();
    expect(sent.filter((message) => message.type === "projects.set").at(-1)).toEqual({ type: "projects.set", projects: [] });
  });
});
