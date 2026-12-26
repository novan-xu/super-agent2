import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrainInput, protocolVersion, scheduleDefinition, type ScheduleFields } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "./database.js";
import type { Hub } from "./hub.js";
import { migrations } from "./migrations.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { startTestHub } from "./testing/http.js";

const daily: ScheduleFields = { title: "清理 Mac 空间", instruction: "Check free space on mac-mini.", machine: "mac-mini", recurrence: { cron: "0 3 * * 0" } };
const loom: ScheduleFields = { title: "整理 Loom", instruction: "Organize the due Loom material.", recurrence: { trigger: "loom" } };
const edited: ScheduleFields = { ...daily, instruction: "Check free space and report it." };
const fresh: ScheduleFields = { title: "检查备份", instruction: "Check the backups.", repository: "owner/backups", recurrence: { at: Date.UTC(2026, 11, 1, 9) } };

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub | undefined;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-flow-migration-"));
  clock = new TestClock();
  key = await signingKey("key-1");
});

afterEach(async () => {
  await hub?.close();
  hub = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

function seedBeforeFlows(): { readonly nextAt: number; readonly confirmedAt: number } {
  const prior = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version <= 86) });
  const now = clock.now();
  const nextAt = now + 3 * 60 * 60_000;
  const confirmedAt = now - 60_000;
  try {
    const topic = prior.connection.prepare("INSERT INTO conversations (id, title, state, created_at, updated_at, repository) VALUES (?, ?, 'idle', ?, ?, ?)");
    topic.run("10000000-0000-4000-8000-000000000001", "Daily", now, now, null);
    topic.run("10000000-0000-4000-8000-000000000002", "Code", now, now, "owner/repo");
    const schedule = prior.connection.prepare(`INSERT INTO schedules (id, topic, fields, state, next_at, confirmed_at, confirmed_by, revision)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    schedule.run("20000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000001", JSON.stringify(daily), "active", nextAt, confirmedAt, "owner@example.com", 3);
    schedule.run("20000000-0000-4000-8000-000000000002", "10000000-0000-4000-8000-000000000002", JSON.stringify(loom), "paused", null, confirmedAt, "owner@example.com", 1);
    schedule.run("20000000-0000-4000-8000-000000000003", "10000000-0000-4000-8000-000000000001", JSON.stringify(daily), "deleted", null, confirmedAt, "owner@example.com", 2);
    const proposal = prior.connection.prepare("INSERT INTO schedule_proposals (id, topic, fields, target, target_revision, created_at) VALUES (?, ?, ?, ?, ?, ?)");
    proposal.run("30000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002", JSON.stringify(edited), "20000000-0000-4000-8000-000000000001", 3, now);
    proposal.run("30000000-0000-4000-8000-000000000002", "10000000-0000-4000-8000-000000000001", JSON.stringify(fresh), null, null, now);
  } finally {
    prior.close();
  }
  return { nextAt, confirmedAt };
}

async function upgraded(): Promise<Hub> {
  hub = await startTestHub({ config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock, workTicker: () => () => undefined, scheduleTicker: () => () => undefined });
  return hub;
}

describe("moving schedules into flows", () => {
  it("turns every schedule into a confirmed flow with the same timing, instruction, topic, machine and confirmation", async () => {
    const { nextAt, confirmedAt } = seedBeforeFlows();
    const started = await upgraded();
    const flow = started.flows.get("20000000-0000-4000-8000-000000000001")!;
    expect(flow).toMatchObject({
      project: null, topic: "10000000-0000-4000-8000-000000000001", confirmedRevision: 1, scheduled: true, pending: 1,
      triggers: [{ node: "when", trigger: { type: "cron", cron: "0 3 * * 0" }, state: "active", nextAt }],
    });
    expect(flow.revisions[0]).toMatchObject({ state: "confirmed", confirmedAt, confirmedBy: "owner@example.com" });
    expect(started.flows.revision(flow.id, 1)?.definition).toEqual(scheduleDefinition(daily));
    expect(started.flows.revision(flow.id, 2)).toMatchObject({ origin: "brain", basedOn: 1, state: "pending", definition: scheduleDefinition(edited) });
    expect(started.schedules.list().schedules.find(({ id }) => id === flow.id)).toMatchObject({ ...daily, topic: flow.topic, nextAt, revision: 3, confirmedAt });

    const service = started.flows.get("20000000-0000-4000-8000-000000000002")!;
    expect(service).toMatchObject({ project: "owner/repo", scheduled: true, triggers: [{ trigger: { type: "service", source: "loom" }, state: "paused", nextAt: null }] });
    expect(started.flows.get("20000000-0000-4000-8000-000000000003")).toBeUndefined();

    const proposed = started.flows.get("30000000-0000-4000-8000-000000000002")!;
    expect(proposed).toMatchObject({ project: "owner/backups", confirmedRevision: null, pending: 1, scheduled: false });
    expect(proposed.topic).toBeNull();
    expect(started.conversations.get(started.flows.topicOf(proposed.id))?.repository).toBe("owner/backups");
    started.flows.confirm(proposed.id, 1);
    expect(started.schedules.list().schedules.find(({ id }) => id === proposed.id)?.topic).toBe(flow.topic);
  });

  it("restores the full prompt of a schedule that was stored with a cut one", async () => {
    seedBeforeFlows();
    const instruction = "整理资料。".repeat(3_000);
    const id = "20000000-0000-4000-8000-000000000001";
    const prior = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version <= 119) });
    try {
      prior.connection.prepare("INSERT INTO flow_revisions (flow, revision, definition, origin, proposed_at, confirmed_at, confirmed_by) VALUES (?, 9, ?, 'editor', ?, ?, 'owner@example.com')")
        .run(id, JSON.stringify(scheduleDefinition({ ...daily, instruction })), clock.now(), clock.now());
      prior.connection.prepare("UPDATE flows SET confirmed_revision = 9 WHERE id = ?").run(id);
      prior.connection.prepare("UPDATE schedules SET fields = ? WHERE id = ?").run(JSON.stringify({ ...daily, instruction: instruction.slice(0, 12_000) }), id);
    } finally {
      prior.close();
    }
    const started = await upgraded();
    expect(started.schedules.list().schedules.find((schedule) => schedule.id === id)).toMatchObject({ ...daily, instruction, revision: 3 });
    expect(started.schedules.list().schedules.find((schedule) => schedule.instruction === loom.instruction)).toMatchObject(loom);
  });

  it("keeps the old proposal links working and runs the migrated schedule at its time", async () => {
    const { nextAt } = seedBeforeFlows();
    const started = await upgraded();
    const base = `http://127.0.0.1:${started.address.port}`;
    const link = async (proposal: string) => fetch(`${base}/api/flows/schedule-proposals/${proposal}`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
    expect(await (await link("30000000-0000-4000-8000-000000000001")).json()).toEqual({ flow: "20000000-0000-4000-8000-000000000001" });
    expect(await (await link("30000000-0000-4000-8000-000000000002")).json()).toEqual({ flow: "30000000-0000-4000-8000-000000000002" });
    expect((await link("30000000-0000-4000-8000-000000000009")).status).toBe(404);

    const inputs: BrainInput[] = [];
    const brain = started.conversations.attach({ send: (message) => { if (message.type === "input") inputs.push(message.input); }, close: () => undefined });
    brain.receive({ type: "hello", protocol: protocolVersion, running: [] });
    clock.advance(nextAt - clock.now() - 1);
    started.schedules.tick();
    expect(inputs.filter((input) => input.scheduleRun !== undefined)).toEqual([]);
    clock.advance(1);
    started.schedules.tick();
    expect(inputs.filter((input) => input.scheduleRun !== undefined)).toMatchObject([{ text: expect.stringContaining(daily.instruction) }]);

    started.flows.confirm("20000000-0000-4000-8000-000000000001", 2);
    expect(started.schedules.list().schedules.find(({ id }) => id === "20000000-0000-4000-8000-000000000001")).toMatchObject({ instruction: edited.instruction, revision: 4 });
    expect(started.flowAction("20000000-0000-4000-8000-000000000002", "resume")).toBe(true);
    expect(started.schedules.requestWork("loom", "first", { kind: "organize", text: "Due." })).toMatchObject({ id: expect.any(String) });
  });
});

