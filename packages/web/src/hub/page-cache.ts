import { type Conversation, type ConversationDetail, type ConversationList, protocolVersion, type ServerMessage } from "@super-agent2/protocol";
import { z } from "zod";
import { type ConversationState, openWindow, trimConversation } from "../live/conversation.js";
import { type DetailState, openDetail, receiveDetail, receiveWorkPage, trimDetail } from "../live/detail.js";
import { overlayConversations } from "../live/list.js";
import { type TopicStreamState, trimStream } from "../live/topic-stream.js";
import type { Answer } from "./api.js";
import { CachedList, CachedSnapshot, CachedStream, CachedTicket, CachedTopic, type SnapshotType, snapshotTypes } from "./cache-shape.js";
import { absentStore, type CacheStore } from "./cache-store.js";

export const cacheVersion = `${protocolVersion}.${import.meta.env["VITE_CACHE_SHAPE"] ?? "source"}`;
export const cacheLimits = { topic: 50, stream: 10, ticket: 30 } as const;
type Kind = keyof typeof cacheLimits;

export interface ListState {
  readonly base: ConversationList;
  readonly rows: readonly Conversation[];
}

export interface PageCacheOptions {
  readonly store?: CacheStore;
  readonly scope?: string;
  readonly version?: string;
  readonly schedule?: (run: () => void, delay: number) => () => void;
}

interface Codec<T> {
  encode(value: T): unknown;
  decode(raw: unknown): T | undefined;
}

type Slot = { readonly raw: unknown } | { readonly value: unknown };

const Envelope = z.object({ version: z.string(), value: z.unknown() });
const Order = z.array(z.string());
const listKey = "list";
const orderKey = "order";
const flushDelay = 2_000;
const urgentCounts: Readonly<Record<Kind, number>> = { topic: 4, stream: 3, ticket: 2 };
const openedFirst = 5;
const largestPrefetches = 3;

const keyOf = (kind: Kind, id: string | number): string => `${kind}/${id}`;
const kindOf = (key: string): Kind | undefined => (Object.keys(cacheLimits) as Kind[]).find((kind) => key.startsWith(`${kind}/`));
export const topicKey = (id: string): string => keyOf("topic", id);
export const ticketKey = (id: number): string => keyOf("ticket", id);
const snapshotKey = (type: SnapshotType): string => `snapshot/${type}`;

const topicCodec: Codec<ConversationState> = {
  encode: (state) => {
    const { conversation, turns, entries, pending, before, revision, through } = trimConversation(state);
    return { conversation, turns, entries, pending, before, revision, through };
  },
  decode: (raw) => {
    const found = CachedTopic.safeParse(raw);
    return found.success ? { ...openWindow(found.data), through: found.data.through } : undefined;
  },
};

const streamCodec: Codec<TopicStreamState> = {
  encode: (state) => {
    const { entries, turns, before, revision } = trimStream(state);
    return { entries, turns, before, revision };
  },
  decode: (raw) => {
    const found = CachedStream.safeParse(raw);
    return found.success ? { ...found.data, loading: false } : undefined;
  },
};

const ticketCodec: Codec<DetailState> = {
  encode: (state) => {
    const { ticket, moves, attempts, rounds, switches, revision, log, before } = trimDetail(state);
    return { ticket, moves, attempts, rounds, switches, revision, events: log.events, before };
  },
  decode: (raw) => {
    const found = CachedTicket.safeParse(raw);
    if (!found.success) return undefined;
    const { events, before, ...detail } = found.data;
    return receiveWorkPage(receiveDetail(openDetail(detail.ticket.id), detail), { events, before });
  },
};

const listCodec: Codec<ListState> = {
  encode: ({ base, rows }) => {
    const known = new Set(base.conversations);
    return { base, live: rows.filter((row) => !known.has(row)) };
  },
  decode: (raw) => {
    const found = CachedList.safeParse(raw);
    return found.success ? { base: found.data.base, rows: overlayConversations(found.data.base.conversations, found.data.live) } : undefined;
  },
};

const snapshotCodec: Codec<ServerMessage> = { encode: (message) => message, decode: (raw) => CachedSnapshot.safeParse(raw).data };

function codecOf(key: string): { encode(value: never): unknown; decode(raw: unknown): unknown } {
  switch (kindOf(key)) {
    case "topic":
      return topicCodec;
    case "stream":
      return streamCodec;
    case "ticket":
      return ticketCodec;
    case undefined:
      return key === listKey ? listCodec : snapshotCodec;
  }
}

