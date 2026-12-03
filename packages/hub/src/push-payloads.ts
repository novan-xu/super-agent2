import { text } from "@super-agent2/catalog";
import { type Conversation, pagePath, type PushPayload, type Ticket, ticketAddress, type TopicScope } from "@super-agent2/protocol";
import type { TicketEnd } from "./tickets.js";

type Topic = Pick<Conversation, "id" | "repository" | "needsRepository">;

function scopeOf(topic: Topic): TopicScope {
  if (topic.repository !== null) return { kind: "repository", repository: topic.repository };
  return topic.needsRepository === true ? { kind: "code" } : { kind: "daily" };
}

export function topicAddress(topic: Topic, entry: string): string {
  return pagePath({ view: "conversations", conversation: topic.id, scope: scopeOf(topic), entry });
}

export function ticketPayload(ticket: Pick<Ticket, "id" | "code" | "title">, end: TicketEnd): PushPayload {
  return {
    title: text("push.ticket.title", { ticket: ticket.code }),
    body: text(`push.ticket.${end}`, { title: ticket.title.zh }),
    url: ticketAddress(ticket.id),
    tag: `ticket:${ticket.id}`,
  };
}

export function questionPayload(prompt: string, topic: Topic, entry: string): PushPayload {
  return { title: text("push.question.title"), body: prompt, url: topicAddress(topic, entry), tag: `question:${entry}` };
}

export function lightPayload(ticket: Pick<Ticket, "id" | "title">, body: string, url: string): PushPayload {
  return { title: ticket.title.zh, body, url, tag: `light:${ticket.id}` };
}

export function schedulePayload(title: string, body: string, topic: Topic, entry: string, run: string): PushPayload {
  return { title, body, url: topicAddress(topic, entry), tag: `schedule:${run}` };
}

export function flowRunPayload(title: string, body: string, flow: string, ticket: number): PushPayload {
  return { title, body, url: pagePath({ view: "flows", flow }), tag: `flow-run:${ticket}` };
}
