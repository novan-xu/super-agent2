import { text } from "@super-agent2/catalog";
import { activeWorkStates, stopOutcome, detachedReason, fetchingArticleReason, noPhoneReason, parseOfflineQueueReason, phoneBusyPrefix, loadQueueReason, phoneQueueReason, type FailedStep, type LoopFailureKind, type Ticket, ticketProject, unmetWaits, waitingBatch, type VerificationWait, type WorkFailure } from "@super-agent2/protocol";

export const ticketPhases = [
  "pending",
  "waiting",
  "pinnedWaiting",
  "beginFailed",
  "starting",
  "queued",
  "providerWaiting",
  "approval",
  "preparing",
  "running",
  "fetching",
  "unreachable",
  "failed",
  "halted",
  "verifying",
  "verifyFailed",
  "conflicted",
  "stuck",
  "merged",
  "delivered",
  "awaitingReview",
  "joined",
  "superseded",
  "stopped",
] as const;
export type TicketPhase = (typeof ticketPhases)[number];

export type Tone = "mute" | "ok" | "info" | "warn" | "bad";

export const phaseLooks: Readonly<Record<TicketPhase, { readonly tone: Tone; readonly live: boolean }>> = {
  pending: { tone: "mute", live: false },
  waiting: { tone: "mute", live: false },
  pinnedWaiting: { tone: "warn", live: false },
  beginFailed: { tone: "bad", live: false },
  starting: { tone: "mute", live: false },
  queued: { tone: "mute", live: false },
  providerWaiting: { tone: "warn", live: false },
  approval: { tone: "warn", live: false },
  preparing: { tone: "ok", live: true },
  running: { tone: "ok", live: true },
  fetching: { tone: "info", live: true },
  unreachable: { tone: "warn", live: false },
  failed: { tone: "bad", live: false },
  halted: { tone: "mute", live: false },
  verifying: { tone: "info", live: false },
  verifyFailed: { tone: "bad", live: false },
  conflicted: { tone: "warn", live: false },
  stuck: { tone: "warn", live: false },
  merged: { tone: "ok", live: false },
  delivered: { tone: "info", live: false },
  awaitingReview: { tone: "info", live: false },
  joined: { tone: "mute", live: false },
  superseded: { tone: "mute", live: false },
  stopped: { tone: "mute", live: false },
};

export function ticketPhase(ticket: Ticket): TicketPhase {
  switch (ticket.state) {
    case "verifying":
      return ticket.verification?.state === "failed" ? "verifyFailed" : ticket.verification?.state === "conflict" ? "conflicted" : "verifying";
    case "waiting":
      return ticket.startBlock?.pinned ? "pinnedWaiting" : "waiting";
    case "delivered":
      return ticket.form === "code" ? "awaitingReview" : "delivered";
    case "pending":
    case "stuck":
    case "merged":
      return ticket.state;
    case "stopped":
      return stopOutcome(ticket);
    case "working": {
      if (ticket.approval !== undefined) return "approval";
      const work = ticket.work;
      if (ticket.beginFailure !== null && work === null) {
        return "beginFailed";
      }
      if (work === null) {
        return "starting";
      }
      switch (work.state) {
        case "queued":
          return "queued";
        case "unavailable":
          return "providerWaiting";
        case "preparing":
        case "running":
          if (work.reason === fetchingArticleReason) {
            return "fetching";
          }
          if (work.unreachableSince !== null) {
            return "unreachable";
          }
          return work.state;
        case "failed":
          return "failed";
        default:
          return "halted";
      }
    }
  }
}

export type TicketProblem =
  | { readonly kind: "waits"; readonly before: readonly { readonly id: number; readonly code: string | null; readonly title: string | null; readonly state: Ticket["state"] | null }[] }
  | { readonly kind: "beginFailed"; readonly reason: string }
  | { readonly kind: "queued"; readonly machine: string; readonly reason?: string; readonly offlineSince?: number | null }
  | { readonly kind: "providerWaiting" | "pinnedWaiting" | "deploymentWaiting"; readonly reason: string }
  | { readonly kind: "unreachable"; readonly machine: string; readonly since: number }
  | { readonly kind: "failed"; readonly failure: WorkFailure; readonly reason: string }
  | { readonly kind: "stopped"; readonly reason: string }
  | { readonly kind: "verifyWaiting"; readonly wait: VerificationWait; readonly commit: string; readonly reason: string | null }
  | { readonly kind: "verifyFailed"; readonly failures: readonly FailedStep[]; readonly reason: string | null }
  | { readonly kind: "conflicted"; readonly reason: string | null }
  | { readonly kind: "stuck"; readonly round: number; readonly failure: LoopFailureKind; readonly where: string | null; readonly detail: string };

function queueReason(work: Ticket["work"]): string | null {
  if (work?.state !== "queued" || work.reason === null) return null;
  if (work.reason === noPhoneReason) return text("ticket.usbMissing");
  if (work.reason === detachedReason(work.machine)) return text("ticket.usbDetached", { machine: work.machine });
  if (work.reason.startsWith(phoneBusyPrefix)) return text("ticket.usbBusy", { ticket: work.reason.slice(phoneBusyPrefix.length) });
  for (const admission of ["battery", "travel", "local"] as const) {
    if (work.reason === phoneQueueReason(work.machine, admission)) return text(`ticket.queuedPhone.${admission}`, { machine: work.machine });
  }
  if (work.reason === loadQueueReason(work.machine)) return text("ticket.queuedForLoad", { machine: work.machine });
  return work.reason;
}

