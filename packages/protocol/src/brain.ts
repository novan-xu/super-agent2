import { ExtraMcpServer } from "./extra-mcp.js";
import { z } from "zod";
import { Attachment, AttachmentId } from "./attachments.js";
import { modelsWithConfigured } from "./levels.js";
import { ProgramModel } from "./program-model.js";
import { BrainChoice, ConversationId, MessageId, Provider, RoutingProposal } from "./conversations.js";
import { QuestionAnswers } from "./questions.js";
import { MemoryBrief } from "./memory.js";
import { ProtocolVersion } from "./version.js";

export const InputSource = z.enum(["owner", "hub"]);
export type InputSource = z.infer<typeof InputSource>;

const Dimensions = z.object({ width: z.number().int().positive(), height: z.number().int().positive() });
const ModelImage = z.object({
  path: z.string().min(1),
  size: z.number().int().positive(),
  mediaType: z.literal("image/webp"),
  originalDimensions: Dimensions,
  returnedDimensions: Dimensions,
});
export type ModelImage = z.infer<typeof ModelImage>;

export const BrainAttachment = Attachment.extend({
  preview: ModelImage.nullable().optional(),
  path: z.string().min(1),
});
export type BrainAttachment = z.infer<typeof BrainAttachment>;

export const initialInputCapacity: Readonly<Record<Provider, number>> = { gpt: 128_000, claude: 200_000, deepseek: 128_000 };
export const asciiCharactersPerToken: Readonly<Record<Provider, number>> = { gpt: 4, claude: 3, deepseek: 3 };

export const seedBoardArchiveDays = 7;

export function readingBudget(provider: Provider, tokens = initialInputCapacity[provider]) {
  const characters = tokens * asciiCharactersPerToken[provider];
  return {
    history: Math.max(1, Math.floor(characters / 20)),
    page: Math.max(4, Math.floor(characters / 10)),
    report: Math.max(1, Math.floor(characters / 8)),
  };
}

export type ReadingBudget = ReturnType<typeof readingBudget>;

export const HistoryItem = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("owner"), text: z.string(), attachments: z.array(BrainAttachment).default([]) }),
  z.object({ kind: z.literal("notice"), text: z.string() }),
  z.object({ kind: z.literal("text"), provider: Provider.nullable(), text: z.string() }),
  z.object({ kind: z.literal("tool"), provider: Provider.nullable(), name: z.string(), input: z.string(), output: z.string() }),
]);
export type HistoryItem = z.infer<typeof HistoryItem>;

export const appWriteTools = ["mail_draft"] as const;
export const privateAppTools = ["mail_mailboxes", "mail_search", "mail_read", "teams_chats", "teams_messages", "teams_search", ...appWriteTools] as const;
export const todoTools = ["todo_lookup", "add_todo", "update_todo", "undo_created"] as const;

export function isTodoTool(name: string): name is (typeof todoTools)[number] {
  return todoTools.some((tool) => name === tool);
}

export function isAppWriteTool(name: string): name is (typeof appWriteTools)[number] {
  return appWriteTools.some((tool) => name === tool);
}

export function isPrivateAppTool(name: string): name is (typeof privateAppTools)[number] {
  return privateAppTools.some((tool) => name === tool);
}

export function isPrivateAppToolEvent(name: string): boolean {
  const tool = name.replace(/^(?:mcp__hub__|hub\.)/, "");
  return tool === "mail_reminders" || tool === "report_mail_triage" || isPrivateAppTool(tool) || isTodoTool(tool);
}

const BrainQuote = z.object({
  id: MessageId,
  item: HistoryItem.optional(),
  attachments: z.array(BrainAttachment).optional(),
});

const BrainRouting = z.discriminatedUnion("placement", [
  z.object({ placement: z.literal("existing"), rule: RoutingProposal.shape.decided.shape.rule, repositoryCap: z.literal(true).optional() }),
  z.object({
    placement: z.literal("new"), rule: RoutingProposal.shape.decided.shape.rule,
    candidate: z.object({ id: ConversationId, title: z.string(), summary: z.string() }).optional(),
  }),
]);

export const BrainInput = z.object({
  brainChoice: BrainChoice.optional(),
  id: z.string().min(1),
  entry: MessageId.optional(),
  source: InputSource,
  text: z.string(),
  attachments: z.array(BrainAttachment).default([]),
  quote: BrainQuote.optional(),
  routing: BrainRouting.optional(),
  questionResponse: z.object({ card: MessageId, answers: QuestionAnswers }).optional(),
  needsRepository: z.literal(true).optional(),
  scheduleRun: z.uuid().optional(),
  mailReview: z.literal(true).optional(),
});
export type BrainInput = z.infer<typeof BrainInput>;

export const TopicBoardEntry = z.object({
  id: ConversationId,
  title: z.string(),
  repository: z.string().nullable(),
  state: z.enum(["active", "archived"]),
  status: z.string(),
  mergedInto: ConversationId.nullable(),
});
export type TopicBoardEntry = z.infer<typeof TopicBoardEntry>;

