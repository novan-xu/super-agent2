import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { gunzipSync, gzip } from "node:zlib";
import { z } from "zod";
import type { HubDatabase } from "./database.js";

export type ArchiveSource = "ticket" | "command";

const Segment = z.object({
  first_id: z.number().int(),
  last_id: z.number().int(),
  first_attempt: z.number().int().nullable(),
  last_attempt: z.number().int().nullable(),
  file: z.string(),
  rows: z.number().int(),
  sha256: z.string(),
});
export type ArchiveSegment = z.infer<typeof Segment>;

const compress = promisify(gzip);

export function archiveFolder(dataDir: string): string {
  return join(dataDir, "archive");
}

function linesOf(packed: Buffer, expected: Pick<ArchiveSegment, "file" | "rows" | "sha256">): string[] {
  const body = gunzipSync(packed);
  if (createHash("sha256").update(body).digest("hex") !== expected.sha256) {
    throw new Error(`The log archive ${expected.file} does not match its checksum`);
  }
  const lines = body.toString("utf8").split("\n").slice(0, -1);
  if (lines.length !== expected.rows) {
    throw new Error(`The log archive ${expected.file} holds ${lines.length} rows instead of ${expected.rows}`);
  }
  return lines;
}

async function syncFolder(folder: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await open(folder, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export function createLogArchives({ connection, dataDir }: HubDatabase) {
  const folder = archiveFolder(dataDir);
  const selectSegments = connection.prepare("SELECT * FROM log_archives WHERE source = ? AND owner = ? ORDER BY last_id");
  const insertSegment = connection.prepare(`
    INSERT INTO log_archives (source, owner, first_id, last_id, first_attempt, last_attempt, file, rows, sha256, archived_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const syncArchive = async (path: string): Promise<void> => {
    for (const directory of [dirname(path), dirname(dirname(path)), folder, dirname(folder)]) await syncFolder(directory);
  };

  const intact = async (path: string, segment: ArchiveSegment): Promise<boolean> => {
    try {
      linesOf(await readFile(path), segment);
      return true;
    } catch {
      return false;
    }
  };

  return {
    segments: (source: ArchiveSource, owner: string): ArchiveSegment[] => selectSegments.all(source, owner).map((row) => Segment.parse(row)),
    read: (segment: ArchiveSegment): unknown[] => linesOf(readFileSync(join(folder, segment.file)), segment).map((line) => JSON.parse(line) as unknown),
    write: async (
      source: ArchiveSource,
      owner: string,
      range: Pick<ArchiveSegment, "first_id" | "last_id" | "first_attempt" | "last_attempt">,
      rows: readonly unknown[],
    ): Promise<ArchiveSegment> => {
      const body = Buffer.from(rows.map((row) => `${JSON.stringify(row)}\n`).join(""), "utf8");
      const sha256 = createHash("sha256").update(body).digest("hex");
      const file = `${source}s/${owner}/${range.first_id}-${range.last_id}-${sha256.slice(0, 16)}.jsonl.gz`;
      const segment: ArchiveSegment = { ...range, file, rows: rows.length, sha256 };
      const path = join(folder, file);
      if (await intact(path, segment)) {
        await syncArchive(path);
        return segment;
      }
      await mkdir(dirname(path), { recursive: true });
      const partial = `${path}.partial`;
      const handle = await open(partial, "w");
      try {
        await handle.writeFile(await compress(body));
        await handle.sync();
      } finally {
        await handle.close();
      }
      linesOf(await readFile(partial), segment);
      await rename(partial, path);
      await syncArchive(path);
      return segment;
    },
    record: (source: ArchiveSource, owner: string, segment: ArchiveSegment, at: number): void => {
      insertSegment.run(source, owner, segment.first_id, segment.last_id, segment.first_attempt, segment.last_attempt, segment.file, segment.rows, segment.sha256, at);
    },
  };
}
export type LogArchives = ReturnType<typeof createLogArchives>;