describe("dropping unused tables", () => {
  it("starts on a database that has them and keeps the old proposal links", async () => {
    seedBeforeFlows();
    const unused = ["light_task_proposals", "schedule_proposals"];
    const prior = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version <= 125) });
    const topic = "10000000-0000-4000-8000-000000000001";
    try {
      prior.connection.prepare("INSERT INTO conversation_entries (id, conversation_id, seq, kind, body, created_at, stream_seq) VALUES ('entry', ?, 1, 'text', '{}', 1, 1)").run(topic);
      prior.connection.prepare("INSERT INTO light_task_proposals (id, topic, request, created_at) VALUES ('entry', ?, '{}', 1)").run(topic);
      prior.connection.prepare("INSERT INTO schedule_proposals (id, topic, fields, created_at) VALUES ('proposal', ?, '{}', 1)").run(topic);
      prior.connection.prepare("INSERT INTO ticktick_receipts (id, topic, connection, task, created_at) VALUES ('receipt', ?, 'connection', 'task', 1)").run(topic);
    } finally {
      prior.close();
    }

    const started = await upgraded();

    const tables = started.database.connection.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row["name"]);
    expect(started.database.connection.prepare("SELECT id FROM ticktick_receipts").all()).toEqual([{ id: "receipt" }]);
    expect(tables.filter((name) => unused.includes(String(name)))).toEqual([]);
    expect(started.database.connection.prepare("SELECT count(*) AS count FROM schedule_proposal_flows").get()).toEqual({ count: 2 });
    expect(started.database.connection.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});
