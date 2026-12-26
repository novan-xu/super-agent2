import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { StoredWorkEvent, Ticket, WorkEvent } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCommandService } from "./commands.js";
import { type HubDatabase, openDatabase } from "./database.js";
import { archiveFolder } from "./log-archives.js";
import { migrations } from "./migrations.js";
import { createPeerQueue } from "./peer-exchange.js";
import { createStorageUpkeep, keptSeeds, reclaimSpace } from "./storage-upkeep.js";
import { TestClock } from "./testing/access.js";
import { testCredentials } from "./testing/commands.js";
import { FakeRunners } from "./testing/runners.js";
import { createTicketService, type TicketService } from "./tickets.js";
import { createWorkService, type WorkService } from "./work.js";

const day = 24 * 60 * 60_000;
const repository = "novan-xu/super-agent-sandbox";
const words = { en: "Greet", zh: "问候" };

let dataDir: string;
let clock: TestClock;
let database: HubDatabase;
let tickets: TicketService;
let runners: FakeRunners;
let work: WorkService;
let lines: string[];

function open(): void {
  database = openDatabase({ dataDir, clock });
  runners = new FakeRunners();
  let bound: WorkService | undefined;
  tickets = createTicketService({
    database, clock,
    work: { begin: (ticket) => bound?.begin(ticket), stop: (ticket) => bound?.stop(ticket), reassign: (ticket) => bound?.reassign(ticket) },
  });
  work = createWorkService({ database, clock, tickets, runners, credentials: testCredentials, branchSuffix: () => "beef", log: (line) => lines.push(line) });
  bound = work;
  runners.connect("pc", 9);
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-storage-"));
  clock = new TestClock();
  lines = [];
  open();
});

afterEach(() => {
  work.close();
  database.close();
  rmSync(dataDir, { recursive: true, force: true });
});

let issue = 0;

function working(): Ticket {
  issue += 1;
  const opened = tickets.open({
    repository, title: words, summary: words, kind: "feature",
    issues: [{ repository, number: issue, url: `https://github.com/${repository}/issues/${issue}`, title: words, summary: words }],
  });
  tickets.change((writes) => {
    writes.choose(opened.id, { machine: "pc", engine: "codex", model: "gpt-6-luna", effort: "low", by: { machine: "default", engine: "default", model: "default", effort: "default" } });
    writes.move(opened.id, "working");
  });
  const ticket = tickets.get(opened.id);
  if (ticket === undefined) throw new Error("ticket missing");
  work.begin(ticket);
  return ticket;
}

const script: readonly WorkEvent[] = [
  { kind: "phase", phase: "started", detail: "" },
  { kind: "text", block: "a", delta: "Reading " },
  { kind: "text", block: "a", delta: "the 代码" },
  { kind: "text", block: "a", delta: ".\n" },
  { kind: "text", block: "b", delta: "Then " },
  { kind: "tool.started", call: "1", name: "shell", input: "ls" },
  { kind: "tool.output", call: "1", delta: "one\n" },
  { kind: "text", block: "b", delta: "it " },
  { kind: "text", block: "b", delta: "runs." },
  { kind: "tool.output", call: "1", delta: "two\n" },
  { kind: "tool.finished", call: "1", output: null, ok: true },
  { kind: "tool.started", call: "2", name: "shell", input: "cat file" },
  { kind: "tool.finished", call: "2", output: "the whole file", ok: false },
  { kind: "message", id: "m", from: "owner", text: "Go on", delivery: "steered" },
  { kind: "text", block: "c", delta: "Do" },
  { kind: "text", block: "c", delta: "ne" },
];

function ended(events: readonly WorkEvent[] = script): Ticket {
  const ticket = working();
  events.forEach((event, index) => {
    clock.advance(1_000);
    runners.link?.event("pc", { type: "work.event", ticket: ticket.id, attempt: 1, seq: index + 1, at: clock.now(), event });
  });
  tickets.stop(ticket.id, words);
  return ticket;
}

