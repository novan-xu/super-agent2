import { type AdoptionCounts, type AdoptionPlan, type Attachment, type DeliveredFile, type GeneratedText, parseAdoptionDecision, type StoredWorkEvent, type ToolState, type WorkFailure, type WorkSender } from "@super-agent2/protocol";

export type LogItem =
  | { readonly kind: "text"; readonly key: string; readonly at: number; readonly text: string }
  | {
      readonly kind: "tool";
      readonly key: string;
      readonly at: number;
      readonly name: string;
      readonly input: string;
      readonly state: ToolState;
    }
  | { readonly kind: "message"; readonly key: string; readonly at: number; readonly from: WorkSender; readonly text: string; readonly attachments: readonly Attachment[]; readonly waiting: boolean }
  | { readonly kind: "finished"; readonly key: string; readonly at: number; readonly pullRequest: number; readonly url: string; readonly report: GeneratedText }
  | {
      readonly kind: "delivered";
      readonly key: string;
      readonly at: number;
      readonly failed: boolean;
      readonly text: string | null;
      readonly files: readonly Pick<DeliveredFile, "name" | "size">[];
      readonly report: GeneratedText;
    }
  | {
      readonly kind: "adoption";
      readonly key: string;
      readonly at: number;
      readonly id: string;
      readonly counts: AdoptionCounts;
      readonly plan: AdoptionPlan;
      readonly decision: "approved" | "rejected" | null;
      readonly comment: string;
    }
  | { readonly kind: "failed"; readonly key: string; readonly at: number; readonly failure: WorkFailure; readonly reason: string }
  | { readonly kind: "stopped"; readonly key: string; readonly at: number; readonly saved: boolean }
  | { readonly kind: "cleanup"; readonly key: string; readonly at: number; readonly state: "failed" | "reused" | "removed"; readonly path: string; readonly reason: string };

export interface AttemptLog {
  readonly attempt: number;
  readonly first: number;
  readonly items: readonly LogItem[];
  readonly ended: boolean;
}

export interface WorkLog {
  readonly ticket: number;
  readonly events: readonly StoredWorkEvent[];
  readonly attempts: readonly AttemptLog[];
}

export function emptyLog(ticket: number): WorkLog {
  return { ticket, events: [], attempts: [] };
}

export function lastEventId(log: WorkLog): number {
  return log.events.at(-1)?.id ?? 0;
}

