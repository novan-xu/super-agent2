import { text } from "@super-agent2/catalog";
import { Attachment, ticketReference } from "@super-agent2/protocol";
import { z } from "zod";
import type { HubDatabase } from "./database.js";
import { authorizingTurns } from "./owner-confirmation.js";
import type { TicketTurn } from "./ticket-versions.js";

const QuestionRow = z.object({
  entry: z.string(), ticket: z.number(), code: z.string(), codeDate: z.string(), text: z.string(),
});
const AnswerRow = QuestionRow.extend({ owner: z.string(), body: z.string() });
const OwnerBody = z.object({ text: z.string(), attachments: z.array(Attachment).default([]) });

export function createWorkerQuestions({ connection }: HubDatabase) {
  const questions = `SELECT q.entry, t.id AS ticket, t.code, t.code_date AS codeDate, coalesce(json_extract(e.body, '$.questions[0].prompt'), json_extract(e.body, '$.text')) AS text`;
  const source = `FROM light_task_questions q
    JOIN tickets t ON t.id = q.ticket
    JOIN conversation_entries e ON e.id = q.entry
    JOIN ticket_attempts a ON a.ticket_id = t.id AND a.attempt = q.attempt
  `;
  const active = `q.answered_by IS NULL AND t.state = 'working' AND a.state IN ('preparing', 'running')
      AND q.attempt = (SELECT MAX(attempt) FROM ticket_attempts WHERE ticket_id = t.id)`;
  const forDismissal = connection.prepare(`SELECT q.ticket ${source} WHERE q.entry = ? AND ${active}`);
  const available = `${source}
    JOIN conversation_entries owner ON owner.conversation_id = e.conversation_id
    WHERE e.conversation_id = ?1 AND owner.kind = 'owner' AND owner.stream_seq > e.stream_seq
      AND json_extract(owner.body, '$.questionResponse') IS NULL AND json_extract(owner.body, '$.delegated') IS NOT 1
      AND ${active}`;
  const forMessage = connection.prepare(`${questions} ${available} AND owner.id = ? ORDER BY e.stream_seq`);
  const forTurn = connection.prepare(`${questions}, owner.id AS owner, owner.body ${available} AND owner.turn_id IN ${authorizingTurns} AND owner.taken = 1 AND t.id = ?
    ORDER BY owner.stream_seq DESC, e.stream_seq DESC LIMIT 1`);
  const card = connection.prepare(`${questions} ${available} AND q.entry = ? AND owner.id = ?`);
  const close = connection.prepare("UPDATE conversation_entries SET body = json_set(body, '$.answer', json(?)) WHERE id = ? AND kind = 'question' AND json_extract(body, '$.answer') IS NULL");
  const obsolete = connection.prepare(`SELECT q.entry FROM light_task_questions q
    JOIN conversation_entries e ON e.id = q.entry
    JOIN tickets t ON t.id = q.ticket
    JOIN ticket_attempts a ON a.ticket_id = t.id AND a.attempt = q.attempt
    WHERE q.ticket = ? AND e.kind = 'question' AND json_extract(e.body, '$.answer') IS NULL
      AND (q.answered_by IS NOT NULL OR t.state <> 'working' OR a.state NOT IN ('preparing','running')
        OR q.attempt <> (SELECT MAX(attempt) FROM ticket_attempts WHERE ticket_id = t.id))`);
  const exists = connection.prepare("SELECT 1 FROM light_task_questions WHERE entry = ?");
  const insert = connection.prepare("INSERT INTO light_task_questions (entry, ticket, attempt) VALUES (?, ?, ?)");
  const answered = connection.prepare("UPDATE light_task_questions SET answered_by = ? WHERE entry = ?");
  const answeredByWorkerMessage = connection.prepare("UPDATE light_task_questions SET answered_by = entry WHERE ticket = ? AND attempt = ? AND answered_by IS NULL");

  return {
    dismiss: (entry: string) => {
      const row = forDismissal.get(entry);
      if (row === undefined) return undefined;
      answered.run(entry, entry);
      return z.number().parse(row.ticket);
    },
    forCard: (topic: string, entry: string, owner: string) => {
      const row = QuestionRow.optional().parse(card.get(topic, entry, owner));
      if (row === undefined) return undefined;
      answered.run(owner, entry);
      return row.ticket;
    },
    settle: (ticket: number, at: number, announce: (entry: string) => void) => {
      for (const row of obsolete.all(ticket)) {
        const entry = z.string().parse(row.entry);
        close.run(JSON.stringify({ kind: "withdrawn", reason: text("question.workerFinished"), at }), entry);
        announce(entry);
      }
    },
    context: (topic: string, message: string): string => {
      const pending = forMessage.all(topic, message).map((row) => QuestionRow.parse(row));
      return pending.length === 0 ? "" : [
        "",
        "",
        "[hub] These workers asked a question in this topic. If the owner answered a question in this message, use answer_worker with its internal reference. If the owner requested a stop, use stop_ticket. Keep internal references private.",
        ...pending.map((question) => `${ticketReference(question)}: ${JSON.stringify(question.text)}`),
      ].join("\n");
    },
    ask: (ticket: number, attempt: number, id: string, write: (entry: string) => void): string | undefined => {
      const entry = `light-question-${id}`;
      if (exists.get(entry) !== undefined) return undefined;
      write(entry);
      insert.run(entry, ticket, attempt);
      return entry;
    },
    answer: (ticket: number, turn: TicketTurn) => {
      const row = AnswerRow.optional().parse(forTurn.get(turn.conversation, turn.id, ticket));
      if (row === undefined) return undefined;
      const body = OwnerBody.parse(JSON.parse(row.body));
      return { ...body, entry: row.entry, record: () => {
        answered.run(row.owner, row.entry);
        close.run(JSON.stringify({ kind: "message", text: body.text }), row.entry);
      } };
    },
    workerMessaged: (ticket: number, attempt: number) => answeredByWorkerMessage.run(ticket, attempt),
  };
}

export type WorkerQuestions = ReturnType<typeof createWorkerQuestions>;
