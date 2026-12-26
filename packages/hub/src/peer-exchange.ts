import { randomUUID } from "node:crypto";
import type { ClientHttp2Session, Http2Session, ServerHttp2Stream, OutgoingHttpHeaders } from "node:http2";
import type { Readable } from "node:stream";
import { FlowDefinition, FlowId, largestMessageBytes, ProjectName, MemoryId, principleLimit, RepositoryName, Revision, sharedMemoryLimit } from "@super-agent2/protocol";
import { text } from "@super-agent2/catalog";
import { z } from "zod";
import { type Clock, systemClock } from "./clock.js";
import { holdsCredential } from "./credentials.js";
import type { HubDatabase } from "./database.js";

export const peerExchangePath = "/peer/exchange";
export const peerUpdatesHeader = "x-superagent2-peer-updates";
export const peerFlowsHeader = "x-superagent2-peer-flows";
export const peerHandoffsHeader = "x-superagent2-peer-handoffs";
export const peerRefusalsHeader = "x-superagent2-peer-refusals";
export const handoffIssueLimit = 20;
export const handoffNoteLimit = 4_000;
export const handoffReasonLimit = 1_000;
export const refusalLimit = 1_000;
export const sharedUpdateRepository = "novan-xu/super-agent2";
const payloadLimit = 32_768;
const exchangeInterval = 2_000;

const Payload = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("flow-pull") }),
  z.strictObject({ kind: z.literal("flow-unlink"), flow: FlowId, generation: z.number().int().positive() }),
  z.strictObject({
    kind: z.literal("flow-copy"), flow: FlowId, generation: z.number().int().positive(), revision: z.number().int().positive(),
    seen: z.number().int().nonnegative(), project: ProjectName.nullable(), definition: FlowDefinition,
  }),
  z.object({ kind: z.literal("remember"), item: MemoryId, text: z.string().trim().min(1).max(sharedMemoryLimit) }).strict(),
  z.object({ kind: z.literal("forget"), item: MemoryId }).strict(),
  z.object({ kind: z.literal("principle"), text: z.string().trim().min(1).max(principleLimit) }).strict(),
  z.object({ kind: z.literal("update"), repository: z.literal(sharedUpdateRepository), commit: Revision }).strict(),
  z.object({
    kind: z.literal("handoff"), handoff: z.uuid(), repository: RepositoryName,
    issues: z.array(z.number().int().positive()).min(1).max(handoffIssueLimit), note: z.string().trim().min(1).max(handoffNoteLimit),
  }).strict(),
  z.object({ kind: z.literal("handoff-reply"), handoff: z.uuid(), accepted: z.boolean(), reason: z.string().max(handoffReasonLimit).optional() }).strict(),
]);
export type PeerPayload = z.infer<typeof Payload>;
const Delivery = z.object({ id: z.uuid(), payload: z.unknown() });
const Exchange = z.object({ acknowledged: z.uuid().optional(), refusal: z.string().max(refusalLimit).optional(), delivery: Delivery.optional() });
type Exchange = z.infer<typeof Exchange>;

export interface Delivery {
  readonly id: string;
  readonly payload: PeerPayload;
}

export interface Refusal {
  readonly refused: string;
}

export type PeerOutcome = (() => void) | Refusal | undefined;

export interface PeerQueueHooks {
  readonly clock?: Clock;
  readonly delivered?: (target: string, payload: PeerPayload) => (() => void) | undefined;
  readonly refused?: (target: string, payload: PeerPayload, reason: string) => (() => void) | undefined;
  readonly report?: (line: string) => void;
  readonly secrets?: () => readonly string[];
}

export interface PeerSource {
  readonly id: string;
  readonly name: string;
}

export function nasPeer(hub: string, clientId: string): PeerSource {
  return { id: JSON.stringify([new URL(hub).origin, clientId]), name: "NAS" };
}

export interface PeerFeatures {
  readonly updates: boolean;
  readonly handoffs: boolean;
  readonly flows?: boolean;
  readonly refusals?: boolean;
}

const allFeatures: PeerFeatures = { updates: true, handoffs: true, flows: true };
const featureHeaders = { [peerFlowsHeader]: "1", [peerUpdatesHeader]: "1", [peerHandoffsHeader]: "1", [peerRefusalsHeader]: "1" } as const;
const transientSqlite = new Set([5, 6, 7, 8, 10, 13, 14]);

function transient(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === "number" && transientSqlite.has(code & 0xff);
}

function unreadable(error: z.ZodError): string {
  const details = error.issues.slice(0, 3).map((issue) => `${issue.path.join(".") || "message"}: ${issue.message}`);
  return text("peer.refused.unreadable", { detail: details.join("; ") });
}

function kindOf(payload: unknown): string {
  const kind = (payload as { kind?: unknown } | null)?.kind;
  return typeof kind === "string" ? kind.slice(0, 40) : "unknown";
}

