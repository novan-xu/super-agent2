import { randomUUID } from "node:crypto";
import { text } from "@super-agent2/catalog";
import type { FlowDefinition } from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { ConversationService } from "./conversations.js";
import type { HubDatabase } from "./database.js";
import type { Flows } from "./flows.js";

const noticePeriod = 24 * 60 * 60 * 1000;
const Refusal = z.object({ noticed_at: z.number().int(), repeats: z.number().int() });

interface WorkRefusalOptions {
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly flows: Flows;
  readonly conversations: ConversationService;
}

export function createRefusalNotices({ database, clock, flows, conversations }: WorkRefusalOptions) {
  const { connection } = database;
  const find = connection.prepare("SELECT noticed_at, repeats FROM work_request_refusals WHERE source = ?");
  const repeat = connection.prepare("UPDATE work_request_refusals SET repeats = repeats + 1 WHERE source = ?");
  const noticed = connection.prepare(`INSERT INTO work_request_refusals (source, noticed_at, repeats) VALUES (?, ?, 0)
    ON CONFLICT(source) DO UPDATE SET noticed_at = excluded.noticed_at, repeats = 0`);

  const listensTo = (definition: FlowDefinition | undefined, source: string): boolean =>
    definition?.graph.nodes.some((node) => node.kind === "trigger" && node.trigger.type === "service" && node.trigger.source === source) === true;
  const boundFlow = (source: string) => {
    const all = flows.list();
    return all.find((flow) => listensTo(flows.confirmed(flow.id)?.definition, source))
      ?? all.find((flow) => listensTo(flows.revision(flow.id, flow.latestRevision)?.definition, source));
  };

  return (source: string): void => {
    const now = clock.now();
    const last = Refusal.optional().parse(find.get(source));
    if (last !== undefined && now - last.noticed_at < noticePeriod) {
      repeat.run(source);
      return;
    }
    const flow = boundFlow(source);
    const notice = [
      flow === undefined ? text("workRequest.refused.unbound", { source }) : text("workRequest.refused.inactive", { source, flow: flow.title }),
      ...(last === undefined || last.repeats === 0 ? [] : [text("workRequest.refused.repeats", { count: last.repeats })]),
    ].join("");
    const topic = flow === undefined ? flows.conversation(null) : flows.topicOf(flow.id);
    const id = randomUUID();
    conversations.writePromptNotice(id, topic, notice);
    noticed.run(source, now);
    conversations.publishPromptNotice(id);
  };
}
