import { isInHistory, isDoneTicket, isOpenTicket, type Ticket, type TicketReviewCount, unsettledDecisions } from "@super-agent2/protocol";

export interface TicketsState {
  readonly known: boolean;
  readonly recent?: readonly Ticket[];
  readonly open: readonly Ticket[];
  readonly reviews: readonly TicketReviewCount[];
}

export const initialTickets: TicketsState = { known: false, open: [], reviews: [] };

function ordered(tickets: readonly Ticket[]): Ticket[] {
  const byId = new Map<number, Ticket>();
  for (const ticket of tickets) {
    const before = byId.get(ticket.id);
    if (before === undefined || before.updatedAt <= ticket.updatedAt) {
      byId.set(ticket.id, ticket);
    }
  }
  return [...byId.values()].filter((ticket) => isOpenTicket(ticket.state)).sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
}

export function toReview(ticket: Ticket): number {
  return isInHistory(ticket) ? unsettledDecisions(ticket.decisions).length : 0;
}

function withReview(reviews: readonly TicketReviewCount[], ticket: Ticket): readonly TicketReviewCount[] {
  const count = toReview(ticket);
  const before = reviews.find((entry) => entry.ticket === ticket.id);
  if ((before?.count ?? 0) === count) {
    return reviews;
  }
  const rest = reviews.filter((entry) => entry.ticket !== ticket.id);
  return count === 0 ? rest : [...rest, { ticket: ticket.id, count }].sort((a, b) => a.ticket - b.ticket);
}

export function isWorkbenchHistoryTicket(ticket: Ticket): boolean {
  return isDoneTicket(ticket.state) || (!!ticket.workstream && ticket.state === "stopped");
}

export function receiveTickets(tickets: readonly Ticket[], reviews: readonly TicketReviewCount[] = [], recent: readonly Ticket[] = []): TicketsState {
  return { known: true, open: ordered(tickets), reviews, recent: recent.filter(isWorkbenchHistoryTicket) };
}

export function receiveTicket(state: TicketsState, ticket: Ticket): TicketsState {
  const reviews = withReview(state.reviews, ticket);
  const before = state.open.find((entry) => entry.id === ticket.id);
  if (before !== undefined && before.updatedAt > ticket.updatedAt) return state;
  if (isWorkbenchHistoryTicket(ticket) && isInHistory(ticket)) {
    const previous = state.recent?.find((entry) => entry.id === ticket.id);
    if (previous === undefined && before === undefined) return reviews === state.reviews ? state : { ...state, reviews };
    if (previous !== undefined && previous.updatedAt >= ticket.updatedAt && reviews === state.reviews) return state;
    const recent = [ticket, ...(state.recent ?? []).filter((entry) => entry.id !== ticket.id)]
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0) || b.id - a.id).slice(0, 12);
    return { known: true, open: state.open.filter((entry) => entry.id !== ticket.id), reviews, recent };
  }
  if (before === undefined && !isOpenTicket(ticket.state)) {
    return reviews === state.reviews ? state : { ...state, reviews };
  }
  return { ...state, reviews, open: ordered([...state.open.filter((entry) => entry.id !== ticket.id), ticket]) };
}