function itemOf(payload: PeerPayload): string {
  switch (payload.kind) {
    case "flow-pull": return "flow-pull";
    case "flow-copy":
    case "flow-unlink": return `flow:${payload.flow}`;
    case "principle": return randomUUID();
    case "update": return `update:${payload.commit}`;
    case "handoff": return `handoff:${payload.handoff}`;
    case "handoff-reply": return `handoff-reply:${payload.handoff}`;
    default: return String(payload.item);
  }
}

export interface PeerQueue {
  readonly available: () => boolean;
  status(target: string): "offline" | "online" | "unsupported";
  observe(target: string, session: Http2Session, features: PeerFeatures): void;
  enqueue(payload: PeerPayload, target?: string): boolean;
  next(target: string, features?: PeerFeatures): Delivery | undefined;
  acknowledge(target: string, id: string, refusal?: string): void;
  receive(source: PeerSource, delivery: { readonly id: string; readonly payload?: unknown }, apply: (payload: PeerPayload) => PeerOutcome): string | undefined;
}

export function createPeerQueue(database: HubDatabase, targets: () => readonly string[], hooks: PeerQueueHooks = {}): PeerQueue {
  const db = database.connection;
  const clock = hooks.clock ?? systemClock;
  const enqueue = db.prepare(`
    INSERT INTO peer_outbox (target, item, id, payload) VALUES (?, ?, ?, ?)
    ON CONFLICT (target, item) DO UPDATE SET id = excluded.id, payload = excluded.payload
  `);
  const next = db.prepare(`
    SELECT id, payload FROM peer_outbox WHERE target = ? AND (? OR item NOT LIKE 'update:%') AND (? OR item NOT LIKE 'handoff%') AND (? OR item NOT LIKE 'flow%')
    ORDER BY item LIKE 'update:%' DESC, seq LIMIT 1
  `);
  const ack = db.prepare("DELETE FROM peer_outbox WHERE target = ? AND id = ? RETURNING payload");
  const receiptOf = db.prepare("SELECT refusal FROM peer_receipts WHERE source = ? AND id = ?");
  const receipt = db.prepare("INSERT INTO peer_receipts (source, id, received_at) VALUES (?, ?, ?)");
  const refuseReceipt = db.prepare("UPDATE peer_receipts SET refusal = ? WHERE source = ? AND id = ?");
  const transaction = <T>(write: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = write();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  };
  const report = hooks.report ?? (() => undefined);
  const clean = (reason: string): string => {
    const line = reason.replace(/\s+/gu, " ").trim();
    return holdsCredential(line, hooks.secrets?.() ?? []) ? text("peer.refused.hidden") : line.slice(0, refusalLimit);
  };
  const sessions = new Map<string, { session: Http2Session; supported: boolean }>();
  return {
    status: (target) => {
      const entry = sessions.get(target);
      return entry === undefined || entry.session.closed || entry.session.destroyed ? "offline" : entry.supported ? "online" : "unsupported";
    },
    observe: (target, session, features) => {
      if (sessions.get(target)?.session !== session) session.once("close", () => {
        if (sessions.get(target)?.session === session) sessions.delete(target);
      });
      sessions.set(target, { session, supported: features.flows === true });
    },
    available: () => targets().length > 0,
    enqueue: (payload, target) => {
      const item = itemOf(payload);
      const encoded = JSON.stringify(Payload.parse(payload));
      const chosen = targets().filter((known) => target === undefined || known === target);
      for (const known of chosen) enqueue.run(known, item, randomUUID(), encoded);
      return chosen.length > 0;
    },
    next: (target, features = allFeatures) => {
      const row = next.get(target, features.updates ? 1 : 0, features.handoffs ? 1 : 0, features.flows ? 1 : 0);
      return row === undefined ? undefined : { id: String(row.id), payload: JSON.parse(String(row.payload)) as PeerPayload };
    },
    acknowledge: (target, id, refusal) => {
      const publish = transaction(() => {
        const row = ack.get(target, id);
        if (!row) return undefined;
        const payload = JSON.parse(String(row.payload)) as PeerPayload;
        if (refusal === undefined) return hooks.delivered?.(target, payload);
        const reason = clean(refusal);
        report(`Paired installations: the other side refused a ${kindOf(payload)} message: ${reason}`);
        return hooks.refused?.(target, payload, reason);
      });
      publish?.();
    },
    receive: (source, delivery, apply) => {
      const known = receiptOf.get(source.id, delivery.id);
      if (known !== undefined) return typeof known.refusal === "string" ? known.refusal : undefined;
      const parsed = Payload.safeParse(delivery.payload);
      let refusal: string | undefined;
      let publish: (() => void) | undefined;
      if (parsed.success) {
        try {
          transaction(() => {
            receipt.run(source.id, delivery.id, clock.now());
            const outcome = apply(parsed.data);
            if (typeof outcome === "function") publish = outcome;
            else if (outcome !== undefined) {
              refusal = clean(outcome.refused);
              refuseReceipt.run(refusal, source.id, delivery.id);
            }
          });
        } catch (error) {
          if (transient(error)) throw error;
          refusal = clean(text("peer.refused.failed", { detail: error instanceof Error ? error.message : String(error) }));
          publish = undefined;
          transaction(() => {
            receipt.run(source.id, delivery.id, clock.now());
            refuseReceipt.run(refusal!, source.id, delivery.id);
          });
        }
      } else {
        refusal = clean(unreadable(parsed.error));
        transaction(() => {
          receipt.run(source.id, delivery.id, clock.now());
          refuseReceipt.run(refusal!, source.id, delivery.id);
        });
      }
      if (refusal !== undefined) report(`Paired installations: skipped a ${kindOf(delivery.payload)} message from ${source.name}: ${refusal}`);
      publish?.();
      return refusal;
    },
  };
}

