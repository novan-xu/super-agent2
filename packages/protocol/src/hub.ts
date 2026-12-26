import { PeerStatus } from "./peers.js";
import { z } from "zod";
import { CommandOutput, CommandUpdate, FollowCommand, UnfollowCommand } from "./commands.js";
import { BrainUpdate, ConversationUpdate, EntryDelta, EntryUpdate, MarkTopicRead, ReadStreamPage, ReadTopicPage, StreamEntryUpdate, StreamPageUpdate, TopicDetailUpdate, TopicHistoryUpdate, TopicPageUpdate, TopicResumed, ToolUpdate, TurnUpdate, UnwatchConversation, UnwatchStream, UnwatchTool, WatchConversation, WatchStream, WatchTool } from "./conversations.js";
import { ProtocolVersion } from "./version.js";
import { MemoriesUpdate } from "./memory.js";
import { AllowanceReport } from "./providers.js";
import { FlowsUpdate } from "./flows.js";
import { SchedulesUpdate } from "./schedules.js";
import { TodoChanged } from "./todos.js";
import { SettingsUpdate } from "./settings.js";
import { BoardActivity, BoardUpdate, TicketsUpdate, TicketUpdate } from "./tickets.js";
import { WaitingUpdate } from "./waiting.js";
import { UnwatchTicket, WatchTicket, WorkEventUpdate } from "./work.js";

export const PersonIdentity = z.object({
  kind: z.literal("person"),
  email: z.email(),
  subject: z.string().min(1),
});

export type PersonIdentity = z.infer<typeof PersonIdentity>;

export const ServiceIdentity = z.object({
  kind: z.literal("service"),
  clientId: z.string().min(1),
});

export type ServiceIdentity = z.infer<typeof ServiceIdentity>;

export const Identity = z.discriminatedUnion("kind", [PersonIdentity, ServiceIdentity]);

export type Identity = z.infer<typeof Identity>;

export const Health = z.object({
  status: z.enum(["ok", "unavailable"]),
  version: z.string().optional(),
});

export type Health = z.infer<typeof Health>;

export const refusalReasonLength = 500;

export const Refusal = z.object({
  error: z.enum(["forbidden", "not_found", "unsupported_media_type", "bad_request", "conflict", "refused", "unsupported", "incomplete", "unavailable", "server_error", "cloudflare", "cloudflare_refused", "release", "too_large", "invalid_flow"]),
  reason: z.string().max(refusalReasonLength).optional(),
});

const bytesPerMessageToPreventLinkStalls = 64 * 1024 * 1024;
export const largestMessageBytes = bytesPerMessageToPreventLinkStalls;

export type Refusal = z.infer<typeof Refusal>;

export const Session = z.object({
  protocol: ProtocolVersion,
  identity: Identity,
});

export type Session = z.infer<typeof Session>;

export const Hello = z.object({
  type: z.literal("hello"),
  protocol: ProtocolVersion,
  identity: Identity,
  answersPing: z.literal(true).optional(),
});

export type Hello = z.infer<typeof Hello>;

export const ServerMessage = z.discriminatedUnion("type", [
  Hello,
  z.object({ type: z.literal("peers"), peers: z.array(PeerStatus) }),
  z.object({ type: z.literal("transfer.changed") }),
  z.object({ type: z.literal("pong") }),
  CommandUpdate,
  CommandOutput,
  ConversationUpdate,
  TopicHistoryUpdate,
  TopicDetailUpdate,
  TopicResumed,
  TopicPageUpdate,
  ToolUpdate,
  TurnUpdate,
  EntryUpdate,
  EntryDelta,
  StreamEntryUpdate,
  StreamPageUpdate,
  BrainUpdate,
  WaitingUpdate,
  TicketsUpdate,
  BoardUpdate,
  BoardActivity,
  TicketUpdate,
  WorkEventUpdate,
  MemoriesUpdate,
  SettingsUpdate,
  SchedulesUpdate,
  FlowsUpdate,
  TodoChanged,
  z.object({ type: z.literal("allowance"), allowance: AllowanceReport }),
]);

export type ServerMessage = z.infer<typeof ServerMessage>;

export const PageActivity = z.object({ type: z.literal("page.activity"), visible: z.boolean(), idleMilliseconds: z.number().int().nonnegative() });
export const Ping = z.object({ type: z.literal("ping") });
export const ClientMessage = z.discriminatedUnion("type", [Ping, PageActivity, FollowCommand, UnfollowCommand, WatchConversation, UnwatchConversation, WatchStream, UnwatchStream, MarkTopicRead, ReadStreamPage, ReadTopicPage, WatchTool, UnwatchTool, WatchTicket, UnwatchTicket]);
export type ClientMessage = z.infer<typeof ClientMessage>;
