import { Conversation, ConversationDetail, ConversationList, ServerMessage, StoredWorkEvent, StreamPage, TicketDetail } from "@super-agent2/protocol";
import { z } from "zod";

export const CachedTopic = ConversationDetail.extend({ through: z.number().int().nonnegative() });
export const CachedStream = StreamPage.extend({ revision: z.number().int().nonnegative() });
export const CachedTicket = TicketDetail.extend({ events: z.array(StoredWorkEvent), before: z.number().int().positive().nullable() });
export const CachedList = z.object({ base: ConversationList, live: z.array(Conversation) });

export const snapshotTypes = ["settings", "allowance", "tickets", "waiting", "board", "memories", "schedules.changed"] as const;
export type SnapshotType = (typeof snapshotTypes)[number];
const isSnapshot = (type: unknown): boolean => snapshotTypes.some((snapshot) => snapshot === type);
export const CachedSnapshot = ServerMessage.refine((message) => isSnapshot(message.type));

export function cacheShape(): string {
  const snapshots = ServerMessage.options.filter((option) => isSnapshot(option.shape.type.value));
  return JSON.stringify([CachedTopic, CachedStream, CachedTicket, CachedList, ...snapshots].map((schema) => z.toJSONSchema(schema, { io: "input", unrepresentable: "any" })));
}
