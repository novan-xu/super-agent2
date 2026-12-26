import { statfsSync } from "node:fs";
import { finishedTicketStates, openTicketStates } from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import { createLogArchives } from "./log-archives.js";
import { intervalTicker, type Ticker } from "./verification.js";
import { WorkLogRow } from "./work-log.js";

const minute = 60_000;
const day = 24 * 60 * minute;
export const workLogRetention = 14 * day;
export const commandOutputRetention = 30 * day;
export const receiptRetention = 90 * day;
export const routingVectorRetention = 14 * day;
export const keptSeeds = 100;
const keptOutput = 4_096;
const archivedOutput = 16_384;
const batchRows = 5_000;
const batchCharacters = 2_000_000;
const batchCommands = 200;
const batchChanges = 500;
const releasedPages = 2_000;
const sparePages = 1_000;
const firstSweepDelay = 10 * minute;
const sweepInterval = 60 * minute;

const Id = z.object({ id: z.number().int() });
const Through = z.object({ through: z.number().int().nullable() });
const TextEvent = z.strictObject({ kind: z.literal("text"), block: z.string(), delta: z.string() });
const OldCommand = z.object({ position: z.number().int(), id: z.string(), size: z.number().int() });
const OutputRow = z.object({ seq: z.number().int(), stream: z.string(), data: z.string(), at: z.number().int() });

