import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations, openDatabase } from "./database.js";
import { migrations } from "./migrations.js";
import { createMachineStore } from "./machines.js";
import { TestClock } from "./testing/access.js";

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-database-"));
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

describe("openDatabase", () => {
  it.each([122, 125, 126, 127])("preserves an existing verification wait and its pipeline notices on upgrade from version %i", (from) => {
    const clock = new TestClock();
    const prior = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version <= from) });
    try {
      prior.connection.exec(`
        INSERT INTO tickets (id, kind, title_en, title_zh, summary_en, summary_zh, state, created_at, updated_at, code, code_date)
          VALUES (1, 'fix', 'Title', 'Title', 'Summary', 'Summary', 'verifying', 0, 0, 'aa', '2026-12-26');
        INSERT INTO ticket_verifications (ticket_id, state, waiting, wait_since, notice_key, notice_count)
          VALUES (1, 'waiting', 'workflows', 100, '1:abc:2', 3);
      `);
    } finally {
      prior.close();
    }
    const upgraded = openDatabase({ dataDir, clock });
    try {
      expect(upgraded.connection.prepare("SELECT * FROM ticket_verifications WHERE ticket_id = 1").get()).toMatchObject({
        waiting: "workflows", wait_since: 100, notice_key: "1:abc:2", notice_count: 3,
        stall_entry: null, stall_since: null, stall_count: 0, return_streaks: "{}",
      });
    } finally {
      upgraded.close();
    }
  });

  it("keeps what a saved session has seen when upgrading", () => {
    const clock = new TestClock();
    const prior = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version < 134) });
    prior.connection.exec(`
      INSERT INTO conversations (id, title, state, created_at, updated_at) VALUES ('topic', 'Topic', 'idle', 1, 1), ('fresh', 'Fresh', 'idle', 1, 1);
      INSERT INTO turns (id, conversation_id, provider, model, state, started_at) VALUES
        ('one', 'topic', 'gpt', 'm', 'completed', 1), ('two', 'topic', 'claude', 'm', 'completed', 2);
      INSERT INTO conversation_entries (id, conversation_id, seq, kind, turn_id, body, taken, created_at, stream_seq) VALUES
        ('a', 'topic', 1, 'owner', 'one', '{"text":"a"}', 1, 1, 1), ('queued', 'topic', 2, 'owner', 'two', '{"text":"b"}', 1, 1, 2),
        ('c', 'topic', 3, 'text', 'one', '{"text":"c"}', NULL, 1, 3), ('d', 'topic', 4, 'text', 'two', '{"text":"d"}', NULL, 1, 4);
      INSERT INTO program_sessions (conversation_id, provider, session, through, updated_at) VALUES ('topic', 'gpt', 'g', 3, 1), ('topic', 'claude', 'c', 4, 1), ('fresh', 'gpt', 'f', 0, 1);
    `);
    prior.close();
    const upgraded = openDatabase({ dataDir, clock });
    try {
      expect(upgraded.connection.prepare("SELECT session, turn_seen, entries_seen, entries_offered FROM program_sessions ORDER BY rowid").all()).toEqual([
        { session: "g", turn_seen: "one", entries_seen: 3, entries_offered: 3 },
        { session: "c", turn_seen: "two", entries_seen: 4, entries_offered: 4 },
        { session: "f", turn_seen: null, entries_seen: 0, entries_offered: 0 },
      ]);
    } finally {
      upgraded.close();
    }
  });

  it.each([true, false])("seeds the existing pc checkout once, preserving saved folders (%s)", (saved) => {
    const clock = new TestClock();
    const prior = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version < 118) });
    const machines = createMachineStore(prior, clock);
    for (const name of ["pc", "other"]) machines.add({ name, accessClientId: name });
    if (saved) machines.setStorage("pc", { projectsDir: "C:\\Projects", cleanupEnabled: false });
    const folders = machines.active("pc")!.storage;
    prior.close();
    const upgraded = openDatabase({ dataDir, clock });
    const store = createMachineStore(upgraded, clock);
    expect(store.active("pc")?.storage).toEqual({
      ...folders, repositoryLocations: [{ repository: "Island-Exterior-Fabricators/island-currents", path: "C:\\dev\\island-currents" }],
    });
    expect(store.active("other")?.storage).toEqual({});
    store.setStorage("pc", folders);
    upgraded.close();
    const reopened = openDatabase({ dataDir, clock });
    expect(createMachineStore(reopened, clock).active("pc")?.storage).toEqual(folders);
    reopened.close();
  });

  it.each([
    ["win32", "C:\\Projects", true],
    ["win32", "c:/01_Projects/", true],
    ["win32", "D:\\Other", false],
    ["darwin", "/Users/demo/Projects", false],
  ] as const)("uses the local edition's reported projects folder on %s at %s", (platform, projects, expected) => {
    const clock = new TestClock();
    const prior = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version < 118) });
    const machines = createMachineStore(prior, clock);
    machines.add({ name: "local", accessClientId: "local" });
    machines.seen("local", {
      platform, hostname: "local", release: "1", arch: "x64", user: "owner",
      slots: { total: 1, free: 1 }, programs: [], allowances: [],
      storage: { projectsDir: { path: projects }, artifactsDir: { path: "artifacts" } },
    });
    prior.close();
    const upgraded = openDatabase({ dataDir, clock });
    try {
      const storage = createMachineStore(upgraded, clock).active("local")!.storage;
      expect(storage).toEqual(expected ? {
        repositoryLocations: [{ repository: "Island-Exterior-Fabricators/island-currents", path: "C:\\dev\\island-currents" }],
      } : {});
    } finally {
      upgraded.close();
    }
  });

  it("seeds read marks at the last visible incoming entry on upgrade", () => {
    const clock = new TestClock();
    const prior = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version < 112) });
    prior.connection.exec(`
      INSERT INTO conversations (id, title, state, created_at, updated_at) VALUES ('c', 'Topic', 'idle', 1, 1);
      INSERT INTO conversation_entries (id, conversation_id, seq, kind, body, created_at, stream_seq, hidden) VALUES
        ('a', 'c', 1, 'text', '{}', 1, 10, 0),
        ('b', 'c', 2, 'notice', '{}', 2, 42, 0),
        ('d', 'c', 3, 'owner', '{}', 3, 43, 0),
        ('e', 'c', 4, 'notice', '{}', 4, 44, 1);
    `);
    prior.close();
    const upgraded = openDatabase({ dataDir, clock });
    try {
      expect(upgraded.connection.prepare("SELECT * FROM topic_reads").all()).toEqual([{ conversation_id: "c", read_seq: 42 }]);
    } finally {
      upgraded.close();
    }
  });

  it("disables allowance reads only for the existing macbook-air during upgrade", () => {
    const clock = new TestClock();
    const prior = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version < 109) });
    prior.connection.exec(`
      INSERT INTO machines (name, token_hash, access_client_id, created_at)
        VALUES ('macbook-air', 'air', 'air.access', 0), ('mac-mini', 'mini', 'mini.access', 0);
    `);
    prior.close();
    const upgraded = openDatabase({ dataDir, clock });
    try {
      expect(upgraded.connection.prepare("SELECT name, allowance_mode FROM machines ORDER BY name").all()).toEqual([
        { name: "mac-mini", allowance_mode: "auto" },
        { name: "macbook-air", allowance_mode: "off" },
      ]);
    } finally {
      upgraded.close();
    }
  });

  it("upgrades existing ticket version triggers without counting worker progress", () => {
    const clock = new TestClock();
    const prior = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version <= 91) });
    prior.connection.exec(`
      INSERT INTO tickets (id, kind, title_en, title_zh, summary_en, summary_zh, state, created_at, updated_at, code, code_date)
        VALUES (1, 'fix', 'Title', '标题', 'Summary', '摘要', 'working', 0, 0, 'aa', '2026-12-01');
      INSERT INTO ticket_attempts (ticket_id, attempt, machine, engine, model, effort, state, created_at)
        VALUES (1, 1, 'pc', 'codex', 'model', 'low', 'running', 0);
      INSERT INTO ticket_work_events (ticket_id, attempt, seq, at, event) VALUES (1, 1, 1, 0, '{}');
    `);
    prior.close();
    const upgraded = openDatabase({ dataDir, clock });
    try {
      const db = upgraded.connection;
      const version = () => Number(db.prepare("SELECT version FROM tickets WHERE id = 1").get()?.["version"]);
      const before = version();
      db.exec(`
        INSERT INTO ticket_work_events (ticket_id, attempt, seq, at, event) VALUES (1, 1, 2, 0, '{}');
        UPDATE ticket_work_events SET event = '{"kind":"text"}' WHERE seq = 2;
        DELETE FROM ticket_work_events WHERE seq = 2;
        UPDATE ticket_attempts SET last_seq = 2 WHERE ticket_id = 1;
      `);
      expect(version()).toBe(before);
      db.exec("UPDATE ticket_attempts SET state = 'finished', last_seq = 3 WHERE ticket_id = 1");
      expect(version()).toBeGreaterThan(before);
      const afterAttempt = version();
      db.exec("UPDATE tickets SET state = 'verifying' WHERE id = 1");
      expect(version()).toBeGreaterThan(afterAttempt);
    } finally {
      upgraded.close();
    }
  });

  it("creates the file and applies every migration", () => {
    const database = openDatabase({ dataDir: join(dataDir, "nested"), clock: new TestClock() });
    expect(database.appliedVersions()).toEqual(migrations.map((migration) => migration.version));
    expect(database.healthy()).toBe(true);
    database.close();
  });

  it("runs in WAL mode with NORMAL synchronous", () => {
    const database = openDatabase({ dataDir, clock: new TestClock() });
    try {
      expect(database.connection.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
      expect(database.connection.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });
    } finally {
      database.close();
    }
  });

  it("completes existing open hand-offs once during upgrade", () => {
    const clock = new TestClock();
    const prior = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version <= 80) });
    const earlier = clock.now();
    const oldCompletion = earlier - 1_000;
    try {
      prior.connection.prepare("INSERT INTO conversations (id, title, state, created_at, updated_at) VALUES ('topic', 'Daily', 'idle', ?, ?)").run(earlier, earlier);
      const add = prior.connection.prepare(`INSERT INTO todos (id, title, notes, position, created_at, updated_at, topic, source_topic, done_at, deleted)
        VALUES (?, ?, '', 0, ?, ?, ?, ?, ?, ?)`);
      add.run("linked", "Handed off", earlier, earlier, "topic", null, null, 0);
      add.run("already-done", "Already completed", earlier, earlier, "topic", null, oldCompletion, 0);
      add.run("deleted", "Deleted", earlier, earlier, "topic", null, null, 1);
      add.run("source-only", "Created by brain", earlier, earlier, null, "topic", null, 0);
    } finally {
      prior.close();
    }

    clock.advance(1_000);
    const upgraded = openDatabase({ dataDir, clock });
    try {
      const rows = upgraded.connection.prepare("SELECT id, topic, source_topic, done_at, updated_at FROM todos ORDER BY id").all();
      expect(rows).toEqual([
        { id: "already-done", topic: "topic", source_topic: null, done_at: oldCompletion, updated_at: earlier },
        { id: "deleted", topic: "topic", source_topic: null, done_at: null, updated_at: earlier },
        { id: "linked", topic: "topic", source_topic: null, done_at: clock.now(), updated_at: clock.now() },
        { id: "source-only", topic: null, source_topic: "topic", done_at: null, updated_at: earlier },
      ]);
      upgraded.connection.exec("UPDATE todos SET done_at = NULL WHERE id = 'linked'");
    } finally {
      upgraded.close();
    }

    const restarted = openDatabase({ dataDir, clock });
    try {
      expect(restarted.connection.prepare("SELECT done_at, topic FROM todos WHERE id = 'linked'").get()).toEqual({ done_at: null, topic: "topic" });
    } finally {
      restarted.close();
    }
  });

  it("keeps its state across a restart", () => {
    const clock = new TestClock();
    const first = openDatabase({ dataDir, clock });
    const { instance, createdAt } = first;
    first.close();
    clock.advance(86_400_000);
    const second = openDatabase({ dataDir, clock });
    expect(second.instance).toBe(instance);
    expect(second.createdAt).toBe(createdAt);
    expect(second.appliedVersions()).toEqual(migrations.map((migration) => migration.version));
    second.close();
  });

  it("applies a new migration once, at the next start", () => {
    const clock = new TestClock();
    openDatabase({ dataDir, clock }).close();
    const later = [...migrations, { version: migrations.length + 1, sql: "CREATE TABLE note (body TEXT NOT NULL) STRICT;" }];
    const upgraded = openDatabase({ dataDir, clock, migrations: later });
    upgraded.connection.prepare("INSERT INTO note (body) VALUES (?)").run("kept");
    upgraded.close();
    const again = openDatabase({ dataDir, clock, migrations: later });
    expect(again.appliedVersions()).toEqual(later.map((migration) => migration.version));
    expect(again.connection.prepare("SELECT body FROM note").all()).toEqual([{ body: "kept" }]);
    again.close();
  });

  it("refuses a database written by a newer hub", () => {
    const clock = new TestClock();
    const later = [...migrations, { version: migrations.length + 1, sql: "CREATE TABLE later (x INTEGER) STRICT;" }];
    openDatabase({ dataDir, clock, migrations: later }).close();
    expect(() => openDatabase({ dataDir, clock })).toThrow(/does not know/);
  });
});