function hasEvent(events: readonly StoredWorkEvent[], incoming: StoredWorkEvent): boolean {
  const { id } = incoming;
  let low = 0;
  let high = events.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const found = events[middle];
    if (found === undefined) return false;
    if (found.id === id) return (found.from ?? found.id) <= (incoming.from ?? id);
    if (found.id < id) {
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return (events[low]?.from ?? Infinity) <= id;
}

interface Draft {
  readonly items: LogItem[];
  readonly places: Map<string, number>;
  changed: boolean;
  ended: boolean;
}

function draftOf(items: readonly LogItem[], ended: boolean): Draft {
  return { items: [...items], places: new Map(items.map((item, index) => [item.key, index])), changed: false, ended };
}

function found<K extends LogItem["kind"]>(draft: Draft, key: string, kind: K): Extract<LogItem, { readonly kind: K }> | undefined {
  const item = draft.items[draft.places.get(key) ?? -1];
  return item?.kind === kind ? item as Extract<LogItem, { readonly kind: K }> : undefined;
}

function put(draft: Draft, item: LogItem): void {
  const place = draft.places.get(item.key) ?? draft.items.length;
  draft.places.set(item.key, place);
  draft.items[place] = item;
  draft.changed = true;
}

const endings = new Set(["finished", "delivered", "failed", "stopped", "settled"]);

function apply(draft: Draft, stored: StoredWorkEvent): void {
  const { event, attempt, at } = stored;
  if (!draft.ended && endings.has(event.kind)) {
    draft.ended = true;
    draft.changed = true;
  }
  switch (event.kind) {
    case "question":
      put(draft, { kind: "text", key: `${attempt}:question:${event.id}`, at, text: event.text });
      return;
    case "text": {
      const key = `${attempt}:text:${event.block}`;
      const before = found(draft, key, "text");
      put(draft, before === undefined ? { kind: "text", key, at, text: event.delta } : { ...before, text: before.text + event.delta });
      return;
    }
    case "tool.started": {
      const key = `${attempt}:tool:${event.call}`;
      const before = found(draft, key, "tool");
      put(draft, { kind: "tool", key, at: before?.at ?? at, name: event.name, input: event.input, state: before?.state ?? "running" });
      return;
    }
    case "tool.finished": {
      const key = `${attempt}:tool:${event.call}`;
      const before = found(draft, key, "tool");
      put(draft, { kind: "tool", key, at: before?.at ?? at, name: before?.name ?? "", input: before?.input ?? "", state: event.ok ? "done" : "failed" });
      return;
    }
    case "adoption.plan":
      put(draft, { kind: "adoption", key: `${attempt}:adoption:${event.id}`, at, id: event.id, counts: event.counts, plan: event.plan, decision: null, comment: "" });
      return;
    case "message": {
      const decision = event.from === "owner" ? parseAdoptionDecision(event.text) : undefined;
      const plan = decision === undefined ? undefined : found(draft, `${attempt}:adoption:${decision.id}`, "adoption");
      if (decision !== undefined && plan !== undefined) {
        put(draft, { ...plan, decision: decision.approved ? "approved" : "rejected", comment: decision.comment });
        return;
      }
      const key = `${attempt}:message:${event.id}`;
      const before = found(draft, key, "message");
      const waiting = event.waiting === true;
      put(draft, before === undefined ? { kind: "message", key, at, from: event.from, text: event.text, attachments: event.attachments ?? [], waiting } : { ...before, waiting });
      return;
    }
    case "finished":
      put(draft, { kind: "finished", key: `${attempt}:end:${stored.seq}`, at, pullRequest: event.pullRequest, url: event.url, report: event.report });
      return;
    case "delivered":
      put(draft, { kind: "delivered", key: `${attempt}:end:${stored.seq}`, at, failed: event.outcome === "failed", text: event.text, files: event.files.map((file) => ({ name: file.name, size: file.size })), report: event.report });
      return;
    case "failed":
      put(draft, { kind: "failed", key: `${attempt}:end:${stored.seq}`, at, failure: event.failure, reason: event.reason });
      return;
    case "stopped":
      put(draft, { kind: "stopped", key: `${attempt}:end:${stored.seq}`, at, saved: event.saved });
      return;
    case "cleanup":
    case "phase": {
      if (event.kind === "phase" && event.phase !== "removed") return;
      const key = `${attempt}:cleanup`;
      const before = found(draft, key, "cleanup");
      if (event.kind === "cleanup" && (before !== undefined || event.state === "failed")) {
        put(draft, { kind: "cleanup", key, at, state: event.state, path: event.path, reason: event.reason });
      } else if (event.kind === "phase" && before !== undefined) {
        put(draft, { ...before, at, state: "removed" });
      }
      return;
    }
    default:
      return;
  }
}

function sameItem(before: LogItem, item: LogItem): boolean {
  const values = new Map<string, unknown>(Object.entries(before));
  return Object.entries(item).every(([name, value]) => (typeof value === "object" && value !== null) || value === values.get(name));
}

function keepItems(before: readonly LogItem[], items: readonly LogItem[]): LogItem[] {
  const known = new Map(before.map((item) => [item.key, item]));
  return items.map((item) => {
    const held = known.get(item.key);
    return held !== undefined && sameItem(held, item) ? held : item;
  });
}

function foldAttempt(current: AttemptLog | undefined, attempt: number, events: readonly StoredWorkEvent[], rebuild: boolean): AttemptLog {
  const draft = rebuild || current === undefined ? draftOf([], false) : draftOf(current.items, current.ended);
  for (const event of events) apply(draft, event);
  if (current !== undefined && !rebuild && !draft.changed) return current;
  const items = rebuild && current !== undefined ? keepItems(current.items, draft.items) : draft.items;
  const first = rebuild || current === undefined ? events[0]?.at ?? 0 : current.first;
  return { attempt, first, items, ended: draft.ended };
}

function mergeRanges(known: readonly StoredWorkEvent[], fresh: readonly StoredWorkEvent[]): StoredWorkEvent[] {
  const combined = [...known, ...fresh].sort((a, b) => b.id - a.id || (a.from ?? a.id) - (b.from ?? b.id));
  const kept: StoredWorkEvent[] = [];
  let before = Infinity;
  for (const event of combined) {
    if (event.id >= before) continue;
    kept.push(event);
    before = event.from ?? event.id;
  }
  return kept.reverse();
}

export function receiveWork(log: WorkLog, incoming: readonly StoredWorkEvent[]): WorkLog {
  const fresh: StoredWorkEvent[] = [];
  const seen = new Set<number>();
  for (const event of incoming) {
    if (event.ticket !== log.ticket || seen.has(event.id) || hasEvent(log.events, event)) {
      continue;
    }
    seen.add(event.id);
    fresh.push(event);
  }
  if (fresh.length === 0) {
    return log;
  }
  fresh.sort((a, b) => a.id - b.id);
  const last = lastEventId(log);
  const rebuild = fresh.some((event) => (event.from ?? event.id) <= last);
  const events = rebuild ? mergeRanges(log.events, fresh) : [...log.events, ...fresh];
  const attempts = new Map(log.attempts.map((attempt) => [attempt.attempt, attempt]));
  for (const attempt of new Set(fresh.map((event) => event.attempt))) {
    const own = (rebuild ? events : fresh).filter((event) => event.attempt === attempt);
    attempts.set(attempt, foldAttempt(attempts.get(attempt), attempt, own, rebuild));
  }
  if (attempts.size > 1 && (rebuild || fresh.some(({ event }) => event.kind === "message"))) {
    const latest = new Map<string, number>();
    for (const { event, attempt } of rebuild ? events : fresh) {
      if (event.kind === "message") latest.set(event.id, Math.max(attempt, latest.get(event.id) ?? 0));
    }
    for (const [attempt, entry] of attempts) {
      const items = entry.items.filter((item) => item.kind !== "message" || !item.waiting || (latest.get(item.key.slice(`${attempt}:message:`.length)) ?? 0) <= attempt);
      if (items.length !== entry.items.length) attempts.set(attempt, { ...entry, items });
    }
  }
  return { ticket: log.ticket, events, attempts: [...attempts.values()].sort((a, b) => a.attempt - b.attempt) };
}
