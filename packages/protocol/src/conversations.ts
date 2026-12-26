import { z } from "zod";
import { ScreenshotReport } from "./ui-screenshots.js";
import { Attachment, AttachmentId } from "./attachments.js";
import { WorkerQuestions, Questions, QuestionAnswers, QuestionWithdrawalReason } from "./questions.js";
import { GeneratedText } from "./generated.js";
import { ProjectName } from "./repositories.js";
import { GitHubAccount, TargetName } from "./commands.js";

export const providers = ["gpt", "claude", "deepseek"] as const;
export const Provider = z.enum(providers);
export type Provider = z.infer<typeof Provider>;

export const BrainChoice = z.strictObject({
  provider: Provider,
  model: z.string().min(1),
  effort: z.string(),
});
export type BrainChoice = z.infer<typeof BrainChoice>;

export const startingBrainOrder: readonly Provider[] = ["claude", "gpt", "deepseek"];
export const startingWorkerOrder: readonly Provider[] = ["gpt", "claude", "deepseek"];

export const ConversationId = z.string().regex(/^[0-9A-Za-z-]{1,64}$/);
export const MessageId = z.string().min(1).max(256);

export const TopicScope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("daily") }),
  z.object({ kind: z.literal("code") }),
  z.object({ kind: z.literal("repository"), repository: ProjectName }),
]);
export type TopicScope = z.infer<typeof TopicScope>;

export function topicInScope(topic: { readonly repository: string | null; readonly machine?: MachineChat | undefined; readonly needsRepository?: true | undefined }, scope: TopicScope): boolean {
  if (topic.machine) return false;
  switch (scope.kind) {
    case "daily":
      return topic.repository === null && topic.needsRepository !== true;
    case "code":
      return topic.repository !== null || topic.needsRepository === true;
    case "repository":
      return topic.repository?.toLowerCase() === scope.repository.toLowerCase();
  }
}

export const ConversationState = z.enum(["idle", "working"]);
export type ConversationState = z.infer<typeof ConversationState>;

const entryBase = {
  id: z.string().min(1),
  conversation: ConversationId,
  seq: z.number().int().positive(),
  at: z.number().int(),
};

export const QuestionEntry = z.object({
  ...entryBase, kind: z.literal("question"), turn: z.string(), questions: z.union([Questions, WorkerQuestions]),
  answer: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("card"), answers: QuestionAnswers }),
    z.object({ kind: z.literal("message"), text: z.string() }),
    z.object({ kind: z.literal("dismissed"), at: z.number().int() }),
    z.object({ kind: z.literal("withdrawn"), reason: QuestionWithdrawalReason, at: z.number().int() }),
  ]).nullable(),
});
export type QuestionEntry = z.infer<typeof QuestionEntry>;

export const MachineEngine = z.enum(["codex", "claude", "dsh", "antigravity"]);
export type MachineEngine = z.infer<typeof MachineEngine>;
export const MachineChat = z.object({
  name: z.string(), online: z.boolean(), engines: z.array(MachineEngine), engine: MachineEngine.nullable(),
  pinned: z.boolean(), retired: z.literal(true).optional(),
});
export type MachineChat = z.infer<typeof MachineChat>;

export const Conversation = z.object({
  brainChoice: BrainChoice.optional(),
  id: ConversationId,
  title: z.string(),
  state: ConversationState,
  topicState: z.enum(["active", "archived"]).default("active"),
  repository: ProjectName.nullable().default(null),
  needsRepository: z.literal(true).optional(),
  system: z.literal(true).optional(),
  machine: MachineChat.optional(),
  mergedInto: ConversationId.optional(),
  mergePending: z.literal(true).optional(),
  mergedSources: z.array(z.object({ id: ConversationId, title: z.string() })).optional(),
  provider: Provider.nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  pendingQuestions: z.array(QuestionEntry).optional(),
  preview: z.object({
    text: z.string(),
    at: z.number().int().optional(),
    incoming: z.number().int().nonnegative(),
    unread: z.number().int().nonnegative(),
    awaitingAnswer: z.boolean(),
  }).optional(),
});
export type Conversation = z.infer<typeof Conversation>;

