import type { AttachmentStore } from "./attachments.js";
import { attachmentPreviews } from "./model-images.js";
import { machineChats, type ChatOptions } from "./machine-chat.js";
import type { MachineEngine } from "@super-agent2/protocol";
import { ticketReferences } from "./ticket-codes.js";
import { plainPreview } from "./plain-preview.js";
import { rearrangePrefix, rearrangePrompt } from "./rearrange.js";
import { authorizingTurns } from "./owner-confirmation.js";
import { scheduleAccess } from "./schedule-access.js";
import { createHash, randomUUID } from "node:crypto";
import { brainRestartPrompt, text } from "@super-agent2/catalog";
import {
  Attachment,
  attachmentRelativePath,
  type BrainAttachment,
  BrainChoice,
  type BrainInput,
  brainOffers,
  nextBrainProvider,
  providerUsable,
  type BrainMessage,
  type BrainProviders,
  type BrainStatus,
  type BrainUpdate,
  type CommandRecord,
  Conversation,
  type ConversationDetail,
  ConversationEntry,
  type ConversationUpdate,
  type DeliveryEntry,
  type DeliveryFile,
  type GeneratedText,
  type EntryDelta,
  type EntryUpdate,
  finishedStates,
  type HistoryItem,
  type Hold,
  type HoldEntryState,
  type HubToBrain,
  isPrivateAppToolEvent,
  type MemoryBrief,
  type Prepared,
  OwnerEntry,
  type Question,
  type QuestionEntry,
  type QuestionAnswer,
  QuestionAnswers,
  Provider,
  protocolVersion,
  quotePreview,
  largestMessageBytes,
  readingBudget,
  type ReadingBudget,
  RoutingProposal,
  type ScreenshotReport,
  type StreamEntry,
  type StreamPage,
  FlowFocus,
  type StreamPreview,
  type StreamPreviewRequest,
  type StoredWorkEvent,
  streamPageSize,
  summarizeTool,
  type ToolEntry,
  type TopicHistoryUpdate,
  type TopicResume,
  type TopicResumed,
  type TopicMove,
  type TopicWindow,
  topicWindowSize,
  TopicScope,
  topicInScope,
  ticketProject,
  Turn,
  type TurnOutcome,
  type TurnUpdate,
} from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { CommandService } from "./commands.js";
import type { HubDatabase } from "./database.js";
import { commandReport } from "./reports.js";
import type { TicketService } from "./tickets.js";
import { createTopicRouter, type Routing, type RoutingOptions } from "./topic-routing.js";
import { createTopicContext, type TopicContext } from "./topic-context.js";

import { createTopicCorrections, defaultTopicArchiveMilliseconds, type HandoverDestination, type MoveNoticeTarget, type TopicEdit } from "./topic-corrections.js";

export type ConversationEvent = ConversationUpdate | TurnUpdate | (EntryUpdate & StreamEntry) | EntryDelta | BrainUpdate | TopicHistoryUpdate;

export type ConversationListener = (event: ConversationEvent) => void;

export interface BrainLink {
  receive(message: BrainMessage): void;
  detach(): void;
}

export interface BrainConnection {
  send(message: HubToBrain): void;
  close(): void;
}

export interface ConversationService {
  create(title?: string, system?: boolean, scope?: TopicScope): Conversation;
  rearrange(repository: string | null | undefined): Conversation | undefined;
  get(id: string): Conversation | undefined;
  list(limit?: number): Conversation[];
  markRead(id: string, through: number): void;
  announce(id: string): void;
  announceEntry(id: string): void;
  taskProgress(event: StoredWorkEvent): void;
  detail(id: string, from?: string): ConversationDetail | undefined;
  topicPage(id: string, before: number, from?: string): TopicWindow | undefined;
  resume(id: string, resume: TopicResume): Omit<TopicResumed, "type"> | undefined;
  tool(conversation: string, id: string): ToolEntry | undefined;
  entries(id: string, after?: number): ConversationEntry[];
  turns(id: string): Turn[];
  stream(before?: number, limit?: number, repository?: string | null | TopicScope): StreamPage;
  streamAfter(after: number, scope?: TopicScope): StreamPage;
  send(id: string, message: string, attachments?: readonly Attachment[], quotedMessage?: string): OwnerEntry | undefined;
  askOwner(conversation: string, turn: string, questions: readonly Question[]): string | undefined;
  dismissQuestion(conversation: string, id: string): QuestionEntry | undefined;
  answerQuestions(conversation: string, id: string, answers: readonly QuestionAnswer[], source?: OwnerMessageSource): OwnerEntry | undefined;
  withdrawQuestion(id: string, reason: string): "withdrawn" | "settled" | "not_found" | "worker";
  listOpenQuestions(before: number, limit: number): { questions: OpenQuestion[]; before: number | null };
  readonly topics: TopicContext;
  previewStream(request: StreamPreviewRequest, signal?: AbortSignal): Promise<StreamPreview>;
  sendToStream(topic: string | undefined, message: string, attachments: readonly Attachment[], options?: StreamSendOptions): Promise<StreamEntry | undefined>;
  sendTodoHandoff(message: string, routingText: string, record: (topic: string) => void, source?: OwnerMessageSource): StreamEntry;
  sendOwner(request: OwnerSend): Promise<SendOutcome>;
  budget(conversation?: string | null): ReadingBudget;
  readQuote(conversation: string, id: string, offset: number): { text: string; next: number | null } | undefined;
  needsClassification(conversation: string): boolean;
  classifyTopic(conversation: string, turn: string, scope: TopicScope): string | undefined;
  assignRepository(conversation: string, turn: string, repository: string | null, topic?: string): string | undefined;
  refreshMachines(): void;
  switchMachine(id: string, engine: MachineEngine | null): Conversation | undefined;
  retryWaiting(id: string, choice: BrainChoice): Conversation | undefined;
  interrupt(id: string): Conversation | undefined;
  rename(id: string, title: string): TopicEdit<string>;
  proposeTitle(conversation: string, turn: string, title: string): boolean;
  merge(source: string, destination: string): TopicEdit<string>;
  undoMerge(source: string, destination: string): TopicEdit<string>;
  mergeForBrain(current: string, turn: string, destination: string, sources: readonly string[]): { topic: string; result: string }[] | undefined;
  restoreArchived(id: string): void;
  archive(id: string): TopicEdit<string>;
  archiveForBrain(id: string, current: string): string;
  archiveIdle(): void;
  historyRevision(): number;
  move(message: string, destination: TopicMove["destination"], source?: string): TopicEdit<string>;
  handover(source: string, turn: string, destination: HandoverDestination, message?: string, ownerRequested?: boolean): TopicEdit<string>;
  recordCommand(command: string, conversation: string): void;
  commandProject(command: string): string | null;
  tell(ticket: number | null, notice: string, prompt: string, hidden?: boolean, screenshots?: readonly ScreenshotReport[]): string;
  writeHealthNotice(notice: string): { topics: string[]; entries: string[] };
  publishHealthNotice(result: { topics: string[]; entries: string[] }): void;
  inbox(topic: string | null, source: string, message: string): { topic: string; entry: string };
  deliver(delivery: Delivery): string;
  writeDelivery(conversation: string, delivery: Delivery): string;
  writeConfirmation(conversation: string, turn: string, message: string): string;
  tidyTopics(prompt: string): void;
  systemNotice(notice: string): void;
  topicsMerged(source: string, destination: string): void;
  writePromptNotice(id: string, topic: string, notice: string, prompt?: string, source?: string): void;
  writeMoveNotice(source: string, target: MoveNoticeTarget): string;
  publishPromptNotice(id: string): void;
  writeMailReview(id: string, topic: string, prompt: string): void;
  deliverMailReview(id: string): void;
  mailReviewOf(conversation: string, turn: string): string | undefined;
  mailReviewReady(): boolean;
  writeWorkerQuestion(conversation: string, id: string, message: string): void;
  linked(): boolean;
  brainStatus(): BrainStatus;
  brainReady(): boolean;
  activeTurnProvider(conversation: string, turn: string): Provider | undefined;
  ownerAppTurn(conversation: string, turn: string): boolean;
  ownerSession(conversation: string, turn: string): OwnerSession | undefined;
  flowFocus(conversation: string, turn: string): FlowFocus | undefined;
  providers(): BrainProviders | undefined;
  sendDefaults(defaults: BrainChoice[]): void;
  sendOrder(order: readonly Provider[]): void;
  watchBrain(listener: () => void): () => void;
  routingSettled(): Promise<void>;
  attach(connection: BrainConnection): BrainLink;
  subscribe(listener: ConversationListener): () => void;
  close(): void;
}

const OwnerSession = z.object({ subject: z.string(), origin: z.string() });
type OwnerSession = z.infer<typeof OwnerSession>;
interface OwnerMessageSource {
  readonly brainChoice?: BrainChoice | null | undefined;
  readonly delegated?: boolean | undefined;
  readonly ownerSession?: OwnerSession | undefined;
  readonly flowFocus?: FlowFocus | undefined;
}

interface StreamSendOptions extends OwnerMessageSource {
  readonly quotedMessage?: string | undefined;
  readonly scope?: TopicScope | undefined;
  readonly newTopic?: true | undefined;
  readonly proposal?: RoutingProposal | undefined;
}

export interface OwnerSend extends StreamSendOptions {
  readonly id?: string | undefined;
  readonly conversation?: string | undefined;
  readonly topic?: string | undefined;
  readonly text: string;
  readonly attachments: readonly Attachment[];
}

export type SendOutcome = { readonly ok: true; readonly item: StreamEntry } | { readonly ok: false; readonly error: "not_found" | "conflict" };

const notFound: SendOutcome = { ok: false, error: "not_found" };
const conflict: SendOutcome = { ok: false, error: "conflict" };

function sameMessage(stored: { readonly text: string; readonly attachments: readonly { readonly id: string }[]; readonly quote: string | null; readonly delegated?: boolean | undefined }, request: OwnerSend): boolean {
  return (stored.delegated === true) === (request.delegated === true) && stored.text === request.text && stored.quote === (request.quotedMessage ?? null)
    && stored.attachments.length === request.attachments.length
    && stored.attachments.every((attachment, index) => attachment.id === request.attachments[index]?.id);
}

export interface Delivery {
  readonly ticket: number;
  readonly title: GeneratedText;
  readonly text: string | null;
  readonly textZh?: string | undefined;
  readonly report?: GeneratedText | undefined;
  readonly files: readonly DeliveryFile[];
  readonly prompt: string;
  readonly light?: true;
}

export interface ConversationServiceOptions {
  readonly attachments?: AttachmentStore;
  readonly extraMcp?: readonly import("@super-agent2/protocol").ExtraMcpServer[];
  readonly chat?: ChatOptions;
  readonly mailReviewEnabled?: boolean;
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly commands: CommandService;
  readonly tickets: TicketService;
  readonly startCards?: () => import("@super-agent2/protocol").StartCard[];
  readonly hold?: (command: string) => Hold | undefined;
  readonly memory?: MemoryBriefing;
  readonly archiveMilliseconds?: number | undefined;
  readonly brainDefaults?: () => BrainChoice[];
  readonly order?: () => readonly Provider[] | undefined;
  readonly routing?: RoutingOptions;
  readonly dismissWorkerQuestion?: (card: string) => (() => void) | undefined;
  readonly queueWorkerAnswer?: (topic: string, card: string, owner: string, text: string) => (() => void) | undefined;
  readonly workerQuestionContext?: (topic: string, message: string) => string;
  readonly flowFocusNote?: (focus: FlowFocus, topic: Conversation) => string;
  readonly asked?: (topic: Conversation, entry: string, questions: readonly Question[]) => void;
  readonly worked?: (repository: string) => void;
}

export interface MemoryBriefing {
  brief(conversation: string, seen: number | null): MemoryBrief | null;
  revision(): number;
}

type TitleOrigin = "automatic" | "brain" | "owner";

export function storeTopic(database: HubDatabase, now: number, title: string, options: { repository?: string | null; system?: boolean; codeSystem?: boolean; needsRepository?: boolean; titleOrigin?: TitleOrigin } = {}): string {
  const id = randomUUID();
  database.connection
    .prepare("INSERT INTO conversations (id, title, state, created_at, updated_at, system, repository, needs_repository, title_origin, code_system) VALUES (?, ?, 'idle', ?, ?, ?, ?, ?, ?, ?)")
    .run(id, title, now, now, options.system === true ? 1 : 0, options.repository ?? null, options.needsRepository === true ? 1 : 0, options.titleOrigin ?? "owner", options.codeSystem === true ? 1 : 0);
  return id;
}

export function flowFocusNote(focus: FlowFocus): string {
  return focus.flow === null
    ? "[hub] The owner sent this from the 流程 page with no flow selected, so no flow is in focus and the topic's project is the context."
    : `[hub] The owner sent this from the 流程 page while looking at flow ${focus.flow}. read_flow and propose_flow_revision without a flow ID use this flow in this turn.`;
}

export const providerNames: Readonly<Record<Provider, string>> = { gpt: "GPT", claude: "Claude", deepseek: "DeepSeek" };

export const brainRestartedReason = text("turn.reason.brainRestarted");
export const brainAbsentReason = text("turn.reason.brainAbsent");

const titleLength = 80;
const holdCardLimit = 600;
const candidateSummaryLength = 320;
const recoveredReason = "recovered after a restart";