export function ticketProblem(ticket: Ticket, known: ReadonlyMap<number, Ticket>): TicketProblem | null {
  const phase = ticketPhase(ticket);
  const work = ticket.work;
  switch (phase) {
    case "waiting": {
      if (ticket.startBlock?.deployment) return { kind: "deploymentWaiting", reason: ticket.startBlock.zh };
      const before = unmetWaits(ticket, known).map((wait) => {
        const found = known.get(wait.ticket);
        const batch = waitingBatch(wait, found, ticket);
        const title = batch ? text("board.waitBatch", { batch }) : found?.title.zh ?? null;
        return { id: wait.ticket, code: found?.code ?? wait.reference?.split("-")[0] ?? null, title, state: found?.state ?? null };
      });
      if (before.length === 0 && ticket.startBlock != null) {
        return { kind: ticket.startBlock.provider ? "providerWaiting" : "beginFailed", reason: ticket.startBlock.zh };
      }
      return { kind: "waits", before };
    }
    case "pinnedWaiting":
      return { kind: "pinnedWaiting", reason: ticket.startBlock?.zh ?? "" };
    case "beginFailed":
      return { kind: "beginFailed", reason: ticket.beginFailure ?? "" };
    case "queued": {
      if (!work) return null;
      const offline = work.reason === null ? null : parseOfflineQueueReason(work.machine, work.reason);
      if (offline !== null) return { kind: "queued", machine: work.machine, offlineSince: offline.since };
      const reason = queueReason(work);
      return { kind: "queued", machine: work.machine, ...(reason === null ? {} : { reason }) };
    }
    case "providerWaiting":
      return work === null ? null : { kind: "providerWaiting", reason: work.reason ?? "" };
    case "unreachable":
      return work === null || work.unreachableSince === null ? null : { kind: "unreachable", machine: work.machine, since: work.unreachableSince };
    case "failed":
      return work === null ? null : { kind: "failed", failure: work.failure ?? "program", reason: work.reason ?? "" };
    case "stopped":
      return ticket.stopReason === null ? null : { kind: "stopped", reason: ticket.stopReason.zh };
    case "verifyFailed":
      return { kind: "verifyFailed", failures: ticket.verification?.failures ?? [], reason: ticket.verification?.reason ?? null };
    case "conflicted":
      return { kind: "conflicted", reason: ticket.verification?.reason ?? null };
    case "stuck": {
      const stuck = ticket.stuck;
      return stuck === null ? null : { kind: "stuck", round: stuck.round, failure: stuck.failure.kind, where: stuck.where === null ? null : stuck.where.zh, detail: stuck.failure.detail };
    }
    case "verifying": {
      const verification = ticket.verification;
      if (verification === null || verification.waiting === null) {
        return null;
      }
      return { kind: "verifyWaiting", wait: verification.waiting, commit: (verification.head ?? "").slice(0, 7), reason: verification.reason };
    }
    default:
      return null;
  }
}

export interface PanelOffers {
  readonly stop: boolean;
  readonly reassign: boolean;
  readonly reply: boolean;
}

export function panelOffers(ticket: Ticket): PanelOffers {
  const open = ticket.state === "waiting" || ticket.state === "working" || ticket.state === "verifying";
  const work = ticket.work;
  const reachable = work !== null && ((activeWorkStates.includes(work.state) && work.unreachableSince === null && work.reason !== fetchingArticleReason) || work.state === "unavailable");
  return { stop: open || ticket.state === "pending", reassign: open, reply: (ticket.state === "working" || ticket.state === "verifying") && reachable };
}

export interface TicketGroup {
  readonly key: string;
  readonly repository: string | null;
  readonly tickets: readonly Ticket[];
}

export function ticketGroups(open: readonly Ticket[]): TicketGroup[] {
  const groups = new Map<string, { repository: string | null; tickets: Ticket[] }>();
  for (const ticket of open) {
    if (ticket.state === "pending") {
      continue;
    }
    const repository = ticketProject(ticket);
    const key = repository === null ? "tasks" : `repository:${repository.toLowerCase()}`;
    const group = groups.get(key) ?? { repository, tickets: [] };
    group.tickets.push(ticket);
    groups.set(key, group);
  }
  return [...groups.entries()]
    .map(([key, group]) => ({ key, repository: group.repository, tickets: group.tickets }))
    .sort((a, b) => {
      if (a.repository === null || b.repository === null) {
        return a.repository === null ? (b.repository === null ? 0 : 1) : -1;
      }
      return a.repository.toLowerCase() < b.repository.toLowerCase() ? -1 : a.repository.toLowerCase() > b.repository.toLowerCase() ? 1 : 0;
    });
}

export function kindKey(ticket: Pick<Ticket, "kind" | "deploys">): "ticket.kind.deploy" | `ticket.kind.${Ticket["kind"]}` {
  return ticket.deploys ? "ticket.kind.deploy" : `ticket.kind.${ticket.kind}`;
}

export function whereOf(ticket: Ticket): { readonly machine: string; readonly engine: Ticket["engine"] } | null {
  const work = ticket.work;
  if (work !== null && ticket.state !== "waiting") {
    return { machine: work.machine, engine: work.engine };
  }
  return ticket.machine === null || ticket.engine === null ? null : { machine: ticket.machine, engine: ticket.engine };
}