export class PageCache {
  private readonly slots = new Map<string, Slot>();
  private readonly dirty = new Set<string>();
  private readonly removed = new Set<string>();
  private readonly fetching = new Set<string>();
  private readonly store: CacheStore;
  private readonly prefix: string;
  private readonly version: string;
  private order: readonly string[] = [];
  private epoch = 0;
  private paused = false;
  private cancelFlush: (() => void) | undefined;
  private writing: Promise<void> = Promise.resolve();
  private loading: { readonly ready: Promise<void>; readonly complete: Promise<void> } | undefined;
  private settled = true;

  constructor(private readonly options: PageCacheOptions = {}) {
    this.store = options.store ?? absentStore;
    this.prefix = `${options.scope ?? ""}\n`;
    this.version = options.version ?? cacheVersion;
  }

  load(urgent: readonly string[] = []): Promise<void> {
    if (this.loading === undefined) {
      this.settled = false;
      const epoch = this.epoch;
      const ready = this.readFirst(urgent, epoch).catch(() => undefined);
      const complete = ready.then(() => this.readRest(epoch)).catch(() => undefined).then(() => { this.settled = true; });
      this.loading = { ready, complete };
    }
    return this.loading.ready;
  }

  whenLoaded(run: () => void): void {
    if (this.settled || this.loading === undefined) return;
    void this.loading.ready.then(run);
    void this.loading.complete.then(run);
  }

  list(): ListState | undefined {
    return this.read<ListState>(listKey);
  }

  setList(list: ListState): void {
    this.write(listKey, list);
  }

  snapshots(): readonly ServerMessage[] {
    return snapshotTypes.flatMap((type) => this.read<ServerMessage>(snapshotKey(type)) ?? []);
  }

  setSnapshot(message: Extract<ServerMessage, { readonly type: SnapshotType }>): void {
    this.write(snapshotKey(message.type), message);
  }

  topic(id: string): ConversationState | undefined {
    return this.read<ConversationState>(topicKey(id));
  }

  setTopic(state: ConversationState): void {
    this.writeRecent("topic", state.id, state);
  }

  stream(key: string): TopicStreamState | undefined {
    return this.read<TopicStreamState>(keyOf("stream", key));
  }

  setStream(key: string, state: TopicStreamState): void {
    this.writeRecent("stream", key, state);
  }

  ticket(id: number): DetailState | undefined {
    return this.read<DetailState>(ticketKey(id));
  }

  setTicket(state: DetailState): void {
    this.writeRecent("ticket", state.id, state);
  }

  dropTopics(ids: readonly string[]): void {
    for (const id of ids) this.drop(topicKey(id));
  }

  async prefetchTopic(id: string, fetch: () => Promise<Answer<ConversationDetail>>): Promise<ConversationState | undefined> {
    if (this.fetching.has(id) || this.fetching.size >= largestPrefetches) return undefined;
    this.fetching.add(id);
    const before = this.slots.get(topicKey(id));
    const epoch = this.epoch;
    try {
      const answer = await fetch();
      if (!answer.ok || answer.value.conversation.id !== id || epoch !== this.epoch || this.slots.get(topicKey(id)) !== before) return undefined;
      const state = openWindow(answer.value);
      this.writeRecent("topic", id, state, true);
      return state;
    } finally {
      this.fetching.delete(id);
    }
  }

  clear(): Promise<void> {
    this.epoch += 1;
    this.cancelFlush?.();
    this.cancelFlush = undefined;
    this.slots.clear();
    this.dirty.clear();
    this.removed.clear();
    this.order = [];
    this.writing = this.writing.then(() => this.store.clear());
    const cleared = this.writing;
    this.writing = cleared.catch(() => undefined);
    return cleared;
  }

  suspend(): Promise<void> {
    this.paused = true;
    return this.clear();
  }

  resume(): void {
    this.paused = false;
  }

  flush(): Promise<void> {
    this.cancelFlush?.();
    this.cancelFlush = undefined;
    if (this.dirty.size === 0 && this.removed.size === 0) return this.writing;
    const records = new Map<string, unknown>([[this.prefix + orderKey, this.sealed(this.order)]]);
    for (const key of this.dirty) {
      const slot = this.slots.get(key);
      if (slot !== undefined && "value" in slot) records.set(this.prefix + key, this.sealed(codecOf(key).encode(slot.value as never)));
    }
    const removed = [...this.removed].map((key) => this.prefix + key);
    this.dirty.clear();
    this.removed.clear();
    this.writing = this.writing.then(() => this.store.write(records, removed)).catch(() => undefined);
    return this.writing;
  }