export interface PeerExchange {
  readonly queue: PeerQueue;
  receive(source: PeerSource, payload: PeerPayload): PeerOutcome;
}

interface Receipt {
  readonly id: string;
  readonly refusal: string | undefined;
}

function receive(peer: PeerExchange, source: PeerSource, delivery: { readonly id: string; readonly payload?: unknown }): Receipt {
  return { id: delivery.id, refusal: peer.queue.receive(source, delivery, (payload) => peer.receive(source, payload)) };
}

async function read(stream: Readable, flows?: boolean): Promise<Exchange> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > (flows ? largestMessageBytes + payloadLimit : payloadLimit)) throw new Error("Peer exchange exceeds its size limit");
    chunks.push(chunk);
  }
  return Exchange.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

export function peerFeatures(headers: Readonly<Record<string, unknown>>): PeerFeatures {
  return {
    flows: headers[peerFlowsHeader] === "1", updates: headers[peerUpdatesHeader] === "1", handoffs: headers[peerHandoffsHeader] === "1",
    refusals: headers[peerRefusalsHeader] === "1",
  };
}

export function serveExchange(stream: ServerHttp2Stream, peer: PeerExchange, source: PeerSource, features: PeerFeatures): void {
  stream.on("error", () => stream.destroy());
  stream.setTimeout(10_000, () => stream.destroy());
  void (async () => {
    const request = await read(stream, features.flows);
    if (stream.session) peer.queue.observe(source.id, stream.session, features);
    if (stream.destroyed || stream.closed) return;
    const receipt = request.delivery === undefined ? undefined : receive(peer, source, request.delivery);
    if (request.acknowledged !== undefined) peer.queue.acknowledge(source.id, request.acknowledged, request.refusal);
    const delivery = peer.queue.next(source.id, features);
    stream.respond({ ":status": 200, ...featureHeaders });
    stream.end(JSON.stringify({ acknowledged: receipt?.id, refusal: features.refusals ? receipt?.refusal : undefined, delivery }));
  })().catch(() => stream.destroy());
}

export function exchangeWithPeer(session: ClientHttp2Session, peer: PeerExchange, source: PeerSource): void {
  let received: Receipt | undefined;
  let features: PeerFeatures = { updates: false, handoffs: false };
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const schedule = (delay: number) => {
    if (!stopped) timer = setTimeout(poll, delay).unref();
  };
  const poll = async () => {
    if (session.destroyed || session.closed) return;
    try {
      const delivery = peer.queue.next(source.id, features);
      const headers: OutgoingHttpHeaders = { ":method": "POST", ":path": peerExchangePath, ...featureHeaders };
      const stream = session.request(headers);
      stream.setTimeout(10_000, () => stream.destroy());
      const response = new Promise<{ status: number; features: PeerFeatures }>((resolve, reject) => {
        stream.once("response", (headers) => resolve({ status: headers[":status"] ?? 500, features: peerFeatures(headers) }));
        stream.once("error", reject);
        stream.once("close", () => reject(new Error("Peer exchange closed")));
      });
      stream.end(JSON.stringify({ acknowledged: received?.id, refusal: features.refusals ? received?.refusal : undefined, delivery }));
      const replyHeaders = await response;
      const status = replyHeaders.status;
      if (status !== 200) {
        stream.resume();
        if (status !== 404) schedule(exchangeInterval);
        return;
      }
      const reply = await read(stream, replyHeaders.features.flows);
      peer.queue.observe(source.id, session, replyHeaders.features);
      if (stopped) return;
      if (delivery !== undefined && reply.acknowledged === delivery.id) peer.queue.acknowledge(source.id, delivery.id, reply.refusal);
      received = reply.delivery === undefined ? undefined : receive(peer, source, reply.delivery);
      const learned = (!features.flows && replyHeaders.features.flows) || (!features.updates && replyHeaders.features.updates) || (!features.handoffs && replyHeaders.features.handoffs);
      features = replyHeaders.features;
      schedule(received === undefined && delivery === undefined && !learned ? exchangeInterval : 50);
    } catch {
      schedule(exchangeInterval);
    }
  };
  session.once("close", () => { stopped = true; clearTimeout(timer); });
  schedule(0);
}