export const TopicSeed = z.object({
  summary: z.string(),
  olderTurns: z.number().int().nonnegative(),
  turns: z.array(z.array(HistoryItem)),
  tickets: z.array(z.object({ own: z.boolean(), line: z.string() })),
  boardOmitted: z.number().int().nonnegative().default(0),
});
export type TopicSeed = z.infer<typeof TopicSeed>;

export const TurnOutcome = z.enum(["completed", "interrupted", "failed"]);
export type TurnOutcome = z.infer<typeof TurnOutcome>;

export const RunningTurn = z.object({
  conversation: ConversationId,
  turn: z.string().min(1),
});
export type RunningTurn = z.infer<typeof RunningTurn>;

export const BrainHello = z.object({
  type: z.literal("hello"),
  protocol: ProtocolVersion,
  running: z.array(RunningTurn),
  mailReview: z.literal(true).optional(),
});
export type BrainHello = z.infer<typeof BrainHello>;

export const TurnStarted = z.object({
  type: z.literal("turn.started"),
  conversation: ConversationId,
  turn: z.string().min(1),
  provider: Provider,
  model: z.string(),
  inputs: z.array(z.string().min(1)),
});
export type TurnStarted = z.infer<typeof TurnStarted>;

export const InputTaken = z.object({
  type: z.literal("input.taken"),
  conversation: ConversationId,
  turn: z.string().min(1),
  input: z.string().min(1),
  memoryRevision: z.number().int().nonnegative().optional(),
});
export type InputTaken = z.infer<typeof InputTaken>;

export const ProviderChanged = z.object({
  type: z.literal("provider.changed"),
  conversation: ConversationId,
  turn: z.string().min(1),
  from: Provider,
  to: Provider,
  model: z.string(),
  reason: z.string(),
});
export type ProviderChanged = z.infer<typeof ProviderChanged>;

export const TurnWaiting = z.object({
  type: z.literal("turn.waiting"),
  conversation: ConversationId,
  turn: z.string().min(1),
  until: z.number().int().nullable(),
});
export type TurnWaiting = z.infer<typeof TurnWaiting>;

export const TextDelta = z.object({
  type: z.literal("text"),
  conversation: ConversationId,
  turn: z.string().min(1),
  block: z.string().min(1),
  delta: z.string(),
});
export type TextDelta = z.infer<typeof TextDelta>;

export const ToolStarted = z.object({
  type: z.literal("tool.started"),
  conversation: ConversationId,
  turn: z.string().min(1),
  call: z.string().min(1),
  name: z.string(),
  input: z.string(),
});
export type ToolStarted = z.infer<typeof ToolStarted>;

export const ToolOutput = z.object({
  type: z.literal("tool.output"),
  conversation: ConversationId,
  turn: z.string().min(1),
  call: z.string().min(1),
  delta: z.string(),
});
export type ToolOutput = z.infer<typeof ToolOutput>;

export const ToolFinished = z.object({
  type: z.literal("tool.finished"),
  conversation: ConversationId,
  turn: z.string().min(1),
  call: z.string().min(1),
  output: z.string().nullable(),
  ok: z.boolean(),
});
export type ToolFinished = z.infer<typeof ToolFinished>;

export const TurnFinished = z.object({
  type: z.literal("turn.finished"),
  conversation: ConversationId,
  turn: z.string().min(1),
  outcome: TurnOutcome,
  reason: z.string().nullable(),
  applied: z.boolean().optional(),
});
export type TurnFinished = z.infer<typeof TurnFinished>;

export const SessionRecorded = z.object({
  type: z.literal("session"),
  conversation: ConversationId,
  provider: Provider,
  session: z.string().min(1),
});
export type SessionRecorded = z.infer<typeof SessionRecorded>;

export const PrepareRequest = z.object({
  type: z.literal("prepare"),
  images: z.array(AttachmentId).optional(),
  request: z.string().min(1),
  conversation: ConversationId,
  provider: Provider,
  exclude: z.array(z.string().min(1)),
  fresh: z.boolean(),
  seed: z.boolean().optional(),
  steer: z.boolean().optional(),
  continuing: z.boolean().optional(),
});
export type PrepareRequest = z.infer<typeof PrepareRequest>;

export const ProviderState = z.object({
  inputCapacity: z.number().int().positive().optional(),
  modelCapacities: z.record(z.string(), z.number().int().positive()).optional(),
  models: z.array(ProgramModel).optional(),
  provider: Provider,
  model: z.string(),
  effort: z.string(),
  available: z.boolean(),
  until: z.number().int().nullable(),
  failed: z.literal(true).optional(),
});
export type ProviderState = z.infer<typeof ProviderState>;

export function providerUsable(state: Pick<ProviderState, "available" | "until">, now: number): boolean {
  return state.available || (state.until !== null && state.until <= now);
}

export function nextBrainProvider<State extends ProviderState>(order: readonly Provider[], states: readonly State[], now: number): State | undefined {
  const ordered = order.flatMap((provider) => states.filter((state) => state.provider === provider));
  return ordered.find((state) => providerUsable(state, now))
    ?? ordered.toSorted((a, b) => (a.until ?? Infinity) - (b.until ?? Infinity))[0];
}

