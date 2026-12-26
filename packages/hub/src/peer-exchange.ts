import { randomUUID } from "node:crypto";
import type { ClientHttp2Session, Http2Session, ServerHttp2Stream, OutgoingHttpHeaders } from "node:http2";
import type { Readable } from "node:stream";
import { FlowDefinition, FlowId, largestMessageBytes, ProjectName, MemoryId, principleLimit, RepositoryName, Revision, sharedMemoryLimit } from "@super-agent2/protocol";
import { z } from "zod";
import { type Clock, systemClock } from "./clock.js";
import type { HubDatabase } from "./database.js";

export const peerExchangePath = "/peer/exchange";
export const peerUpdatesHeader = "x-superagent2-peer-updates";
export const peerFlowsHeader = "x-superagent2-peer-flows";
export const peerHandoffsHeader = "x-superagent2-peer-handoffs";
export const handoffIssueLimit = 20;
export const handoffNoteLimit = 4_000;
export const handoffReasonLimit = 1_000;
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
const Delivery = z.object({ id: z.uuid(), payload: Payload }).strict();
type Delivery = z.infer<typeof Delivery>;
const Exchange = z.object({ acknowledged: z.uuid().optional(), delivery: Delivery.optional() }).strict();
type Exchange = z.infer<typeof Exchange>;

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
}

const allFeatures: PeerFeatures = { updates: true, handoffs: true, flows: true };
const featureHeaders = { [peerFlowsHeader]: "1", [peerUpdatesHeader]: "1", [peerHandoffsHeader]: "1" } as const;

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
  acknowledge(target: string, id: string): void;
  receive(source: PeerSource, delivery: Delivery, apply: () => (() => void) | undefined): void;
}

export function createPeerQueue(database: HubDatabase, targets: () => readonly string[], delivered?: (target: string, payload: PeerPayload) => (() => void) | undefined, clock: Clock = systemClock): PeerQueue {
  const db = database.connection;
  const enqueue = db.prepare(`
    INSERT INTO peer_outbox (target, item, id, payload) VALUES (?, ?, ?, ?)
    ON CONFLICT (target, item) DO UPDATE SET id = excluded.id, payload = excluded.payload
  `);
  const next = db.prepare(`
    SELECT id, payload FROM peer_outbox WHERE target = ? AND (? OR item NOT LIKE 'update:%') AND (? OR item NOT LIKE 'handoff%') AND (? OR item NOT LIKE 'flow%')
    ORDER BY seq LIMIT 1
  `);
  const ack = db.prepare("DELETE FROM peer_outbox WHERE target = ? AND id = ? RETURNING payload");
  const receipt = db.prepare("INSERT OR IGNORE INTO peer_receipts (source, id, received_at) VALUES (?, ?, ?)");
  const commit = (write: () => (() => void) | undefined) => {
    db.exec("BEGIN IMMEDIATE");
    let publish;
    try {
      publish = write();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    publish?.();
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
      return row === undefined ? undefined : Delivery.parse({ id: row.id, payload: JSON.parse(String(row.payload)) });
    },
    acknowledge: (target, id) => commit(() => {
      const row = ack.get(target, id);
      return row && delivered?.(target, Payload.parse(JSON.parse(String(row.payload))));
    }),
    receive: (source, delivery, apply) => commit(() => receipt.run(source.id, delivery.id, clock.now()).changes > 0 ? apply() : undefined),
  };
}

export interface PeerExchange {
  readonly queue: PeerQueue;
  receive(source: PeerSource, payload: PeerPayload): (() => void) | undefined;
}

function receive(peer: PeerExchange, source: PeerSource, delivery: Delivery): string {
  peer.queue.receive(source, delivery, () => peer.receive(source, delivery.payload));
  return delivery.id;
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
  return { flows: headers[peerFlowsHeader] === "1", updates: headers[peerUpdatesHeader] === "1", handoffs: headers[peerHandoffsHeader] === "1" };
}

export function serveExchange(stream: ServerHttp2Stream, peer: PeerExchange, source: PeerSource, features: PeerFeatures): void {
  stream.on("error", () => stream.destroy());
  stream.setTimeout(10_000, () => stream.destroy());
  void (async () => {
    const request = await read(stream, features.flows);
    if (stream.session) peer.queue.observe(source.id, stream.session, features);
    if (stream.destroyed || stream.closed) return;
    const acknowledged = request.delivery === undefined ? undefined : receive(peer, source, request.delivery);
    if (request.acknowledged !== undefined) peer.queue.acknowledge(source.id, request.acknowledged);
    const delivery = peer.queue.next(source.id, features);
    stream.respond({ ":status": 200, ...featureHeaders });
    stream.end(JSON.stringify({ acknowledged, delivery }));
  })().catch(() => stream.destroy());
}

export function exchangeWithPeer(session: ClientHttp2Session, peer: PeerExchange, source: PeerSource): void {
  let acknowledged: string | undefined;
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
      stream.end(JSON.stringify({ acknowledged, delivery }));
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
      if (delivery !== undefined && reply.acknowledged === delivery.id) peer.queue.acknowledge(source.id, delivery.id);
      acknowledged = reply.delivery === undefined ? undefined : receive(peer, source, reply.delivery);
      const learned = (!features.flows && replyHeaders.features.flows) || (!features.updates && replyHeaders.features.updates) || (!features.handoffs && replyHeaders.features.handoffs);
      features = replyHeaders.features;
      schedule(acknowledged === undefined && delivery === undefined && !learned ? exchangeInterval : 50);
    } catch {
      schedule(exchangeInterval);
    }
  };
  session.once("close", () => { stopped = true; clearTimeout(timer); });
  schedule(0);
}