export const TurnState = z.enum(["running", "completed", "interrupted", "failed"]);
export type TurnState = z.infer<typeof TurnState>;

export const finishedTurnStates: readonly TurnState[] = ["completed", "interrupted", "failed"];

export const Turn = z.object({
  id: z.string().min(1),
  conversation: ConversationId,
  provider: Provider.or(z.literal("antigravity")),
  model: z.string(),
  state: TurnState,
  reason: z.string().nullable(),
  startedAt: z.number().int(),
  endedAt: z.number().int().nullable(),
  waitingUntil: z.number().int().optional(),
});
export type Turn = z.infer<typeof Turn>;

export const ToolState = z.enum(["running", "done", "failed"]);
export type ToolState = z.infer<typeof ToolState>;

export const OwnerEntry = z.object({
  ...entryBase,
  kind: z.literal("owner"),
  text: z.string(),
  attachments: z.array(Attachment).default([]),
  taken: z.boolean(),
  quotedMessage: MessageId.optional(),
  quotedText: z.string().optional(),
  possibleMatch: ConversationId.optional(),
  placement: z.enum(["router-joined", "router-opened", "owner"]).optional(),
});
export type OwnerEntry = z.infer<typeof OwnerEntry>;

export const machineTurnReasons = {
  disconnected: "Machine disconnected",
  revoked: "Machine revoked",
  hubRestarted: "Hub restarted",
  interrupted: "Interrupted",
} as const;
export type MachineTurnReason = (typeof machineTurnReasons)[keyof typeof machineTurnReasons];

export const TopicLink = z.object({ topic: ConversationId, title: z.string(), repository: ProjectName.optional() });
export type TopicLink = z.infer<typeof TopicLink>;

export const NoticeEntry = z.object({ ...entryBase, kind: z.literal("notice"), text: z.string(), turn: z.string().nullable(),
  source: z.string().optional(), worker: z.literal(true).optional(), ticket: z.number().int().positive().optional(), destination: ConversationId.optional(), start: z.literal(true).optional(),
  destinationRepository: ProjectName.optional(), screenshots: z.array(ScreenshotReport).optional(),
  merged: z.object({ source: TopicLink, destination: TopicLink }).optional() });
export type NoticeEntry = z.infer<typeof NoticeEntry>;

export const DeliveryFile = z.object({ name: z.string().min(1), size: z.number().int().nonnegative() });
export type DeliveryFile = z.infer<typeof DeliveryFile>;

export const DeliveryEntry = z.object({
  ...entryBase,
  kind: z.literal("delivery"),
  light: z.literal(true).optional(),
  turn: z.string().nullable(),
  ticket: z.number().int().positive(),
  title: GeneratedText,
  text: z.string().nullable(),
  textZh: z.string().min(1).optional(),
  report: GeneratedText.nullable().default(null),
  files: z.array(DeliveryFile),
});
export type DeliveryEntry = z.infer<typeof DeliveryEntry>;

export const TextEntry = z.object({ model: z.string().optional(), ...entryBase, kind: z.literal("text"), turn: z.string(), text: z.string() });
export type TextEntry = z.infer<typeof TextEntry>;

export const ToolEntry = z.object({
  ...entryBase,
  kind: z.literal("tool"),
  turn: z.string(),
  name: z.string(),
  input: z.string(),
  output: z.string(),
  state: ToolState,
  summary: z.literal(true).optional(),
});
export type ToolEntry = z.infer<typeof ToolEntry>;

export const ChainsEntry = z.object({ ...entryBase, kind: z.literal("chains"), turn: z.string(), chains: z.array(z.object({ ticket: z.number().int().positive(), fingerprint: z.string().regex(/^[0-9a-f]{64}$/) })) });
export type ChainsEntry = z.infer<typeof ChainsEntry>;