const ConversationRow = z.object({
  brain_choice: z.string().nullable(),
  id: z.string(),
  title: z.string(),
  state: z.string(),
  topic_state: z.string(),
  repository: z.string().nullable(),
  needs_repository: z.number().int(),
  system: z.number().int(),
  code_system: z.number().int(),
  machine_name: z.string().nullable(),
  merged_into: z.string().nullable(),
  provider: z.string().nullable(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});

const TurnRow = z.object({
  id: z.string(),
  conversation_id: z.string(),
  provider: z.string(),
  model: z.string(),
  state: z.string(),
  reason: z.string().nullable(),
  started_at: z.number().int(),
  ended_at: z.number().int().nullable(),
  waiting_until: z.number().int().nullable(),
});

const EntryRow = z.object({
  id: z.string(),
  conversation_id: z.string(),
  seq: z.number().int(),
  kind: z.string(),
  turn_id: z.string().nullable(),
  provider: z.string().nullable(),
  body: z.string(),
  prompt: z.string().nullable(),
  taken: z.number().int().nullable(),
  quote_id: z.string().nullable(),
  delivery_id: z.string().nullable(),
  created_at: z.number().int(),
  hidden: z.number().int(),
  placement: OwnerEntry.shape.placement,
  routing_rule: RoutingProposal.shape.decided.shape.rule.nullish(),
  repository_cap: z.number().int().nullish(),
});
type EntryRow = z.infer<typeof EntryRow>;

const Body = z.looseObject({
  brainChoice: BrainChoice.nullable().optional(),
  model: z.string().optional(),
  text: z.string().nullable().optional(),
  ticket: z.number().optional(),
  title: z.unknown().optional(),
  report: z.unknown().optional(),
  files: z.unknown().optional(),
  attachments: z.unknown().optional(),
  name: z.string().optional(),
  input: z.string().optional(),
  output: z.string().optional(),
  state: z.string().optional(),
  possibleMatch: z.string().optional(),
  destination: z.string().optional(),
  start: z.boolean().optional(),
  questionResponse: z.object({ card: z.string(), answers: QuestionAnswers }).optional(),
});

const PendingInput = z.object({ id: z.string(), created_at: z.number().int(), body: z.string() });
const PriorInput = z.object({
  kind: z.enum(["owner", "notice", "delivery"]), prompt: z.string(), restart_of: z.string().nullable(), origin: z.string().nullable(), authorizes: z.number(),
  carries: z.string().nullable().transform((value) => z.array(z.string()).parse(JSON.parse(value ?? "[]"))),
});
const PendingBody = z.object({ brainChoice: BrainChoice.nullable().optional(), delegated: z.boolean().optional(), ownerSession: OwnerSession.optional(), message: z.string(), attachments: z.array(Attachment), scope: TopicScope });

const SessionRow = z.object({ session: z.string().nullable(), through: z.number().int(), memory_seen: z.number().int(), memory_offered: z.number().int(), board_seen: z.number().int(), turn_seen: z.string().nullable(), entries_seen: z.number().int(), tickets_seen: z.string() });
const TicketLines = z.record(z.string(), z.string());

const BrainCommandRow = z.object({ conversation_id: z.string(), held: z.number().int(), reported: z.number().int() });

const SeqRow = z.object({ seq: z.number().int() });
const BoundaryRow = SeqRow.extend({ turn_id: z.string().nullable(), created_at: z.number().int() });
const OpenQuestion = z.object({ card: z.string(), topic: z.string(), title: z.string(), prompt: z.string(), at: z.number().int(), position: z.number().int() });
type OpenQuestion = z.infer<typeof OpenQuestion>;
const StreamRow = EntryRow.extend({ stream_seq: z.number().int().positive(), topic_title: z.string(), repository: z.string().nullable(), needs_repository: z.number().int(), system: z.number().int(), code_system: z.number().int(), latest_owner: z.number().nullable() });

function toConversation(row: unknown): Conversation {
  const value = ConversationRow.parse(row);
  return Conversation.parse({
    id: value.id,
    ...(value.brain_choice === null ? {} : { brainChoice: BrainChoice.parse(JSON.parse(value.brain_choice)) }),
    title: value.title,
    state: value.state,
    topicState: value.topic_state,
    repository: value.repository,
    ...(value.needs_repository === 1 ? { needsRepository: true } : {}),
    ...(value.system === 1 || value.code_system === 1 ? { system: true } : {}),
    ...(value.merged_into === null ? {} : { mergedInto: value.merged_into }),
    provider: value.provider,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
  });
}

function toStreamEntry(row: unknown): StreamEntry {
  const value = StreamRow.parse(row);
  const topic = {
    id: value.conversation_id, title: value.topic_title, repository: value.repository,
    ...(value.needs_repository === 1 ? { needsRepository: true as const } : {}),
    ...(value.system === 1 || value.code_system === 1 ? { system: true as const } : {}),
  };
  return {
    position: value.stream_seq, topic, entry: toEntry(value),
    ...(value.latest_owner === null ? {} : { latestOwner: value.latest_owner === 1 }),
  };
}

function toTurn(row: unknown): Turn {
  const value = TurnRow.parse(row);
  return Turn.parse({
    id: value.id,
    conversation: value.conversation_id,
    provider: value.provider,
    model: value.model,
    state: value.state,
    reason: value.reason,
    startedAt: value.started_at,
    endedAt: value.ended_at,
    ...(value.waiting_until === null ? {} : { waitingUntil: value.waiting_until }),
  });
}

function toEntry(row: EntryRow): ConversationEntry {
  const body = Body.parse(JSON.parse(row.body));
  const base = { id: row.id, conversation: row.conversation_id, seq: row.seq, at: row.created_at };
  switch (row.kind) {
    case "owner":
      return ConversationEntry.parse({
        ...base, kind: "owner", text: body.text, attachments: body.attachments ?? [], taken: row.taken === 1,
        placement: row.placement ?? "owner",
        ...(row.quote_id === null ? {} : { quotedMessage: row.quote_id }),
        ...(body.possibleMatch === undefined ? {} : { possibleMatch: body.possibleMatch }),
      });
    case "chains":
      return ConversationEntry.parse({ ...base, kind: "chains", turn: row.turn_id, chains: body.chains });
    case "hold":
      return ConversationEntry.parse({
        ...base, kind: "hold", turn: row.turn_id, command: body["command"], fingerprint: body["fingerprint"], target: body["target"], account: body["account"],
        cwd: body["cwd"] ?? null, text: body.text, cut: body["cut"], description: body["description"], state: body.state,
      });
    case "question":
      return ConversationEntry.parse({ ...base, kind: "question", turn: row.turn_id, questions: body.questions, answer: body.answer ?? null });
    case "notice":
      return ConversationEntry.parse({ ...base, kind: "notice", text: body.text, turn: row.turn_id,
        ...(typeof body.source === "string" ? { source: body.source } : {}),
        ...(body.destinationRepository === undefined ? {} : { destinationRepository: body.destinationRepository }),
        ...(body.ticket === undefined ? {} : { ticket: body.ticket }), ...(body.destination === undefined ? {} : { destination: body.destination }),
        ...(body.start === true ? { start: true } : {}), ...(body.worker === true ? { worker: true } : {}),
        ...(body.screenshots === undefined ? {} : { screenshots: body.screenshots }),
        ...(body["merged"] === undefined ? {} : { merged: body["merged"] }) });
    case "delivery":
      return ConversationEntry.parse({
        ...base,
        kind: "delivery",
        turn: row.turn_id,
        ticket: body.ticket,
        title: body.title,
        light: body.light,
        text: body.text ?? null,
        ...(body.textZh === undefined ? {} : { textZh: body.textZh }),
        report: body.report ?? null,
        files: body.files,
      });
    case "text":
      return ConversationEntry.parse({ ...base, kind: "text", turn: row.turn_id, text: body.text, ...(body.model ? { model: body.model } : {}) });
    default:
      return ConversationEntry.parse({
        ...base,
        kind: "tool",
        turn: row.turn_id,
        name: body.name,
        input: body.input,
        output: body.output,
        state: body.state,
      });
  }
}

function forBrain(attachments: readonly Attachment[]): BrainAttachment[] {
  return attachments.map((attachment) => ({ ...attachment, path: attachmentRelativePath(attachment) }));
}

function titleOf(message: string, attachments: readonly Attachment[] = []): string {
  const line = message.trim().slice(0, titleLength * 2).split(/\r?\n/, 1)[0] || (attachments[0]?.name ?? "");
  const characters = [...line];
  return characters.length > titleLength ? `${characters.slice(0, titleLength - 1).join("")}…` : line;
}

function deliveryHistory(entry: DeliveryEntry, reference: string | undefined): string {
  const files = entry.files.length === 0 ? "" : ` Files: ${entry.files.map((file) => file.name).join(", ")}.`;
  const report = entry.report === null ? "" : ` The worker's report: ${entry.report.en}`;
  const code = reference === undefined || (entry.light === true && entry.files.length === 0) ? "" : ` ${reference}`;
  return `[hub] The result of task ticket${code} (${entry.title.en}) was delivered to the owner here.${report}${files}${entry.text === null ? "" : `\n${entry.text}`}`;
}

function historyItem(raw: unknown, reference: (id: number) => string | undefined): HistoryItem {
  const row = EntryRow.parse(raw);
  const entry = toEntry(row);
  const provider = row.provider === null ? null : Provider.parse(row.provider);
  switch (entry.kind) {
    case "owner":
      return { kind: "owner", text: entry.text, attachments: forBrain(entry.attachments) };
    case "chains":
      return { kind: "notice", text: "[hub] Start cards were shown to the owner." };
    case "hold":
      return { kind: "notice", text: `[hub] The confirmation card for the held command ${entry.command} was shown to the owner in this conversation (${entry.state}).` };
    case "question":
      return { kind: "notice", text: JSON.stringify({ questions: entry.questions, answer: entry.answer }) };
    case "notice":
      if (entry.merged !== undefined) return { kind: "notice", text: `${entry.text} [hub: ${entry.merged.source.topic} → ${entry.merged.destination.topic}]` };
      return { kind: "notice", text: entry.source === undefined ? entry.text : `[${entry.source}] ${entry.text}` };
    case "delivery":
      return { kind: "notice", text: deliveryHistory(entry, reference(entry.ticket)) };
    case "text":
      return { kind: "text", provider, text: entry.text };
    case "tool":
      return { kind: "tool", provider, name: entry.name, input: entry.input, output: entry.output };
  }
}

function heldPrompt(command: CommandRecord, output: string, conversation: string, limit: number): string {
  return [
    `[hub] The command ${command.id} that was held for the owner's confirmation has an outcome.`,
    `The command was requested in this topic (${conversation}), where the owner saw its confirmation card.`,
    commandReport(command, output, limit),
    "Tell the owner what happened and carry on from there.",
  ].join("\n");
}

export function createConversationService(options: ConversationServiceOptions): ConversationService {
  const { connection } = options.database;
  const { clock, commands, tickets } = options;
  const references = ticketReferences(connection);
  const toHistoryItem = (raw: unknown) => historyItem(raw, references.get);
  const topics = createTopicContext(options.database, toHistoryItem, (id) => corrections.resolve(id) ?? id);
  const listeners = new Set<ConversationListener>();
  let link: { readonly connection: BrainConnection; ready: boolean; mailReview: boolean } | undefined;
  let closing = false;
  let brainProviders: BrainProviders | undefined;
  let lastTurnModel: string | null = null;
  let brainStatus: BrainStatus = { linked: false, model: null };
  const brainListeners = new Set<() => void>();
  const brainChanged = () => {
    for (const listener of brainListeners) {
      try {
        listener();
      } catch {
        continue;
      }
    }
  };

  const router = createTopicRouter(options.database, { clock, ...options.routing });
  const schedules = scheduleAccess(options.database);
  const selectConversation = connection.prepare("SELECT * FROM conversations WHERE id = ?");
  const unclassifiedTopic = connection.prepare("SELECT 1 FROM conversations WHERE id = ? AND needs_classification = 1");
  const needsClassification = (id: string) => unclassifiedTopic.get(id) !== undefined;
  const classificationPrompt = "[hub] This to-do topic is unclassified. Call classify_topic with daily or code before taking action. For code, include the repository only if clear.";
  const assignTopicRepository = connection.prepare(`
    UPDATE conversations SET needs_repository = 0, repository = ?, updated_at = ?
    WHERE id = ? AND machine_name IS NULL AND system = 0 AND code_system = 0 AND merged_into IS NULL AND needs_classification = 0
      AND (repository IS NULL OR ? IS NULL OR repository = ? COLLATE NOCASE)
      AND NOT EXISTS (SELECT 1 FROM tickets WHERE conversation_id = conversations.id AND form = 'code' AND repository IS NOT ? COLLATE NOCASE)
      AND NOT EXISTS (SELECT 1 FROM topic_merges WHERE source = conversations.id OR destination = conversations.id)
  `);
  const assignmentTurn = connection.prepare("SELECT 1 FROM turns WHERE id = ? AND conversation_id = ? AND state = 'running' AND ticket_writes_revoked = 0");
  const changeTopicHistory = connection.prepare("UPDATE topic_history_revision SET revision = revision + 1");
  const selectConversations = connection.prepare("SELECT * FROM conversations WHERE machine_name IS NULL AND merged_into IS NULL ORDER BY updated_at DESC, rowid DESC LIMIT ?");
  const selectUnanswered = connection.prepare(
    "SELECT * FROM conversation_entries WHERE conversation_id = ? AND hidden = 0 AND kind = 'question' AND json_extract(body, '$.answer') IS NULL ORDER BY seq DESC",
  );
  const selectOpenQuestions = connection.prepare(`
    SELECT e.id AS card, c.id AS topic, c.title, json_extract(e.body, '$.questions[0].prompt') AS prompt,
      e.created_at AS at, e.stream_seq AS position
    FROM conversation_entries e JOIN conversations c ON c.id = e.conversation_id
    WHERE e.stream_seq < ? AND e.hidden = 0 AND e.kind = 'question' AND json_extract(e.body, '$.answer') IS NULL
    ORDER BY e.stream_seq DESC LIMIT ?
  `);
  const pendingWorker = connection.prepare("SELECT 1 FROM light_task_questions WHERE entry = ? AND answered_by IS NULL");
  const dismissQuestion = connection.prepare(`
    UPDATE conversation_entries SET body = json_set(body, '$.answer', json_object('kind', 'dismissed', 'at', ?))
    WHERE conversation_id = ? AND id = ? AND hidden = 0 AND kind = 'question' AND json_extract(body, '$.answer') IS NULL
  `);
  const withdrawQuestion = connection.prepare(`
    UPDATE conversation_entries SET body = json_set(body, '$.answer', json_object('kind', 'withdrawn', 'reason', ?, 'at', ?))
    WHERE id = ? AND hidden = 0 AND kind = 'question' AND json_extract(body, '$.answer') IS NULL
  `);
  const incomingFilter = "hidden = 0 AND kind IN ('text', 'notice', 'delivery', 'question', 'chains')";
  const advanceRead = connection.prepare(`
    INSERT INTO topic_reads (conversation_id, read_seq)
    SELECT conversation_id, stream_seq FROM conversation_entries
    WHERE conversation_id = ? AND stream_seq = ? AND ${incomingFilter}
    ON CONFLICT(conversation_id) DO UPDATE SET read_seq = excluded.read_seq
    WHERE excluded.read_seq > topic_reads.read_seq
  `);
  const selectTopicPreview = connection.prepare(`
    WITH latest AS (
      SELECT body, created_at FROM conversation_entries
      WHERE conversation_id = ?1 AND hidden = 0 AND kind IN ('owner', 'text', 'notice', 'delivery', 'question')
      ORDER BY seq DESC LIMIT 1
    )
    SELECT coalesce((
      SELECT substr(coalesce(
        nullif(trim(json_extract(body, '$.textZh')), ''), nullif(trim(json_extract(body, '$.text')), ''), substr(json_extract(body, '$.attachments[0].name'), 1, 240),
        json_extract(body, '$.report.zh'), json_extract(body, '$.title.zh'), json_extract(body, '$.questions[0].prompt'),
        ''
      ), 1, 2000)
      FROM latest
    ), '') AS text,
    coalesce((
      SELECT nullif(trim(json_extract(body, '$.textZh')), '') IS NULL AND nullif(trim(json_extract(body, '$.text')), '') IS NULL
        AND json_extract(body, '$.attachments[0].name') IS NOT NULL
      FROM latest
    ), 0) AS file_name,
    (SELECT created_at FROM latest) AS message_at,
    coalesce((
      SELECT stream_seq FROM conversation_entries
      WHERE conversation_id = ?1 AND ${incomingFilter}
      ORDER BY stream_seq DESC LIMIT 1
    ), 0) AS incoming,
    (SELECT count(*) FROM conversation_entries
      WHERE conversation_id = ?1 AND ${incomingFilter}
        AND stream_seq > coalesce((SELECT read_seq FROM topic_reads WHERE conversation_id = ?1), 0)
    ) AS unread,
    EXISTS (
      SELECT 1 FROM conversation_entries
      WHERE conversation_id = ?1 AND hidden = 0 AND kind = 'question' AND json_extract(body, '$.answer') IS NULL
    ) AS awaiting_answer
  `);
  const savePending = connection.prepare("INSERT INTO pending_topic_inputs (id, body, created_at) VALUES (?, ?, ?)");
  const listPending = connection.prepare("SELECT * FROM pending_topic_inputs ORDER BY created_at, rowid");
  const deletePending = connection.prepare("DELETE FROM pending_topic_inputs WHERE id = ?");
  const activeRearrange = connection.prepare(`SELECT 1 FROM conversation_entries e
    LEFT JOIN turns t ON t.id = e.turn_id
    WHERE e.kind = 'notice' AND (e.taken = 0 OR t.state = 'running')
      AND (substr(e.prompt, 1, ?) = ? OR json_extract(e.body, '$.rearrange') = 1) LIMIT 1`);
  const selectSystem = connection.prepare("SELECT * FROM conversations WHERE system = 1");
  const selectCodeSystem = connection.prepare("SELECT * FROM conversations WHERE code_system = 1");
  const selectTurn = connection.prepare("SELECT * FROM turns WHERE id = ?");
  const selectTurns = connection.prepare("SELECT * FROM turns WHERE conversation_id = ? ORDER BY started_at, rowid");
  const selectRunningTurns = connection.prepare("SELECT * FROM turns WHERE state = 'running' ORDER BY rowid");
  const selectRunningTurn = connection.prepare("SELECT * FROM turns WHERE conversation_id = ? AND state = 'running' LIMIT 1");
  const updateWorkState = connection.prepare("UPDATE conversations SET state = ?, updated_at = ? WHERE id = ?");
  const insertTurn = connection.prepare(
    "INSERT INTO turns (id, conversation_id, provider, model, state, started_at) VALUES (?, ?, ?, ?, 'running', ?)",
  );
  const finishTurn = connection.prepare("UPDATE turns SET state = ?, reason = ?, ended_at = ?, ticket_writes_revoked = 1, proposed_title = NULL, waiting_until = NULL WHERE id = ?");
  const setWaiting = connection.prepare("UPDATE turns SET waiting_until = ? WHERE id = ?");
  const turnOutput = connection.prepare("SELECT 1 FROM conversation_entries WHERE turn_id = ? AND kind IN ('text', 'tool', 'question') LIMIT 1");
  const requeueInputs = connection.prepare("UPDATE conversation_entries SET taken = 0, turn_id = NULL WHERE turn_id = ? AND taken = 1 AND prompt IS NOT NULL RETURNING id");
  const revokeTicketWrites = connection.prepare("UPDATE turns SET ticket_writes_revoked = 1 WHERE id = ?");
  const changeTurnProvider = connection.prepare("UPDATE turns SET provider = ?, model = ? WHERE id = ?");
  const proposeTitle = connection.prepare(`
    UPDATE turns SET proposed_title = ?
    WHERE id = ? AND conversation_id = ? AND state = 'running' AND ticket_writes_revoked = 0 AND EXISTS (
      SELECT 1 FROM conversations WHERE id = turns.conversation_id AND merged_into IS NULL AND title_origin IN ('automatic', 'brain')
    )
  `);
  const applyTitle = connection.prepare(`
    UPDATE conversations SET title = turns.proposed_title, title_origin = 'brain'
    FROM turns
    WHERE turns.id = ? AND conversations.id = turns.conversation_id AND turns.proposed_title IS NOT NULL
      AND turns.ticket_writes_revoked = 0 AND conversations.merged_into IS NULL
      AND conversations.title_origin IN ('automatic', 'brain')
  `);
  const activateOwnerTopic = connection.prepare(`
    UPDATE conversations SET topic_state = 'active', updated_at = ?,
      title = CASE WHEN title_origin = 'automatic' AND title = '' THEN ? ELSE title END
    WHERE id = ?
  `);
  const originalPlacement = "r.moved_at IS NULL AND e.handed_over = 0 AND e.conversation_id = r.placed_in";
  const placedByRouter = `${originalPlacement} AND coalesce(r.owner_placed, r.owner_changed) = 0`;
  const joinedByRouter = `${placedByRouter} AND r.topic = r.placed_in`;
  const placement = `CASE WHEN ${joinedByRouter} THEN 'router-joined'
    WHEN ${placedByRouter} THEN 'router-opened'
    ELSE 'owner' END AS placement`;
  const entrySource = "conversation_entries AS e LEFT JOIN routing_decisions AS r ON r.entry = e.id AND e.kind = 'owner'";
  const routingColumns = `${placement}, CASE WHEN ${originalPlacement} AND r.owner_placed = 0 THEN r.rule END AS routing_rule, r.repository_cap`;
  const selectEntry = connection.prepare(`SELECT e.*, ${routingColumns} FROM ${entrySource} WHERE e.id = ?`);
  const scheduledInput = connection.prepare(`SELECT id FROM schedule_runs WHERE state = 'pending'
    AND ((entry = ? AND continuation_entry IS NULL) OR continuation_entry = ?)`);
  const continueSchedule = connection.prepare("UPDATE schedule_runs SET continuation_entry = ? WHERE id = ?");
  const priorInputs = connection.prepare(`SELECT kind, prompt, json_extract(body, '$.restartOf') AS restart_of, json_extract(body, '$.carries') AS carries, json_extract(body, '$.origin') AS origin,
    kind = 'owner' AND hidden = 0 AND json_extract(body, '$.delegated') IS NOT 1 AS authorizes
    FROM conversation_entries WHERE turn_id = ? AND taken = 1 AND kind IN ('owner', 'notice', 'delivery') AND prompt IS NOT NULL ORDER BY seq`);
  const ownerAppInput = connection.prepare(`SELECT json_extract(body, '$.ownerSession') AS session FROM conversation_entries
    WHERE conversation_id = ?1 AND turn_id IN ${authorizingTurns} AND taken = 1 AND kind = 'owner' AND hidden = 0
      AND json_extract(body, '$.delegated') IS NOT 1 ORDER BY stream_seq DESC LIMIT 1`);
  const flowFocusInput = connection.prepare(`SELECT json_extract(body, '$.flowFocus') AS focus FROM conversation_entries
    WHERE conversation_id = ?1 AND turn_id IN ${authorizingTurns} AND taken = 1 AND kind = 'owner' ORDER BY stream_seq DESC LIMIT 1`);
  const findMailReview = connection.prepare(`SELECT id FROM conversation_entries
    WHERE conversation_id = ? AND turn_id = ? AND taken = 1 AND hidden = 1 AND json_extract(body, '$.mailReview') = 1 LIMIT 1`);
  const mailReviewOf = (conversation: string, turn: string): string | undefined =>
    z.string().optional().parse(findMailReview.get(conversation, turn)?.["id"]);
  const selectOriginalRoute = connection.prepare("SELECT scope, placed_in FROM routing_decisions WHERE entry = ? AND owner_placed IS NOT 1 AND moved_at IS NULL AND brain_moved_at IS NULL");
  const hasQuote = connection.prepare(`
    SELECT 1 FROM conversation_entries WHERE conversation_id = ? AND quote_id = ? LIMIT 1
  `);
  const selectEntries = connection.prepare(
    `SELECT e.*, ${placement} FROM ${entrySource}
     WHERE e.conversation_id = ? AND e.hidden = 0 AND (e.seq > ? OR e.turn_id IN (SELECT id FROM turns WHERE conversation_id = ? AND state = 'running')) ORDER BY e.seq`,
  );
  const selectBoundaries = connection.prepare(`
    SELECT seq, turn_id, created_at FROM conversation_entries
    WHERE conversation_id = ? AND hidden = 0 AND kind <> 'tool' AND seq < ? ORDER BY seq DESC LIMIT ?
  `);
  const selectTurnStart = connection.prepare(`
    SELECT seq, turn_id, created_at FROM conversation_entries
    WHERE turn_id = ? AND conversation_id = ? AND hidden = 0 AND kind <> 'tool' AND seq >= ? ORDER BY seq LIMIT 1
  `);
  const selectPosition = connection.prepare("SELECT seq, turn_id, created_at FROM conversation_entries WHERE id = ? AND conversation_id = ? AND hidden = 0 AND seq < ?");
  const selectAtSeq = connection.prepare("SELECT created_at FROM conversation_entries WHERE conversation_id = ? AND seq = ?");
  const selectWindow = connection.prepare(`
    SELECT e.*, ${placement} FROM ${entrySource}
    WHERE e.conversation_id = ? AND e.hidden = 0 AND e.seq >= ? AND e.seq < ? AND (
      e.kind <> 'tool'
      OR NOT EXISTS (SELECT 1 FROM conversation_entries later WHERE later.turn_id = e.turn_id AND later.seq > e.seq AND later.hidden = 0)
      OR (e.turn_id IN (SELECT id FROM turns WHERE conversation_id = e.conversation_id AND state = 'running') AND json_extract(e.body, '$.state') = 'running')
    ) ORDER BY e.seq
  `);
  const selectEmptyEndings = connection.prepare(`
    SELECT * FROM turns WHERE conversation_id = ? AND started_at >= ? AND started_at < ? AND state IN ('interrupted', 'failed')
      AND NOT EXISTS (SELECT 1 FROM conversation_entries e WHERE e.turn_id = turns.id AND e.hidden = 0 AND e.kind <> 'owner')
    ORDER BY started_at DESC LIMIT ?
  `);
  const selectPendingBefore = connection.prepare(`
    SELECT e.*, ${placement} FROM ${entrySource}
    WHERE e.conversation_id = ? AND e.hidden = 0 AND e.seq < ? AND (
      e.kind = 'chains'
      OR (e.kind = 'question' AND json_extract(e.body, '$.answer') IS NULL)
      OR (e.kind = 'hold' AND json_extract(e.body, '$.state') = 'waiting')
    ) ORDER BY e.seq
  `);
  const selectAfter = connection.prepare("SELECT * FROM conversation_entries WHERE conversation_id = ? AND seq > ? AND hidden = 0 ORDER BY seq");
  const selectWaiting = connection.prepare(`SELECT e.*, ${routingColumns} FROM ${entrySource} WHERE e.taken = 0 ORDER BY e.created_at, e.rowid`);
  const selectTopicWaiting = connection.prepare(`SELECT e.*, ${routingColumns} FROM ${entrySource} WHERE e.conversation_id = ? AND e.taken = 0 ORDER BY e.seq`);
  const selectLastSeq = connection.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM conversation_entries WHERE conversation_id = ?");
  const insertEntry = connection.prepare(
    `INSERT INTO conversation_entries (id, conversation_id, seq, kind, turn_id, provider, body, prompt, taken, created_at, quote_id, hidden, stream_seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(stream_seq), 0) + 1 FROM conversation_entries))`,
  );
  const streamSelect = `SELECT e.*, ${routingColumns}, c.title AS topic_title, c.repository, c.needs_repository, c.system, c.code_system,
    CASE WHEN ${joinedByRouter} THEN NOT EXISTS (
      SELECT 1 FROM conversation_entries AS later WHERE later.conversation_id = e.conversation_id AND later.seq > e.seq AND later.kind = 'owner'
    ) END AS latest_owner
    FROM ${entrySource} JOIN conversations AS c ON c.id = e.conversation_id`;
  const selectStreamEntry = connection.prepare(`${streamSelect} WHERE e.id = ? AND e.hidden = 0`);
  const aggregateVisible = "c.machine_name IS NULL AND (e.kind <> 'notice' OR json_extract(e.body, '$.destinationRepository') IS NULL)";
  const selectStreamPage = connection.prepare(`${streamSelect} WHERE e.hidden = 0 AND ${aggregateVisible} AND e.stream_seq < ? ORDER BY e.stream_seq DESC LIMIT ?`);
  const scopeFilter = `AND CASE ?
    WHEN 'code' THEN (c.repository IS NOT NULL OR c.needs_repository = 1) AND ${aggregateVisible}
    WHEN 'daily' THEN c.repository IS NULL AND c.needs_repository = 0 AND ${aggregateVisible}
    ELSE c.repository = ? COLLATE NOCASE END`;
  const selectStreamScoped = connection.prepare(`${streamSelect} WHERE e.hidden = 0 AND e.stream_seq < ? ${scopeFilter} ORDER BY e.stream_seq DESC LIMIT ?`);
  const selectStreamAfter = connection.prepare(`${streamSelect} WHERE e.hidden = 0 AND ${aggregateVisible} AND e.stream_seq > ? ORDER BY e.stream_seq`);
  const selectScopedAfter = connection.prepare(`${streamSelect} WHERE e.hidden = 0 AND e.stream_seq > ? ${scopeFilter} ORDER BY e.stream_seq`);
  const updateBody = connection.prepare("UPDATE conversation_entries SET body = ? WHERE id = ?");
  const markTaken = connection.prepare(
    "UPDATE conversation_entries SET taken = 1, turn_id = COALESCE(turn_id, ?) WHERE coalesce(delivery_id, id) = ? AND conversation_id = ? AND taken = 0 RETURNING id",
  );
  const quietTurn = connection.prepare(`
    SELECT 1 FROM conversation_entries WHERE turn_id = ? AND hidden = 1 AND taken = 1
    AND NOT EXISTS (SELECT 1 FROM conversation_entries WHERE turn_id = ? AND hidden = 0 AND taken = 1)
    LIMIT 1
  `);
  const isQuiet = (turn: string) => quietTurn.get(turn, turn) !== undefined;
  const selectSession = connection.prepare("SELECT session, through, memory_seen, memory_offered, board_seen, turn_seen, entries_seen, tickets_seen FROM program_sessions WHERE conversation_id = ? AND provider = ?");
  const discardSession = connection.prepare("DELETE FROM program_sessions WHERE conversation_id = ? AND provider = ?");
  const upsertSession = connection.prepare(
    "INSERT INTO program_sessions (conversation_id, provider, session, through, updated_at) VALUES (?, ?, ?, 0, ?) ON CONFLICT (conversation_id, provider) DO UPDATE SET session = excluded.session, through = CASE WHEN program_sessions.session IS NULL OR program_sessions.session = excluded.session THEN program_sessions.through ELSE 0 END, memory_seen = CASE WHEN program_sessions.session IS NULL OR program_sessions.session = excluded.session THEN program_sessions.memory_seen ELSE 0 END, board_seen = CASE WHEN program_sessions.session IS NULL OR program_sessions.session = excluded.session THEN program_sessions.board_seen ELSE 0 END, turn_seen = CASE WHEN program_sessions.session IS NULL OR program_sessions.session = excluded.session THEN program_sessions.turn_seen END, updated_at = excluded.updated_at",
  );
  const advanceSession = connection.prepare(
    "INSERT INTO program_sessions (conversation_id, provider, session, through, updated_at) VALUES (?, ?, NULL, ?, ?) ON CONFLICT (conversation_id, provider) DO UPDATE SET through = excluded.through, memory_seen = MAX(program_sessions.memory_seen, program_sessions.memory_offered), board_seen = program_sessions.board_offered, turn_seen = ?, entries_seen = program_sessions.entries_offered, tickets_seen = program_sessions.tickets_offered, updated_at = excluded.updated_at",
  );
  const offerContext = connection.prepare(
    "INSERT INTO program_sessions (conversation_id, provider, session, through, turn_seen, memory_offered, board_offered, entries_offered, tickets_offered, updated_at) VALUES (?, ?, NULL, 0, ?, ?, ?, ?, ?, ?) ON CONFLICT (conversation_id, provider) DO UPDATE SET turn_seen = excluded.turn_seen, memory_offered = excluded.memory_offered, board_offered = excluded.board_offered, entries_offered = excluded.entries_offered, tickets_offered = excluded.tickets_offered",
  );
  const offerMemory = connection.prepare(
    "UPDATE program_sessions SET memory_offered = MAX(memory_offered, ?) WHERE conversation_id = ? AND provider = ?",
  );
  const selectConsumedSeq = connection.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM conversation_entries WHERE conversation_id = ? AND taken IS NOT 0");
  const insertBrainCommand = connection.prepare(
    "INSERT INTO brain_commands (command_id, conversation_id) VALUES (?, ?) ON CONFLICT (command_id) DO NOTHING",
  );
  const selectBrainCommand = connection.prepare("SELECT conversation_id, held, reported FROM brain_commands WHERE command_id = ?");
  const markHeld = connection.prepare("UPDATE brain_commands SET held = 1 WHERE command_id = ?");
  const markReported = connection.prepare("UPDATE brain_commands SET reported = 1 WHERE command_id = ?");

  const emit = (event: ConversationEvent) => {
    if (event.type === "entry" || event.type === "turn") {
      router.refresh();
    }
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        continue;
      }
    }
  };

  const publishBrainStatus = () => {
    const linked = link !== undefined;
    const reported = brainProviders?.model;
    const configured = brainProviders?.providers.find((provider) => provider.available && provider.model.trim() !== "")?.model;
    const model = linked ? (reported === undefined ? lastTurnModel ?? configured?.trim() ?? null : reported?.trim() || null) : null;
    if (brainStatus.linked !== linked || brainStatus.model !== model) {
      brainStatus = { linked, model };
      emit({ type: "brain", brain: brainStatus });
    }
  };

  const rememberTurnModel = (model: string) => {
    if (model.trim() !== "") lastTurnModel = model.trim();
    publishBrainStatus();
  };

  let chats: ReturnType<typeof machineChats> | undefined;
  const withMerge = (row: unknown): Conversation => {
    const topic = toConversation(row);
    const name = ConversationRow.parse(row).machine_name;
    if (name !== null && chats) topic.machine = chats.get(topic.id, name);
    const sources = topic.mergedInto === undefined ? corrections.mergedSources(topic.id) : [];
    const preview = selectTopicPreview.get(topic.id) as { text: string; file_name: number; message_at: number | null; incoming: number; unread: number; awaiting_answer: number };
    const pendingQuestions = preview.awaiting_answer === 1 && !topic.system && topic.mergedInto === undefined
      ? selectUnanswered.all(topic.id).map((entry) => toEntry(EntryRow.parse(entry)))
      : [];
    return {
      ...topic,
      ...(pendingQuestions.length === 0 ? {} : { pendingQuestions: pendingQuestions.filter((entry) => entry.kind === "question") }),
      ...(preview.text !== "" || preview.incoming > 0 ? {
        preview: { text: preview.file_name === 1 ? preview.text.replace(/\s+/gu, " ").trim() : plainPreview(preview.text), at: preview.message_at ?? undefined, incoming: preview.incoming, unread: preview.unread, awaitingAnswer: preview.awaiting_answer === 1 },
      } : {}),
      ...(corrections.pending(topic.id) ? { mergePending: true } : {}),
      ...(sources.length > 0 ? { mergedSources: sources } : {}),
    };
  };

  const rawGet = (id: string): Conversation | undefined => {
    const row = selectConversation.get(id);
    return row === undefined ? undefined : withMerge(row);
  };

  const get = (id: string): Conversation | undefined => {
    const topic = corrections.resolve(id);
    return topic === undefined ? undefined : rawGet(topic);
  };

  const getTurn = (id: string): Turn | undefined => {
    const row = selectTurn.get(id);
    return row === undefined ? undefined : toTurn(row);
  };

  const streamTurns = (entries: readonly StreamEntry[], scope?: TopicScope): Turn[] => {
    const turns = new Map<string, Turn>();
    for (const { entry } of entries) {
      if (entry.kind !== "owner" && entry.turn !== null && !turns.has(entry.turn)) {
        const turn = getTurn(entry.turn);
        if (turn !== undefined) {
          turns.set(turn.id, turn);
        }
      }
    }
    if (scope !== undefined) {
      for (const turn of selectRunningTurns.all().map(toTurn)) {
        if (isQuiet(turn.id)) continue;
        const topic = get(turn.conversation);
        if (topic !== undefined && topicInScope(topic, scope)) {
          turns.set(turn.id, turn);
        }
      }
    }
    return [...turns.values()];
  };

  const getEntry = (id: string): ConversationEntry | undefined => {
    const row = selectEntry.get(id);
    return row === undefined ? undefined : toEntry(EntryRow.parse(row));
  };

  const withQuote = (entry: ConversationEntry): ConversationEntry => {
    if (entry.kind !== "owner" || entry.quotedMessage === undefined) return entry;
    const quoted = selectEntry.get(entry.quotedMessage);
    if (quoted === undefined) return entry;
    const row = EntryRow.parse(quoted);
    const quotedText = row.hidden === 1 ? "" : quotePreview(toEntry(row));
    return quotedText === "" ? entry : { ...entry, quotedText };
  };

  const pageStreamEntry = (row: unknown): StreamEntry => {
    const item = toStreamEntry(row);
    return { ...item, entry: withQuote(item.entry) };
  };

  const summarizedStreamEntry = (row: unknown): StreamEntry => {
    const item = pageStreamEntry(row);
    return { ...item, entry: summarizeTool(item.entry) };
  };

  const pageEntry = (row: unknown) => summarizeTool(withQuote(toEntry(EntryRow.parse(row))));

  const windowStart = (topic: string, before: number, from: string | undefined): z.infer<typeof BoundaryRow> | undefined => {
    const rows = selectBoundaries.all(topic, before, topicWindowSize * 2 + 1).map((row) => BoundaryRow.parse(row));
    const named = from === undefined ? undefined : BoundaryRow.optional().parse(selectPosition.get(from, topic, before));
    const recent = rows[topicWindowSize - 1];
    let first = recent;
    let furthest = rows[topicWindowSize * 2 - 1]?.seq ?? 0;
    if (recent !== undefined && named !== undefined && named.seq < recent.seq) {
      first = named;
      furthest = BoundaryRow.optional().parse(selectBoundaries.all(topic, named.seq, topicWindowSize).at(-1))?.seq ?? 0;
    }
    if (first === undefined) return undefined;
    const start = first.turn_id === null ? undefined : BoundaryRow.optional().parse(selectTurnStart.get(first.turn_id, topic, furthest));
    const chosen = start !== undefined && start.seq < first.seq ? start : first;
    return selectBoundaries.get(topic, chosen.seq, 1) === undefined ? undefined : chosen;
  };

  const topicWindow = (topic: string, before = Number.MAX_SAFE_INTEGER, from?: string): TopicWindow => {
    const start = windowStart(topic, before, from);
    const entries = selectWindow.all(topic, start?.seq ?? 0, before).map(pageEntry);
    const following = z.object({ created_at: z.number() }).optional().parse(selectAtSeq.get(topic, before));
    const found = new Map<string, Turn>();
    for (const row of selectEmptyEndings.all(topic, start?.created_at ?? 0, following?.created_at ?? Number.MAX_SAFE_INTEGER, topicWindowSize)) {
      const turn = toTurn(row);
      found.set(turn.id, turn);
    }
    for (const entry of entries) {
      const turn = entry.kind === "owner" || entry.turn === null || found.has(entry.turn) ? undefined : getTurn(entry.turn);
      if (turn !== undefined) found.set(turn.id, turn);
    }
    const turns = [...found.values()].filter((turn) => !isQuiet(turn.id)).sort((a, b) => a.startedAt - b.startedAt);
    return { turns, entries, before: start?.seq ?? null };
  };

  const pendingBefore = (topic: string, before: number | null): ConversationEntry[] => {
    if (before === null) return [];
    const found = selectPendingBefore.all(topic, Number.MAX_SAFE_INTEGER).map(pageEntry);
    const rows = found.filter(({ seq }) => seq < before);
    if (!rows.some((entry) => entry.kind === "chains")) return rows;
    const unstarted = new Set(options.startCards?.().map((card) => card.ticket.id));
    for (const entry of found) {
      if (entry.kind === "chains" && entry.seq >= before) entry.chains.forEach(({ ticket }) => unstarted.delete(ticket));
    }
    return rows.reverse().filter((entry) => {
      if (entry.kind !== "chains") return true;
      const open = entry.chains.filter(({ ticket }) => unstarted.delete(ticket));
      return open.length > 0;
    }).reverse();
  };

  const latestWindow = (topic: string, from?: string): TopicWindow => {
    const window = topicWindow(topic, undefined, from);
    const running = selectRunningTurn.get(topic);
    const current = running === undefined ? undefined : toTurn(running);
    return current === undefined || isQuiet(current.id) || window.turns.some((turn) => turn.id === current.id)
      ? window : { ...window, turns: [...window.turns, current] };
  };

  const topicRevision = (topic: string): number => z.object({ history_revision: z.number().int() }).parse(selectConversation.get(topic)).history_revision;

  const resumeTopic = (id: string, { revision, after, before, open }: TopicResume): Omit<TopicResumed, "type"> | undefined => {
    const conversation = get(id);
    if (conversation === undefined || conversation.id !== id || topicRevision(id) !== revision) return undefined;
    const window = latestWindow(id);
    if (window.before !== null && window.before > after + 1) return undefined;
    const known = new Set(open);
    const changed = open.flatMap((entry) => {
      const row = selectStreamEntry.get(entry);
      const found = row === undefined ? undefined : summarizedStreamEntry(row).entry;
      return found === undefined || found.conversation !== id || found.seq > after ? [] : [found];
    });
    const entries = [...changed, ...window.entries.filter(({ seq }) => seq > after)].sort((a, b) => a.seq - b.seq);
    const seen = window.entries.findLast(({ seq }) => seq <= after)?.at ?? 0;
    const touched = new Set(entries.flatMap((entry) => entry.kind === "owner" || entry.turn === null ? [] : [entry.turn]));
    const turns = new Map(window.turns.filter((turn) => turn.state === "running" || turn.startedAt >= seen || known.has(turn.id) || touched.has(turn.id)).map((turn) => [turn.id, turn]));
    for (const turn of [...known, ...touched]) {
      const found = turns.has(turn) ? undefined : getTurn(turn);
      if (found !== undefined && found.conversation === id && !isQuiet(turn)) turns.set(turn, found);
    }
    return { conversation, entries, turns: [...turns.values()].sort((a, b) => a.startedAt - b.startedAt), pending: pendingBefore(id, before) };
  };

  const quoteOf = (id: string) => {
    const found = selectEntry.get(id);
    if (found === undefined) {
      return undefined;
    }
    const row = EntryRow.parse(found);
    if (row.hidden === 1) return undefined;
    const entry = toEntry(row);
    let item: Exclude<HistoryItem, { kind: "tool" }>;
    switch (entry.kind) {
      case "tool":
      case "question":
      case "chains":
      case "hold":
        return undefined;
      case "owner":
        item = { kind: "owner", text: entry.text, attachments: forBrain(entry.attachments) };
        break;
      case "text":
        item = { kind: "text", provider: row.provider === null ? null : Provider.parse(row.provider), text: entry.text };
        break;
      case "notice":
        item = { kind: "notice", text: entry.text };
        break;
      case "delivery":
        item = { kind: "notice", text: entry.files.length === 0 ? entry.text ?? entry.report?.zh ?? entry.title.zh : deliveryHistory(entry, references.get(entry.ticket)) };
        break;
    }
    return { conversation: entry.conversation, item };
  };

  const announce = (id: string) => {
    const conversation = rawGet(id);
    if (conversation !== undefined) {
      emit({ type: "conversation", conversation });
    }
  };

  const writeConversation = (id: string, fields: Readonly<Record<string, string | number | null>>) => {
    const names = Object.keys(fields);
    const assignments = [...names.map((name) => `${name} = ?`), "updated_at = ?"].join(", ");
    connection.prepare(`UPDATE conversations SET ${assignments} WHERE id = ?`).run(...names.map((name) => fields[name] ?? null), clock.now(), id);
  };

  const updateConversation = (id: string, fields: Readonly<Record<string, string | number | null>>) => {
    writeConversation(id, fields);
    announce(id);
  };

  const emitTurn = (id: string) => {
    const turn = getTurn(id);
    if (turn !== undefined && !isQuiet(id)) {
      emit({ type: "turn", turn });
    }
  };

  const emitEntry = (id: string) => {
    const row = selectStreamEntry.get(id);
    if (row !== undefined) {
      const item = pageStreamEntry(row);
      if (item.entry.kind !== "tool") announce(item.topic.id);
      emit({ type: "entry", ...item });
    }
  };

  const lastSeq = (conversation: string) => SeqRow.parse(selectLastSeq.get(conversation)).seq;

  interface NewEntry {
    readonly id?: string;
    readonly conversation: string;
    readonly kind: ConversationEntry["kind"];
    readonly turn: string | null;
    readonly provider?: Provider | null;
    readonly body: Readonly<Record<string, unknown>>;
    readonly prompt?: string;
    readonly at?: number;
    readonly quote?: string;
    readonly hidden?: true;
  }

  const writeEntry = (entry: NewEntry): string => {
    const id = entry.id ?? randomUUID();
    insertEntry.run(
      id,
      entry.conversation,
      lastSeq(entry.conversation) + 1,
      entry.kind,
      entry.turn,
      entry.provider ?? null,
      JSON.stringify(entry.body),
      entry.prompt ?? null,
      entry.prompt === undefined ? null : 0,
      entry.at ?? clock.now(),
      entry.quote ?? null,
      entry.hidden === true ? 1 : 0,
    );
    return id;
  };

  const addEntry = (entry: NewEntry): string => {
    const id = writeEntry(entry);
    emitEntry(id);
    return id;
  };

  const bodyOf = (id: string): Record<string, string> | undefined => {
    const row = selectEntry.get(id);
    if (row === undefined) {
      return undefined;
    }
    const parsed = Body.parse(JSON.parse(EntryRow.parse(row).body));
    const body: Record<string, string> = {};
    for (const [name, value] of Object.entries(parsed)) {
      if (typeof value === "string") {
        body[name] = value;
      }
    }
    return body;
  };

  const sendToBrain = (message: HubToBrain): boolean => {
    if (link === undefined || !link.ready) {
      return false;
    }
    try {
      link.connection.send(message);
      return true;
    } catch {
      return false;
    }
  };

  const routingNote = (row: EntryRow, match?: string): BrainInput["routing"] => {
    const rule = row.routing_rule;
    if (rule == null) return undefined;
    if (row.placement === "router-joined") {
      return { placement: "existing", rule, ...(row.repository_cap === 1 ? { repositoryCap: true } : {}) };
    }
    const topic = match === undefined ? undefined : get(match);
    if (topic === undefined || topic.id === row.conversation_id) return { placement: "new", rule };
    const characters = [...topics.summary(topic.id).replace(/\s+/gu, " ").trim()];
    const summary = characters.length > candidateSummaryLength
      ? `${characters.slice(0, candidateSummaryLength - 1).join("")}…`
      : characters.join("");
    return { placement: "new", rule, candidate: { id: topic.id, title: topic.title, summary } };
  };

  const deliver = (row: EntryRow) => {
    if (row.prompt === null || row.taken !== 0 || corrections.blocked(row.conversation_id, row.seq)) {
      return;
    }
    const mailReview = row.hidden === 1 && row.kind === "notice"
      && z.object({ mailReview: z.literal(true) }).safeParse(JSON.parse(row.body)).success;
    if (mailReview && (options.mailReviewEnabled !== true || link?.mailReview !== true)) return;
    const body = row.kind === "owner" ? Body.parse(JSON.parse(row.body)) : undefined;
    const attached = z.array(Attachment).catch([]).parse(body?.attachments ?? []);
    const scheduleRun = row.kind === "notice" ? scheduledInput.get(row.id, row.id)?.id : undefined;
    const input: BrainInput = {
      id: row.delivery_id ?? row.id, ...(row.delivery_id === null ? {} : { entry: row.id }),
      source: row.kind === "owner" ? "owner" : "hub",
      text: row.prompt + (row.kind === "owner" ? (options.workerQuestionContext?.(row.conversation_id, row.id) ?? "") : ""),
      attachments: forBrain(attached),
      ...(typeof scheduleRun === "string" ? { scheduleRun } : {}),
      ...(mailReview ? { mailReview: true } : {}),
      ...(body?.questionResponse === undefined ? {} : { questionResponse: body.questionResponse }),
    };
    const routing = routingNote(row, body?.possibleMatch);
    if (routing !== undefined) {
      input.routing = routing;
    }
    if (row.quote_id !== null) {
      const quoted = quoteOf(row.quote_id);
      if (quoted !== undefined) {
        const { item } = quoted;
        input.quote = Buffer.byteLength(JSON.stringify({ input, item })) < largestMessageBytes ? { id: row.quote_id, item } : {
          id: row.quote_id,
          ...(item.kind === "owner" ? { attachments: item.attachments } : {}),
        };
      }
    }
    if (body !== undefined && get(row.conversation_id)?.needsRepository === true) {
      input.needsRepository = true;
    }
    if (selectConversation.get(row.conversation_id)?.machine_name != null) {
      const quote = input.quote?.item;
      chats?.deliver(row.conversation_id, input.id, quote && quote.kind !== "tool" ? `Quoted message: ${quote.text}\n${input.text}` : input.text, attached);
      return;
    }
    if (!mailReview) {
      const selected = body?.brainChoice === undefined ? rawGet(row.conversation_id)?.brainChoice : body.brainChoice;
      if (selected) input.brainChoice = selected;
    }
    sendToBrain({ type: "input", conversation: row.conversation_id, input });
  };

  const openTopic = (at: number, title: string, scope: TopicScope, repository: string | null, titleOrigin: TitleOrigin = "automatic") => {
    const id = storeTopic(options.database, at, title, { repository, needsRepository: scope.kind === "code" && repository === null, titleOrigin });
    if (repository !== null) options.worked?.(repository);
    return id;
  };

  const createMoveDestination = (id: string, at: number, title?: string) => {
    const row = EntryRow.parse(selectEntry.get(id));
    const owner = OwnerEntry.parse(toEntry(row));
    const source = toConversation(selectConversation.get(row.conversation_id));
    const original = selectOriginalRoute.get(id);
    const repository = original?.["scope"] === "repository" ? rawGet(z.string().parse(original["placed_in"]))?.repository ?? source.repository : source.repository;
    const scope: TopicScope = original?.["scope"] === "daily" ? { kind: "daily" }
      : original?.["scope"] === "code" ? { kind: "code" }
      : repository !== null ? { kind: "repository", repository }
      : source.needsRepository === true ? { kind: "code" } : { kind: "daily" };
    const targetRepository = router.repositoryFor(owner.text, scope) ?? (title !== undefined && scope.kind === "code" ? source.repository : null);
    const capped = title === undefined ? undefined : router.cappedHandover(targetRepository, source.id, owner.text, at);
    return capped === undefined
      ? { target: openTopic(at, title ?? titleOf(owner.text, owner.attachments), scope, targetRepository, title === undefined ? "automatic" : "brain") }
      : { target: capped, repositoryCap: true as const };
  };

  const writeMoveNotice = (source: string, target: MoveNoticeTarget) => writeEntry({
    conversation: source, kind: "notice", turn: null,
    body: { text: text("notice.crossProjectMove", { repository: target.repository, topic: target.title || text("conversation.untitled") }),
      destination: target.id, destinationRepository: target.repository },
  });

  const corrections = createTopicCorrections({
    database: options.database,
    clock,
    archiveMilliseconds: options.archiveMilliseconds ?? defaultTopicArchiveMilliseconds,
    ready: () => link?.ready === true,
    send: sendToBrain,
    topic: rawGet,
    isRouted: (entry) => EntryRow.parse(selectEntry.get(entry)).routing_rule != null,
    createMoveDestination,
    writeMoveNotice,
    announceEntry: emitEntry,
    announce,
    historyChanged: (topics) => emit({ type: "topic.history", topics }),
    ticketsChanged: tickets.announce,
    deliverTopic: (id) => selectTopicWaiting.all(id).forEach((row) => deliver(EntryRow.parse(row))),
    saveSummary: topics.saveSummary,
  });

  const runningTurnOf = (conversation: string): Turn | undefined => {
    const row = selectRunningTurn.get(conversation);
    return row === undefined ? undefined : toTurn(row);
  };

  const budget = (conversation?: string | null): ReadingBudget => {
    const active = conversation == null ? undefined : runningTurnOf(conversation);
    const providers = brainProviders?.providers ?? [];
    const pinned = conversation == null || active ? undefined : rawGet(conversation)?.brainChoice;
    const preferred = pinned && providers.some((item) => item.provider === pinned.provider && providerUsable(item, clock.now())) ? pinned : undefined;
    const selection = active ?? preferred;
    const provider = (selection?.provider === "antigravity" ? undefined : selection?.provider) ?? nextBrainProvider(brainProviders?.order ?? [], providers, clock.now())?.provider ?? "gpt";
    const state = providers.find((item) => item.provider === provider);
    const model = selection?.model ?? state?.model;
    const learned = model === undefined ? undefined : state?.modelCapacities?.[model];
    return readingBudget(provider, typeof learned === "number" ? learned : state?.inputCapacity);
  };

  const writeRestartNotice = (turn: Turn): string | undefined => {
    if (mailReviewOf(turn.conversation, turn.id) !== undefined) return undefined;
    const inputs = z.array(PriorInput).parse(priorInputs.all(turn.id));
    const waited = turn.waitingUntil !== undefined;
    const remaining = waited ? inputs : inputs.filter((input) => input.restart_of === null);
    const partial = remaining.length < inputs.length;
    if (partial && remaining.length === 0) return undefined;
    const carries = waited ? inputs.flatMap((input) => input.restart_of === null ? [] : [input.restart_of, ...input.carries]) : [];
    const run = schedules.forTurn({ id: turn.id, conversation: turn.conversation });
    if (run !== undefined && !run.authorized) return undefined;
    const hubPrompts = remaining.filter((input) => input.kind !== "owner" || input.origin === "todo").map((input) => input.prompt);
    const id = writeEntry({
      conversation: turn.conversation, kind: "notice", turn: null,
      body: { text: text("notice.brainRestartContinuation"), restartOf: turn.id, ...(carries.length === 0 ? {} : { carries }), ...(hubPrompts.some((prior) => prior.startsWith(rearrangePrefix)) ? { rearrange: true } : {}) },
      prompt: brainRestartPrompt(turn.id, {
        ownerAuthorized: partial ? remaining.some((input) => input.authorizes === 1) : ownerAppInput.get(turn.conversation, turn.id) !== undefined,
        ...(partial ? { remaining: remaining.map(({ kind, prompt }) => ({ owner: kind === "owner", prompt })) } : { hubInputs: hubPrompts }),
      }),
      ...(isQuiet(turn.id) ? { hidden: true } : {}),
    });
    if (run !== undefined) continueSchedule.run(id, run.id);
    return id;
  };

  const endTurn = (id: string, outcome: TurnOutcome, reason: string | null, { applied = false, restarting = false } = {}) => {
    const row = selectTurn.get(id);
    if (row === undefined || row.state !== "running") {
      return;
    }
    const turn = toTurn(row);
    let continuation: string | undefined;
    let requeued: string[] = [];
    const startEntries: string[] = [];
    let fellBack = false;
    connection.exec("BEGIN IMMEDIATE");
    try {
      if (restarting && row.ticket_writes_revoked === 0) {
        if (turn.waitingUntil !== undefined && turnOutput.get(id) === undefined) {
          requeued = requeueInputs.all(id).map((entry) => z.string().parse(entry["id"]));
        } else {
          continuation = writeRestartNotice(turn);
        }
      }
      if (outcome === "completed") {
        applyTitle.run(id);
      }
      const changed = new Set(connection.prepare("SELECT ticket_id FROM turn_start_tickets WHERE turn_id = ?").all(id).map((row) => Number(row["ticket_id"])));
      const cards = changed.size === 0 ? [] : options.startCards?.() ?? [];
      const dependsOn = (ticket: number, root: number, seen = new Set<number>()): boolean => {
        if (ticket === root) return true;
        if (seen.has(ticket)) return false;
        seen.add(ticket);
        return cards.find((card) => card.ticket.id === ticket)?.ticket.waits.some((wait) => !wait.waived && dependsOn(wait.ticket, root, seen)) ?? false;
      };
      const selected = cards.filter((card) => card.startable && [...changed].some((ticket) => dependsOn(ticket, card.ticket.id)));
      if (selected.length > 0) startEntries.push(writeEntry({ conversation: turn.conversation, kind: "chains", turn: id, body: { chains: selected.map((card) => ({ ticket: card.ticket.id, fingerprint: card.fingerprint })) } }));
      for (const ticketId of changed) {
        const ticket = tickets.get(ticketId);
        if (ticket?.lane?.late && (ticket.state === "waiting" || ticket.state === "working")) {
          startEntries.push(writeEntry({ conversation: turn.conversation, kind: "notice", turn: id,
            body: { text: text("conversation.chains.auto", { batch: ticket.lane.number!, ticket: ticket.code }) } }));
        }
      }
      if (continuation === undefined && requeued.length === 0 && needsClassification(turn.conversation)) {
        connection.prepare("UPDATE conversations SET needs_classification = 0 WHERE id = ?").run(turn.conversation);
        fellBack = true;
      }
      finishTurn.run(outcome, reason, clock.now(), id);
      topics.finish(turn.conversation, id, outcome);
      if (applied && mailReviewOf(turn.conversation, id) === undefined) {
        advanceSession.run(turn.conversation, turn.provider, SeqRow.parse(selectConsumedSeq.get(turn.conversation)).seq, clock.now(), id);
      }
      updateWorkState.run(runningTurnOf(turn.conversation) === undefined ? "idle" : "working", clock.now(), turn.conversation);
      corrections.archiveAfterTurn(turn.conversation);
      connection.exec("COMMIT");
    } catch (error) {
      connection.exec("ROLLBACK");
      throw error;
    }
    if (fellBack) options.routing?.report?.(`To-do topic ${turn.conversation} defaulted to daily at the end of turn ${id} (${outcome}).`);
    emitTurn(id);
    if (continuation !== undefined) emitEntry(continuation);
    for (const entry of requeued) emitEntry(entry);
    for (const entry of startEntries) emitEntry(entry);
    announce(turn.conversation);
    corrections.finishOfflineMerges();
  };

  const history = (conversation: string, through: number, exclude: ReadonlySet<string>): HistoryItem[] =>
    selectAfter
      .all(conversation, through)
      .map((row) => EntryRow.parse(row))
      .filter((row) => !exclude.has(row.id))
      .map(toHistoryItem);

  const providerOfTurn = (turn: string): Provider | null => {
    const found = getTurn(turn);
    return found === undefined || found.provider === "antigravity" ? null : found.provider;
  };

  const appendField = (id: string, field: "text" | "output", delta: string) => {
    const body = bodyOf(id);
    const entry = getEntry(id);
    if (body === undefined || entry === undefined) {
      return;
    }
    body[field] = (body[field] ?? "") + delta;
    updateBody.run(JSON.stringify(body), id);
    emit({ type: "delta", conversation: entry.conversation, entry: id, field, text: delta });
  };

  const known = (conversation: string, turn: string) => {
    const found = getTurn(turn);
    return found?.state === "running" && found.conversation === conversation;
  };

  const receive = (message: BrainMessage) => {
    switch (message.type) {
      case "usage.attempt": {
        if (!known(message.conversation, message.turn)) return;
        if (message.model.trim() && getTurn(message.turn)?.model !== message.model) {
          changeTurnProvider.run(message.provider, message.model, message.turn);
          if (!isQuiet(message.turn)) emitTurn(message.turn);
        }
        connection.prepare(`INSERT INTO brain_usage (turn, attempt, topic, provider, model, at, seed) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (turn, attempt) DO UPDATE SET model = excluded.model, seed = coalesce(excluded.seed, brain_usage.seed)`).run(message.turn, message.attempt, message.conversation, message.provider, message.model, clock.now(), message.seed === null ? null : JSON.stringify(message.seed));
        return;
      }
      case "usage.update": {
        if (known(message.conversation, message.turn)) connection.prepare(`UPDATE brain_usage SET model = ?, input = ?, cache_read = ?, cache_write = ?, output = ?, reasoning = ?, cost_usd = ? WHERE turn = ? AND attempt = ? AND topic = ?`).run(message.model, message.input, message.cacheRead, message.cacheWrite, message.output, message.reasoning, message.costUsd, message.turn, message.attempt, message.conversation);
        return;
      }
      case "providers": {
        brainProviders = message;
        publishBrainStatus();
        brainChanged();
        return;
      }
      case "hello": {
        if (link !== undefined) {
          link.ready = true;
          link.mailReview = message.mailReview === true;
        }
        const defaults = options.brainDefaults?.();
        if (defaults?.length) sendToBrain({ type: "defaults", defaults });
        const order = options.order?.();
        if (order !== undefined) {
          sendToBrain({ type: "order", order: [...order] });
        }
        const running = new Set(message.running.map((item) => `${item.conversation}\n${item.turn}`));
        let resumedModel: string | null = null;
        for (const turn of selectRunningTurns.all().map(toTurn)) {
          if (selectConversation.get(turn.conversation)?.machine_name != null) continue;
          if (!running.has(`${turn.conversation}\n${turn.id}`)) {
            endTurn(turn.id, "interrupted", brainRestartedReason, { restarting: true });
          } else if (turn.model?.trim()) {
            resumedModel = turn.model;
          }
        }
        if (resumedModel !== null) rememberTurnModel(resumedModel);
        for (const item of message.running) {
          const turn = getTurn(item.turn);
          if (turn !== undefined && turn.state !== "running") {
            sendToBrain({ type: "interrupt", conversation: item.conversation });
          }
        }
        corrections.sync();
        for (const row of selectWaiting.all().map((value) => EntryRow.parse(value))) {
          if (selectConversation.get(row.conversation_id)?.machine_name == null) deliver(row);
        }
        return;
      }
      case "turn.started": {
        const topic = rawGet(message.conversation);
        if (topic?.mergedInto !== undefined) {
          sendToBrain({ type: "interrupt", conversation: topic.id });
        }
        if (topic === undefined || topic.mergedInto !== undefined || getTurn(message.turn) !== undefined) {
          return;
        }
        const entries: string[] = [];
        connection.exec("BEGIN IMMEDIATE");
        try {
          if (topic.brainChoice?.provider === message.provider && topic.provider !== message.provider) {
            discardSession.run(message.conversation, message.provider);
          }
          insertTurn.run(message.turn, message.conversation, message.provider, message.model, clock.now());
          for (const input of message.inputs) {
            const entry = markTaken.get(message.turn, input, message.conversation);
            if (entry !== undefined) entries.push(z.string().parse(entry["id"]));
          }
          connection.exec("COMMIT");
        } catch (error) {
          connection.exec("ROLLBACK");
          throw error;
        }
        rememberTurnModel(message.model);
        for (const entry of entries) emitEntry(entry);
        emitTurn(message.turn);
        if (!isQuiet(message.turn)) updateConversation(message.conversation, { state: "working", provider: message.provider });
        return;
      }
      case "input.taken": {
        const turn = getTurn(message.turn);
        const wasQuiet = isQuiet(message.turn);
        const entry = turn?.state === "running" && turn.conversation === message.conversation
          ? markTaken.get(message.turn, message.input, message.conversation) : undefined;
        if (turn !== undefined && entry !== undefined) {
          if (message.memoryRevision !== undefined) {
            offerMemory.run(message.memoryRevision, message.conversation, turn.provider);
          }
          emitEntry(z.string().parse(entry["id"]));
          if (wasQuiet && !isQuiet(turn.id)) {
            emitTurn(turn.id);
            updateConversation(turn.conversation, { state: "working", provider: turn.provider });
          }
        }
        return;
      }
      case "input.withdrawing":
        corrections.withdrawing(message.conversation, message.turn, message.input);
        return;
      case "input.withdrawn":
        corrections.withdrawn(message.conversation, message.input);
        return;
      case "topic.paused":
        corrections.paused(message.merge, message.conversation);
        return;
      case "provider.changed": {
        if (!known(message.conversation, message.turn)) {
          return;
        }
        changeTurnProvider.run(message.to, message.model, message.turn);
        rememberTurnModel(message.model);
        if (isQuiet(message.turn)) return;
        emitTurn(message.turn);
        addEntry({
          conversation: message.conversation,
          kind: "notice",
          turn: message.turn,
          body: {
            text: text("notice.providerChanged", {
              from: providerNames[message.from],
              to: providerNames[message.to],
              reason: message.reason,
            }),
          },
        });
        updateConversation(message.conversation, { provider: message.to });
        return;
      }
      case "turn.waiting": {
        if (!known(message.conversation, message.turn)) return;
        setWaiting.run(message.until, message.turn);
        emitTurn(message.turn);
        return;
      }
      case "text": {
        if (!known(message.conversation, message.turn) || isQuiet(message.turn)) {
          return;
        }
        const id = `${message.turn}:${message.block}`;
        if (getEntry(id) === undefined) {
          addEntry({
            id,
            conversation: message.conversation,
            kind: "text",
            turn: message.turn,
            provider: providerOfTurn(message.turn),
            body: { text: message.delta, model: getTurn(message.turn)?.model },
          });
        } else {
          appendField(id, "text", message.delta);
        }
        return;
      }
      case "tool.started": {
        if (!known(message.conversation, message.turn) || isQuiet(message.turn) || isPrivateAppToolEvent(message.name)) {
          return;
        }
        const id = `${message.turn}:${message.call}`;
        if (getEntry(id) === undefined) {
          addEntry({
            id,
            conversation: message.conversation,
            kind: "tool",
            turn: message.turn,
            provider: providerOfTurn(message.turn),
            body: { name: message.name, input: message.input, output: "", state: "running" },
          });
        }
        return;
      }
      case "tool.output": {
        if (known(message.conversation, message.turn)) {
          appendField(`${message.turn}:${message.call}`, "output", message.delta);
        }
        return;
      }
      case "tool.finished": {
        const id = `${message.turn}:${message.call}`;
        const body = bodyOf(id);
        if (!known(message.conversation, message.turn) || body === undefined) {
          return;
        }
        body["state"] = message.ok ? "done" : "failed";
        if (message.output !== null) {
          body["output"] = message.output;
        }
        updateBody.run(JSON.stringify(body), id);
        emitEntry(id);
        return;
      }
      case "turn.finished": {
        if (known(message.conversation, message.turn)) {
          endTurn(message.turn, message.outcome, message.reason, { applied: message.applied ?? message.outcome === "completed" });
        }
        return;
      }
      case "session": {
        const topic = rawGet(message.conversation);
        if (topic !== undefined && topic.mergedInto === undefined) {
          upsertSession.run(message.conversation, message.provider, message.session, clock.now());
        }
        return;
      }
      case "prepare": {
        const running = runningTurnOf(message.conversation);
        if (running !== undefined && mailReviewOf(message.conversation, running.id) !== undefined) {
          sendToBrain({ type: "prepared", request: message.request, session: null, history: [],
            memory: message.provider === "deepseek" ? null : options.memory?.brief(message.conversation, null) ?? null });
          return;
        }
        const topic = selectConversation.get(message.conversation);
        if (topic?.["merged_into"] != null) {
          sendToBrain({ type: "prepared", request: message.request, session: null, history: [], memory: null });
          return;
        }
        if (message.fresh) {
          discardSession.run(message.conversation, message.provider);
        }
        const found = selectSession.get(message.conversation, message.provider);
        const session = found === undefined ? undefined : SessionRow.parse(found);
        const given = session?.session ?? null;
        const memory = options.memory;
        const structured = message.seed !== undefined;
        const turnSeen = session?.turn_seen ?? null;
        const snapshot = structured && !message.steer && (message.seed || given === null || turnSeen === null);
        const seen = snapshot || message.steer || !structured || session === undefined || turnSeen === null ? undefined
          : { turn: turnSeen, entries: session.entries_seen, tickets: TicketLines.parse(JSON.parse(session.tickets_seen)) };
        const memoryRevision = memory?.revision() ?? 0;
        const memorySeen = session === undefined || snapshot || (given === null && !message.steer) ? null
          : Math.max(session.memory_seen, message.steer ? session.memory_offered : 0);
        const brief = memory?.brief(message.conversation, memorySeen) ?? null;
        const board = !structured || message.steer ? undefined
          : snapshot ? topics.seedBoard(clock.now()) : topics.boardChanges(session?.board_seen ?? 0);
        if (!message.steer && get(message.conversation) !== undefined) {
          offerContext.run(message.conversation, message.provider, snapshot ? null : turnSeen, memoryRevision, board?.revision ?? session?.board_seen ?? 0,
            SeqRow.parse(selectConsumedSeq.get(message.conversation)).seq, JSON.stringify(topics.openTicketLines()), clock.now());
        }
        const exclude = new Set(message.exclude);
        const prepared: Prepared = {
          type: "prepared",
          request: message.request,
          session: given,
          ...(topic?.["needs_classification"] === 1 ? { classificationPrompt } : {}),
          history: structured || message.steer ? [] : history(message.conversation, session?.through ?? 0, exclude),
          memory: brief,
          ...(snapshot ? { seed: topics.seed(message.conversation, exclude, message.continuing === true, board?.omitted ?? 0) } : {}),
          ...(seen === undefined ? {} : { changes: topics.seed(message.conversation, exclude, message.continuing === true, 0, seen) }),
          ...(board === undefined ? {} : { board: board.entries.map((entry) => seen !== undefined && entry.id === message.conversation ? { ...entry, status: "" } : entry) }),
          ...(!message.steer && topic?.["title_origin"] === "automatic" ? { automaticTitle: true as const } : {}),
          ...(message.steer ? { memoryRevision } : {}),
        };
        const store = options.attachments;
        if (store && message.images?.length) {
          const current = link;
          void attachmentPreviews(store, message.images).then((previews) => {
            if (current === link) sendToBrain({ ...prepared, previews });
          });
        } else {
          sendToBrain(prepared);
        }
        return;
      }
    }
  };

  const holdCardId = (command: string) => `hold-${command}`;

  const holdStateOf = (command: CommandRecord, hold: Hold): HoldEntryState =>
    hold.answer ?? (command.state === "held" ? "waiting" : "withdrawn");

  const syncHold = (command: CommandRecord) => {
    const id = holdCardId(command.id);
    const row = selectEntry.get(id);
    const hold = options.hold?.(command.id);
    if (row === undefined || hold === undefined) {
      return;
    }
    const body = JSON.parse(EntryRow.parse(row).body) as Record<string, unknown>;
    const state = holdStateOf(command, hold);
    if (body["state"] !== state) {
      updateBody.run(JSON.stringify({ ...body, state }), id);
      emitEntry(id);
    }
  };

  const showHold = (command: CommandRecord, conversation: string) => {
    const hold = options.hold?.(command.id);
    if (hold === undefined) {
      return;
    }
    if (selectEntry.get(holdCardId(command.id)) !== undefined) {
      syncHold(command);
      return;
    }
    const characters = [...command.command];
    const cut = characters.length > holdCardLimit;
    addEntry({
      id: holdCardId(command.id), conversation, kind: "hold", turn: runningTurnOf(conversation)?.id ?? null,
      body: {
        command: command.id, fingerprint: hold.fingerprint, target: command.target, account: command.account, cwd: command.cwd,
        text: cut ? `${characters.slice(0, holdCardLimit - 1).join("")}…` : command.command, cut, description: hold.description, state: holdStateOf(command, hold),
      },
    });
  };

  const reportHeld = (command: CommandRecord) => {
    const row = selectBrainCommand.get(command.id);
    if (row === undefined) {
      return;
    }
    const value = BrainCommandRow.parse(row);
    const topic = corrections.resolve(value.conversation_id);
    if (command.state === "held") {
      markHeld.run(command.id);
      if (topic !== undefined) showHold(command, topic);
      return;
    }
    syncHold(command);
    if (value.held === 0 || value.reported === 1 || !finishedStates.includes(command.state)) {
      return;
    }
    markReported.run(command.id);
    const output = commands
      .output(command.id)
      .map((chunk) => chunk.data)
      .join("");
    const notice = text("notice.heldOutcome", { state: text(`command.state.${command.state}`), command: command.command });
    const prompt = heldPrompt(command, output, value.conversation_id, budget(value.conversation_id).report);
    if (topic === undefined) {
      tell(null, notice, prompt);
    } else {
      postHubEntry({ conversation: topic, kind: "notice", turn: null, body: { text: notice }, prompt });
    }
  };

  for (const row of connection.prepare("SELECT body FROM conversation_entries WHERE kind = 'hold' AND json_extract(body, '$.state') = 'waiting'").all()) {
    const command = commands.get(z.string().parse(JSON.parse(z.string().parse(row["body"]))["command"]));
    if (command !== undefined) syncHold(command);
  }

  const unsubscribeCommands = commands.subscribe((event) => {
    if (event.type === "command") {
      reportHeld(event.command);
    }
  });

  const create = (title = "", system = false, scope?: TopicScope): Conversation => {
    const id = storeTopic(options.database, clock.now(), title, {
      system, titleOrigin: title === "" && !system ? "automatic" : "owner",
      ...(scope?.kind === "code" ? { needsRepository: true } : {}),
      ...(scope?.kind === "repository" ? { repository: scope.repository } : {}),
    });
    if (scope?.kind === "repository") options.worked?.(scope.repository);
    const conversation = get(id);
    if (conversation === undefined) {
      throw new Error(`Conversation ${id} was not stored`);
    }
    emit({ type: "conversation", conversation });
    return conversation;
  };

  const noticeTarget = (ticket: number | null): string => {
    if (ticket === null) {
      const system = selectSystem.get();
      return system === undefined ? create("System", true).id : toConversation(system).id;
    }
    return tickets.topic(ticket);
  };

  const postHubEntry = (entry: NewEntry): string => {
    const id = addEntry(entry);
    const stored = selectEntry.get(id);
    updateConversation(entry.conversation, { topic_state: "active" });
    if (stored !== undefined) {
      deliver(EntryRow.parse(stored));
    }
    return entry.conversation;
  };

  function tell(ticket: number | null, notice: string, prompt: string, hidden = false, screenshots?: readonly ScreenshotReport[]): string {
    const direct = ticket !== null && tickets.get(ticket)?.directDelivery !== undefined;
    const privateNotice = hidden || direct;
    return postHubEntry({
      conversation: noticeTarget(ticket), kind: "notice", turn: null, body: { text: privateNotice ? "" : notice, ...(screenshots === undefined ? {} : { screenshots }) },
      prompt: direct ? `${prompt}\nHandle this task internally. The conversation shows the final result or failure automatically. Do not send a progress reply, expose a ticket code or ask the owner to use a ticket card.` : prompt,
      ...(privateNotice ? { hidden: true as const } : {}),
    });
  }

  const deliveryEntry = (conversation: string, delivery: Delivery): NewEntry => ({
    conversation, kind: "delivery", turn: null,
    body: { ticket: delivery.ticket, title: delivery.title, text: delivery.text, textZh: delivery.textZh, report: delivery.report ?? null, files: delivery.files, light: delivery.light },
    ...(delivery.light === true ? {} : { prompt: delivery.prompt }),
  });

  const taskProgress = (work: StoredWorkEvent) => {
    const ticket = tickets.get(work.ticket);
    if (ticket?.form !== "task" || ticket.directDelivery !== undefined || ticketProject(ticket) !== null || ticket.conversation === null) return;
    const event = work.event;
    if (event.kind !== "text" && !(event.kind === "phase" && (event.phase === "started" || event.phase === "resumed"))) return;
    const key = event.kind === "text" ? `text-${event.block}` : `phase-${work.seq}`;
    const hash = createHash("sha256").update(key).digest("hex").slice(0, 24);
    const id = `task-work-${work.ticket}-${work.attempt}-${hash}`;
    const previous = selectEntry.get(id);
    const old = previous === undefined ? undefined : JSON.parse(EntryRow.parse(previous).body) as { text: string; seq: number };
    if (old !== undefined && old.seq >= work.seq) return;
    const value = event.kind === "text" ? (old?.text ?? text("notice.taskProgress", { ticket: ticket.code })) + event.delta : text("notice.taskStarted", { ticket: ticket.code });
    const body = { text: value, ticket: work.ticket, seq: work.seq };
    if (previous === undefined) addEntry({ id, conversation: ticket.conversation, kind: "notice", turn: null, body, at: work.at });
    else { updateBody.run(JSON.stringify(body), id); emitEntry(id); }
  };

  const publishOwner = (id: string): StreamEntry => {
    const row = selectStreamEntry.get(id);
    const item = pageStreamEntry(row);
    announce(item.topic.id);
    emit({ type: "entry", ...item });
    deliver(EntryRow.parse(row));
    return item;
  };

  const pendingQuestions = connection.prepare("SELECT * FROM conversation_entries WHERE conversation_id = ? AND kind = 'question' AND json_extract(body, '$.answer') IS NULL AND id NOT IN (SELECT entry FROM light_task_questions) ORDER BY seq DESC LIMIT 1");
  const answerByMessage = (conversation: string, message: string) => {
    for (const raw of pendingQuestions.all(conversation)) {
      const row = EntryRow.parse(raw);
      const body = JSON.parse(row.body) as Record<string, unknown>;
      updateBody.run(JSON.stringify({ ...body, answer: { kind: "message", text: message } }), row.id);
      emitEntry(row.id);
    }
  };

  const writeOwner = (
    conversation: Conversation, message: string, attachments: readonly Attachment[],
    { quotedMessage, possibleMatch, id, at, origin, markQuestions = true, delegated, ownerSession, flowFocus, brainChoice }: OwnerMessageSource & { origin?: "todo"; quotedMessage?: string | undefined; possibleMatch?: string | undefined; id?: string; at?: number; markQuestions?: boolean } = {},
  ): string => {
    if (brainChoice !== undefined && !conversation.machine) {
      connection.prepare("UPDATE conversations SET brain_choice = ? WHERE id = ?").run(brainChoice ? JSON.stringify(brainChoice) : null, conversation.id);
    }
    activateOwnerTopic.run(clock.now(), titleOf(message, attachments), conversation.id);
    if (markQuestions) answerByMessage(conversation.id, message);
    return writeEntry({
      ...(id === undefined ? {} : { id }), ...(at === undefined ? {} : { at }),
      ...(quotedMessage === undefined ? {} : { quote: quotedMessage }),
      conversation: conversation.id, kind: "owner", turn: null,
      body: { text: message, attachments, brainChoice: brainChoice === undefined ? conversation.brainChoice ?? null : brainChoice, possibleMatch, origin, delegated: delegated === true ? true : undefined, ownerSession, flowFocus },
      prompt: message + (delegated === true
        ? "\n[hub] The brain relayed this message on the owner's behalf. It carries no new owner confirmation."
        : "") + (flowFocus === undefined ? "" : `\n${options.flowFocusNote?.(flowFocus, conversation) ?? flowFocusNote(flowFocus)}`)
        + (origin === "todo" ? "\n[hub] This message was handed off from a to-do. Discuss the requirements and a plan with the owner before filing issues or opening any ticket; proceed only after the owner agrees in this topic." : ""),
    });
  };

  const sendDirect = (topic: string | undefined, message: string, attachments: readonly Attachment[], quotedMessage?: string, id?: string, source: OwnerMessageSource = {}): StreamEntry | undefined => {
    const explicit = topic === undefined ? undefined : get(topic);
    if (topic !== undefined && explicit === undefined) {
      return undefined;
    }
    const quote = quotedMessage === undefined ? undefined : quoteOf(quotedMessage);
    if (quotedMessage !== undefined && (quote === undefined || (explicit !== undefined && explicit.id !== quote.conversation))) {
      return undefined;
    }
    const conversation = explicit ?? (quote === undefined ? undefined : get(quote.conversation));
    if (conversation?.machine) {
      chats?.refresh();
      const chat = chats?.get(conversation.id, conversation.machine.name);
      if (!chat) return undefined;
      if (source.delegated || !chat.online || !chat.engine || !chat.engines.includes(chat.engine)) return undefined;
    }
    return conversation === undefined ? undefined : publishOwner(writeOwner(conversation, message, attachments, { ...source, quotedMessage, ...(id === undefined ? {} : { id }) }));
  };

  const routingCandidate = (topic: string | undefined, scope: TopicScope, allowArchived = false): Conversation | undefined => {
    const found = topic === undefined ? undefined : rawGet(topic);
    return found !== undefined && !found.system && !found.mergePending && found.mergedInto === undefined && topicInScope(found, scope)
      && (found.topicState === "active" || (allowArchived && router.recentlyArchived(found.id))) ? found : undefined;
  };

  const automaticDestination = (scope: TopicScope, routing: Routing) => {
    const proposed = routingCandidate(routing.topic ?? undefined, scope, true);
    const capped = router.cappedTopic(proposed?.repository ?? routing.repository, proposed?.id, routing.scores);
    const destination = capped === undefined ? proposed : rawGet(capped);
    const proposal: RoutingProposal = {
      ...routing,
      decided: { ...routing.decided, topic: destination?.id ?? null },
      ...(destination?.topicState === "archived" ? { reopen: true } : {}),
      ...(capped === undefined ? {} : { repositoryCap: true, possibleMatch: undefined }),
    };
    return { destination, proposal };
  };

  const placeOwner = (
    id: string, at: number, { message, attachments, scope, delegated, ownerSession, brainChoice }: z.infer<typeof PendingBody>, conversation: Conversation | undefined,
    { repository, proposal, ownerChanged = false, pending, record, origin }: {
      repository: string | null; proposal?: RoutingProposal | undefined; ownerChanged?: boolean; pending?: Routing; record?: (topic: string) => void; origin?: "todo";
    },
  ): StreamEntry => {
    connection.exec("BEGIN IMMEDIATE");
    try {
      if (pending !== undefined) {
        ({ destination: conversation, proposal } = automaticDestination(scope, pending));
      }
      const match = conversation === undefined && !ownerChanged ? routingCandidate(proposal?.possibleMatch, scope, true) : undefined;
      if (conversation === undefined) {
        const topic = openTopic(at, titleOf(message, attachments), scope, repository);
        conversation = toConversation(selectConversation.get(topic));
      }
      if (origin === "todo" && repository === null) {
        connection.prepare("UPDATE conversations SET needs_classification = 1 WHERE id = ?").run(conversation.id);
      }
      writeOwner(conversation, message, attachments, { id, at, possibleMatch: match?.id, origin, delegated, ownerSession, brainChoice });
      if (proposal !== undefined) router.record(id, conversation.id, scope.kind, proposal, at, { ownerChanged, ownerPlaced: pending === undefined });
      if (pending !== undefined) deletePending.run(id);
      record?.(conversation.id);
      connection.exec("COMMIT");
    } catch (error) {
      connection.exec("ROLLBACK");
      throw error;
    }
    if (proposal !== undefined) router.log(id, conversation.id, scope.kind, proposal, ownerChanged);
    return publishOwner(id);
  };

  const finishRouting = (id: string, at: number, body: z.infer<typeof PendingBody>, routing: Routing): StreamEntry =>
    placeOwner(id, at, body, undefined, {
      repository: routing.repository, pending: routing,
    });

  corrections.finishOfflineMerges();
  for (const row of listPending.all().map((row) => PendingInput.parse(row))) {
    const body = PendingBody.parse(JSON.parse(row.body));
    finishRouting(row.id, row.created_at, body, router.routeNow({ text: body.message, attachments: body.attachments, scope: body.scope, at: row.created_at }, recoveredReason));
  }

  const routingSends = new Map<string, { readonly body: z.infer<typeof PendingBody>; readonly result: Promise<StreamEntry | undefined> }>();

  const streamSend = async (
    id: string, topic: string | undefined, message: string, attachments: readonly Attachment[],
    { quotedMessage, scope = { kind: "daily" } as const, newTopic, proposal, delegated, ownerSession, brainChoice }: StreamSendOptions = {},
  ): Promise<StreamEntry | undefined> => {
    if (!newTopic && proposal === undefined && (topic !== undefined || quotedMessage !== undefined)) {
      return sendDirect(topic, message, attachments, quotedMessage, id, { delegated, ownerSession, brainChoice });
    }
    const at = clock.now();
    const body = { message, attachments: [...attachments], scope, delegated, ownerSession, brainChoice };
    if (newTopic || proposal !== undefined) {
      const destination = newTopic ? undefined : routingCandidate(topic, scope, proposal?.reopen === true && topic === proposal.decided.topic);
      if (!newTopic && destination === undefined) return undefined;
      return placeOwner(id, at, body, destination, {
        repository: newTopic ? router.repositoryFor(message, scope) : null,
        proposal, ownerChanged: proposal !== undefined && proposal.decided.topic !== (destination?.id ?? null),
      });
    }
    savePending.run(id, JSON.stringify(body), at);
    const result = router.route({ text: message, attachments, scope, at }, { purpose: "send" })
      .then((routing) => closing ? undefined : finishRouting(id, at, body, routing));
    routingSends.set(id, { body, result });
    try {
      return await result;
    } finally {
      routingSends.delete(id);
    }
  };

  const repeatOf = (id: string, request: OwnerSend): SendOutcome | Promise<SendOutcome> | undefined => {
    const named = request.conversation ?? (request.proposal === undefined && request.newTopic !== true ? request.topic : undefined);
    const row = selectStreamEntry.get(id);
    if (row !== undefined) {
      const item = pageStreamEntry(row);
      const { entry } = item;
      const same = entry.kind === "owner"
        && sameMessage({ text: entry.text, attachments: entry.attachments, quote: entry.quotedMessage ?? null, delegated: JSON.parse(StreamRow.parse(row).body).delegated === true }, request)
        && (named === undefined || corrections.resolve(named) === corrections.resolve(entry.conversation));
      return same ? { ok: true, item } : conflict;
    }
    const routing = routingSends.get(id);
    if (routing !== undefined) {
      const same = named === undefined && sameMessage({ text: routing.body.message, attachments: routing.body.attachments, quote: null, delegated: routing.body.delegated }, request);
      return same ? routing.result.then((item): SendOutcome => (item === undefined ? notFound : { ok: true, item })) : conflict;
    }
    return undefined;
  };

  const sendOwner = async (request: OwnerSend): Promise<SendOutcome> => {
    const repeat = request.id === undefined ? undefined : repeatOf(request.id, request);
    if (repeat !== undefined) {
      return repeat;
    }
    const id = request.id ?? randomUUID();
    const item = request.conversation === undefined
      ? await streamSend(id, request.topic, request.text, request.attachments, request)
      : sendDirect(request.conversation, request.text, request.attachments, request.quotedMessage, id, request);
    return item === undefined ? notFound : { ok: true, item };
  };

  const cancelWaiting = (id: string, turn: string) => {
    for (const value of selectTopicWaiting.all(id)) {
      const row = EntryRow.parse(value);
      markTaken.get(turn, row.id, id);
      emitEntry(row.id);
    }
  };

  if (options.chat) {
    chats = machineChats(options.database, options.chat, {
      create: (name) => {
        const id = storeTopic(options.database, clock.now(), name);
        connection.prepare("UPDATE conversations SET machine_name = ? WHERE id = ?").run(name, id);
        return id;
      },
      announce: (id) => updateConversation(id, {}),
      running: runningTurnOf, receive,
      summary: topics.machineSummary,
      start: (id, turn, engine, model, input) => {
        const provider = engine === "codex" ? "gpt" : engine === "dsh" ? "deepseek" : engine;
        insertTurn.run(turn, id, provider, model, clock.now());
        revokeTicketWrites.run(turn);
        const entry = markTaken.get(turn, input, id);
        if (entry) emitEntry(String(entry.id));
        emitTurn(turn);
        updateConversation(id, { state: "working", provider: provider === "antigravity" ? null : provider });
      },
      next: (id, turn, available) => {
        const first = selectTopicWaiting.get(id);
        if (!first) return;
        if (available) deliver(EntryRow.parse(first));
        else {
          cancelWaiting(id, turn);
          addEntry({ conversation: id, kind: "notice", turn, body: { text: text("machine.chatUnavailable") } });
        }
      },
      cancel: cancelWaiting,
      handoff: (id, turn, message, repository, attachments) => {
        const destination = create(titleOf(message), false, repository ? { kind: "repository", repository } : { kind: "code" });
        const name = get(id)?.title ?? "";
        sendDirect(destination.id, `[${name}] ${message}`, attachments, undefined, undefined, { delegated: true });
        addEntry({ conversation: id, kind: "notice", turn, body: { text: text("machine.handoff", { title: destination.title }), destination: destination.id, ...(repository ? { destinationRepository: repository } : {}) } });
      },
    });
  }

  return {
    create,
    rearrange: (repository) => {
      if (activeRearrange.get(rearrangePrefix.length, rearrangePrefix) !== undefined) return undefined;
      const title = repository == null ? "重新编排" : `重新编排 · ${repository}`;
      const id = storeTopic(options.database, clock.now(), title, { repository: repository ?? null, titleOrigin: "owner" });
      const conversation = get(id);
      if (conversation === undefined) throw new Error(`Conversation ${id} was not stored`);
      emit({ type: "conversation", conversation });
      postHubEntry({ conversation: id, kind: "notice", turn: null, body: { text: title }, prompt: rearrangePrompt(repository, tickets.list({ open: true, limit: Number.MAX_SAFE_INTEGER })) });
      return conversation;
    },
    topics,
    tell,
    writeHealthNotice: (notice) => {
      const topics = [0, 1].map((code) => {
        const row = code === 0 ? selectSystem.get() : selectCodeSystem.get();
        return row === undefined ? storeTopic(options.database, clock.now(), "System", { system: code === 0, codeSystem: code === 1, needsRepository: code === 1 }) : toConversation(row).id;
      });
      const entries = topics.map((conversation) => {
        writeConversation(conversation, { topic_state: "active" });
        return writeEntry({ conversation, kind: "notice", turn: null, body: { text: notice } });
      });
      return { topics, entries };
    },
    publishHealthNotice: ({ topics, entries }) => {
      for (const topic of topics) announce(topic);
      for (const entry of entries) emitEntry(entry);
    },
    inbox: (topic, source, message) => {
      const id = topic ?? create(source).id;
      updateConversation(id, { topic_state: "active" });
      const entry = addEntry({ conversation: id, kind: "notice", turn: null, body: { source, text: message } });
      return { topic: id, entry };
    },
    deliver: (delivery) => postHubEntry(deliveryEntry(noticeTarget(delivery.ticket), delivery)),
    writeDelivery: (conversation, delivery) => writeEntry(deliveryEntry(conversation, delivery)),
    writeConfirmation: (conversation, turn, message) => writeEntry({
      conversation, turn, kind: "text", provider: providerOfTurn(turn), body: { text: message },
    }),
    tidyTopics: (prompt) => {
      postHubEntry({ conversation: noticeTarget(null), kind: "notice", turn: null, body: { text: "", topicTidy: true }, prompt, hidden: true });
    },
    systemNotice: (notice) => {
      addEntry({ conversation: noticeTarget(null), kind: "notice", turn: null, body: { text: notice } });
    },
    topicsMerged: (source, destination) => {
      const link = (id: string) => {
        const topic = rawGet(id);
        return { topic: id, title: topic?.title || text("conversation.untitled"), ...(topic?.repository ? { repository: topic.repository } : {}) };
      };
      const merged = { source: link(source), destination: link(destination) };
      const notice = text("notice.topicsMerged", { source: merged.source.title, destination: merged.destination.title });
      addEntry({ conversation: noticeTarget(null), kind: "notice", turn: null, body: { text: notice, merged } });
    },
    writePromptNotice: (id, conversation, notice, prompt, source) => {
      writeEntry({ id, conversation, kind: "notice", turn: null, body: { text: notice, source }, ...(prompt === undefined ? {} : { prompt }) });
    },
    writeMoveNotice,
    writeMailReview: (id, conversation, prompt) => {
      writeEntry({ id, conversation, kind: "notice", turn: null, body: { text: "", mailReview: true }, prompt, hidden: true });
    },
    deliverMailReview: (id) => {
      const row = EntryRow.optional().parse(selectEntry.get(id));
      if (row !== undefined) deliver(row);
    },
    mailReviewOf,
    mailReviewReady: () => link?.ready === true && link.mailReview && (brainProviders?.providers.some((state) =>
      state.provider !== "deepseek" && state.failed === undefined && providerUsable(state, clock.now())) ?? false),
    publishPromptNotice: (id) => {
      const row = EntryRow.optional().parse(selectEntry.get(id));
      if (row === undefined) return;
      updateConversation(row.conversation_id, { topic_state: "active" });
      emitEntry(id);
      deliver(row);
    },
    writeWorkerQuestion: (conversation, id, message) => {
      writeEntry({ id, conversation, kind: "question", turn: id, body: {
        questions: [{ id: "worker", prompt: message, required: true, multiple: false, options: [] }], answer: null,
      } });
    },
    get,
    announce,
    announceEntry: emitEntry,
    taskProgress,
    list: (limit = 50) => {
      chats?.refresh();
      return [...(chats?.list() ?? []).map((id) => rawGet(id)!), ...selectConversations.all(limit).map(withMerge)];
    },
    refreshMachines: () => chats?.refresh(),
    switchMachine: (id, engine) => chats?.switch(id, engine) ? get(id) : undefined,
    move: corrections.move,
    handover: corrections.handover,
    rename: corrections.rename,
    proposeTitle: (conversation, turn, title) => link?.ready === true && proposeTitle.run(title, turn, conversation).changes > 0,
    merge: corrections.merge,
    undoMerge: corrections.undoMerge,
    mergeForBrain: (current, turn, destination, sources) => link?.ready === true && assignmentTurn.get(turn, current) !== undefined
      ? (() => {
          const result = corrections.mergeForBrain(current, destination, sources);
          const tidy = connection.prepare("SELECT 1 FROM conversation_entries WHERE turn_id = ? AND hidden = 1 AND json_extract(body, '$.topicTidy') = 1").get(turn);
          if (tidy !== undefined) {
            const record = connection.prepare("INSERT OR REPLACE INTO topic_tidy_merges (source, destination) VALUES (?, ?)");
            result.filter(({ result: value }) => value === "merge queued").forEach(({ topic }) => record.run(topic, destination));
          }
          return result;
        })() : undefined,
    restoreArchived: (id) => {
      const topic = get(id);
      if (topic?.topicState === "archived" && topic.mergedInto === undefined) updateConversation(id, { topic_state: "active" });
    },
    markRead: (id, through) => {
      if (advanceRead.run(id, through).changes > 0) announce(id);
    },
    archive: corrections.archive,
    archiveForBrain: corrections.archiveForBrain,
    archiveIdle: corrections.archiveIdle,
    historyRevision: corrections.revision,
    detail: (id, from) => {
      const conversation = get(id);
      if (conversation === undefined) {
        return undefined;
      }
      const window = latestWindow(conversation.id, conversation.id === id ? from : undefined);
      return { conversation, ...window, pending: pendingBefore(conversation.id, window.before), revision: topicRevision(conversation.id) };
    },
    resume: resumeTopic,
    topicPage: (id, before, from) => {
      const conversation = get(id);
      return conversation === undefined ? undefined : topicWindow(conversation.id, before, from);
    },
    tool: (conversation, id) => {
      const entry = getEntry(id);
      return entry?.kind === "tool" && entry.conversation === corrections.resolve(conversation) ? entry : undefined;
    },
    turns: (id) => selectTurns.all(corrections.resolve(id) ?? id).map(toTurn).filter((turn) => !isQuiet(turn.id)),
    entries: (id, after = 0) => {
      const topic = corrections.resolve(id);
      return topic === undefined ? [] : selectEntries.all(topic, after, topic).map((row) => toEntry(EntryRow.parse(row)));
    },
    stream: (before = Number.MAX_SAFE_INTEGER, limit = streamPageSize, repository) => {
      const scope: TopicScope | undefined = repository === null ? { kind: "daily" }
        : typeof repository === "string" ? { kind: "repository", repository } : repository;
      const rows = scope === undefined ? selectStreamPage.all(before, limit + 1)
        : selectStreamScoped.all(before, scope.kind, scope.kind === "repository" ? scope.repository : null, limit + 1);
      const entries = rows.slice(0, limit).reverse().map(summarizedStreamEntry);
      const next = rows.length > limit ? (entries[0]?.position ?? null) : null;
      return { entries, turns: streamTurns(entries, scope), before: next };
    },
    streamAfter: (after, scope) => {
      const rows = scope === undefined ? selectStreamAfter.all(after)
        : selectScopedAfter.all(after, scope.kind, scope.kind === "repository" ? scope.repository : null);
      const entries = rows.map(summarizedStreamEntry);
      return { entries, turns: streamTurns(entries, scope), before: null };
    },
    askOwner: (conversation, turn, questions) => {
      if (!known(conversation, turn)) return undefined;
      const entry = addEntry({ conversation, turn, kind: "question", body: { questions, answer: null } });
      const topic = get(conversation);
      if (topic !== undefined) options.asked?.(topic, entry, questions);
      return entry;
    },
    withdrawQuestion: (id, reason) => {
      if (pendingWorker.get(id) !== undefined) return "worker";
      if (withdrawQuestion.run(reason, clock.now(), id).changes === 0) {
        const row = selectStreamEntry.get(id);
        return row?.["kind"] === "question" ? "settled" : "not_found";
      }
      emitEntry(id);
      return "withdrawn";
    },
    listOpenQuestions: (before, limit) => {
      const rows = selectOpenQuestions.all(before, limit + 1);
      const questions = rows.slice(0, limit).map((row) => OpenQuestion.parse(row));
      return { questions, before: rows.length > limit ? questions.at(-1)?.position ?? null : null };
    },
    dismissQuestion: (conversation, id) => {
      let dispatch: (() => void) | undefined;
      let changed: boolean;
      connection.exec("BEGIN IMMEDIATE");
      try {
        changed = dismissQuestion.run(clock.now(), conversation, id).changes !== 0;
        if (changed) dispatch = options.dismissWorkerQuestion?.(id);
        connection.exec("COMMIT");
      } catch (error) {
        connection.exec("ROLLBACK");
        throw error;
      }
      if (changed) emitEntry(id);
      dispatch?.();
      const row = selectEntry.get(id);
      if (!row || row["hidden"] !== 0) return undefined;
      const entry = toEntry(EntryRow.parse(row));
      return entry.kind === "question" && entry.conversation === conversation ? entry : undefined;
    },
    answerQuestions: (conversation, id, answers, source) => {
      const row = selectEntry.get(id);
      const topic = get(conversation);
      if (row === undefined || topic === undefined) return undefined;
      const parsed = toEntry(EntryRow.parse(row));
      if (parsed.kind !== "question" || parsed.conversation !== topic.id || parsed.answer !== null) return undefined;
      const byId = new Map(answers.map((answer) => [answer.question, answer]));
      if (byId.size !== answers.length || answers.some((answer) => !parsed.questions.some((question) => question.id === answer.question))) return undefined;
      const normalized: QuestionAnswer[] = [];
      const lines: string[] = [];
      for (const question of parsed.questions) {
        const answer = byId.get(question.id) ?? { question: question.id, options: [], text: "" };
        const typed = answer.text.trim();
        const selected = answer.options;
        if (new Set(selected).size !== selected.length || (!question.multiple && selected.length > 1) || selected.some((id) => !question.options.some((option) => option.id === id)) || (question.required && !typed && selected.length === 0)) return undefined;
        normalized.push({ question: question.id, options: selected, text: typed });
        const labels = selected.map((id) => question.options.find((option) => option.id === id)!.label).join("、");
        const summary = labels && typed ? text("question.withNote", { labels, note: typed }) : labels || typed || text("question.skipped");
        lines.push(`${question.prompt}：${summary}`);
      }
      const worker = parsed.questions[0]?.options.length === 0;
      const message = worker ? normalized[0]!.text : lines.join("\n");
      let dispatch: (() => void) | undefined;
      let owner: string;
      connection.exec("BEGIN IMMEDIATE");
      try {
        updateBody.run(JSON.stringify({ questions: parsed.questions, answer: { kind: "card", answers: normalized } }), id);
        owner = writeOwner(topic, message, [], { ...source, markQuestions: false });
        if (worker) {
          dispatch = options.queueWorkerAnswer?.(conversation, id, owner, message);
          if (dispatch === undefined) {
            connection.exec("ROLLBACK");
            return undefined;
          }
        }
        connection.prepare("UPDATE conversation_entries SET prompt = ?, body = json_set(body, '$.questionResponse', json(?)) WHERE id = ?").run(worker ? `${message}\n[hub] This answer has already been sent to the worker. Do not relay it again.` : `${message}\n[hub] Structured question answers: ${JSON.stringify({ card: id, answers: normalized })}`, JSON.stringify({ card: id, answers: normalized }), owner);
        connection.exec("COMMIT");
      } catch (error) {
        connection.exec("ROLLBACK");
        throw error;
      }
      emitEntry(id);
      dispatch?.();
      const item = publishOwner(owner);
      return item.entry.kind === "owner" ? item.entry : undefined;
    },
    send: (topic, message, attachments = [], quotedMessage) => {
      const item = sendDirect(topic, message, attachments, quotedMessage);
      return item?.entry.kind === "owner" ? item.entry : undefined;
    },
    previewStream: async ({ text, attachmentNames, scope }, signal) => {
      const routing = await router.route({ text, attachments: attachmentNames.map((name) => ({ name })), scope, at: clock.now() }, { purpose: "preview", signal });
      if (closing) return { proposal: RoutingProposal.parse(routing), title: null };
      const { destination, proposal } = automaticDestination(scope, routing);
      return { proposal: RoutingProposal.parse(proposal), title: destination?.title ?? null };
    },
    sendToStream: (topic, message, attachments, options) => streamSend(randomUUID(), topic, message, attachments, options),
    sendTodoHandoff: (message, routingText, record, source) => {
      const repository = router.repositoryForTodo(routingText);
      const scope: TopicScope = repository === null ? { kind: "daily" } : { kind: "repository", repository };
      return placeOwner(randomUUID(), clock.now(), { ...source, message, attachments: [], scope }, undefined, { repository, record, origin: "todo" });
    },
    sendOwner,
    budget,
    readQuote: (conversation, id, offset) => {
      const quote = hasQuote.get(conversation, id) === undefined ? undefined : quoteOf(id);
      if (quote === undefined || offset > quote.item.text.length) {
        return undefined;
      }
      const { text } = quote.item;
      let end = Math.min(offset + budget(conversation).page, text.length);
      const last = text.charCodeAt(end - 1);
      if (end < text.length && last >= 0xd800 && last <= 0xdbff) {
        end += 1;
      }
      return { text: text.slice(offset, end), next: end < text.length ? end : null };
    },
    needsClassification,
    classifyTopic: (conversation, turn, scope) => {
      if (!link?.ready || assignmentTurn.get(turn, conversation) === undefined) return "An active topic turn is required.";
      const repository = scope.kind === "repository" ? scope.repository : null;
      const result = connection.prepare(`
        UPDATE conversations SET needs_classification = 0, repository = ?, needs_repository = ?, updated_at = ?
        WHERE id = ? AND needs_classification = 1 AND merged_into IS NULL
          AND NOT EXISTS (SELECT 1 FROM topic_merges WHERE source = conversations.id OR destination = conversations.id)
      `).run(repository, Number(scope.kind === "code"), clock.now(), conversation);
      if (result.changes === 0) return "Only an unclassified to-do topic without a pending merge can be classified.";
      changeTopicHistory.run();
      if (repository !== null) options.worked?.(repository);
      announce(conversation);
      return undefined;
    },
    assignRepository: (conversation, turn, repository, target = conversation) => {
      if (link?.ready !== true || assignmentTurn.get(turn, conversation) === undefined) return "An active topic turn is required.";
      const topic = rawGet(target);
      if (topic === undefined) return "Topic not found.";
      if (needsClassification(target)) return "Use classify_topic in the unclassified to-do topic first.";
      if (topic.system || topic.machine) return "System topics cannot be moved.";
      if (topic.mergedInto !== undefined) return "Merged topics cannot be moved.";
      if (corrections.pending(target)) return "Topics with a pending merge cannot be moved.";
      if (topic.repository !== null && repository !== null && topic.repository.toLowerCase() !== repository.toLowerCase()) {
        return "A repository topic cannot be moved directly to another repository.";
      }
      if (assignTopicRepository.run(repository, clock.now(), target, repository, repository, repository).changes === 0) {
        return "Topic has tickets belonging to a different repository or no repository.";
      }
      changeTopicHistory.run();
      if (repository !== null) options.worked?.(repository);
      announce(target);
      return undefined;
    },
    retryWaiting: (id, choice) => {
      const conversation = get(id);
      if (conversation === undefined || conversation.machine) return undefined;
      const running = runningTurnOf(conversation.id);
      if (running?.waitingUntil === undefined || brainProviders === undefined || !brainOffers(brainProviders.providers, choice)
        || !sendToBrain({ type: "turn.retry", conversation: conversation.id, choice })) return undefined;
      updateConversation(conversation.id, { brain_choice: JSON.stringify(choice) });
      return get(conversation.id);
    },
    interrupt: (id) => {
      const conversation = get(id);
      if (conversation === undefined) {
        return undefined;
      }
      const running = runningTurnOf(conversation.id);
      if (running !== undefined) {
        if (conversation.machine) { chats?.interrupt(id, running.id); return get(id); }
        revokeTicketWrites.run(running.id);
        if (!sendToBrain({ type: "interrupt", conversation: conversation.id })) {
          endTurn(running.id, "interrupted", brainAbsentReason);
        }
      }
      return get(id);
    },
    recordCommand: (command, conversation) => {
      const topic = corrections.resolve(conversation);
      if (topic === undefined) {
        return;
      }
      insertBrainCommand.run(command, topic);
      const record = commands.get(command);
      if (record?.state === "held") {
        markHeld.run(command);
        showHold(record, topic);
      }
    },
    commandProject: (command) => {
      const row = selectBrainCommand.get(command);
      if (row === undefined) return null;
      return get(BrainCommandRow.parse(row).conversation_id)?.repository ?? null;
    },
    linked: () => link !== undefined,
    brainStatus: () => brainStatus,
    brainReady: () => link?.ready === true,
    activeTurnProvider: (conversation, turn) => {
      const current = getTurn(turn);
      return link?.ready === true && current?.state === "running" && current.conversation === conversation && current.provider !== "antigravity" && !get(conversation)?.machine ? current.provider : undefined;
    },
    ownerAppTurn: (conversation, turn) => ownerAppInput.get(conversation, turn) !== undefined
      && schedules.forTurn({ conversation, id: turn }) === undefined,
    ownerSession: (conversation, turn) => {
      const session = ownerAppInput.get(conversation, turn)?.session;
      return typeof session === "string" ? OwnerSession.parse(JSON.parse(session)) : undefined;
    },
    flowFocus: (conversation, turn) => {
      const focus = flowFocusInput.get(conversation, turn)?.focus;
      if (typeof focus !== "string") return undefined;
      const parsed = FlowFocus.safeParse(JSON.parse(focus));
      return parsed.success ? parsed.data : undefined;
    },
    providers: () => (link === undefined ? undefined : brainProviders),
    sendDefaults: (defaults) => sendToBrain({ type: "defaults", defaults }),
    sendOrder: (order) => {
      sendToBrain({ type: "order", order: [...order] });
    },
    routingSettled: () => router.settled(),
    watchBrain: (listener) => {
      brainListeners.add(listener);
      return () => {
        brainListeners.delete(listener);
      };
    },
    attach: (connection) => {
      const previous = link;
      const current = { connection, ready: false, mailReview: false };
      link = current;
      brainProviders = undefined;
      lastTurnModel = null;
      previous?.connection.close();
      publishBrainStatus();
      brainChanged();
      connection.send({ type: "hello", protocol: protocolVersion, ...(options.extraMcp?.length ? { extraMcp: [...options.extraMcp] } : {}) });
      return {
        receive: (message) => {
          if (link === current && !("conversation" in message && selectConversation.get(message.conversation)?.machine_name != null)) {
            receive(message);
          }
        },
        detach: () => {
          if (link === current) {
            link = undefined;
            corrections.finishOfflineMerges();
            brainProviders = undefined;
            lastTurnModel = null;
            publishBrainStatus();
            brainChanged();
          }
        },
      };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      closing = true;
      chats?.close();
      corrections.close();
      router.close();
      unsubscribeCommands();
      link?.connection.close();
      link = undefined;
      brainStatus = { linked: false, model: null };
      listeners.clear();
      brainListeners.clear();
    },
  };
}
