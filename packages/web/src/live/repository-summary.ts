import { type Conversation, type Ticket, ticketProject, topicInScope } from "@super-agent2/protocol";
import { workbenchScope } from "./topic-scope.js";
import type { WaitingState } from "./waiting.js";
import type { Project } from "./workspace-links.js";

export interface RepositorySummary {
  readonly unread: number;
  readonly working: boolean;
  readonly waiting: boolean;
  readonly tickets: number;
  readonly latest: Conversation | undefined;
}

export const isWaiting = (topic: Conversation, awaiting: ReadonlySet<string>) =>
  awaiting.has(topic.id) || topic.preview?.awaitingAnswer === true || (topic.pendingQuestions?.length ?? 0) > 0;

export function activityOf(topic: Conversation): number {
  return topic.preview?.at ?? topic.updatedAt;
}

function projectIs(project: Project, owner: string | null): boolean {
  return project === undefined || (project?.toLowerCase() ?? null) === (owner?.toLowerCase() ?? null);
}

function ticketIn(project: Project, ticket: Ticket): boolean {
  return projectIs(project, ticketProject(ticket));
}

export function awaitingTopics(waiting: WaitingState): ReadonlySet<string> {
  return new Set(waiting.cards.flatMap((card) => card.kind !== "hold" && card.ticket.conversation !== null ? [card.ticket.conversation] : []));
}

export function openTickets(tickets: readonly Ticket[], waiting: WaitingState): readonly Ticket[] {
  const all = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  for (const card of waiting.cards) if (card.kind !== "hold") all.set(card.ticket.id, card.ticket);
  return [...all.values()];
}

export function summarize(project: Project, topics: readonly Conversation[], tickets: readonly Ticket[], waiting: WaitingState,
  awaiting: ReadonlySet<string>, unread: (topic: Conversation) => number): RepositorySummary {
  const scope = workbenchScope(project);
  const own = topics.filter((topic) => topic.mergedInto === undefined && topic.topicState !== "archived" && topicInScope(topic, scope));
  const work = tickets.filter((ticket) => ticketIn(project, ticket));
  const latest = own.reduce<Conversation | undefined>((best, topic) => best === undefined || activityOf(topic) > activityOf(best) ? topic : best, undefined);
  return {
    unread: own.reduce((sum, topic) => sum + unread(topic), 0),
    working: own.some((topic) => topic.state === "working") || work.some((ticket) => ticket.state !== "pending"),
    waiting: own.some((topic) => isWaiting(topic, awaiting))
      || work.some((ticket) => waiting.cards.some((card) => card.kind !== "hold" && card.ticket.id === ticket.id))
      || waiting.cards.some((card) => card.kind === "hold" && projectIs(project, card.project)),
    tickets: work.length,
    latest,
  };
}
