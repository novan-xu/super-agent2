import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, linkSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AttachmentId, SendId, type Attachment, type DeliveredFile } from "@super-agent2/protocol";
import { z } from "zod";
import { createAttachmentStore, type AttachmentStore } from "./attachments.js";
import { serveAttachments } from "./attachments-api.js";
import type { HubDatabase } from "./database.js";

export const transferFileBytes = 100 * 1024 * 1024;
export const transferFileCount = 30;
export const TransferPost = z.object({ id: SendId.optional(), text: z.string(), device: z.enum(["phone", "desktop"]), files: z.array(AttachmentId).max(transferFileCount) });
const row = z.object({ seq: z.number(), text: z.string(), device: z.enum(["phone", "desktop"]), created_at: z.number(), title: z.string().nullable() });
const fileRow = z.object({ file: z.string() });
const sentRow = z.object({ seq: z.number(), text: z.string() });
const stores = new WeakMap<HubDatabase, ReturnType<typeof createAttachmentStore>>();

export function transferStore(database: HubDatabase) {
  let store = stores.get(database);
  if (store === undefined) {
    store = createAttachmentStore(database, { now: () => Date.now() }, join(database.dataDir, "transfer"), "transfer_files");
    stores.set(database, store);
  }
  return store;
}

function filesFor(database: HubDatabase, seq: number) {
  const store = transferStore(database);
  return database.connection.prepare("SELECT file FROM transfer_entry_files WHERE entry = ? ORDER BY rowid").all(seq)
    .map((file) => store.get(fileRow.parse(file).file)).filter((file) => file !== undefined);
}

export function transferUploadAllowed({ connection }: HubDatabase, id: string): 404 | 409 | 200 {
  if (connection.prepare("SELECT 1 FROM inbox_transfer_files WHERE file = ?").get(id) !== undefined) return 404;
  return connection.prepare("SELECT 1 FROM transfer_entry_files WHERE file = ?").get(id) === undefined ? 200 : 409;
}

function repeatedTransfer(database: HubDatabase, id: string, data: z.infer<typeof TransferPost>) {
  const found = database.connection.prepare("SELECT seq, text FROM transfer_entries WHERE send_id = ?").get(id);
  if (found === undefined) return undefined;
  const { seq, text } = sentRow.parse(found);
  const files = database.connection.prepare("SELECT file FROM transfer_entry_files WHERE entry = ? ORDER BY rowid").all(seq).map((file) => fileRow.parse(file).file);
  const same = text === data.text && files.length === data.files.length && files.every((file, index) => file === data.files[index]);
  return same ? { status: 201, body: { ok: true, entry: seq } } : { status: 409, body: { error: "conflict" } };
}

function writeTransfer(database: HubDatabase, data: z.infer<typeof TransferPost>) {
  const { connection } = database;
  const store = transferStore(database);
  if ((data.text.length === 0 && data.files.length === 0) || new Set(data.files).size !== data.files.length) return { status: 400, body: { error: "bad_request" } };
  if (data.files.some((id) => store.writing(id) || !store.complete(id) || transferUploadAllowed(database, id) !== 200)) return { status: 409, body: { error: "conflict" } };
  const seq = Number(connection.prepare("INSERT INTO transfer_entries (text, device, created_at, send_id) VALUES (?, ?, ?, ?)").run(data.text, data.device, Date.now(), data.id ?? null).lastInsertRowid);
  for (const id of data.files) connection.prepare("INSERT INTO transfer_entry_files (entry, file) VALUES (?, ?)").run(seq, id);
  return { status: 201, body: { ok: true, entry: seq } };
}

