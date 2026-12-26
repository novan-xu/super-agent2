import { z } from "zod";
import type { HubDatabase } from "./database.js";
import { type ArchiveSegment, createLogArchives } from "./log-archives.js";

export const WorkLogRow = z.object({
  id: z.number().int(),
  ticket_id: z.number().int(),
  attempt: z.number().int(),
  seq: z.number().int(),
  at: z.number().int(),
  event: z.string(),
  received_at: z.number().int().nullable(),
  first_id: z.number().int().nullable(),
});
export type WorkLogRow = z.infer<typeof WorkLogRow>;

export function createWorkLog(database: HubDatabase, log: (line: string) => void) {
  const { connection } = database;
  const archives = createLogArchives(database);
  const before = connection.prepare("SELECT * FROM ticket_work_events WHERE ticket_id = ? AND id < ? AND id > ? ORDER BY id DESC LIMIT ?");
  const after = connection.prepare("SELECT * FROM ticket_work_events WHERE ticket_id = ? AND id > ? ORDER BY id LIMIT ?");
  const between = connection.prepare("SELECT * FROM ticket_work_events WHERE ticket_id = ? AND id BETWEEN ? AND ? ORDER BY id");
  const latest = connection.prepare("SELECT * FROM ticket_work_events WHERE ticket_id = ? AND attempt = ? AND id > ? ORDER BY id DESC LIMIT ?");

  const segmentRows = (ticket: number, segment: ArchiveSegment): WorkLogRow[] => {
    try {
      return archives.read(segment).map((row) => WorkLogRow.parse(row));
    } catch (error) {
      log(`The archived work log of ticket ${ticket} could not be read, so only its shortened form is shown: ${error instanceof Error ? error.message : String(error)}`);
      return between.all(ticket, segment.first_id, segment.last_id).map((row) => WorkLogRow.parse(row));
    }
  };

  return {
    *before(ticket: number, cursor: number, limit: number): Generator<WorkLogRow> {
      const segments = archives.segments("ticket", String(ticket)).reverse();
      for (const row of before.iterate(ticket, cursor, segments[0]?.last_id ?? 0, limit)) {
        yield WorkLogRow.parse(row);
        if (--limit === 0) return;
      }
      for (const segment of segments) {
        if (segment.first_id >= cursor) continue;
        for (const row of segmentRows(ticket, segment).reverse()) {
          if (row.id >= cursor) continue;
          yield row;
          if (--limit === 0) return;
        }
      }
    },
    page: (ticket: number, start: number, limit: number): WorkLogRow[] => {
      const rows: WorkLogRow[] = [];
      let through = start;
      for (const segment of archives.segments("ticket", String(ticket))) {
        if (segment.last_id <= start) continue;
        if (rows.length >= limit) break;
        for (const row of segmentRows(ticket, segment)) if (row.id > start) rows.push(row);
        through = segment.last_id;
      }
      if (rows.length < limit) rows.push(...after.all(ticket, through, limit - rows.length).map((row) => WorkLogRow.parse(row)));
      return rows.slice(0, limit);
    },
    recent: (ticket: number, attempt: number, limit: number): WorkLogRow[] => {
      const segments = archives.segments("ticket", String(ticket)).reverse();
      let rows = latest.all(ticket, attempt, segments[0]?.last_id ?? 0, limit).map((row) => WorkLogRow.parse(row)).reverse();
      for (const segment of segments) {
        if (rows.length >= limit) break;
        if (attempt < (segment.first_attempt ?? attempt) || attempt > (segment.last_attempt ?? attempt)) continue;
        rows = [...segmentRows(ticket, segment).filter((row) => row.attempt === attempt), ...rows];
      }
      return rows.slice(-limit);
    },
  };
}
