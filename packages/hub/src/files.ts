import { closeSync, createReadStream, existsSync, mkdirSync, openSync, rmSync, statSync, truncateSync, writeSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { DeliveredFile } from "@super-agent2/protocol";
import { z } from "zod";
import type { HubDatabase } from "./database.js";

export interface StoredFile {
  readonly name: string;
  readonly size: number;
  readonly mediaType: string;
  open(range?: { start: number; end: number }): Readable;
}

interface TicketFileDetails extends Omit<StoredFile, "open"> {
  readonly attempt: number | null;
}

export interface StoredTicketFile extends StoredFile, TicketFileDetails {
  readonly source: string | Buffer;
}

export interface TicketFiles {
  staged(ticket: number, attempt: number, part: number): number;
  stagedPath(ticket: number, attempt: number, part: number): string;
  append(ticket: number, attempt: number, part: number, offset: number, data: Buffer): number;
  keep(ticket: number, attempt: number, files: readonly DeliveredFile[]): void;
  drop(ticket: number, attempt: number): void;
  list(ticket: number, offset?: number, limit?: number): TicketFileDetails[];
  count(ticket: number): number;
  get(ticket: number, name: string): StoredTicketFile | undefined;
}

const ListRow = z.object({
  name: z.string(),
  size: z.number().int(),
  media_type: z.string(),
  attempt: z.number().int().nullable(),
});

const FileRow = ListRow.extend({
  data: z.instanceof(Uint8Array).nullable(),
  part: z.number().int().nullable(),
});

export function ticketFilesFolder(dataDir: string): string {
  return join(dataDir, "files");
}

export function createTicketFiles(database: HubDatabase, folder: string = ticketFilesFolder(database.dataDir)): TicketFiles {
  const { connection } = database;
  const replace = connection.prepare(
    "INSERT INTO ticket_files (ticket_id, name, size, media_type, data, attempt, part) VALUES (?, ?, ?, ?, NULL, ?, ?) ON CONFLICT (ticket_id, name) DO UPDATE SET size = excluded.size, media_type = excluded.media_type, data = NULL, attempt = excluded.attempt, part = excluded.part",
  );
  const selectList = connection.prepare("SELECT name, size, media_type, attempt FROM ticket_files WHERE ticket_id = ? ORDER BY name LIMIT ? OFFSET ?");
  const countFiles = connection.prepare("SELECT count(*) AS total FROM ticket_files WHERE ticket_id = ?");
  const selectFile = connection.prepare("SELECT name, size, media_type, data, attempt, part FROM ticket_files WHERE ticket_id = ? AND name = ?");
  const attemptFolder = (ticket: number, attempt: number) => join(folder, `t${ticket}`, `a${attempt}`);
  const partPath = (ticket: number, attempt: number, part: number) => join(attemptFolder(ticket, attempt), String(part));

  const staged = (ticket: number, attempt: number, part: number): number => {
    const path = partPath(ticket, attempt, part);
    return existsSync(path) ? statSync(path).size : 0;
  };

  return {
    staged,
    stagedPath: partPath,
    append: (ticket, attempt, part, offset, data) => {
      mkdirSync(attemptFolder(ticket, attempt), { recursive: true });
      const path = partPath(ticket, attempt, part);
      const size = staged(ticket, attempt, part);
      if (offset > size) {
        return size;
      }
      if (offset < size) {
        truncateSync(path, offset);
      }
      const handle = openSync(path, "a");
      try {
        let written = 0;
        while (written < data.length) {
          written += writeSync(handle, data, written, data.length - written);
        }
      } finally {
        closeSync(handle);
      }
      return offset + data.length;
    },
    keep: (ticket, attempt, files) => {
      files.forEach((file, part) => {
        replace.run(ticket, file.name, file.size, file.mediaType, attempt, part);
      });
    },
    drop: (ticket, attempt) => {
      rmSync(attemptFolder(ticket, attempt), { recursive: true, force: true });
    },
    list: (ticket, offset = 0, limit = -1) => selectList.all(ticket, limit, offset).map((row) => {
      const { name, size, media_type: mediaType, attempt } = ListRow.parse(row);
      return { name, size, mediaType, attempt };
    }),
    count: (ticket) => Number(countFiles.get(ticket)?.["total"]),
    get: (ticket, givenName) => {
      const row = selectFile.get(ticket, givenName);
      if (row === undefined) {
        return undefined;
      }
      const { name, media_type: mediaType, data, attempt, part } = FileRow.parse(row);
      if (data !== null) {
        const source = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        return { name, size: source.length, mediaType, attempt, source, open: (range) => Readable.from([source.subarray(range?.start ?? 0, range === undefined ? undefined : range.end + 1)]) };
      }
      if (attempt === null || part === null) {
        return undefined;
      }
      const path = partPath(ticket, attempt, part);
      if (!existsSync(path)) {
        return undefined;
      }
      return { name, size: statSync(path).size, mediaType, attempt, source: path, open: (range) => createReadStream(path, range) };
    },
  };
}
