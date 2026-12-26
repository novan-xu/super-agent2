import { join } from "node:path";
import { type HistoryItem, openTicketStates, seedBoardArchiveDays, ticketReference, TopicBoardEntry, type TopicSeed, type TurnOutcome } from "@super-agent2/protocol";
import { z } from "zod";
import { databaseFileName, type HubDatabase } from "./database.js";
import { scanOffThread } from "./history-search.js";
import { historyLookupTools } from "./topic-tools.js";

const BoardRow = TopicBoardEntry.extend({ revision: z.number().int(), recent: z.number(), shell: z.number() });
const SeedTicket = z.object({ id: z.number(), code: z.string(), codeDate: z.string(), own: z.number(), state: z.string(), repository: z.string().nullable(), title: z.string() });
const HistoryRow = z.object({ id: z.string(), conversation_id: z.string(), turn_id: z.string().nullable(), stream_seq: z.number(), kind: z.string() });
const TurnId = z.object({ id: z.string() });
const TurnSummary = z.object({
  id: z.string(),
  state: z.string(),
  topic_summary: z.string().nullable(),
});

export type TicketLines = Readonly<Record<string, string>>;

export interface SeenContext {
  readonly turn: string;
  readonly entries: number;
  readonly tickets: TicketLines;
}

function headline(value: string): string {
  const line = value.split(/\r?\n/u).find((part) => part.trim() !== "")?.trim() ?? "";
  const characters = [...line];
  return characters.length > 180 ? `${characters.slice(0, 179).join("")}…` : line;
}

function itemText(item: HistoryItem): string {
  if (item.kind === "tool") {
    return `${item.name}: ${item.output || item.input}`;
  }
  return item.text || (item.kind === "owner" ? item.attachments.map((attachment) => attachment.name).join(", ") : "");
}