export const HoldEntryState = z.enum(["waiting", "released", "refused", "withdrawn"]);
export type HoldEntryState = z.infer<typeof HoldEntryState>;

export const HoldEntry = z.object({
  ...entryBase,
  kind: z.literal("hold"),
  turn: z.string().nullable(),
  command: z.string().min(1),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  target: TargetName,
  account: GitHubAccount,
  cwd: z.string().nullable(),
  text: z.string(),
  cut: z.boolean(),
  description: z.string(),
  state: HoldEntryState,
});
export type HoldEntry = z.infer<typeof HoldEntry>;

export const ConversationEntry = z.discriminatedUnion("kind", [OwnerEntry, NoticeEntry, DeliveryEntry, TextEntry, ToolEntry, QuestionEntry, ChainsEntry, HoldEntry]);
export type ConversationEntry = z.infer<typeof ConversationEntry>;

const toolSummaryLength = 160;

function firstLine(text: string): string {
  const line = text.trim().split(/\r?\n/)[0] ?? "";
  return [...line].length > toolSummaryLength ? `${[...line].slice(0, toolSummaryLength - 1).join("")}…` : line;
}

function commandOf(input: string): string | undefined {
  try {
    const value: unknown = JSON.parse(input);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      for (const key of ["command", "cmd", "query", "path", "file_path", "url", "pattern"]) {
        const found = record[key];
        if (typeof found === "string" && found.trim() !== "") {
          return found;
        }
        if (Array.isArray(found) && found.every((part) => typeof part === "string") && found.length > 0) {
          return found.join(" ");
        }
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function toolSummary(input: string): string {
  return firstLine(commandOf(input) ?? input);
}

export function summarizeTool(entry: ConversationEntry): ConversationEntry {
  return entry.kind === "tool" ? { ...entry, input: toolSummary(entry.input), output: "", summary: true } : entry;
}

const quotePreviewLength = 240;

export function quotePreview(entry: ConversationEntry): string {
  switch (entry.kind) {
    case "tool":
    case "chains":
    case "hold":
      return "";
    case "delivery":
      return ((entry.textZh ?? entry.text)?.trim() || entry.title.zh).slice(0, quotePreviewLength);
    case "question":
      return entry.questions.map((question) => question.prompt).join("；").slice(0, quotePreviewLength);
    case "owner":
      return (entry.text.trim() || (entry.attachments[0]?.name ?? "")).slice(0, quotePreviewLength);
    case "text":
    case "notice":
      return entry.text.trim().slice(0, quotePreviewLength);
  }
}

export const BrainStatus = z.object({
  linked: z.boolean(),
  model: z.string().min(1).nullable().default(null),
});
export type BrainStatus = z.infer<typeof BrainStatus>;

export const ConversationList = z.object({
  brain: BrainStatus,
  conversations: z.array(Conversation),
  repositories: z.array(ProjectName).optional(),
  revision: z.string().min(1).optional(),
  since: z.string().min(1).optional(),
  removed: z.array(ConversationId).optional(),
});
export type ConversationList = z.infer<typeof ConversationList>;

export const ConversationResponse = z.object({
  conversation: Conversation,
});
export type ConversationResponse = z.infer<typeof ConversationResponse>;

export const topicWindowSize = 50;

export const TopicWindow = z.object({
  turns: z.array(Turn),
  entries: z.array(ConversationEntry),
  before: z.number().int().positive().nullable().default(null),
});
export type TopicWindow = z.infer<typeof TopicWindow>;

export const ConversationDetail = TopicWindow.extend({
  conversation: Conversation,
  pending: z.array(ConversationEntry).default([]),
  revision: z.number().int().nonnegative().optional(),
});
export type ConversationDetail = z.infer<typeof ConversationDetail>;
export const TopicDetailUpdate = ConversationDetail.extend({
  type: z.literal("topic.detail"), requested: ConversationId,
});
export const TopicResumed = TopicWindow.omit({ before: true }).extend({
  type: z.literal("topic.resumed"), conversation: Conversation, pending: z.array(ConversationEntry),
});
export type TopicResumed = z.infer<typeof TopicResumed>;
export const TopicPageUpdate = TopicWindow.extend({
  type: z.literal("topic.page"), conversation: ConversationId, through: z.number().int().positive(),
});
export const ToolUpdate = z.object({ type: z.literal("tool"), entry: ToolEntry });

export const SendId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
export type SendId = z.infer<typeof SendId>;

export const OwnerMessage = z
  .object({
    id: SendId.optional(),
    text: z.string().trim(),
    attachments: z.array(AttachmentId).default([]),
    quotedMessage: MessageId.optional(),
  })
  .refine((message) => message.text !== "" || message.attachments.length > 0, { message: "needs text or an attachment" });
export type OwnerMessage = z.infer<typeof OwnerMessage>;

const RoutingDecision = z.object({
  configuration: z.enum(["model", "bigram"]),
  rule: z.enum(["a", "e", "b", "c", "d"]),
  topic: ConversationId.nullable(),
  best: ConversationId.nullable(),
  bestScore: z.number().nullable(),
  runnerUpScore: z.number().nullable(),
});

export const RoutingProposal = z.object({
  candidates: z.number().int().nonnegative(),
  decided: RoutingDecision,
  shadow: RoutingDecision.nullable(),
  fallback: z.string().max(256).nullable(),
  possibleMatch: ConversationId.optional(),
  reopen: z.literal(true).optional(),
  repositoryCap: z.literal(true).optional(),
});
export type RoutingProposal = z.infer<typeof RoutingProposal>;

export const StreamPreviewRequest = z.strictObject({
  scope: TopicScope,
  text: z.string().trim(),
  attachmentNames: z.array(Attachment.shape.name),
});
export type StreamPreviewRequest = z.infer<typeof StreamPreviewRequest>;

export const StreamPreview = z.object({ proposal: RoutingProposal, title: z.string().nullable() });
export type StreamPreview = z.infer<typeof StreamPreview>;

export const FlowFocus = z.strictObject({ flow: z.string().min(1).max(200).nullable() });
export type FlowFocus = z.infer<typeof FlowFocus>;

export const StreamMessage = OwnerMessage.safeExtend({
  brainChoice: BrainChoice.nullable().optional(),
  topic: ConversationId.optional(),
  flowFocus: FlowFocus.optional(),
  scope: TopicScope.optional(),
  newTopic: z.literal(true).optional(),
  proposal: RoutingProposal.optional(),
}).refine(({ topic, newTopic, proposal, quotedMessage }) =>
  !(newTopic && (topic !== undefined || quotedMessage !== undefined))
  && (proposal === undefined || (quotedMessage === undefined && (newTopic || topic !== undefined))));
export type StreamMessage = z.infer<typeof StreamMessage>;
export type ReviewedStreamDestination = Pick<StreamMessage, "topic" | "newTopic"> & { readonly proposal: RoutingProposal };

export const StreamEntry = z.object({
  position: z.number().int().positive(),
  topic: Conversation.pick({ id: true, title: true, repository: true, needsRepository: true, system: true }),
  entry: ConversationEntry,
  latestOwner: z.boolean().optional(),
});
export type StreamEntry = z.infer<typeof StreamEntry>;

export const streamPath = "/api/stream";
export const streamPreviewPath = `${streamPath}/preview`;
export const streamPageSize = 50;
export const streamLargestPage = 500;
export const StreamPage = z.object({
  entries: z.array(StreamEntry),
  turns: z.array(Turn),
  before: z.number().int().positive().nullable(),
});
export type StreamPage = z.infer<typeof StreamPage>;

const StreamSubscription = z.number().int().positive().optional();
export const StreamPageUpdate = StreamPage.extend({ type: z.literal("stream.page"), subscription: StreamSubscription, resumed: z.literal(true).optional(), revision: z.number().int().nonnegative().optional(), reset: z.literal(true).optional() });
export const StreamEntryUpdate = StreamEntry.extend({ type: z.literal("stream.entry"), subscription: StreamSubscription });

export const WatchStream = z.object({
  type: z.literal("watch.stream"),
  after: z.number().int().nonnegative().optional(),
  scope: TopicScope.optional(),
  subscription: StreamSubscription,
  revision: z.number().int().nonnegative().optional(),
  bounded: z.literal(true).optional(),
});
export const MarkTopicRead = z.object({ type: z.literal("topic.read"), conversation: ConversationId, through: z.number().int().positive() });
export const UnwatchStream = z.object({ type: z.literal("unwatch.stream") });
export const ReadStreamPage = z.object({ type: z.literal("read.stream"), before: z.number().int().positive() });

export const EntryResponse = z.object({
  entry: ConversationEntry,
});
export type EntryResponse = z.infer<typeof EntryResponse>;

export const ConversationUpdate = z.object({
  type: z.literal("conversation"),
  conversation: Conversation,
});
export type ConversationUpdate = z.infer<typeof ConversationUpdate>;

export const TopicHistoryUpdate = z.object({ type: z.literal("topic.history"), topics: z.array(ConversationId) });
export type TopicHistoryUpdate = z.infer<typeof TopicHistoryUpdate>;

export const TopicRename = z.strictObject({ title: z.string().trim().min(1).max(120) });
export const RetryWaiting = z.strictObject({ brainChoice: BrainChoice });
export type RetryWaiting = z.infer<typeof RetryWaiting>;

export const TopicMerge = z.strictObject({ destination: ConversationId });
export const TopicMove = TopicMerge.extend({ message: MessageId, destination: ConversationId.nullable() });
export type TopicMove = z.infer<typeof TopicMove>;

export const TurnUpdate = z.object({
  type: z.literal("turn"),
  turn: Turn,
});
export type TurnUpdate = z.infer<typeof TurnUpdate>;

export const EntryUpdate = z.object({
  type: z.literal("entry"),
  entry: ConversationEntry,
});
export type EntryUpdate = z.infer<typeof EntryUpdate>;

export const EntryDelta = z.object({
  type: z.literal("delta"),
  conversation: ConversationId,
  entry: z.string().min(1),
  field: z.enum(["text", "output"]),
  text: z.string(),
});
export type EntryDelta = z.infer<typeof EntryDelta>;

export const BrainUpdate = z.object({
  type: z.literal("brain"),
  brain: BrainStatus,
});
export type BrainUpdate = z.infer<typeof BrainUpdate>;

export const topicResumeLimit = 200;

export const TopicResume = z.object({
  revision: z.number().int().nonnegative(),
  after: z.number().int().nonnegative(),
  before: z.number().int().positive().nullable(),
  start: MessageId.optional(),
  open: z.array(MessageId).max(topicResumeLimit),
});
export type TopicResume = z.infer<typeof TopicResume>;

export const WatchConversation = z.object({
  type: z.literal("watch"),
  conversation: ConversationId,
  from: MessageId.optional(),
  snapshot: z.literal(true).optional(),
  resume: TopicResume.optional(),
});
export type WatchConversation = z.infer<typeof WatchConversation>;

export const ReadTopicPage = z.object({
  type: z.literal("read.topic"),
  conversation: ConversationId,
  before: z.number().int().positive(),
  from: MessageId.optional(),
});
export const WatchTool = z.object({ type: z.literal("watch.tool"), conversation: ConversationId, entry: MessageId });
export const UnwatchTool = z.object({ type: z.literal("unwatch.tool"), entry: MessageId });

export const UnwatchConversation = z.object({
  type: z.literal("unwatch"),
  conversation: ConversationId,
});
export type UnwatchConversation = z.infer<typeof UnwatchConversation>;
