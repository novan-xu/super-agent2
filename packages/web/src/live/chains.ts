import type { StartCard, WaitingCard } from "@super-agent2/protocol";

function byTicket(a: StartCard, b: StartCard): number {
  return a.ticket.id - b.ticket.id;
}

export function startCards(cards: readonly WaitingCard[]): StartCard[] {
  return cards.flatMap((card) => (card.kind === "start" ? [card] : [])).sort(byTicket);
}

export function startedWith(cards: readonly WaitingCard[], keys: readonly string[]): StartCard[] {
  const wanted = new Set(keys);
  return startCards(cards).filter((card) => wanted.has(card.key));
}
