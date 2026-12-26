import { type ApprovalCard, cardKey, type HoldCard, type StartCard, type StuckCard, type WaitingCard } from "@super-agent2/protocol";
import type { Approvals } from "./approvals.js";
import type { CommandService } from "./commands.js";
import type { ConfirmationLock } from "./lock.js";
import type { TicketService } from "./tickets.js";

export type WaitingListener = (cards: readonly WaitingCard[]) => void;

export interface Waiting {
  cards(): WaitingCard[];
  subscribe(listener: WaitingListener): () => void;
  refresh(): void;
  close(): void;
}

export interface WaitingOptions {
  readonly commands: CommandService;
  readonly lock: ConfirmationLock | undefined;
  readonly tickets?: TicketService;
  readonly project?: (command: string) => string | null;
  readonly projects?: (changed: () => void) => () => void;
  readonly starts?: () => StartCard[];
  readonly stuck?: () => StuckCard[];
  readonly approvals?: () => ApprovalCard[];
}

export function newestFirst(cards: readonly WaitingCard[]): WaitingCard[] {
  return [...cards].sort((a, b) => b.at - a.at || (a.key < b.key ? -1 : 1));
}

export function holdCards(options: WaitingOptions): HoldCard[] {
  const cards: HoldCard[] = [];
  for (const hold of options.lock?.waiting() ?? []) {
    const command = options.commands.get(hold.command);
    if (command !== undefined && command.state === "held") {
      cards.push({ kind: "hold", key: cardKey("hold", command.id), at: hold.heldAt, command, hold, project: options.project?.(command.id) ?? null });
    }
  }
  return cards;
}

export function approvalCards(tickets: TicketService, approvals: Approvals): () => ApprovalCard[] {
  let previous = new Map<number, ApprovalCard>();
  return () => {
    const cards = tickets.awaitingApproval().flatMap((ticket) => {
      const known = previous.get(ticket.id);
      if (known && known.request.id === ticket.approval?.id) return [{ ...known, ticket }];
      const found = approvals.request(ticket.id);
      return found === undefined ? [] : [{ kind: "approval" as const, key: cardKey("approval", found.request.id), at: found.at, ticket, request: found.request }];
    });
    previous = new Map(cards.map((card) => [card.ticket.id, card]));
    return cards;
  };
}

export function allCards(options: WaitingOptions): WaitingCard[] {
  return newestFirst([...holdCards(options), ...(options.approvals?.() ?? []), ...(options.stuck?.() ?? []), ...(options.starts?.() ?? [])]);
}

export function createWaiting(options: WaitingOptions): Waiting {
  const listeners = new Set<WaitingListener>();
  let current = allCards(options);
  let closed = false;
  let scheduled = false;

  const refresh = () => {
    if (closed) {
      return;
    }
    const next = allCards(options);
    if (JSON.stringify(next) === JSON.stringify(current)) {
      return;
    }
    current = next;
    for (const listener of listeners) {
      try {
        listener(next);
      } catch {
        continue;
      }
    }
  };

  const schedule = () => {
    if (scheduled) {
      return;
    }
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      refresh();
    });
  };

  const unsubscribeCommands = options.commands.subscribe((event) => {
    if (event.type !== "command" || scheduled) {
      return;
    }
    const key = cardKey("hold", event.command.id);
    if (event.command.state !== "held" && !current.some((card) => card.key === key)) {
      return;
    }
    schedule();
  });

  const unsubscribeTickets = options.starts === undefined && options.stuck === undefined && options.approvals === undefined ? () => undefined : (options.tickets?.subscribe(() => schedule()) ?? (() => undefined));

  const unsubscribeProjects = options.projects?.(() => {
    if (!scheduled && current.some((card) => card.kind === "hold")) schedule();
  }) ?? (() => undefined);

  const unsubscribe = () => {
    unsubscribeCommands();
    unsubscribeTickets();
    unsubscribeProjects();
  };

  return {
    cards: () => {
      refresh();
      return current;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    close: () => {
      closed = true;
      unsubscribe();
      listeners.clear();
    },
  };
}