  private sealed(value: unknown): { readonly version: string; readonly value: unknown } {
    return { version: this.version, value };
  }

  private opened(raw: unknown): unknown {
    const envelope = Envelope.safeParse(raw);
    return envelope.success && envelope.data.version === this.version ? envelope.data.value : undefined;
  }

  private async readKeys(keys: readonly string[], epoch: number): Promise<void> {
    const wanted = [...new Set(keys)].filter((key) => !this.slots.has(key));
    const found = await this.store.get(wanted.map((key) => this.prefix + key));
    if (epoch !== this.epoch) return;
    wanted.forEach((key, index) => {
      const raw = this.opened(found[index]);
      if (raw !== undefined && !this.slots.has(key) && !this.removed.has(key)) this.slots.set(key, { raw });
    });
  }

  private async readFirst(urgent: readonly string[], epoch: number): Promise<void> {
    const [stored] = await this.store.get([this.prefix + orderKey]);
    if (epoch !== this.epoch) return;
    const order = Order.safeParse(this.opened(stored)).data ?? [];
    this.order = this.bounded([...new Set([...this.order, ...order])]);
    const counts = { ...urgentCounts };
    const recent = this.order.filter((key) => {
      const kind = kindOf(key);
      if (kind === undefined || counts[kind] === 0) return false;
      counts[kind] -= 1;
      return true;
    });
    const known = new Set(this.order);
    await this.readKeys([listKey, ...snapshotTypes.map(snapshotKey), ...recent, ...urgent.filter((key) => known.has(key))], epoch);
  }

  private async readRest(epoch: number): Promise<void> {
    await this.readKeys(this.order, epoch);
    const stored = await this.store.keys(this.prefix);
    if (epoch !== this.epoch) return;
    const kept = new Set([...this.order, orderKey, listKey, ...snapshotTypes.map(snapshotKey)]);
    for (const stale of stored) {
      const key = stale.slice(this.prefix.length);
      if (!kept.has(key)) this.removed.add(key);
    }
    this.order = this.order.filter((key) => this.slots.has(key));
    if (this.removed.size > 0) this.schedule();
  }

  private read<T>(key: string): T | undefined {
    const slot = this.slots.get(key);
    if (slot === undefined) return undefined;
    if ("value" in slot) return slot.value as T;
    const value = codecOf(key).decode(slot.raw);
    if (value === undefined) {
      this.drop(key);
      return undefined;
    }
    this.slots.set(key, { value });
    return value as T;
  }

  private write(key: string, value: unknown): void {
    if (this.paused) return;
    this.slots.set(key, { value });
    this.removed.delete(key);
    this.dirty.add(key);
    this.schedule();
  }

  private writeRecent(kind: Kind, id: string | number, value: unknown, prefetched = false): void {
    if (this.paused) return;
    const key = keyOf(kind, id);
    if (!prefetched) this.order = [key, ...this.order.filter((other) => other !== key)];
    else if (!this.order.includes(key)) this.order = [...this.order.slice(0, openedFirst), key, ...this.order.slice(openedFirst)];
    this.write(key, value);
    const order = this.bounded(this.order);
    const kept = new Set(order);
    for (const other of this.order) if (!kept.has(other)) this.drop(other);
    this.order = order;
  }

  private bounded(order: readonly string[]): readonly string[] {
    const counts: Record<Kind, number> = { ...cacheLimits };
    return order.filter((key) => {
      const kind = kindOf(key);
      if (kind === undefined || counts[kind] === 0) return false;
      counts[kind] -= 1;
      return true;
    });
  }

  private drop(key: string): void {
    this.slots.delete(key);
    this.dirty.delete(key);
    this.order = this.order.filter((other) => other !== key);
    this.removed.add(key);
    this.schedule();
  }

  private schedule(): void {
    if (this.cancelFlush !== undefined || this.options.schedule === undefined) return;
    this.cancelFlush = this.options.schedule(() => {
      this.cancelFlush = undefined;
      void this.flush();
    }, flushDelay);
  }
}