export function createTopicContext({ connection, dataDir }: HubDatabase, itemOf: (row: unknown) => HistoryItem, resolve: (topic: string) => string) {
  const selectBoard = connection.prepare(
    `SELECT id, title, repository, topic_state AS state, board_status AS status, merged_into AS mergedInto, board_revision AS revision,
      topic_state = 'active' OR coalesce(archived_at, 0) >= ? AS recent,
      topic_state = 'archived' AND merged_into IS NULL AND system = 0 AND code_system = 0
        AND NOT EXISTS (SELECT 1 FROM tickets WHERE conversation_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM conversation_entries WHERE conversation_id = c.id
          AND (kind IN ('owner', 'text', 'question', 'delivery') OR (kind = 'notice' AND json_extract(body, '$.source') IS NOT NULL))) AS shell
      FROM conversations AS c WHERE machine_name IS NULL AND board_revision > ? ORDER BY board_revision`,
  );
  const selectTickets = connection.prepare(
    `SELECT id, code, code_date AS codeDate, conversation_id IS ? AS own, state, coalesce(repository, project) AS repository, title_en AS title FROM tickets
      WHERE state IN (${openTicketStates.map(() => "?").join(", ")}) OR id IN (SELECT value FROM json_each(?)) ORDER BY own DESC, created_at DESC, id DESC`,
  );
  const afterTurn = "rowid > coalesce((SELECT rowid FROM turns WHERE id = ?), 0)";
  const selectTurns = connection.prepare(
    `SELECT id FROM turns WHERE conversation_id = ? AND (state <> 'running' OR ?) AND ${afterTurn}
      ORDER BY started_at DESC, rowid DESC LIMIT 50`,
  );
  const countTurns = connection.prepare(`SELECT count(*) AS count FROM turns WHERE conversation_id = ? AND (state <> 'running' OR ?) AND ${afterTurn}`);
  const selectSummaryTurns = connection.prepare(
    `SELECT id, state, topic_summary FROM turns WHERE conversation_id = ? AND state <> 'running'
      ORDER BY started_at DESC, rowid DESC LIMIT ? OFFSET ?`,
  );
  const selectUnsummarized = connection.prepare("SELECT id, state, topic_summary FROM turns WHERE conversation_id = ? AND state <> 'running' AND topic_summary IS NULL");
  const selectFirst = connection.prepare(
    "SELECT id, state, topic_summary FROM turns WHERE conversation_id = ? AND state <> 'running' ORDER BY started_at, rowid LIMIT 1",
  );
  const selectTurnInput = connection.prepare(
    "SELECT * FROM conversation_entries WHERE turn_id = ? AND (kind = 'owner' OR prompt IS NOT NULL) ORDER BY seq LIMIT 1",
  );
  const selectTurnAnswer = connection.prepare(
    "SELECT * FROM conversation_entries WHERE turn_id = ? AND kind = 'text' AND json_extract(body, '$.text') <> '' ORDER BY seq DESC LIMIT 1",
  );
  const saveTurnSummary = connection.prepare("UPDATE turns SET topic_summary = ? WHERE id = ?");
  const saveStatus = connection.prepare("UPDATE conversations SET board_status = ? WHERE id = ?");
  const selectSeedEntries = connection.prepare(
    `SELECT * FROM conversation_entries WHERE conversation_id = ? AND taken IS NOT 0 AND (hidden = 0 OR ?)
      AND ((turn_id IS NULL AND seq > ?) OR turn_id IN (SELECT value FROM json_each(?))) ORDER BY seq`,
  );
  const isMachine = connection.prepare("SELECT 1 FROM conversations WHERE machine_name IS NOT NULL AND id = ?");
  const outsideMachines = "conversation_id NOT IN (SELECT id FROM conversations WHERE machine_name IS NOT NULL)";
  const selectEntry = connection.prepare(`SELECT * FROM conversation_entries WHERE id = ? AND ${outsideMachines}`);
  const selectRecent = connection.prepare(
    `SELECT * FROM conversation_entries WHERE conversation_id = ? AND stream_seq < ? AND ${outsideMachines} ORDER BY stream_seq DESC LIMIT ?`,
  );
  const searchable = ["text", "name", "input", "output", "title.en", "title.zh", "report.en", "report.zh", "attachments"].map((field) => `coalesce(json_extract(body, '$.${field}'), '')`).join(" || char(10) || ");
  const selectMatches = `SELECT * FROM conversation_entries WHERE stream_seq < ? AND ${outsideMachines} AND (? IS NULL OR conversation_id = ?)
      AND (? IS NULL OR instr(lower(body), lower(?)) > 0 OR instr(body, '\\u') > 0)
      AND (kind <> 'tool' OR coalesce(json_extract(body, '$.name'), '') NOT IN (SELECT value FROM json_each(?)))
      AND instr(lower(${searchable}), lower(?)) > 0 ORDER BY stream_seq DESC LIMIT ?`;
  const excludedTools = JSON.stringify(historyLookupTools.flatMap((name) => [name, `mcp__hub__${name}`]));

  const turnSummary = (turn: string, outcome: string) => {
    const input = selectTurnInput.get(turn);
    const answer = selectTurnAnswer.get(turn);
    const request = input === undefined ? "" : headline(itemText(itemOf(input)));
    const reply = answer === undefined ? "" : headline(itemText(itemOf(answer)));
    const status = outcome === "completed" && reply !== "" ? reply : `Turn ${outcome}${reply === "" ? "" : `: ${reply}`}`;
    return { status, summary: request === "" ? status : `Request: ${request} — ${status}` };
  };

  const summary = (topic: string, skipRecent = 0, unseen?: number): string => {
    const rows = selectSummaryTurns.all(topic, Math.min(12, unseen ?? 12), skipRecent).map((row) => TurnSummary.parse(row));
    const first = unseen === undefined ? selectFirst.get(topic) : undefined;
    const read = ({ id, state, topic_summary }: z.infer<typeof TurnSummary>) => topic_summary ?? turnSummary(id, state).summary;
    const lines = rows.reverse().map(read);
    if (rows.length > 0 && first !== undefined) {
      const initial = TurnSummary.parse(first);
      if (rows[0]?.id !== initial.id) {
        lines.unshift(read(initial), "Earlier details are available through read_topic_history.");
      }
    }
    return lines.map((line) => `- ${line}`).join("\n");
  };

  const ticketLines = (topic: string | null, also: readonly number[] = []) => selectTickets.all(topic, ...openTicketStates, JSON.stringify(also)).map((row) => {
    const ticket = SeedTicket.parse(row);
    const { id, own, state, repository, title } = ticket;
    return { id, own: own === 1, line: `ticket ${ticketReference(ticket)} [${state}]${repository === null ? "" : ` ${repository}`} — ${title.replace(/\s+/gu, " ")}` };
  });

  const tickets = (topic: string | null, seen: TicketLines = {}): TopicSeed["tickets"] => ticketLines(topic, Object.keys(seen).map(Number))
    .filter(({ id, line }) => seen[id] !== line)
    .map(({ own, line }) => ({ own, line }));

  const boardRows = (since: number, archivedSince = 0) => selectBoard.all(archivedSince, since).map((row) => {
    const { recent, shell, revision, ...entry } = BoardRow.parse(row);
    return { entry, revision, recent: recent === 1, shell: shell === 1 };
  });

  const seedBoard = (now: number) => {
    const rows = boardRows(0, now - seedBoardArchiveDays * 24 * 60 * 60 * 1000);
    const listed = rows.filter(({ shell }) => !shell);
    const entries = listed.filter(({ recent }) => recent).map(({ entry }) => entry);
    return { entries, omitted: listed.length - entries.length, revision: rows.at(-1)?.revision };
  };

  const seed = (topic: string, exclude: ReadonlySet<string>, continuing: boolean, boardOmitted: number, seen?: SeenContext): TopicSeed => {
    const after = seen?.turn ?? null;
    const ids = selectTurns.all(topic, Number(continuing), after).map((row) => TurnId.parse(row).id).reverse();
    const count = z.object({ count: z.number() }).parse(countTurns.get(topic, Number(continuing), after)).count;
    const olderTurns = count - ids.length;
    const groups = new Map(ids.map((id) => [id, [] as HistoryItem[]]));
    let last: HistoryItem[] = groups.values().next().value ?? [];
    const loose = last;
    let inWindow = olderTurns === 0;
    for (const row of selectSeedEntries.iterate(topic, Number(seen === undefined), seen?.entries ?? 0, JSON.stringify(ids))) {
      const entry = HistoryRow.parse(row);
      if (exclude.has(entry.id)) {
        continue;
      }
      const group = entry.turn_id === null ? undefined : groups.get(entry.turn_id);
      if (group !== undefined) {
        inWindow = true;
        last = group;
      }
      if (inWindow) {
        last.push(itemOf(row));
      }
    }
    return {
      summary: olderTurns === 0 ? "" : summary(topic, ids.length - Number(continuing), seen === undefined ? undefined : olderTurns),
      olderTurns,
      turns: ids.length === 0 ? (loose.length === 0 ? [] : [loose]) : [...groups.values()],
      tickets: tickets(topic, seen?.tickets),
      boardOmitted,
    };
  };

  const references = (rows: unknown[], limit: number) => {
    const messages = rows.slice(0, limit).map((row) => {
      const entry = HistoryRow.parse(row);
      return { id: entry.id, topic: entry.conversation_id, position: entry.stream_seq, kind: entry.kind, preview: headline(itemText(itemOf(row))) };
    });
    return { messages, before: rows.length <= limit ? null : (messages.at(-1)?.position ?? null) };
  };

  return {
    board: () => boardRows(0).filter(({ shell }) => !shell).map(({ entry }) => entry),
    boardChanges: (since: number) => {
      const rows = boardRows(since);
      return { entries: rows.map(({ entry }) => entry), omitted: 0, revision: rows.at(-1)?.revision };
    },
    seedBoard,
    finish: (topic: string, turn: string, outcome: TurnOutcome) => {
      const details = turnSummary(turn, outcome);
      saveTurnSummary.run(details.summary, turn);
      saveStatus.run(details.status, topic);
    },
    seed,
    openTicketLines: (): TicketLines => Object.fromEntries(ticketLines(null).map(({ id, line }) => [id, line])),
    saveSummary: (topic: string) => {
      for (const row of selectUnsummarized.all(topic)) {
        const { id, state } = TurnSummary.parse(row);
        saveTurnSummary.run(turnSummary(id, state).summary, id);
      }
    },
    machineSummary: (topic: string) => summary(topic),
    summary: (topic: string) => isMachine.get(topic) ? "" : summary(resolve(topic)),
    tickets: (topic: string | null) => tickets(topic === null ? null : resolve(topic)),
    message: (id: string) => {
      const row = selectEntry.get(id);
      return row === undefined ? undefined : { id, item: itemOf(row) };
    },
    recent: (topic: string, before: number, limit: number) => references(selectRecent.all(resolve(topic), before, limit + 1), limit),
    search: async (query: string, topic: string | null, before: number, limit: number) => {
      const id = topic === null ? null : resolve(topic);
      const storedVerbatim = /[\u0000-\u001f"\\/]/u.test(query) ? null : query;
      const parameters = [before, id, id, storedVerbatim, storedVerbatim, excludedTools, query, limit + 1];
      return references(await scanOffThread({ filename: join(dataDir, databaseFileName), sql: selectMatches, parameters }), limit);
    },
  };
}

export type TopicContext = ReturnType<typeof createTopicContext>;
