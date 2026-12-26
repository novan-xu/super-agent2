import { ticketProject, ticketReference } from "@super-agent2/protocol";
import type { Ticket } from "@super-agent2/protocol";

export const rearrangePrefix = "[hub] The owner pressed Rearrange.";

export function rearrangePrompt(repository: string | null | undefined, tickets: readonly Ticket[]): string {
  const scope = repository === undefined ? "all repositories and daily work" : repository === null ? "daily work (no repository)" : `repository ${JSON.stringify(repository)}`;
  const matching = tickets.filter((ticket) => (repository === undefined || (ticketProject(ticket)?.toLowerCase() ?? null) === (repository?.toLowerCase() ?? null)));
  const snapshot = matching.map((ticket) => ({ ticket: `ticket ${ticketReference(ticket)}`, state: ticket.state, form: ticket.form, kind: ticket.kind, repository: ticketProject(ticket), batch: ticket.lane?.batch, issues: ticket.issues, after: ticket.waits.flatMap((wait) => wait.reference === undefined ? [] : [`ticket ${wait.reference.toUpperCase()}`]) }));
  return `${rearrangePrefix}\nReview every open ticket in scope: ${scope}. This snapshot may have changed; use list_tickets and read_ticket to check the latest state and dependencies before acting.\n${JSON.stringify(snapshot)}\nKeep independent issues in parallel lanes even when they edit the same files. Order work only when a lane needs another result. Remove redundant steps and avoid separate deployment tasks for batch-managed deployments. Rearrange pending chains with arrange_chains and restate defaults with choose_defaults when arrangements change. Stop redundant tickets that have started but are not running with stop_ticket, ensuring the remaining work still covers all relevant chains. Never touch a ticket whose worker is running. Never start anything yourself. Lanes joining a batch the owner already started, while its started lanes are unfinished, begin automatically after defaults. The hub places a lane in the next batch when its waits require that, and refuses an arrangement in which batches would wait for each other. Record each change with record_decision. Reply in Chinese with a short list of changes and reasons, or say that nothing needed changing.`;
}
