import type { StoredWorkEvent, Unchanged, WorkEventList, Ticket, TicketDetail, TicketMove, TicketRound, TicketSwitch, WorkStatus } from "@super-agent2/protocol";
import { type AttemptLog, emptyLog, receiveWork, type WorkLog } from "./work.js";

export interface DetailState {
  readonly id: number;
  readonly ticket: Ticket | null;
  readonly moves: readonly TicketMove[];
  readonly attempts: readonly WorkStatus[];
  readonly rounds: readonly TicketRound[];
  readonly switches: readonly TicketSwitch[];
  readonly missing: boolean;
  readonly read: boolean;
  readonly failed: boolean;
  readonly log: WorkLog;
  readonly paged: boolean;
  readonly before: number | null;
  readonly paging: "idle" | "loading" | "failed";
  readonly revision?: string | undefined;
  readonly stale?: true | undefined;
}

export function openDetail(id: number, ticket: Ticket | null = null): DetailState {
  const attempts = ticket === null || ticket.work === null ? [] : [ticket.work];
  return { id, ticket, moves: [], attempts, rounds: [], switches: [], missing: false, read: false, failed: false, log: emptyLog(id), paged: false, before: null, paging: "idle" };
}

function newer(before: Ticket | null, ticket: Ticket): boolean {
  return before === null || before.updatedAt <= ticket.updatedAt;
}

export function receiveDetail(state: DetailState, detail: TicketDetail): DetailState {
  if (detail.ticket.id !== state.id) {
    return state;
  }
  const ticket = newer(state.ticket, detail.ticket) ? detail.ticket : state.ticket;
  return { ...state, ticket, moves: detail.moves, attempts: detail.attempts, rounds: detail.rounds, switches: detail.switches, missing: false, read: true, failed: false, revision: detail.revision };
}

export function receiveMissing(state: DetailState): DetailState {
  return state.ticket === null ? { ...state, missing: true, failed: false } : state;
}

export function receiveFailed(state: DetailState): DetailState {
  return state.read || state.missing ? state : { ...state, failed: true };
}

export function retryDetail(state: DetailState): DetailState {
  return state.failed ? { ...state, failed: false } : state;
}

export function receiveTicketChange(state: DetailState, ticket: Ticket): DetailState {
  if (ticket.id !== state.id || !newer(state.ticket, ticket)) {
    return state;
  }
  const work = ticket.work;
  const attempts =
    work === null
      ? state.attempts
      : [...state.attempts.filter((attempt) => attempt.attempt !== work.attempt), work].sort((a, b) => a.attempt - b.attempt);
  return { ...state, ticket, attempts, missing: false };
}

export function needsMoves(state: DetailState, ticket: Ticket): boolean {
  if (ticket.id !== state.id) {
    return false;
  }
  const before = state.ticket;
  if (before !== null && (before.round !== ticket.round || before.freeRetry !== ticket.freeRetry)) {
    return true;
  }
  const work = ticket.work;
  if (work !== null) {
    const known = state.attempts.find((attempt) => attempt.attempt === work.attempt);
    if (known === undefined || (known.state !== work.state && work.state === "unavailable")) {
      return true;
    }
  }
  const last = state.moves.at(-1);
  return last === undefined ? ticket.state !== "pending" : last.to !== ticket.state;
}

export function receiveDetailWork(state: DetailState, events: readonly StoredWorkEvent[]): DetailState {
  const log = receiveWork(state.log, events);
  return log === state.log ? state : { ...state, log };
}

export function receiveWorkPage(state: DetailState, page: WorkEventList): DetailState {
  return { ...receiveDetailWork(state, page.events), paged: true, before: page.before ?? null, paging: "idle" };
}

const cachedWorkEvents = 400;

export function trimDetail(state: DetailState): DetailState {
  const cut = state.log.events.length - cachedWorkEvents;
  const first = state.log.events[cut];
  if (cut <= 0 || first === undefined) return state;
  return { ...state, log: receiveWork(emptyLog(state.id), state.log.events.slice(cut)), before: first.id };
}

export function cachedDetail(state: DetailState, ticket: Ticket | null): DetailState {
  const trimmed: DetailState = { ...trimDetail(state), paging: "idle", stale: true };
  return ticket === null ? trimmed : receiveTicketChange(trimmed, ticket);
}

export function receiveLatestWork(state: DetailState, page: WorkEventList, after: number): DetailState {
  const { stale: _, ...rest } = state;
  const joined = page.before === undefined || page.before === null || page.before <= after;
  if (joined) return receiveDetailWork(rest, page.events);
  return { ...rest, log: receiveWork(emptyLog(state.id), page.events), before: page.before ?? null };
}