const sweep = async (): Promise<void> => {
  const upkeep = createStorageUpkeep({ database, clock, ticker: () => () => undefined, report: (line) => lines.push(line) });
  await upkeep.sweep();
  await upkeep.close();
};

function kinds(ticket: number): string[] {
  return database.connection.prepare("SELECT json_extract(event, '$.kind') AS kind FROM ticket_work_events WHERE ticket_id = ? ORDER BY id").all(ticket).map((row) => String(row["kind"]));
}

function files(): string[] {
  try {
    return readdirSync(archiveFolder(dataDir), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  } catch {
    return [];
  }
}

function segments(): number {
  return Number(database.connection.prepare("SELECT count(*) AS count FROM log_archives").get()?.["count"]);
}

function visible(events: readonly StoredWorkEvent[]): unknown[] {
  const shown: { key: string; at: number; text: string }[] = [];
  for (const { event, at } of events) {
    const last = shown.at(-1);
    if (event.kind === "text" && last?.key === event.block) last.text += event.delta;
    else shown.push(event.kind === "text" ? { key: event.block, at, text: event.delta } : { key: event.kind, at, text: JSON.stringify(event) });
  }
  return shown;
}

describe("the work log of an ended ticket", () => {
  it("merges streamed text once the ticket has ended and leaves the visible text, output and activity identical", async () => {
    const running = working();
    runners.link?.event("pc", { type: "work.event", ticket: running.id, attempt: 1, seq: 1, at: clock.now(), event: { kind: "text", block: "x", delta: "a" } });
    runners.link?.event("pc", { type: "work.event", ticket: running.id, attempt: 1, seq: 2, at: clock.now(), event: { kind: "text", block: "x", delta: "b" } });
    const ticket = ended();
    const before = work.events(ticket.id);
    const output = work.output(ticket.id);
    const activity = work.lastActivity(ticket.id);
    await sweep();
    const after = work.events(ticket.id);
    expect(after.length).toBe(before.length - 4);
    expect(visible(after)).toEqual(visible(before));
    expect(after.filter((event) => event.from !== undefined).map((event) => [event.from, event.id])).toEqual([1, 7, 14].map((index, position) => [before[index]?.id, before[[3, 8, 15][position] ?? 0]?.id]));
    expect(work.output(ticket.id)).toBe(output);
    expect(work.lastActivity(ticket.id)).toBe(activity);
    expect(kinds(running.id)).toEqual(["text", "text"]);
    expect(files()).toEqual([]);
  });

  it("shows the same log and output from the archive after 14 days, page by page", async () => {
    const ticket = ended();
    await sweep();
    const before = work.events(ticket.id);
    const output = work.output(ticket.id);
    clock.advance(14 * day - 1);
    await sweep();
    expect(segments()).toBe(0);
    clock.advance(1);
    await sweep();
    expect(segments()).toBe(1);
    expect(kinds(ticket.id)).toEqual(["phase", "text", "text", "text", "tool.finished", "tool.finished", "message", "text"]);
    expect(database.connection.prepare("SELECT event FROM ticket_work_events WHERE event LIKE '%whole file%'").all()).toEqual([]);
    expect(work.events(ticket.id)).toEqual(before);
    expect(work.output(ticket.id)).toBe(output);
    expect(output).toContain("the whole file");
    const paged: StoredWorkEvent[] = [];
    for (;;) {
      const page = work.events(ticket.id, paged.at(-1)?.id ?? 0, 3);
      if (page.length === 0) break;
      expect(page.length).toBeLessThanOrEqual(3);
      paged.push(...page);
    }
    expect(paged).toEqual(before);
    expect(lines).toEqual([]);
  });

  it("archives a text-only log and keeps the merged text in the database", async () => {
    const ticket = ended([{ kind: "text", block: "a", delta: "Only " }, { kind: "text", block: "a", delta: "text" }]);
    clock.advance(14 * day);
    await sweep();
    await sweep();
    expect(segments()).toBe(1);
    expect(kinds(ticket.id)).toEqual(["text"]);
    expect(work.output(ticket.id)).toBe("Only text");
  });

  it("adds what arrives after the archive run to the same log", async () => {
    const ticket = ended();
    clock.advance(14 * day);
    await sweep();
    const before = work.events(ticket.id);
    runners.link?.event("pc", { type: "work.event", ticket: ticket.id, attempt: 1, seq: script.length + 1, at: clock.now(), event: { kind: "tool.finished", call: "3", output: "late", ok: true } });
    const late = work.events(ticket.id);
    expect(late.slice(0, -1)).toEqual(before);
    await sweep();
    expect(segments()).toBe(2);
    expect(work.events(ticket.id)).toEqual(late);
  });

  it("archives a long log in several files without a gap", async () => {
    const ticket = ended(Array.from({ length: 7 }, (_, index): WorkEvent => ({ kind: "tool.finished", call: String(index), output: String(index).repeat(700_000), ok: true })));
    const before = work.events(ticket.id);
    clock.advance(14 * day);
    await sweep();
    expect(segments()).toBeGreaterThan(1);
    expect(work.events(ticket.id)).toEqual(before);
    expect(work.events(ticket.id, before[4]?.id, 1)).toEqual([before[5]]);
  });

  it("keeps the last row of every attempt", async () => {
    const ticket = ended([...script, { kind: "tool.output", call: "9", delta: "unfinished" }]);
    clock.advance(14 * day);
    await sweep();
    expect(database.connection.prepare(`SELECT e.event FROM ticket_attempts a LEFT JOIN ticket_work_events e
      ON e.ticket_id = a.ticket_id AND e.attempt = a.attempt AND e.seq = a.last_seq WHERE a.ticket_id = ?`).all(ticket.id).map((row) => ({ ...row })))
      .toEqual([{ event: '{"kind":"tool.output","call":"9","delta":"unfinished"}' }]);
  });

  it("leaves a ticket alone while an unfinished repair or follow-up refers to it, also through another ticket", async () => {
    const [original, previous, repaired, free] = [ended(), ended(), ended(), ended()];
    const [followUp, repair] = [working(), working()];
    if (original === undefined || previous === undefined || repaired === undefined || free === undefined || followUp === undefined || repair === undefined) throw new Error("setup failed");
    const link = database.connection.prepare("INSERT INTO ticket_follow_ups (ticket_id, original, previous, folder, issue, comment, url) VALUES (?, ?, ?, 1, 1, '', 'https://example.com/')");
    link.run(followUp.id, original.id, previous.id);
    const mend = database.connection.prepare("INSERT INTO ticket_repairs (ticket_id, repairs, opened_by, words, opened_at) VALUES (?, ?, 'owner', '', 0)");
    mend.run(repair.id, previous.id);
    mend.run(previous.id, repaired.id);
    clock.advance(20 * day);
    await sweep();
    const owners = () => database.connection.prepare("SELECT owner FROM log_archives ORDER BY CAST(owner AS INTEGER)").all().map((row) => Number(row["owner"]));
    expect(owners()).toEqual([free.id]);
    tickets.stop(followUp.id, words);
    await sweep();
    expect(owners()).toEqual([original.id, free.id]);
    tickets.stop(repair.id, words);
    await sweep();
    expect(owners()).toEqual([original.id, previous.id, repaired.id, free.id]);
  });
});

describe("an interrupted or repeated archive run", () => {
  it("loses and repeats nothing when it stops between writing the file and deleting the rows", async () => {
    const ticket = ended();
    await sweep();
    const before = work.events(ticket.id);
    clock.advance(14 * day);
    database.connection.exec("CREATE TRIGGER crash BEFORE DELETE ON ticket_work_events BEGIN SELECT RAISE(ABORT, 'power lost'); END");
    await sweep();
    expect(lines).toEqual([expect.stringContaining("power lost")]);
    const written = files();
    expect(written).toHaveLength(1);
    expect(segments()).toBe(0);
    expect(database.connection.prepare("SELECT count(*) AS count FROM storage_upkeep").get()?.["count"]).toBe(1);
    expect(work.events(ticket.id)).toEqual(before);
    database.connection.exec("DROP TRIGGER crash");
    await sweep();
    expect(files()).toEqual(written);
    expect(segments()).toBe(1);
    expect(work.events(ticket.id)).toEqual(before);
  });

  it("archives again after the database was restored from a backup, and replaces a damaged file", async () => {
    const ticket = ended();
    await sweep();
    const before = work.events(ticket.id);
    clock.advance(14 * day);
    const backup = join(dataDir, "backup.sqlite");
    database.connection.prepare("VACUUM INTO ?").run(backup);
    await sweep();
    const written = files();
    const [file] = written;
    if (file === undefined) throw new Error("no archive");
    for (const damaged of [false, true]) {
      work.close();
      database.close();
      for (const suffix of ["", "-wal", "-shm"]) rmSync(join(dataDir, `hub.sqlite${suffix}`), { force: true });
      writeFileSync(join(dataDir, "hub.sqlite"), readFileSync(backup));
      if (damaged) writeFileSync(file, "broken");
      open();
      expect(segments()).toBe(0);
      expect(work.events(ticket.id)).toEqual(before);
      await sweep();
      expect(files()).toEqual(written);
      expect(segments()).toBe(1);
      expect(work.events(ticket.id)).toEqual(before);
    }
    expect(gunzipSync(readFileSync(file)).toString("utf8").trimEnd().split("\n")).toHaveLength(before.length);
  });

  it("falls back to the rows kept in the database and says so when a file cannot be read", async () => {
    const ticket = ended();
    clock.advance(14 * day);
    await sweep();
    for (const file of files()) rmSync(file);
    expect(work.events(ticket.id).map(({ event }) => event.kind)).toEqual(kinds(ticket.id));
    expect(lines).toEqual([expect.stringContaining("could not be read")]);
  });
});

describe("the other growing tables", () => {
  it("moves long command output into an archive after 30 days and returns it whole", async () => {
    const service = createCommandService({ database, clock, targets: [], credentials: testCredentials });
    const insert = database.connection.prepare("INSERT INTO commands (id, target, command, account, state, created_at, ended_at) VALUES (?, 'hub', 'x', 'novan-xu', 'exited', 0, ?)");
    const write = database.connection.prepare("INSERT INTO command_output (command_id, seq, stream, data, at) VALUES (?, ?, 'stdout', ?, 0)");
    for (const id of ["many", "single", "small", "recent"]) insert.run(id, id === "recent" ? clock.now() + 1 : clock.now());
    for (let seq = 1; seq <= 40; seq += 1) for (const id of ["many", "recent"]) write.run(id, seq, `${seq}`.repeat(1_000));
    write.run("single", 1, "é".repeat(20_000));
    write.run("small", 1, "ok");
    const before = ["many", "single", "small", "recent"].map((id) => service.output(id));
    clock.advance(30 * day);
    await sweep();
    expect(["many", "single", "small", "recent"].map((id) => service.output(id))).toEqual(before);
    expect(service.output("many", 38)).toEqual(before[0]?.slice(38));
    const stored = database.connection.prepare("SELECT command_id AS id, count(*) AS rows, sum(length(data)) AS size FROM command_output GROUP BY command_id ORDER BY command_id").all().map((row) => ({ ...row }));
    expect(stored).toEqual([{ id: "many", rows: 2, size: 8_192 }, { id: "recent", rows: 40, size: 71_000 }, { id: "single", rows: 1, size: 8_195 }, { id: "small", rows: 1, size: 2 }]);
    const archived = files();
    await sweep();
    expect(files()).toEqual(archived);
    await service.close();
  });

  it("keeps the full tail when the last command archive contains only a short final chunk", async () => {
    const service = createCommandService({ database, clock, targets: [], credentials: testCredentials });
    database.connection.prepare("INSERT INTO commands (id, target, command, account, state, created_at, ended_at) VALUES ('long', 'hub', 'x', 'novan-xu', 'exited', 0, ?)").run(clock.now());
    const write = database.connection.prepare("INSERT INTO command_output (command_id, seq, stream, data, at) VALUES ('long', ?, 'stdout', ?, 0)");
    write.run(1, "a".repeat(1_000_000));
    write.run(2, "b".repeat(1_000_000));
    write.run(3, "end");
    const before = service.output("long");
    clock.advance(30 * day);
    await sweep();
    expect(segments()).toBe(2);
    expect(service.output("long")).toEqual(before);
    expect(database.connection.prepare("SELECT data FROM command_output WHERE command_id = 'long' AND seq = 3").get()?.["data"]).toBe("b".repeat(4_093) + "end");
    await service.close();
  });

  it("keeps seeds for the latest turns, receipts for 90 days and vectors of topics in use", async () => {
    const { connection } = database;
    const topic = connection.prepare("INSERT INTO conversations (id, title, state, created_at, updated_at) VALUES (?, 'Topic', 'idle', 1, ?)");
    topic.run("live", clock.now());
    topic.run("old", clock.now());
    const turn = connection.prepare("INSERT INTO turns (id, conversation_id, provider, model, state, started_at) VALUES (?, 'live', 'gpt', 'm', 'completed', ?)");
    const usage = connection.prepare("INSERT INTO brain_usage (turn, attempt, topic, provider, model, at, seed, input) VALUES (?, ?, 'live', 'gpt', 'm', ?, '{}', 7)");
    for (let index = 0; index < keptSeeds + 20; index += 1) {
      turn.run(`t${index}`, index);
      for (const attempt of [1, 2]) usage.run(`t${index}`, attempt, index);
    }
    const entry = connection.prepare("INSERT INTO conversation_entries (id, conversation_id, seq, kind, body, created_at, stream_seq) VALUES (?, ?, 1, 'owner', '{}', 1, ?)");
    entry.run("e-live", "live", 1);
    entry.run("e-old", "old", 2);
    const vector = connection.prepare("INSERT INTO routing_vectors (entry, model, text_hash, vector, computed_at) VALUES (?, 'm', ?, ?, 1)");
    for (const id of ["e-live", "e-old"]) vector.run(id, new Uint8Array(32), new Uint8Array(8));
    connection.prepare("UPDATE conversations SET topic_state = 'archived', updated_at = ? WHERE id = 'old'").run(clock.now());
    connection.prepare("INSERT INTO inbox_sources (id, name, client_id, token_id) VALUES ('s', 'S', 'c', 't')").run();
    const key = connection.prepare("INSERT INTO inbox_idempotency (source, key, body_hash, entry, received_at) VALUES ('s', ?, 'h', 'e-live', ?)");
    const queue = createPeerQueue(database, () => [], { clock });
    queue.receive({ id: "p", name: "Peer" }, { id: "refused", payload: { kind: "unknown" } }, () => undefined);
    expect(connection.prepare("SELECT refusal FROM peer_receipts WHERE id = 'refused'").get()?.["refusal"]).toEqual(expect.any(String));
    const receipt = connection.prepare("INSERT INTO peer_receipts (source, id, received_at) VALUES ('p', ?, ?)");
    for (const [name, at] of [["first", clock.now()], ["second", clock.now() + 1]] as const) {
      key.run(name, at);
      receipt.run(name, at);
    }
    clock.advance(90 * day);
    await sweep();
    expect({ ...connection.prepare("SELECT count(*) AS rows, count(seed) AS seeds, sum(input) AS input, min(CASE WHEN seed IS NOT NULL THEN at END) AS oldest FROM brain_usage").get() })
      .toEqual({ rows: 2 * (keptSeeds + 20), seeds: 2 * keptSeeds, input: 14 * (keptSeeds + 20), oldest: 20 });
    expect(connection.prepare("SELECT key FROM inbox_idempotency").all().map((row) => row["key"])).toEqual(["second"]);
    expect(connection.prepare("SELECT id FROM peer_receipts").all().map((row) => row["id"])).toEqual(["second"]);
    expect(connection.prepare("SELECT entry FROM routing_vectors").all().map((row) => row["entry"])).toEqual(["e-live"]);
  });
});

describe("the hub's disk space", () => {
  const mode = (given: HubDatabase) => given.connection.prepare("PRAGMA auto_vacuum").get()?.["auto_vacuum"];

  it("gives a new database incremental auto-vacuum and returns freed pages after a run", async () => {
    expect(mode(database)).toBe(2);
    const ticket = ended(Array.from({ length: 12 }, (_, index): WorkEvent => ({ kind: "tool.finished", call: String(index), output: "x".repeat(1_000_000), ok: true })));
    const pages = () => Number(database.connection.prepare("PRAGMA page_count").get()?.["page_count"]);
    const before = pages();
    clock.advance(14 * day);
    await sweep();
    expect(pages()).toBeLessThan(before / 2);
    expect(work.events(ticket.id)).toHaveLength(12);
  });

  it("compacts an older database once, at the first start after a complete run", async () => {
    const older = mkdtempSync(join(tmpdir(), "hub-storage-older-"));
    try {
      const { DatabaseSync } = await import("node:sqlite");
      const plain = new DatabaseSync(join(older, "hub.sqlite"));
      plain.exec("PRAGMA journal_mode = WAL; CREATE TABLE filler (data TEXT)");
      plain.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500) INSERT INTO filler SELECT printf('%.*c', 10000, 'x') FROM n").run();
      plain.close();
      let given = openDatabase({ dataDir: older, clock, migrations });
      given.connection.exec("DELETE FROM filler");
      reclaimSpace(given, (line) => lines.push(line));
      expect(mode(given)).toBe(0);
      expect(lines).toEqual([]);
      const upkeep = createStorageUpkeep({ database: given, clock, ticker: () => () => undefined, report: (line) => lines.push(line) });
      await upkeep.sweep();
      await upkeep.close();
      given.close();
      const before = statSync(join(older, "hub.sqlite")).size;
      given = openDatabase({ dataDir: older, clock });
      const { connection } = given;
      const cutShort = { ...given, connection: new Proxy(connection, {
        get: (target, name) => name === "exec"
          ? (sql: string) => { if (sql.includes("VACUUM;")) throw new Error("stopped"); target.exec(sql); }
          : name === "prepare" ? target.prepare.bind(target) : Reflect.get(target, name, target),
      }) };
      reclaimSpace(cutShort, (line) => lines.push(line));
      expect(lines.splice(0)).toEqual([expect.stringContaining("Compacting"), expect.stringContaining("stopped")]);
      reclaimSpace(given, (line) => lines.push(line));
      expect(mode(given)).toBe(0);
      expect(lines).toEqual([]);
      const again = createStorageUpkeep({ database: given, clock, ticker: () => () => undefined, report: (line) => lines.push(line) });
      await again.sweep();
      await again.close();
      reclaimSpace(given, (line) => lines.push(line));
      expect(mode(given)).toBe(2);
      expect(lines).toHaveLength(2);
      reclaimSpace(given, (line) => lines.push(line));
      expect(lines).toHaveLength(2);
      given.close();
      expect(statSync(join(older, "hub.sqlite")).size).toBeLessThan(before / 2);
    } finally {
      rmSync(older, { recursive: true, force: true });
    }
  });
});

describe("the pace of the job", () => {
  it("waits after a start, takes one step per tick, pauses while the hub is busy and finishes its step before closing", async () => {
    const ticket = ended();
    clock.advance(14 * day);
    let tick: () => void = () => undefined;
    let busy = false;
    let asked = Promise.withResolvers<void>();
    const upkeep = createStorageUpkeep({
      database, clock, report: (line) => lines.push(line),
      idle: () => {
        asked.resolve();
        return !busy;
      },
      ticker: (run) => {
        tick = run;
        return () => undefined;
      },
    });
    tick();
    expect(kinds(ticket.id)).toHaveLength(script.length);
    clock.advance(10 * 60_000);
    busy = true;
    tick();
    await asked.promise;
    expect(kinds(ticket.id)).toHaveLength(script.length);
    busy = false;
    asked = Promise.withResolvers<void>();
    tick();
    tick();
    await upkeep.close();
    expect(kinds(ticket.id)).toHaveLength(script.length - 4);
    expect(segments()).toBe(0);
    tick();
    expect(segments()).toBe(0);
  });
});