export function publishTransfer(database: HubDatabase, data: z.infer<typeof TransferPost>, changed: () => void) {
  const { connection } = database;
  connection.exec("BEGIN IMMEDIATE");
  let result: ReturnType<typeof writeTransfer>;
  try {
    const repeated = data.id === undefined ? undefined : repeatedTransfer(database, data.id, data);
    if (repeated !== undefined) {
      connection.exec("COMMIT");
      return repeated;
    }
    result = writeTransfer(database, data);
    connection.exec("COMMIT");
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
  if (result.status === 201) changed();
  return result;
}

export function publishAttachmentTransfer(database: HubDatabase, attachments: AttachmentStore, input: { text: string; attachments: string[] }, changed: () => void) {
  if (new Set(input.attachments).size !== input.attachments.length) return { status: 400, body: { error: "bad_request" } };
  const chosen = attachments.choose(input.attachments);
  if (!chosen.ok) return { status: 404, body: { error: "not_found", reason: chosen.reason } };
  if (chosen.attachments.some((file) => file.size > transferFileBytes)) return { status: 400, body: { error: "too_large" } };
  const store = transferStore(database);
  const { connection } = database;
  const staged: string[] = [];
  connection.exec("BEGIN IMMEDIATE");
  let result: ReturnType<typeof writeTransfer>;
  try {
    for (const file of chosen.attachments) {
      const { attachment } = store.create(file);
      staged.push(attachment.id);
      copyFileSync(attachments.path(file), store.path(attachment), constants.COPYFILE_FICLONE);
    }
    result = writeTransfer(database, { text: input.text, device: "desktop", files: staged });
    connection.exec(result.status === 201 ? "COMMIT" : "ROLLBACK");
  } catch (error) {
    connection.exec("ROLLBACK");
    for (const id of staged) rmSync(join(store.root, id), { recursive: true, force: true });
    throw error;
  }
  if (result.status === 201) changed();
  else for (const id of staged) rmSync(join(store.root, id), { recursive: true, force: true });
  return result;
}

export function removeTransfer(database: HubDatabase, seq: number, changed: () => void) {
  const { connection } = database;
  const files = filesFor(database, seq);
  if (connection.prepare("DELETE FROM transfer_entries WHERE seq = ?").run(seq).changes === 0) return { status: 404, body: { error: "not_found" } };
  for (const file of files) {
    connection.prepare("DELETE FROM transfer_files WHERE id = ?").run(file.id);
    rmSync(join(transferStore(database).root, file.id), { recursive: true, force: true });
  }
  changed();
  return { status: 200, body: { ok: true } };
}

export function createTaskTransfer(database: HubDatabase) {
  const store = transferStore(database);
  const insertEntry = database.connection.prepare("INSERT INTO transfer_entries (title, text, device, created_at, ticket) VALUES (?, ?, 'desktop', ?, ?)");
  const insertFile = database.connection.prepare("INSERT INTO transfer_files (id, name, size, media_type, created_at) VALUES (?, ?, ?, ?, ?)");
  const attach = database.connection.prepare("INSERT INTO transfer_entry_files (entry, file) VALUES (?, ?)");
  return (ticket: number, attempt: number, title: string, text: string, files: readonly DeliveredFile[], pathOf: (part: number) => string, now: number): void => {
    const seq = Number(insertEntry.run(title, text, now, ticket).lastInsertRowid);
    const linked: string[] = [];
    try {
      for (const [part, file] of files.entries()) {
        const id = createHash("sha256").update(`light-task:${ticket}:${attempt}:${part}`).digest("hex").slice(0, 32);
        const attachment: Attachment = { id, ...file };
        const path = store.path(attachment);
        insertFile.run(id, file.name, file.size, file.mediaType, now);
        mkdirSync(dirname(path), { recursive: true });
        if (existsSync(path)) rmSync(path);
        linkSync(pathOf(part), path);
        linked.push(dirname(path));
        attach.run(seq, id);
      }
    } catch (error) {
      for (const path of linked) rmSync(path, { recursive: true, force: true });
      throw error;
    }
  };
}

export async function serveTransfer(g: { request: IncomingMessage; response: ServerResponse; path: string; method: string; database: HubDatabase; sameOrigin: boolean; readBody: () => Promise<string | undefined> }): Promise<boolean> {
  const store = transferStore(g.database);
  const db = g.database.connection;
  const fileId = /^\/api\/transfer\/files\/([0-9a-f]{32})(?:\/|$)/.exec(g.path)?.[1];
  const availability = fileId === undefined ? 200 : transferUploadAllowed(g.database, fileId);
  if (availability === 404) return false;
  const upload = /^\/api\/transfer\/files\/([0-9a-f]{32})\/upload$/.exec(g.path);
  if (upload !== null && g.method === "PUT" && availability === 409) {
    g.request.resume();
    g.response.writeHead(409, { "content-type": "application/json" });
    g.response.end(JSON.stringify({ error: "conflict" }));
    return true;
  }
  if (g.path.startsWith("/api/transfer/files")) return serveAttachments({ ...g, store, basePath: "/api/transfer/files", maxFileBytes: transferFileBytes });
  const reply = (status: number, body: unknown) => { g.response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); g.response.end(JSON.stringify(body)); };
  if (g.path === "/api/transfer" && g.method === "GET") {
    const before = new URL(g.request.url ?? "/", "http://hub").searchParams.get("before");
    if (before !== null && !/^[1-9]\d{0,14}$/.test(before)) { reply(400, { error: "bad_request" }); return true; }
    const rows = db.prepare("SELECT seq, text, device, created_at, title FROM transfer_entries WHERE seq < ? ORDER BY seq DESC LIMIT 51").all(before === null ? Number.MAX_SAFE_INTEGER : Number(before)).map((x) => row.parse(x));
    const more = rows.length > 50;
    const items = rows.slice(0, 50).reverse().map((x) => ({ seq: x.seq, text: x.text, device: x.device, at: x.created_at, ...(x.title === null ? {} : { title: x.title }), files: filesFor(g.database, x.seq) }));
    reply(200, { items, more }); return true;
  }
  return false;
}