export function brainModels(state: ProviderState): ProgramModel[] {
  return modelsWithConfigured(state.provider, state.models ?? [], state.model, state.effort);
}

export function brainOffers(states: readonly ProviderState[], choice: BrainChoice): boolean {
  const state = states.find(({ provider }) => provider === choice.provider);
  return state !== undefined && brainModels(state).some(({ id, efforts }) =>
    id === choice.model && (efforts.length === 0 ? choice.effort === "" : efforts.includes(choice.effort)));
}

export const BrainProviders = z.object({
  type: z.literal("providers"),
  order: z.array(Provider),
  providers: z.array(ProviderState),
  model: z.string().min(1).nullable().optional(),
});
export type BrainProviders = z.infer<typeof BrainProviders>;

const Withdrawn = z.object({ type: z.literal("input.withdrawn"), conversation: ConversationId, input: z.string().min(1) });
const Withdrawing = Withdrawn.extend({ type: z.literal("input.withdrawing"), turn: z.string().min(1) });
const TopicPaused = z.object({ type: z.literal("topic.paused"), conversation: ConversationId, merge: z.string().min(1) });

export const UsageAttempt = z.object({
  type: z.literal("usage.attempt"), conversation: ConversationId, turn: z.string().min(1), attempt: z.number().int().positive(),
  provider: Provider, model: z.string(), seed: z.record(z.string(), z.number().int().nonnegative()).nullable(),
});
export const UsageUpdate = z.object({
  type: z.literal("usage.update"), conversation: ConversationId, turn: z.string().min(1), attempt: z.number().int().positive(), model: z.string(),
  input: z.number().int().nonnegative().nullable(), cacheRead: z.number().int().nonnegative().nullable(), cacheWrite: z.number().int().nonnegative().nullable(),
  output: z.number().int().nonnegative().nullable(), reasoning: z.number().int().nonnegative().nullable(), costUsd: z.number().nonnegative().nullable(),
});

export const BrainMessage = z.discriminatedUnion("type", [
  UsageAttempt,
  UsageUpdate,
  BrainHello,
  TurnStarted,
  InputTaken,
  ProviderChanged,
  TurnWaiting,
  TextDelta,
  ToolStarted,
  ToolOutput,
  ToolFinished,
  TurnFinished,
  SessionRecorded,
  PrepareRequest,
  BrainProviders,
  Withdrawn,
  Withdrawing,
  TopicPaused,
]);
export type BrainMessage = z.infer<typeof BrainMessage>;

export const HubHello = z.object({
  type: z.literal("hello"),
  protocol: ProtocolVersion,
  extraMcp: z.array(ExtraMcpServer).optional(),
});
export type HubHello = z.infer<typeof HubHello>;

export const DeliverInput = z.object({
  type: z.literal("input"),
  conversation: ConversationId,
  input: BrainInput,
});
export type DeliverInput = z.infer<typeof DeliverInput>;

export const InterruptTurn = z.object({
  type: z.literal("interrupt"),
  conversation: ConversationId,
});
export type InterruptTurn = z.infer<typeof InterruptTurn>;

export const Prepared = z.object({
  type: z.literal("prepared"),
  previews: z.record(AttachmentId, ModelImage.nullable()).optional(),
  request: z.string().min(1),
  session: z.string().min(1).nullable(),
  history: z.array(HistoryItem),
  memory: MemoryBrief.nullable().default(null),
  memoryRevision: z.number().int().nonnegative().optional(),
  automaticTitle: z.literal(true).optional(),
  classificationPrompt: z.string().optional(),
  seed: TopicSeed.optional(),
  changes: TopicSeed.optional(),
  board: z.array(TopicBoardEntry).optional(),
});
export type Prepared = z.infer<typeof Prepared>;

export const SetProviderOrder = z.object({
  type: z.literal("order"),
  order: z.array(Provider).min(1),
});
export type SetProviderOrder = z.infer<typeof SetProviderOrder>;

export const RetryTurn = z.object({
  type: z.literal("turn.retry"),
  conversation: ConversationId,
  choice: BrainChoice,
});
export type RetryTurn = z.infer<typeof RetryTurn>;

const BrainDefaults = z.object({ type: z.literal("defaults"), defaults: z.array(BrainChoice) });
const WithdrawInput = Withdrawn.extend({ type: z.literal("input.withdraw") });
const TopicGates = z.object({
  type: z.literal("topic.gates"),
  pending: z.array(z.object({ merge: z.string().min(1), source: ConversationId, destination: ConversationId })),
  merged: z.array(z.object({ source: ConversationId, destination: ConversationId })),
});

export const HubToBrain = z.discriminatedUnion("type", [HubHello, BrainDefaults, DeliverInput, InterruptTurn, RetryTurn, Prepared, SetProviderOrder, WithdrawInput, TopicGates]);
export type HubToBrain = z.infer<typeof HubToBrain>;

export const brainLinkPath = "/brain/link";
export const brainToolsPath = "/brain/mcp";
export const conversationHeader = "x-super-agent-conversation";
export const turnHeader = "x-super-agent-turn";