describe("applyMigrations", () => {
  it("preserves provider-wide holds when adding model-scoped holds", () => {
    using connection = new DatabaseSync(":memory:");
    const clock = new TestClock();
    applyMigrations(connection, migrations.filter(({ version }) => version <= 49), clock);
    connection.exec("INSERT INTO provider_marks (program, reason, since, until, category) VALUES ('antigravity', 'Sign in required', 1, 2, 'problem')");

    applyMigrations(connection, migrations, clock);

    expect(connection.prepare("SELECT * FROM provider_marks").all()).toEqual([
      { program: "antigravity", model: "", reason: "Sign in required", since: 1, until: 2, category: "problem" },
    ]);
  });

  it("points a stopped batch at the open repair of its closing ticket", () => {
    using connection = new DatabaseSync(":memory:");
    const clock = new TestClock();
    applyMigrations(connection, migrations.filter(({ version }) => version < 137), clock);
    const ticket = connection.prepare(`INSERT INTO tickets (id, form, repository, kind, title_en, title_zh, summary_en, summary_zh, state, created_at, updated_at, code, code_date)
      VALUES (?, 'code', 'org/one', 'feature', 'Close', '收尾', 'Close', '收尾', ?, 1, 1, ?, '2026-12-25')`);
    const states = ["stopped", "stopped", "pending", "stopped", "stopped", "merged"];
    states.forEach((state, index) => ticket.run(index + 1, state, `a${"abcdef"[index]}`));
    const repair = connection.prepare("INSERT INTO ticket_repairs (ticket_id, repairs, opened_by, words, opened_at) VALUES (?, ?, 'owner', '', 1)");
    for (const [id, repairs] of [[2, 1], [3, 2], [6, 5]] as const) repair.run(id, repairs);
    const batch = connection.prepare("INSERT INTO batches (code, repository, title, urgent, state, created_at, closing_ticket) VALUES (?, 'org/one', '{}', 0, 'stopped', 1, ?)");
    for (const [code, closer] of [["open", 1], ["stopped", 4], ["merged", 5], ["empty", null]] as const) batch.run(code, closer);

    applyMigrations(connection, migrations, clock);

    expect(connection.prepare("SELECT code, state, closing_ticket, stop_told FROM batches ORDER BY rowid").all()).toEqual([
      { code: "open", state: "closing", closing_ticket: 3, stop_told: 2 },
      { code: "stopped", state: "stopped", closing_ticket: 4, stop_told: 4 },
      { code: "merged", state: "stopped", closing_ticket: 6, stop_told: 5 },
      { code: "empty", state: "stopped", closing_ticket: null, stop_told: null },
    ]);
  });

  it("adds schedule storage to a database that already has inbox sources", () => {
    using connection = new DatabaseSync(":memory:");
    const clock = new TestClock();
    applyMigrations(connection, migrations.filter(({ version }) => version <= 47), clock);
    connection.exec("INSERT INTO inbox_sources (id, name, client_id, token_id) VALUES ('inbox', 'Alerts', 'client', 'token')");

    applyMigrations(connection, migrations, clock);

    expect(connection.prepare("SELECT name FROM inbox_sources WHERE id = 'inbox'").get()).toEqual({ name: "Alerts" });
    expect(connection.prepare("SELECT id FROM schedules").all()).toEqual([]);
    expect(connection.prepare("SELECT schedule_run FROM tickets").all()).toEqual([]);
  });

  it("moves actionable legacy schedule proposals to independent cards and keeps conversation history", () => {
    using connection = new DatabaseSync(":memory:");
    const clock = new TestClock();
    applyMigrations(connection, migrations.filter(({ version }) => version <= 68), clock);
    const now = clock.now();
    const topic = connection.prepare("INSERT INTO conversations (id, title, state, created_at, updated_at) VALUES (?, 'Topic', 'open', ?, ?)");
    for (const id of ["new", "expired", "confirmed", "edit", "cross-topic"]) topic.run(id, now, now);
    const entry = connection.prepare("INSERT INTO conversation_entries (id, conversation_id, seq, kind, body, created_at, stream_seq) VALUES (?, ?, ?, 'text', '{}', ?, ?)");
    const proposal = connection.prepare("INSERT INTO schedule_proposals (id, topic, fields, target, target_revision, created_at, confirmed_schedule) VALUES (?, ?, '{}', ?, ?, ?, ?)");
    connection.prepare("INSERT INTO schedules (id, topic, fields, state, confirmed_at, confirmed_by) VALUES ('schedule', 'confirmed', '{}', 'active', ?, 'owner')").run(now);
    const legacy = [
      { id: "older", topic: "new", seq: 1 },
      { id: "pending", topic: "new", seq: 2 },
      { id: "expired", topic: "expired", seq: 1, age: 86_400_000 },
      { id: "older-confirmed-topic", topic: "confirmed", seq: 1 },
      { id: "confirmed", topic: "confirmed", seq: 2, confirmed: "schedule" },
      { id: "older-edit", topic: "edit", seq: 1, target: "schedule" },
      { id: "latest-edit", topic: "cross-topic", seq: 1, target: "schedule" },
    ];
    for (const [index, row] of legacy.entries()) {
      const at = now - (row.age ?? 0);
      entry.run(row.id, row.topic, row.seq, at, index + 1);
      proposal.run(row.id, row.topic, row.target ?? null, row.target === undefined ? null : 1, at, row.confirmed ?? null);
    }

    applyMigrations(connection, migrations.filter(({ version }) => version <= 86), clock);

    expect(connection.prepare("SELECT id, topic, target_revision FROM schedule_proposals ORDER BY id").all()).toEqual([
      { id: "latest-edit", topic: "cross-topic", target_revision: 1 }, { id: "pending", topic: "new", target_revision: null },
    ]);
    expect(connection.prepare("SELECT count(*) AS count FROM conversation_entries").get()).toEqual({ count: legacy.length });
    expect(connection.prepare("SELECT confirmed_by FROM schedules").get()).toEqual({ confirmed_by: "owner" });
    expect(connection.prepare("PRAGMA foreign_key_list(schedule_proposals)").all().map((row) => row.table)).toEqual(["schedules", "conversations"]);
  });

  it("keeps the flow revisions and their guards when the consolidation origin is added", () => {
    using connection = new DatabaseSync(":memory:");
    connection.exec("PRAGMA foreign_keys = ON");
    const clock = new TestClock();
    applyMigrations(connection, migrations.filter(({ version }) => version <= 87), clock);
    connection.prepare("INSERT INTO flows (id, project, confirmed_revision, created_at, updated_at) VALUES ('f', 'local:rhino', 1, 1, 1)").run();
    connection.prepare("INSERT INTO flow_revisions (flow, revision, definition, based_on, origin, proposed_at, confirmed_at, confirmed_by) VALUES ('f', 1, '{}', NULL, 'brain', 1, 2, 'owner')").run();
    applyMigrations(connection, migrations, clock);
    expect(connection.prepare("SELECT flow, revision, origin, confirmed_by FROM flow_revisions").all()).toEqual([{ flow: "f", revision: 1, origin: "brain", confirmed_by: "owner" }]);
    connection.prepare("INSERT INTO flow_revisions (flow, revision, definition, based_on, origin, proposed_at) VALUES ('f', 2, '{}', 1, 'distillation', 3)").run();
    expect(() => connection.exec("UPDATE flow_revisions SET definition = 'x' WHERE revision = 2")).toThrow(/immutable/);
    expect(() => connection.exec("DELETE FROM flow_revisions WHERE revision = 1")).toThrow(/kept/);
    expect(() => connection.exec("INSERT INTO flow_revisions (flow, revision, definition, based_on, origin, proposed_at) VALUES ('f', 3, '{}', 2, 'robot', 4)")).toThrow(/CHECK constraint failed/);
  });

  it("backfills codes in local creation order and preserves the old work branch", () => {
    using connection = new DatabaseSync(":memory:");
    const clock = new TestClock();
    applyMigrations(connection, migrations.filter(({ version }) => version < 43), clock);
    const insert = connection.prepare(`
      INSERT INTO tickets (id, repository, kind, title_en, title_zh, summary_en, summary_zh, state, branch, created_at, updated_at)
      VALUES (?, 'novan-xu/a', 'fix', 't', 't', 's', 's', 'working', 'sa2/ticket-1-beef', ?, ?)
    `);
    const midnight = Date.parse("2026-11-19T05:00:00Z");
    for (const [id, at] of [[4, midnight - 1], [3, midnight - 1], [2, midnight], [1, midnight - 2]] as const) {
      insert.run(id, at, at);
    }
    applyMigrations(connection, migrations, clock, "America/New_York");
    expect(connection.prepare("SELECT id, code, code_date, branch FROM tickets ORDER BY id").all()).toEqual([
      { id: 1, code: "aa", code_date: "2026-11-18", branch: "sa2/ticket-1-beef" },
      { id: 2, code: "aa", code_date: "2026-11-19", branch: "sa2/ticket-1-beef" },
      { id: 3, code: "ab", code_date: "2026-11-18", branch: "sa2/ticket-1-beef" },
      { id: 4, code: "ac", code_date: "2026-11-18", branch: "sa2/ticket-1-beef" },
    ]);
    expect(() => connection.exec("UPDATE tickets SET code = 'aa' WHERE id = 3")).toThrow(/UNIQUE constraint failed/);
    expect(() => connection.exec("UPDATE tickets SET code = 'abc' WHERE id = 3")).toThrow(/CHECK constraint failed/);
    expect(() => connection.exec("UPDATE tickets SET code = NULL WHERE id = 3")).toThrow(/require a code and creation day/);
  });

  it("keeps routing vectors per entry, model and text hash, and drops them with their entry", () => {
    using connection = new DatabaseSync(":memory:");
    connection.exec("PRAGMA foreign_keys = ON");
    const clock = new TestClock();
    applyMigrations(connection, migrations.filter(({ version }) => version < 44), clock);
    connection.prepare("INSERT INTO conversations (id, title, state, created_at, updated_at) VALUES ('c', 'Topic', 'idle', 1, 1)").run();
    const entry = connection.prepare("INSERT INTO conversation_entries (id, conversation_id, seq, kind, body, created_at, stream_seq) VALUES (?, 'c', ?, 'owner', '{}', 1, ?)");
    entry.run("kept", 1, 1);
    entry.run("gone", 2, 2);
    applyMigrations(connection, migrations, clock);
    const insert = connection.prepare("INSERT INTO routing_vectors (entry, model, text_hash, vector, computed_at) VALUES (?, ?, ?, ?, 1)");
    const hash = new Uint8Array(32);
    const vector = new Uint8Array(new Float32Array([0.6, 0.8]).buffer);
    insert.run("kept", "m", hash, vector);
    insert.run("kept", "n", hash, vector);
    insert.run("kept", "m", new Uint8Array(32).fill(1), vector);
    insert.run("gone", "m", hash, vector);
    expect(() => insert.run("kept", "m", hash, vector)).toThrow(/UNIQUE constraint failed/);
    expect(() => insert.run("missing", "m", hash, vector)).toThrow(/FOREIGN KEY constraint failed/);
    expect(() => insert.run("kept", "o", new Uint8Array(31), vector)).toThrow(/CHECK constraint failed/);
    expect(() => insert.run("kept", "o", hash, new Uint8Array(6))).toThrow(/CHECK constraint failed/);
    connection.exec("UPDATE conversations SET topic_state = 'archived' WHERE id = 'c'");
    connection.exec("DELETE FROM conversation_entries WHERE id = 'gone'");
    const rows = connection.prepare("SELECT entry, model, hex(text_hash) AS hash FROM routing_vectors ORDER BY entry, model, text_hash").all();
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { entry: "kept", model: "m", hash: "00".repeat(32) },
      { entry: "kept", model: "m", hash: "01".repeat(32) },
      { entry: "kept", model: "n", hash: "00".repeat(32) },
    ]);
  });

  it("rolls back a migration that fails and applies nothing after it", () => {
    const connection = new DatabaseSync(":memory:");
    const broken = [
      { version: 1, sql: "CREATE TABLE a (x INTEGER) STRICT;" },
      { version: 2, sql: "CREATE TABLE b (x INTEGER) STRICT; INSERT INTO missing VALUES (1);" },
      { version: 3, sql: "CREATE TABLE c (x INTEGER) STRICT;" },
    ];
    expect(() => applyMigrations(connection, broken, new TestClock())).toThrow();
    const tables = connection.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
    expect(tables.map((row) => ({ ...row }))).toEqual([{ name: "a" }, { name: "migrations" }]);
    connection.close();
  });

  it("gives tickets that ended before the history existed the time they ended, and marks those that were joined", () => {
    const connection = new DatabaseSync(":memory:");
    const clock = new TestClock();
    applyMigrations(
      connection,
      migrations.filter((migration) => migration.version < 15),
      clock,
    );
    const insert = connection.prepare(
      "INSERT INTO tickets (id, repository, kind, title_en, title_zh, summary_en, summary_zh, state, stop_reason_en, created_at, updated_at) VALUES (?, 'novan-xu/a', 'fix', 't', 't', 's', 's', ?, ?, 1, ?)",
    );
    insert.run(1, "merged", null, 900);
    insert.run(2, "stopped", "Joined ticket 1 by an arrangement", 900);
    insert.run(3, "working", null, 900);
    insert.run(4, "stopped", "Joined the ticket of a friend", 900);
    const move = connection.prepare("INSERT INTO ticket_moves (ticket_id, seq, from_state, to_state, at) VALUES (?, ?, ?, ?, ?)");
    move.run(1, 1, "verifying", "merged", 500);
    move.run(2, 1, "pending", "stopped", 600);
    applyMigrations(connection, migrations.filter(({ version }) => version < 136), clock);
    connection.exec("INSERT INTO ticket_verifications (ticket_id, state, waiting) VALUES (2, 'waiting', 'github'), (3, 'checking', NULL)");
    applyMigrations(connection, migrations, clock);
    expect(connection.prepare("SELECT ticket_id, state, waiting FROM ticket_verifications ORDER BY ticket_id").all()).toEqual([
      { ticket_id: 2, state: "stopped", waiting: null },
      { ticket_id: 3, state: "checking", waiting: null },
    ]);
    const rows = connection.prepare("SELECT id, ended_at, joined_into FROM tickets ORDER BY id").all();
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { id: 1, ended_at: 500, joined_into: null },
      { id: 2, ended_at: 600, joined_into: 1 },
      { id: 3, ended_at: null, joined_into: null },
      { id: 4, ended_at: 900, joined_into: null },
    ]);
    connection.close();
  });

  it("turns writing tickets into task tickets, drops the hub's deployments, and withdraws a deployment command still held", () => {
    const connection = new DatabaseSync(":memory:");
    const clock = new TestClock();
    const tasks = migrations.find((migration) => migration.sql.includes("RENAME TO ticket_tasks"))?.version ?? 0;
    expect(tasks).toBeGreaterThan(22);
    applyMigrations(
      connection,
      migrations.filter((migration) => migration.version < tasks),
      clock,
    );
    const ticket = connection.prepare(
      "INSERT INTO tickets (id, repository, kind, title_en, title_zh, summary_en, summary_zh, state, created_at, updated_at) VALUES (?, ?, ?, 't', 't', 's', 's', ?, 1, 1)",
    );
    ticket.run(1, null, "writing", "pending");
    ticket.run(2, "novan-xu/a", "fix", "merged");
    connection.prepare("INSERT INTO ticket_writing (ticket_id, task, materials) VALUES (1, 'Translate it.', '[]')").run();
    const command = connection.prepare("INSERT INTO commands (id, target, command, account, cwd, environment, state, created_at) VALUES (?, 'hub', ?, 'novan-xu', NULL, ?, 'held', 1)");
    command.run("deploy", "rm -rf releases/$SUPERAGENT2_PREVIOUS_COMMIT", JSON.stringify({ SUPERAGENT2_COMMIT: "abc1234" }));
    command.run("plain", "gh repo delete novan-xu/a --yes", null);
    const hold = connection.prepare("INSERT INTO holds (command_id, form, description, evidence, fingerprint, held_at) VALUES (?, 'file-deletion', 'd', 'e', 'f', 1)");
    hold.run("deploy");
    hold.run("plain");
    connection.prepare("INSERT INTO deployments (repository, commit_sha, target, file, phase, started_at) VALUES ('novan-xu/a', 'abc1234', 'hub', '{}', 'deploy', 1)").run();
    connection.prepare("INSERT INTO deployment_steps (deployment_id, seq, kind, command_id) VALUES (1, 1, 'deploy', 'deploy')").run();
    applyMigrations(connection, migrations, clock);
    expect(connection.prepare("SELECT id, form, kind, required_machine FROM tickets ORDER BY id").all().map((row) => ({ ...row }))).toEqual([
      { id: 1, form: "task", kind: "writing", required_machine: null },
      { id: 2, form: "code", kind: "fix", required_machine: null },
    ]);
    expect(connection.prepare("SELECT ticket_id, task, commit_ref, commit_sha, deploys FROM ticket_tasks").all().map((row) => ({ ...row }))).toEqual([
      { ticket_id: 1, task: "Translate it.", commit_ref: null, commit_sha: null, deploys: 0 },
    ]);
    const commands = connection.prepare("SELECT id, state, reason FROM commands ORDER BY id").all().map((row) => ({ ...row }));
    expect(commands).toEqual([
      { id: "deploy", state: "dropped", reason: expect.stringContaining("部署") },
      { id: "plain", state: "held", reason: null },
    ]);
    expect(connection.prepare("SELECT command_id, answer FROM holds ORDER BY command_id").all().map((row) => ({ ...row }))).toEqual([
      { command_id: "deploy", answer: "withdrawn" },
      { command_id: "plain", answer: null },
    ]);
    const tables = connection.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'deployment%'").all();
    expect(tables).toEqual([]);
    expect(connection.prepare("SELECT name FROM pragma_table_info('commands') WHERE name = 'environment'").all()).toEqual([]);
    connection.close();
  });

  it("refuses migrations that are not numbered in sequence", () => {
    const connection = new DatabaseSync(":memory:");
    expect(() => applyMigrations(connection, [{ version: 2, sql: "SELECT 1;" }], new TestClock())).toThrow(/numbered/);
    connection.close();
  });
});
