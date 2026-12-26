import type { ApprovalCard, BoardBatch, Conversation, HoldCard, QuestionEntry, StartCard, StuckCard, Ticket } from "@super-agent2/protocol";
import { useEffect, useMemo, useState } from "react";
import { ticketPhase } from "./phase.js";
import { openTickets } from "./repository-summary.js";
import type { WaitingState } from "./waiting.js";

export type WaitingRow = { readonly key: string } & (
  | { readonly kind: "hold"; readonly card: HoldCard }
  | { readonly kind: "approval"; readonly card: ApprovalCard }
  | { readonly kind: "question"; readonly entry: QuestionEntry; readonly topic: Conversation }
  | { readonly kind: "stuck"; readonly card: StuckCard; readonly batch: BoardBatch | undefined }
  | { readonly kind: "check"; readonly ticket: Ticket }
  | { readonly kind: "batch"; readonly batch: BoardBatch }
  | { readonly kind: "start"; readonly card: StartCard; readonly batch: BoardBatch | undefined }
);

export function rowMark({ kind }: WaitingRow): "hold" | "approval" | "question" | "stuck" | "start" {
  return kind === "check" || kind === "batch" ? "stuck" : kind;
}

export interface WaitingSources {
  readonly waiting: WaitingState;
  readonly tickets: readonly Ticket[];
  readonly topics?: readonly Conversation[] | undefined;
  readonly batches?: readonly BoardBatch[] | undefined;
  readonly submitted?: ReadonlySet<string> | undefined;
}

function needsOwner(ticket: Ticket): boolean {
  const phase = ticketPhase(ticket);
  return phase === "stuck" || phase === "verifyFailed" || phase === "conflicted";
}

const askedAt = (row: WaitingRow) => row.kind === "question" ? row.entry.at : row.kind === "approval" ? row.card.at : 0;

export function waitingRows({ waiting, tickets, topics = [], batches = [], submitted }: WaitingSources): WaitingRow[] {
  const holds: WaitingRow[] = [];
  const asks: WaitingRow[] = [];
  const stuck: WaitingRow[] = [];
  const starts: WaitingRow[] = [];
  const all = openTickets(tickets, waiting);
  const batchOf = (code: string | undefined) => batches.find((batch) => batch.code === code);
  for (const card of waiting.cards) {
    if (card.kind === "hold") holds.push({ key: card.key, kind: "hold", card });
    else if (card.kind === "approval") asks.push({ key: card.key, kind: "approval", card });
    else if (card.kind === "stuck") stuck.push({ key: card.key, kind: "stuck", card, batch: batchOf(card.ticket.lane?.batch ?? card.ticket.closingBatch?.code) });
  }
  for (const topic of topics) {
    for (const entry of topic.pendingQuestions ?? []) {
      if (entry.answer === null && submitted?.has(entry.id) !== true) asks.push({ key: `question:${entry.id}`, kind: "question", entry, topic });
    }
  }
  asks.sort((a, b) => askedAt(b) - askedAt(a));
  const carded = new Set(waiting.cards.flatMap((card) => card.kind === "stuck" ? [card.ticket.id] : []));
  const failing = new Set<number>();
  for (const ticket of all) {
    if (!needsOwner(ticket)) continue;
    failing.add(ticket.id);
    if (!carded.has(ticket.id)) stuck.push({ key: `check:${ticket.id}`, kind: "check", ticket });
  }
  for (const batch of batches) {
    if (!batch.blocked || batch.finished) continue;
    if ([batch.closer, batch.deployment, ...batch.lanes.map((lane) => lane.id)].some((id) => id !== null && failing.has(id))) continue;
    stuck.push({ key: `batch:${batch.code}`, kind: "batch", batch });
  }
  const seen = new Set<string>();
  const startCards = waiting.cards.flatMap((card) => card.kind === "start" && card.startable ? [card] : []);
  for (const card of startCards.sort((a, b) => Number(!!b.ticket.lane) - Number(!!a.ticket.lane))) {
    const code = card.ticket.lane?.batch;
    if (code !== undefined) {
      if (seen.has(code)) continue;
      seen.add(code);
    }
    starts.push({ key: card.key, kind: "start", card, batch: batchOf(code) });
  }
  return [...holds, ...asks, ...stuck, ...starts];
}

export function waitingFlows(waiting: WaitingState): ReadonlySet<string> {
  return new Set(waiting.cards.flatMap((card) => card.kind === "approval" && card.request.type === "flow" ? [card.request.flow] : []));
}

export function useWaitingList({ waiting, tickets, topics, batches }: Omit<WaitingSources, "submitted">) {
  const [submitted, setSubmitted] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!submitted.size) return;
    const pending = new Set(topics?.flatMap((topic) => topic.pendingQuestions?.map((entry) => entry.id) ?? []));
    const retained = [...submitted].filter((id) => pending.has(id));
    if (retained.length !== submitted.size) setSubmitted(new Set(retained));
  }, [topics, submitted]);
  const rows = useMemo(() => waitingRows({ waiting, tickets, topics, batches, submitted }), [waiting, tickets, topics, batches, submitted]);
  return { rows, onSubmitted: (id: string) => setSubmitted((current) => new Set(current).add(id)) };
}