export function isUnchanged<T extends object>(answer: T | Unchanged): answer is Unchanged {
  return "unchanged" in answer;
}

export function hasOlderWork(state: DetailState): boolean {
  return !state.paged || state.before !== null;
}

function olderWorkAttempt(state: DetailState, numbers: readonly number[]): number | null {
  if (!hasOlderWork(state)) return null;
  const before = state.before;
  const oldest = before === null ? undefined : state.log.events.find((event) => event.id >= before);
  if (oldest === undefined) return Math.max(...numbers);
  return oldest.seq > 1 ? oldest.attempt : Math.max(...numbers.filter((number) => number < oldest.attempt), Math.min(...numbers));
}

export type TimelineEntry =
  | { readonly kind: "filed"; readonly key: string; readonly at: number }
  | { readonly kind: "move"; readonly key: string; readonly at: number; readonly move: TicketMove }
  | { readonly kind: "switch"; readonly key: string; readonly at: number; readonly entry: TicketSwitch }
  | {
      readonly kind: "attempt";
      readonly key: string;
      readonly at: number;
      readonly number: number;
      readonly status: WorkStatus | null;
      readonly log: AttemptLog | null;
      readonly latest: boolean;
      readonly older: boolean;
      readonly round: TicketRound | null;
    };

const order: Readonly<Record<TimelineEntry["kind"], number>> = { filed: 0, move: 1, switch: 2, attempt: 3 };

export function timeline(state: DetailState): TimelineEntry[] {
  const ticket = state.ticket;
  if (ticket === null) {
    return [];
  }
  const entries: TimelineEntry[] = [{ kind: "filed", key: "filed", at: ticket.createdAt }];
  for (const move of state.moves) {
    if (move.from !== null) {
      entries.push({ kind: "move", key: `move-${move.seq}`, at: move.at, move });
    }
  }
  for (const entry of state.switches) {
    entries.push({ kind: "switch", key: `switch-${entry.seq}`, at: entry.at, entry });
  }
  const numbers = new Set<number>([...state.attempts.map((attempt) => attempt.attempt), ...state.log.attempts.map((attempt) => attempt.attempt)]);
  const latest = Math.max(0, ...numbers);
  const older = numbers.size === 0 ? null : olderWorkAttempt(state, [...numbers]);
  for (const number of numbers) {
    const status = state.attempts.find((attempt) => attempt.attempt === number) ?? null;
    const log = state.log.attempts.find((attempt) => attempt.attempt === number) ?? null;
    const at = status?.createdAt ?? log?.first ?? ticket.updatedAt;
    const round = state.rounds.find((entry) => entry.attempt === number) ?? null;
    entries.push({ kind: "attempt", key: `attempt-${number}`, at, number, status, log, latest: number === latest, older: number === older, round });
  }
  return entries.sort((a, b) => {
    if (a.at !== b.at) {
      return a.at - b.at;
    }
    if (a.kind !== b.kind) {
      return order[a.kind] - order[b.kind];
    }
    if (a.kind === "move" && b.kind === "move") {
      return a.move.seq - b.move.seq;
    }
    if (a.kind === "switch" && b.kind === "switch") {
      return a.entry.seq - b.entry.seq;
    }
    if (a.kind === "attempt" && b.kind === "attempt") {
      return a.number - b.number;
    }
    return 0;
  });
}

export type MoveLabel = "started" | "queuedBehind" | "began" | "verifying" | "returned" | "merged" | "delivered" | "stopped" | "stuck" | "resumed" | "moved";

export function moveLabel(move: TicketMove): MoveLabel {
  if (move.from === "stuck" && move.to !== "stopped") {
    return "resumed";
  }
  if (move.to === "working") {
    return move.from === "pending" ? "started" : move.from === "waiting" ? "began" : "returned";
  }
  if (move.to === "waiting") {
    return "queuedBehind";
  }
  if (move.to === "verifying" || move.to === "merged" || move.to === "delivered" || move.to === "stopped" || move.to === "stuck") {
    return move.to;
  }
  return "moved";
}

export function isWorkLive(entry: Extract<TimelineEntry, { readonly kind: "attempt" }>): boolean {
  const state = entry.status?.state;
  return entry.latest && (state === "preparing" || state === "running") && entry.status?.unreachableSince === null && entry.log?.ended !== true;
}