function pragma(database: HubDatabase, name: string): number {
  return Number(Object.values(database.connection.prepare(`PRAGMA ${name}`).get() ?? {})[0] ?? 0);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function reclaimSpace(database: HubDatabase, report: (line: string) => void): void {
  const { connection, dataDir } = database;
  if (pragma(database, "auto_vacuum") !== 0 || connection.prepare("SELECT 1 FROM storage_upkeep").get() === undefined) return;
  const size = pragma(database, "page_size");
  const before = pragma(database, "page_count") * size;
  const needed = 2 * (before - pragma(database, "freelist_count") * size);
  try {
    const disk = statfsSync(dataDir);
    if (disk.bavail * disk.bsize < needed) {
      report(`The hub database was not compacted: it needs ${needed} free bytes beside it and ${disk.bavail * disk.bsize} are free`);
      return;
    }
    report(`Compacting the hub database of ${before} bytes; the hub answers when this is done`);
    connection.exec("DELETE FROM storage_upkeep");
    connection.exec("PRAGMA auto_vacuum = INCREMENTAL; VACUUM;");
    connection.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    report(`The hub database went from ${before} to ${pragma(database, "page_count") * size} bytes`);
  } catch (error) {
    report(`The hub database could not be compacted: ${messageOf(error)}`);
  }
}

export interface StorageUpkeepOptions {
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly idle?: () => boolean;
  readonly ticker?: Ticker | undefined;
  readonly report: (line: string) => void;
}

export function createStorageUpkeep({ database, clock, idle = () => true, ticker, report }: StorageUpkeepOptions) {
  const { connection } = database;
  const archives = createLogArchives(database);
  const finished = finishedTicketStates.map((state) => `'${state}'`).join(", ");
  const open = openTicketStates.map((state) => `'${state}'`).join(", ");
  const kind = "json_extract(e.event, '$.kind')";

  const uncompacted = connection.prepare(`
    SELECT t.id FROM tickets t LEFT JOIN ticket_log_compactions c ON c.ticket_id = t.id
    WHERE t.state IN (${finished}) AND (SELECT max(id) FROM ticket_work_events WHERE ticket_id = t.id) > coalesce(c.through_id, 0) ORDER BY t.id
  `);
  const archivable = connection.prepare(`
    WITH RECURSIVE links(ticket, target) AS (
      SELECT ticket_id, repairs FROM ticket_repairs
      UNION ALL SELECT ticket_id, original FROM ticket_follow_ups
      UNION ALL SELECT ticket_id, previous FROM ticket_follow_ups
      UNION ALL SELECT ticket_id, folder FROM ticket_follow_ups
    ), needed(id) AS (
      SELECT id FROM tickets WHERE state IN (${open})
      UNION SELECT l.target FROM links l JOIN needed n ON l.ticket = n.id
    )
    SELECT t.id FROM tickets t JOIN ticket_log_compactions c ON c.ticket_id = t.id
    WHERE t.state IN (${finished}) AND t.ended_at <= ? AND (?2 IS NULL OR t.id = ?2) AND t.id NOT IN (SELECT id FROM needed)
      AND c.through_id > coalesce((SELECT max(last_id) FROM log_archives WHERE source = 'ticket' AND owner = CAST(t.id AS TEXT)), 0)
    ORDER BY t.id
  `);
  const compactedThrough = connection.prepare("SELECT through_id AS through FROM ticket_log_compactions WHERE ticket_id = ?");
  const setCompacted = connection.prepare("INSERT INTO ticket_log_compactions VALUES (?, ?) ON CONFLICT (ticket_id) DO UPDATE SET through_id = excluded.through_id");
  const archivedThrough = connection.prepare("SELECT max(last_id) AS through FROM log_archives WHERE source = ? AND owner = ?");
  const events = connection.prepare("SELECT * FROM ticket_work_events WHERE ticket_id = ? AND id > ? AND id <= ? ORDER BY id");
  const mergeText = connection.prepare("UPDATE ticket_work_events SET event = ?, at = ?, received_at = ?, first_id = ? WHERE id = ?");
  const dropEvent = connection.prepare("DELETE FROM ticket_work_events WHERE id = ?");
  const dropTools = connection.prepare(`
    DELETE FROM ticket_work_events AS e WHERE e.ticket_id = ? AND e.id BETWEEN ? AND ? AND ${kind} IN ('tool.started', 'tool.output')
      AND NOT EXISTS (SELECT 1 FROM ticket_attempts a WHERE a.ticket_id = e.ticket_id AND a.attempt = e.attempt AND a.last_seq = e.seq)
  `);
  const shortenTools = connection.prepare(`
    UPDATE ticket_work_events AS e SET event = json_set(e.event, '$.output', NULL)
    WHERE e.ticket_id = ? AND e.id BETWEEN ? AND ? AND ${kind} = 'tool.finished' AND json_extract(e.event, '$.output') IS NOT NULL
  `);
  const oldCommands = connection.prepare(`
    SELECT c.rowid AS position, c.id, coalesce((SELECT sum(octet_length(o.data)) FROM command_output o WHERE o.command_id = c.id), 0) AS size
    FROM commands c WHERE c.rowid > ? AND c.ended_at <= ? ORDER BY c.rowid LIMIT ${batchCommands}
  `);
  const outputEnds = connection.prepare("SELECT min(seq) AS first, max(seq) AS last FROM command_output WHERE command_id = ?");
  const output = connection.prepare("SELECT seq, stream, data, at FROM command_output WHERE command_id = ? AND seq > ? ORDER BY seq");
  const setOutput = connection.prepare("UPDATE command_output SET data = ? WHERE command_id = ? AND seq = ?");
  const dropOutput = connection.prepare("DELETE FROM command_output WHERE command_id = ? AND seq BETWEEN ? AND ? AND seq NOT IN (?, ?)");
  const dropSeeds = connection.prepare(`
    UPDATE brain_usage SET seed = NULL WHERE rowid IN (
      SELECT rowid FROM brain_usage WHERE seed IS NOT NULL
        AND turn NOT IN (SELECT turn FROM brain_usage GROUP BY turn ORDER BY max(at) DESC, max(rowid) DESC LIMIT ${keptSeeds})
      LIMIT ${batchChanges}
    )
  `);
  const dropPeerReceipts = connection.prepare("DELETE FROM peer_receipts WHERE received_at <= ?");
  const dropInboxKeys = connection.prepare("DELETE FROM inbox_idempotency WHERE received_at <= ?");
  const dropVectors = connection.prepare(`
    DELETE FROM routing_vectors WHERE entry IN (
      SELECT DISTINCT v.entry FROM conversations c JOIN conversation_entries e ON e.conversation_id = c.id JOIN routing_vectors v ON v.entry = e.id
      WHERE c.topic_state = 'archived' AND c.archived_at <= ? LIMIT ${batchChanges}
    )
  `);
  const complete = connection.prepare("INSERT INTO storage_upkeep VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET completed_at = excluded.completed_at");

  const atomically = (body: () => void) => {
    connection.exec("BEGIN IMMEDIATE");
    try {
      body();
      connection.exec("COMMIT");
    } catch (error) {
      connection.exec("ROLLBACK");
      throw error;
    }
  };

  const batch = <Row>(rows: Iterable<unknown>, schema: z.ZodType<Row>, size: (row: Row) => number): { readonly rows: Row[]; readonly full: boolean } => {
    const taken: Row[] = [];
    let characters = 0;
    for (const raw of rows) {
      if (taken.length >= batchRows || (taken.length >= 2 && characters >= batchCharacters)) return { rows: taken, full: true };
      const row = schema.parse(raw);
      taken.push(row);
      characters += size(row);
    }
    return { rows: taken, full: false };
  };

  const compactBatch = (ticket: number): boolean => {
    const { rows, full } = batch(events.iterate(ticket, Through.optional().parse(compactedThrough.get(ticket))?.through ?? 0, Number.MAX_SAFE_INTEGER), WorkLogRow, (row) => row.event.length);
    const last = rows.at(-1);
    if (last === undefined) return false;
    const runs: { block: string; rows: WorkLogRow[]; deltas: string[] }[] = [];
    let run: (typeof runs)[number] | undefined;
    for (const row of rows) {
      const event = TextEvent.safeParse(JSON.parse(row.event)).data;
      if (event === undefined) {
        run = undefined;
      } else if (run !== undefined && run.block === event.block && run.rows[0]?.attempt === row.attempt) {
        run.rows.push(row);
        run.deltas.push(event.delta);
      } else {
        run = { block: event.block, rows: [row], deltas: [event.delta] };
        runs.push(run);
      }
    }
    atomically(() => {
      for (const { block, rows: parts, deltas } of runs) {
        const first = parts[0];
        const end = parts.at(-1);
        if (first === undefined || end === undefined || first === end) continue;
        for (const part of parts.slice(0, -1)) dropEvent.run(part.id);
        mergeText.run(JSON.stringify({ kind: "text", block, delta: deltas.join("") }), first.at, end.received_at ?? end.at, first.first_id ?? first.id, end.id);
      }
      setCompacted.run(ticket, full && run !== undefined ? last.id - 1 : last.id);
    });
    return full;
  };

  const archiveBatch = async (ticket: number): Promise<boolean> => {
    const owner = String(ticket);
    const start = Through.parse(archivedThrough.get("ticket", owner)).through ?? 0;
    const { rows } = batch(events.iterate(ticket, start, Through.parse(compactedThrough.get(ticket)).through ?? 0), WorkLogRow, (row) => row.event.length);
    const first = rows[0];
    const last = rows.at(-1);
    if (first === undefined || last === undefined) return false;
    const attempts = rows.map((row) => row.attempt).sort((a, b) => a - b);
    const segment = await archives.write("ticket", owner, { first_id: first.id, last_id: last.id, first_attempt: attempts[0] ?? null, last_attempt: attempts.at(-1) ?? null }, rows);
    if (closed || archivable.get(clock.now() - workLogRetention, ticket) === undefined) return false;
    atomically(() => {
      archives.record("ticket", owner, segment, clock.now());
      dropTools.run(ticket, first.id, last.id);
      shortenTools.run(ticket, first.id, last.id);
    });
    return archivable.get(clock.now() - workLogRetention, ticket) !== undefined;
  };

  const archiveOutput = async (command: string): Promise<boolean> => {
    const start = Through.parse(archivedThrough.get("command", command)).through ?? 0;
    const { rows, full } = batch(output.iterate(command, start), OutputRow, (row) => row.data.length);
    const first = rows[0];
    const last = rows.at(-1);
    if (first === undefined || last === undefined) return false;
    const segment = await archives.write("command", command, { first_id: first.seq, last_id: last.seq, first_attempt: null, last_attempt: null }, rows);
    if (closed) return false;
    const text = rows.map((row) => row.data).join("");
    const ends = outputEnds.get(command);
    const opening = Number(ends?.["first"]);
    const closing = Number(ends?.["last"]);
    let tail = text.slice(-keptOutput);
    if (last.seq === closing && tail.length < keptOutput && start > 0) {
      const previous = archives.segments("command", command).at(-1);
      if (previous !== undefined) {
        const prefix = archives.read(previous).map((row) => OutputRow.parse(row).data).join("");
        tail = (prefix + tail).slice(-keptOutput);
      }
    }
    tail = tail.toWellFormed();
    atomically(() => {
      archives.record("command", command, segment, clock.now());
      dropOutput.run(command, first.seq, last.seq, opening, closing);
      const head = text.slice(0, keptOutput).toWellFormed();
      if (opening === closing) setOutput.run(`${head}\n…\n${tail}`, command, opening);
      else {
        if (first.seq === opening) setOutput.run(head, command, opening);
        if (last.seq === closing) setOutput.run(tail, command, closing);
      }
    });
    return full;
  };

  let closed = false;

  const attempt = async (what: string, body: () => boolean | Promise<boolean>): Promise<boolean> => {
    try {
      return await body();
    } catch (error) {
      report(`${what} failed: ${messageOf(error)}`);
      return false;
    }
  };

  async function* sweep(): AsyncGenerator<void, void, void> {
    for (const { id } of uncompacted.all().map((row) => Id.parse(row))) {
      while (await attempt(`Merging the streamed text of ticket ${id}`, () => compactBatch(id))) yield;
      yield;
    }
    for (const { id } of archivable.all(clock.now() - workLogRetention, null).map((row) => Id.parse(row))) {
      while (await attempt(`Archiving the work log of ticket ${id}`, () => archiveBatch(id))) yield;
      yield;
    }
    for (let position = 0; ; ) {
      const found = oldCommands.all(position, clock.now() - commandOutputRetention).map((row) => OldCommand.parse(row));
      yield;
      for (const command of found) {
        position = command.position;
        const started = Through.parse(archivedThrough.get("command", command.id)).through ?? 0;
        if (started === 0 ? command.size <= archivedOutput : output.get(command.id, started) === undefined) continue;
        while (await attempt(`Archiving the output of command ${command.id}`, () => archiveOutput(command.id))) yield;
        yield;
      }
      if (found.length < batchCommands) break;
    }
    while (Number(dropSeeds.run().changes) > 0) yield;
    dropPeerReceipts.run(clock.now() - receiptRetention);
    dropInboxKeys.run(clock.now() - receiptRetention);
    while (Number(dropVectors.run(clock.now() - routingVectorRetention).changes) > 0) yield;
    complete.run(clock.now());
    while (pragma(database, "auto_vacuum") === 2 && pragma(database, "freelist_count") > sparePages) {
      yield;
      connection.exec(`PRAGMA incremental_vacuum(${releasedPages})`);
    }
  }

  let current: AsyncGenerator<void, void, void> | undefined;
  let next = clock.now() + firstSweepDelay;
  let step: Promise<void> | undefined;

  const advance = async () => {
    current ??= sweep();
    try {
      if ((await current.next()).done !== true) return;
    } catch (error) {
      report(`Looking after the hub's storage failed: ${messageOf(error)}`);
    }
    current = undefined;
    next = clock.now() + sweepInterval;
  };

  const stop = (ticker ?? intervalTicker(500))(() => {
    if (closed || step !== undefined || (current === undefined && clock.now() < next) || !idle()) return;
    step = advance().finally(() => {
      step = undefined;
    });
  });

  return {
    sweep: async (): Promise<void> => {
      for await (const _ of sweep()) if (closed) return;
    },
    close: async (): Promise<void> => {
      closed = true;
      stop();
      await step;
    },
  };
}
