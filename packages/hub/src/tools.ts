import type { Batches } from "./batches.js";
import {
  Questions,
  QuestionWithdrawalReason,
  CodeEngineChoice,
  TaskDeliveryMode,
  type HubFeature,
  type ReadingBudget,
  type Ticket,
  ProgramId,
  AntigravityRow,
  DifficultyRow,
  unofferedChanges,
  codeKinds,
  CommitRef,
  ConversationId,
  type CommandRecord,
  CommandRequest,
  Difficulty,
  difficulties,
  finishedStates,
  GeneratedText,
  gitHubAccounts,
  defaultGitHubAccount,
  deploymentFile,
  MaterialName,
  MachineName,
  MessageId,
  TopicRename,
  mergedCommit,
  AttachmentId,
  type Attachment,
  openIssueNumbers,
  Platform,
  platforms,
  RepositoryName,
  ProjectName,
  isLocalProjectId,
  localProjectRefusal,
  roundCap,
  type TicketRound,
  TicketKind,
  TicketReference,
  ticketReference,
  ticketReferencePattern,
  ticketKinds,
  taskKinds,
  isAppWriteTool,
  isPrivateAppTool,
  isTodoTool,
  type LocalProjectDeclared, knownWorkstreams, projectLevel, workstreamDescription, WorkstreamId, workstreamList,
} from "@super-agent2/protocol";
import { z } from "zod";
import type { AppGateway } from "./app-gateway.js";
import { appDefinitions, appToolCall, appToolError } from "./app-tools.js";
import { todoDefinitions, todoToolError, type TodoToolCall } from "./todo-tools.js";
import { mailTriageDefinition, mailTriageTool, type MailTriage } from "./mail-triage.js";
import type { ArrangeOutcome, ChainArranger, StateOutcome, TicketOutcome } from "./chains.js";
import type { StartDefaults } from "./defaults.js";
import type { CommandService } from "./commands.js";
import { failureWords, type FailureLoop, type LoopOutcome } from "./failure-loop.js";
import type { ConversationService } from "./conversations.js";
import type { AttachmentStore } from "./attachments.js";
import type { TicketFiles } from "./files.js";
import type { FilingOutcome, IssueFiler } from "./filing.js";
import type { createFollowUps } from "./follow-ups.js";
import type { MemoryService } from "./memories.js";
import { memoryCall, memoryDefinitions } from "./memory-tools.js";
import { topicCall, topicDefinitions } from "./topic-tools.js";
import { allowanceReport, chainProgress, choiceText, clip, commandReport, reportPage, tail, commandSummary, decisionLine, pinText, decisionReport, programsProbeNote, repairReport, repairLines, ticketLine, ticketReport, waitedLine } from "./reports.js";
import { TicketError, type TicketService } from "./tickets.js";
import { type TicketTurn, TicketWriteRefused } from "./ticket-versions.js";
import type { LocalProjects } from "./local-projects.js";
import { applyFlowPatch, FlowDefinition, FlowId, FlowPatch, type FlowProblem, type FlowTriggerAction, pagePath, ScheduleFields, ScheduleId, scheduleDefinition } from "@super-agent2/protocol";
import { FlowRefused, type Flows } from "./flows.js";
import { ScheduleRefused, type Schedules } from "./schedules.js";
import type { TaskTickets } from "./task-tickets.js";
import { hubTargetName } from "./targets.js";
import type { SkipOutcome, VerificationService } from "./verification.js";
import type { WorkService } from "./work.js";
import type { Runners } from "./runners.js";
import { CallParams, errorBody, handleMcp, type JsonRpcId, resultBody, streamableMcpVersions, type ToolReply } from "./mcp.js";
import { transferToolDefinitions, type TransferTools } from "./transfer-tools.js";
import { ListTicketFiles, listTicketFiles, ReadTicketFile, readTicketFile, ticketFileDefinitions, type TicketFileImage } from "./ticket-file-tools.js";
import type { OwnerActions } from "./owner-actions.js";
import { handoffIssueLimit, handoffNoteLimit } from "./peer-exchange.js";
import type { PeerHandoffs } from "./peer-handoffs.js";

export const supportedMcpVersions = [...streamableMcpVersions, "2024-11-05"] as const;

export const toolServerName = "hub";

const RunArguments = z.object({
  target: z.string().min(1).optional(),
  command: z.string().min(1),
  account: z.enum(gitHubAccounts).optional(),
  folder: z.string().min(1).optional(),
});

const ReportOffset = z.number().int().nonnegative().default(0).describe("Character offset from the previous report page.");
const ReadArguments = z.object({
  offset: ReportOffset,
  id: z.string().min(1),
  after: z.number().int().nonnegative().optional(),
});

const StopArguments = z.object({ id: z.string().min(1) });

const WithdrawQuestionArguments = z.strictObject({ card: MessageId, reason: QuestionWithdrawalReason });
const OpenQuestionsArguments = z.strictObject({
  before: z.number().int().positive().default(Number.MAX_SAFE_INTEGER).describe("Use the before cursor returned by the previous page."),
  limit: z.number().int().min(1).max(50).default(15),
});
const QuoteArguments = z.strictObject({ id: MessageId, offset: z.number().int().nonnegative().default(0) });
const HandoverArguments = z.strictObject({
  destination: z.union([
    ConversationId.describe("A destination topic id from the topic board"),
    TopicRename.extend({ title: TopicRename.shape.title.describe("A new topic title in the owner's language") }),
  ]),
  message: MessageId.describe("An owner message id from this turn. Defaults to the latest owner message in the turn.").optional(),
  ownerRequested: z.literal(true).describe("Set only when the owner explicitly asks to move the message.").optional(),
});
const AssignRepositoryArguments = z.strictObject({ repository: ProjectName.describe("A repository as owner/name or a local project as local:<slug>").nullable(), topic: ConversationId.optional() });
const ClassifyTopicArguments = z.strictObject({
  kind: z.enum(["daily", "code"]),
  repository: ProjectName.optional(),
}).refine(({ kind, repository }) => kind === "code" || repository === undefined);
const classifyTopicDefinition = {
  name: "classify_topic",
  description: "Classify this to-do hand-off as daily or code. For code, optionally give a repository as owner/name or an active local project as local:<slug>.",
  inputSchema: z.toJSONSchema(ClassifyTopicArguments, { io: "input" }),
};
const pagedTools = new Set(["read_quote", "read_topic_history", "read_topic_board", "read_seed_material", "read_ticket_file", "read_ticket", "read_command"]);
const classificationLookups = new Set([
  "classify_topic", "read_topic_board", "read_topic_history", "search_topic_history", "read_seed_material",
  "read_quote", "read_command", "recall", "list_tickets", "read_ticket", "todo_lookup", "list_open_questions",
  "list_ticket_files", "read_ticket_file",
  "read_allowance", "list_schedules", "read_flow", "read_hub_state", "transfer_lookup",
]);

function canInspectBeforeClassification(name: string, args: Record<string, unknown>): boolean {
  if (name !== "run_command") return classificationLookups.has(name) || (isPrivateAppTool(name) && !isAppWriteTool(name));
  const command = args["command"];
  if (typeof command !== "string") return false;
  const line = command.trim();
  return /^(?:pwd|rg --files|git status(?: --short)?|git remote -v|git log -1(?: --oneline)?|git ls-files)$/.test(line)
    || /^(?:ls(?: -[al]{1,2})?|cat)(?: [\w./][\w./-]*)*$/.test(line)
    || /^gh repo view(?: [\w.-]+\/[\w.-]+)?(?: --json [A-Za-z,]+)?$/.test(line);
}

const SetTopicTitleArguments = z.strictObject({
  title: z.string().trim().min(1).max(80).describe("A short, single-line title in the owner's language"),
});
const ArchiveTopicsArguments = z.strictObject({ topics: z.array(z.string().min(1)).min(1).max(100) });
const MergeTopicsArguments = z.strictObject({ destination: ConversationId, sources: z.array(ConversationId).min(1).max(100) });

const CodeKind = z.enum(codeKinds);

const HandoffArguments = z.strictObject({
  ownerRequested: z.literal(true),
  peer: z.string().trim().min(1),
  repository: RepositoryName,
  issues: z.array(z.number().int().positive()).min(1).max(handoffIssueLimit),
  note: z.string().trim().min(1).max(handoffNoteLimit),
});

function handoffDefinition(peers: readonly string[]) {
  return {
    name: "hand_off_to_peer",
    title: "Hand filed issues to a paired installation",
    description: "Send open issues to a paired installation, whose brain opens, arranges and schedules the tickets there for its owner to start. Call only when the owner asks in the current message, and set ownerRequested to true. Pending local tickets for the issues stop as handed off once the peer accepts; started tickets are refused.",
    inputSchema: {
      type: "object",
      properties: {
        ownerRequested: { type: "boolean", const: true, description: "Set only when the owner asks in the current message to send this work to the other installation." },
        peer: { type: "string", enum: [...peers], description: "The paired installation" },
        repository: { type: "string", description: "The repository as owner/name" },
        issues: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1, maxItems: handoffIssueLimit, description: "The open issue numbers to hand off" },
        note: { type: "string", maxLength: handoffNoteLimit, description: "A short English note with the context from this topic: what the owner wants and any decisions worth knowing. Never difficulty, platform, chain order or dependencies." },
      },
      required: ["ownerRequested", "peer", "repository", "issues", "note"],
      additionalProperties: false,
    },
  };
}

const FileArguments = z.object({
  phone: z.boolean().optional(),
  pen: z.boolean().optional(),
  repository: RepositoryName,
  title: GeneratedText,
  summary: GeneratedText,
  body: z.string().trim().min(1),
  kind: CodeKind,
  difficulty: Difficulty.optional(),
  platform: Platform.optional(),
  account: z.enum(gitHubAccounts).optional(),
});

const OpenArguments = z.object({
  phone: z.boolean().optional(),
  pen: z.boolean().optional(),
  repository: RepositoryName,
  issue: z.number().int().positive(),
  title_zh: z.string().trim().min(1),
  summary: GeneratedText,
  kind: CodeKind,
  difficulty: Difficulty.optional(),
  platform: Platform.optional(),
  account: z.enum(gitHubAccounts).optional(),
});

const MaterialArgument = z.object({
  name: MaterialName,
  source: z.string().trim().min(1),
  text: z.string().optional(),
  attachment: AttachmentId.optional(),
});

const TaskArguments = z.strictObject({
  mode: TaskDeliveryMode.optional(),
  machine: MachineName.optional(),
  machineReason: GeneratedText.optional(),
  machineConstraint: z.enum(["hard", "soft"]).optional(),
  ownerEngine: ProgramId.optional(),
  reason: GeneratedText.optional(),
  engine: CodeEngineChoice.optional(),
  phone: z.boolean().optional(),
  pen: z.boolean().optional(),
  title: GeneratedText,
  summary: GeneratedText,
  task: z.string().trim().min(1),
  kind: z.enum(taskKinds),
  material: z.array(MaterialArgument).optional(),
  repository: RepositoryName.optional(),
  project: ProjectName.optional(),
  workstream: z.string().trim().min(1).max(200).optional(),
  commit: z.union([z.literal(mergedCommit), CommitRef]).optional(),
  deploy: z.boolean().optional(),
  after: z.array(TicketReference).optional(),
  difficulty: Difficulty.optional(),
  platform: Platform.optional(),
});

const ReminderArguments = z.strictObject({ before: z.number().int().positive().optional() });
const ScheduleProposalArguments = ScheduleFields.extend({
  schedule: ScheduleId.optional(),
});
const ScheduleIdArguments = z.strictObject({ schedule: ScheduleId });


const ListArguments = z.object({
  all: z.boolean().optional(),
  limit: z.number().int().positive().max(500).optional(),
});

const ReadTicketArguments = z.object({ ticket: TicketReference, offset: ReportOffset });

const StopTicketArguments = z.object({ ticket: TicketReference, reason: GeneratedText });

const DecisionArguments = z.object({ ticket: TicketReference, chosen: GeneratedText, why: GeneratedText, other_options: GeneratedText });

const MessageWorkerArguments = z.object({ ticket: TicketReference, text: z.string().trim().min(1), attachments: z.array(AttachmentId).optional() });

const ChainArgument = z.object({
  urgent: z.boolean().optional(),
  phone: z.boolean().optional(),
  pen: z.boolean().optional(),
  name: z.string().trim().min(1).max(100),
  repository: RepositoryName,
  issues: z.array(z.number().int().positive()).min(1),
  after: z.array(z.string().trim().min(1)).optional(),
  after_deployment: z.boolean().optional(),
  title: GeneratedText.optional(),
  summary: GeneratedText.optional(),
  kind: CodeKind.optional(),
  difficulty: Difficulty.optional(),
  platform: Platform.optional(),
});

const ArrangeArguments = z.object({ chains: z.array(ChainArgument).min(1) });

const TicketArgument = z.object({ ticket: TicketReference });
const FollowUpArguments = TicketArgument.extend({ issue: z.number().int().positive(), comment: z.string().trim().min(1).max(60_000) });

const GuideArguments = z.object({ ticket: TicketReference, lane: TicketReference.optional(), guidance: GeneratedText });

const StuckArguments = z.object({ ticket: TicketReference, where: GeneratedText });

const MergeArguments = z.object({ ticket: TicketReference, reason: z.string().trim().min(1) });

const RerunArguments = z.object({ ticket: TicketReference, checks: z.array(z.string().trim().min(1)).min(1), reason: GeneratedText });

const DefaultsArgument = z.object({
  phone: z.boolean().optional(),
  pen: z.boolean().optional(),
  ticket: TicketReference,
  kind: TicketKind,
  issues: z.array(z.object({ number: z.number().int().positive(), difficulty: Difficulty })).optional(),
  difficulty: Difficulty.optional(),
  reason: GeneratedText,
  platform: Platform,
  machine: MachineName.optional(),
  machineReason: GeneratedText.optional(),
  machineConstraint: z.enum(["hard", "soft"]).optional(),
  ownerEngine: ProgramId.optional(),
});

const DefaultsArguments = z.object({ chains: z.array(DefaultsArgument).min(1) });

const ticketCodeSchema = (what: string) => ({
  type: "string",
  pattern: ticketReferencePattern,
  description: what,
});

const generatedSchema = (what: string) => ({
  type: "object",
  properties: {
    en: { type: "string", description: `The ${what} in English` },
    zh: { type: "string", description: `The same ${what} in Simplified Chinese, for the owner` },
  },
  required: ["en", "zh"],
  additionalProperties: false,
});

const phoneRequirement = { type: "boolean", description: "Needs a desktop with an Android phone attached over USB for adb" };

const pinArguments = {
  machine: { type: "string", description: "Choose for every task or lane from dependencies, credentials, devices, logins, deployment targets, load, capacity and quota. Include machineReason unless recording the owner's explicit machine pin." },
  machineReason: generatedSchema("one-line reason for your machine choice. Omit only for a machine explicitly named by the owner"),
  machineConstraint: { type: "string", enum: ["hard", "soft"], description: "Use hard with machineReason to wait for unique access or hardware. Soft (default) asks you to reconsider if unavailable." },
  ownerEngine: { type: "string", enum: ProgramId.options, description: "Provider explicitly requested by the owner. Wait for it if unavailable." },
};

const startChoices = {
  difficulty: { type: "string", enum: [...difficulties], description: "How hard the work is, if already judged" },
  platform: { type: "string", enum: [...platforms], description: "Use android for phone-app operations and any for work that can run on either desktop system" },
  account: { type: "string", enum: [...gitHubAccounts], description: "The GitHub account to act as; by default the account that owns the repository" },
};

const materialSchema = {
  type: "array",
  items: {
    type: "object",
    properties: {
      name: { type: "string", description: "A plain file name for the piece, letters, digits, dots, hyphens and underscores, for example notice.txt" },
      source: { type: "string", description: "Where it comes from, in English" },
      text: { type: "string", description: "The text itself, verbatim, when you have it" },
      attachment: { type: "string", description: "An attachment ID from the owner or a file-reading tool, to pass on the file itself" },
    },
    required: ["name", "source"],
    additionalProperties: false,
  },
  description: "The material to work from",
};

export interface ToolCall {
  readonly body: string;
  readonly conversation: string | undefined;
  readonly turn: string | undefined;
  readonly aborted: AbortSignal;
  readonly ownerActions?: {
    readonly definitions: OwnerActions["definitions"];
    call(name: string, args: Record<string, unknown>, turn: TicketTurn): ReturnType<OwnerActions["call"]>;
  };
}

export interface ToolServer {
  handle(call: ToolCall): Promise<ToolReply>;
}

export interface ToolServerOptions {
  readonly features?: readonly HubFeature[];
  readonly commands: CommandService;
  readonly commandLocation?: string;
  readonly conversations: ConversationService;
  readonly tickets?: TicketTools;
  readonly memories?: MemoryService;
  readonly attachments?: AttachmentStore;
  readonly transferTools?: TransferTools;
  readonly appGateway?: AppGateway;
  readonly todoTools?: TodoToolCall;
  readonly mailTriage?: MailTriage;
  readonly localProjects?: Pick<LocalProjects, "active">;
  readonly handoffs?: PeerHandoffs;
  readonly localDeclared?: (project: string) => LocalProjectDeclared | undefined;
  readonly canonicalValues?: <T>(value: T) => T;
}

export interface TicketTools {
  readonly tickets: TicketService;
  readonly files?: TicketFiles;
  readonly filer: IssueFiler;
  readonly followUp?: ReturnType<typeof createFollowUps>;
  readonly tasks?: TaskTickets;
  readonly schedules?: Schedules;
  readonly flows?: Flows;
  readonly flowAction?: (flow: string, action: FlowTriggerAction) => boolean;
  readonly chains?: ChainArranger;
  readonly batches?: Batches;
  readonly defaults?: StartDefaults;
  readonly runners?: Runners;
  readonly work?: WorkService;
  readonly verification?: VerificationService;
  readonly loop?: FailureLoop;
}

function loopDefinitions() {
  return [
    {
      name: "guide_ticket",
      title: "Guide a ticket's worker into another round",
      description: "Retry a failed ticket or a ticket with a blocked or declined pipeline. Use message_worker while its worker is still running.",
      inputSchema: {
        type: "object",
        properties: {
          ticket: ticketCodeSchema("The failed ticket"),
          lane: ticketCodeSchema("Only for a closing batch. Resume this integrated lane worker, or omit for a fresh worker."),
          guidance: generatedSchema("guidance to the worker"),
        },
        required: ["ticket", "guidance"],
        additionalProperties: false,
      },
    },
    {
      name: "describe_stuck",
      title: "Say where a stopped ticket is stuck",
      description: "Record the diagnosis of a ticket stuck at the retry cap for the owner's card.",
      inputSchema: {
        type: "object",
        properties: {
          ticket: ticketCodeSchema("The ticket stopped for the owner"),
          where: generatedSchema("description of where the ticket is stuck"),
        },
        required: ["ticket", "where"],
        additionalProperties: false,
      },
    },
  ];
}

function roundLines(rounds: readonly TicketRound[]): string[] {
  return rounds.map(
    (round) =>
      `${round.round === null ? "Retry not counted" : `Guided round ${round.round}`} (attempt ${round.attempt}, ${new Date(round.at).toISOString()}) after ${failureWords[round.failure.kind]}${round.failure.detail === "" ? "" : ` (${round.failure.detail})`}. Your guidance: ${round.guidance.en}`,
  );
}

function loopText(outcome: LoopOutcome, done: (ticket: string) => string): ToolResult {
  if (!outcome.ok) {
    return { text: `Nothing was changed: ${outcome.reason}`, isError: true };
  }
  return { text: `${done(ticketReference(outcome.ticket))}\n${ticketLine(outcome.ticket)}` };
}

function verificationDefinitions() {
  return [
    {
      name: "rerun_verification",
      title: "Run an intermittent verification failure once more",
      description: "Restart the failed Woodpecker pipeline of a verifying ticket when every failure is intermittent. It works once per head, after the pipeline has ended, and counts no guided round. Use guide_ticket when any failure is caused by the changes.",
      inputSchema: {
        type: "object",
        properties: {
          ticket: ticketCodeSchema("The ticket whose verification failed"),
          checks: { type: "array", items: { type: "string" }, minItems: 1, description: "Each failed check or test with its workflow, in English" },
          reason: generatedSchema("reason why these failures are intermittent"),
        },
        required: ["ticket", "checks", "reason"],
        additionalProperties: false,
      },
    },
    {
      name: "merge_ticket",
      title: "Merge a ticket with the verification rules skipped",
      description: "Skip verification for one verifying pull request only when the owner asks. A merge conflict still goes back to the worker.",
      inputSchema: {
        type: "object",
        properties: {
          ticket: ticketCodeSchema("The ticket in verifying"),
          reason: { type: "string", description: "Why the rules are skipped: what the owner asked, in English" },
        },
        required: ["ticket", "reason"],
        additionalProperties: false,
      },
    },
  ];
}

function mergedText(outcome: SkipOutcome): ToolResult {
  if (!outcome.ok) {
    return { text: `Nothing was merged: ${outcome.reason}`, isError: true };
  }
  const ticket = outcome.ticket;
  const reason = ticket.verification?.reason ?? null;
  const commit = ticket.verification?.mergeCommit ?? null;
  if (ticket.state === "merged") {
    return { text: `Merged ticket ${ticketReference(ticket)} with the rules skipped${commit === null ? "" : ` as commit ${commit}`}.\n${ticketLine(ticket)}\nYou are told separately what was closed and whether it needs deploying.` };
  }
  const last = ticket.pullRequests.at(-1);
  if (ticket.state === "working" && last?.state === "merged") {
    return {
      text: `Merged pull request #${last.number} of ticket ${ticketReference(ticket)} with the rules skipped${last.mergeCommit === null ? "" : ` as commit ${last.mergeCommit}`}. The chain is not done: its worker continues with ${openIssueNumbers(ticket).map((number) => `#${number}`).join(", ")}, and the rules apply again to its next pull request.\n${ticketLine(ticket)}`,
    };
  }
  if (ticket.state === "working") {
    return { text: `Ticket ${ticketReference(ticket)} was not merged: ${reason ?? "it went back to its worker"}. When the worker hands back the pull request again, the rules apply again.\n${ticketLine(ticket)}` };
  }
  return { text: `Ticket ${ticketReference(ticket)} is not merged yet: ${reason ?? "it is still being checked"}. The hub keeps trying.\n${ticketLine(ticket)}`, isError: ticket.verification?.state === "conflict" };
}

function defaultsDefinitions() {
  return [
    {
      name: "set_engine_row",
      title: "Change one start-defaults row",
      description: "Change one engine row after owner agreement in this conversation. Use model and effort pairs offered by an online machine.",
      inputSchema: {
        type: "object",
        properties: {
          engine: { type: "string", enum: ["codex", "claude", "dsh", "antigravity"] },
          row: {
            description: "For code engines, give the mechanical, standard and complex choices. For Antigravity, give pairs in the order they should be tried.",
            anyOf: [z.toJSONSchema(DifficultyRow), z.toJSONSchema(AntigravityRow)],
          },
        },
        required: ["engine", "row"],
        additionalProperties: false,
      },
    },
    {
      name: "read_allowance",
      title: "Read provider allowances",
      description: "Read subscription quotas, DeepSeek balance, unavailable providers and online machines' USB phones, Pen, program sign-ins, CPU and GPU load and worker capacity.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "recheck_machines",
      title: "Recheck worker programs",
      description: "Reprobe worker programs on the named machine or all machines. Report offline machines and timeouts to the owner.",
      inputSchema: { type: "object", properties: { machine: { type: "string", minLength: 1 } }, additionalProperties: false },
    },
    {
      name: "choose_defaults",
      title: "State each chain's defaults and owner pins",
      description: [
        "Give each issue's difficulty for code chains and one difficulty for a task.",
        "Use mechanical for fixed procedures, standard for bounded work, and complex for cross-module, state, concurrency or open design work.",
        "Writing defaults to Antigravity. Other work follows the owner's worker order. Choose machine with machineReason per lane. On a start notice recheck read_allowance, read_ticket and restate the same defaults with a revised machine choice. Only pin ownerEngine on explicit request.",
      ].join(" "),
      inputSchema: {
        type: "object",
        properties: {
          chains: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              properties: {
                ticket: ticketCodeSchema("The chain's ticket code"),
                kind: {
                  type: "string",
                  enum: [...ticketKinds],
                  description: "Code kinds include parameter for copy or value changes without logic, and maintenance for dependencies or CI. Task kinds are writing and operation.",
                },
                issues: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      number: { type: "integer", minimum: 1 },
                      difficulty: { type: "string", enum: [...difficulties] },
                    },
                    required: ["number", "difficulty"],
                    additionalProperties: false,
                  },
                  description: "Every issue of the chain with its difficulty",
                },
                difficulty: { type: "string", enum: [...difficulties], description: "Task difficulty, defaulting to standard for writing" },
                reason: generatedSchema("one-line reason for the chain's difficulty"),
                platform: { type: "string", enum: [...platforms], description: "The platform the work needs" },
                phone: phoneRequirement,
                pen: { type: "boolean", description: "Requires the Pen desktop app (pen.dev)" },
                ...pinArguments,
              },
              required: ["ticket", "kind", "reason", "platform"],
              additionalProperties: false,
            },
          },
        },
        required: ["chains"],
        additionalProperties: false,
      },
    },
  ];
}

function laneStatus(ticket: Ticket): string {
  if (!ticket.lane) return "";
  const status = ticket.lane.late
    ? ticket.state === "pending" ? "starts automatically after choose_defaults" : "started automatically"
    : "waits for the owner to press 开始";
  return ` Lane of batch/${ticket.lane.batch} — ${status}.`;
}

function statedText(outcome: StateOutcome, defaults: StartDefaults, scheduled: boolean): ToolResult {
  if (!outcome.ok) {
    return { text: outcome.reason, isError: true };
  }
  const lines = outcome.tickets.map((ticket) => `Ticket ${ticketReference(ticket)}: ${ticket.kind}, ${ticket.difficulty ?? "?"}, ${ticket.platform ?? "?"}. ${pinText(ticket)}${choiceText(defaults.resolve(ticket))}${laneStatus(ticket)}`);
  if (outcome.tickets.some((ticket) => ticket.state === "pending" && !ticket.lane)) lines.push(scheduled ? "The hub will use these defaults when it starts the scheduled work after this turn." : "The owner sees these on the cards in 工作台 and can change them before the start.");
  return { text: lines.join("\n") };
}

function chainDefinitions(batches?: Batches) {
  return [
    ...(batches ? [{
      name: "move_lane_to_next_batch",
      title: "Move an unmerged lane to the next batch",
      description: "Read the ticket first. Move dependent lanes first. A started batch retains authorization.",
      inputSchema: {
        type: "object",
        properties: { ticket: ticketCodeSchema("The unmerged lane") },
        required: ["ticket"],
        additionalProperties: false,
      },
    }, {
      name: "abandon_batch",
      title: "Abandon a batch whose closing ticket stopped",
      description: "Use only when the owner gives up the batch instead of repairing it. Opens a fresh pending ticket for each integrated lane's open issues and moves waiting work to it. The batch branch is kept. Then arrange the new tickets.",
      inputSchema: {
        type: "object",
        properties: { ticket: ticketCodeSchema("The batch's stopped closing ticket, or its latest stopped repair") },
        required: ["ticket"],
        additionalProperties: false,
      },
    }] : []),
    {
      name: "arrange_chains",
      title: "Arrange pending tickets into chains",
      description: [
        "Use one lane per independent issue or dependent sequence. Only real dependencies justify ordering, even for edits to the same file.",
        "Eligible lanes join the open repository batch or open a new one. Call choose_defaults immediately, including for automatically starting lanes.",
        "Include every issue of each pending ticket you rearrange.",
        "Give a multi-issue chain a bilingual title and summary. A chain keeping one ticket's issues can keep its title and summary.",
        "Fix refused arrangements before retrying.",
      ].join(" "),
      inputSchema: {
        type: "object",
        properties: {
          chains: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              properties: {
                name: { type: "string", description: "A short name for the chain, used by `after` in this call" },
                repository: { type: "string", description: "The repository as owner/name; every issue of a chain is in it" },
                issues: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1, description: "The issue numbers in working order" },
                after: {
                  type: "array",
                  items: { type: "string" },
                  description: "Chain names in this call or existing ticket codes, including started tickets. Use a dated code to avoid a name collision.",
                },
                urgent: { type: "boolean", description: "Use the separate urgent batch for a time-sensitive production fix" },
                after_deployment: { type: "boolean", description: "Also wait for the earlier work to be deployed" },
                title: generatedSchema("chain title"),
                summary: generatedSchema("one or two sentence chain summary"),
                kind: { type: "string", enum: [...codeKinds], description: "The chain's kind, if not its first ticket's" },
                phone: phoneRequirement,
                pen: { type: "boolean", description: "Requires the Pen desktop app (pen.dev)" },
                ...startChoices,
              },
              required: ["name", "repository", "issues"],
              additionalProperties: false,
            },
          },
        },
        required: ["chains"],
        additionalProperties: false,
      },
    },
    {
      name: "report_deployment",
      title: "Record merged work as deployed",
      description: "Mark merged work deployed after a deployment outside a deployment task. This satisfies deployment dependencies.",
      inputSchema: {
        type: "object",
        properties: { ticket: ticketCodeSchema("The merged ticket whose work is deployed") },
        required: ["ticket"],
        additionalProperties: false,
      },
    },
    {
      name: "proceed_ticket",
      title: "Let a waiting ticket go ahead",
      description: "Drop all stopped prerequisites of a waiting ticket, including deployments of lanes whose batch stopped. Other prerequisites still apply.",
      inputSchema: {
        type: "object",
        properties: { ticket: ticketCodeSchema("The waiting ticket") },
        required: ["ticket"],
        additionalProperties: false,
      },
    },
  ];
}

function arrangedText(outcome: ArrangeOutcome, reference: TicketService["reference"], scheduled: boolean): ToolResult {
  if (!outcome.ok) {
    return { text: outcome.reason, isError: true };
  }
  const lines = outcome.chains.map(({ name, ticket }) => {
    const issues = ticket.issues.map((issue) => `#${issue.number}`).join(", ");
    const after =
      ticket.waits.length === 0
        ? "nothing before it"
        : `after ${ticket.waits.map((wait) => `ticket ${wait.reference ?? "(unavailable)"}${wait.deployment ? " (merged and deployed)" : ""}`).join(", ")}`;
    return `Chain ${name} is ticket ${ticketReference(ticket)} in ${ticket.repository ?? ""}: ${issues}; ${after}.${laneStatus(ticket)}`;
  });
  if (outcome.joined.length > 0) {
    lines.push(`Closed as joined into other chains: ${outcome.joined.map((id) => `ticket ${reference(id) ?? "(unavailable)"}`).join(", ")}.`);
  }
  if (outcome.deferred.length > 0) {
    lines.push(`Moved to the next batch because of what they wait for: ${outcome.deferred.map((id) => `ticket ${reference(id) ?? "(unavailable)"}`).join(", ")}.`);
  }
  if (outcome.chains.some(({ ticket }) => ticket.lane)) lines.push("Tell the owner in Chinese which batch each lane joined and report its start status.");
  if (outcome.chains.some(({ ticket }) => !ticket.lane)) lines.push(scheduled
    ? "State the defaults for each chain and arrange any deployment in this turn. The hub will start scheduled work when the turn completes."
    : "Chains outside batches wait for the owner to start them with 开始 on their cards in 工作台. Tell the owner, in Chinese, how the work is arranged.");
  return { text: lines.join("\n") };
}

function ticketOutcomeText(outcome: TicketOutcome, done: string): ToolResult {
  if (!outcome.ok) {
    return { text: outcome.reason, isError: true };
  }
  const began = outcome.began.length === 0 ? "Nothing began yet." : `Began: ${outcome.began.map((ticket) => `ticket ${ticketReference(ticket)}`).join(", ")}.`;
  return { text: `${done}\n${ticketLine(outcome.ticket)}\n${began}` };
}

function ticketDefinitions(agentWring: boolean, fileTools: boolean) {
  return [
    {
      name: "file_issue",
      title: "File an issue and open its ticket",
      description: "Create a GitHub issue and pending ticket. On partial failure retry with the same arguments to reuse the issue.",
      inputSchema: {
        type: "object",
        properties: {
          phone: phoneRequirement,
          pen: { type: "boolean", description: "Requires the Pen desktop app (pen.dev)" },
          repository: { type: "string", description: "The repository as owner/name" },
          title: generatedSchema("issue title"),
          summary: generatedSchema("one or two sentence summary"),
          body: { type: "string", description: "Issue plan in English Markdown" },
          kind: { type: "string", enum: [...codeKinds] },
          ...startChoices,
        },
        required: ["repository", "title", "summary", "body", "kind"],
        additionalProperties: false,
      },
    },
    {
      name: "open_ticket",
      title: "Open a ticket for an existing issue",
      description: "Open or reuse a ticket for a GitHub issue. The English title comes from GitHub.",
      inputSchema: {
        type: "object",
        properties: {
          phone: phoneRequirement,
          pen: { type: "boolean", description: "Requires the Pen desktop app (pen.dev)" },
          repository: { type: "string", description: "The repository as owner/name" },
          issue: { type: "integer", minimum: 1, description: "The issue number" },
          title_zh: { type: "string", description: "The issue title in Simplified Chinese, for the owner" },
          summary: generatedSchema("one or two sentence summary"),
          kind: { type: "string", enum: [...codeKinds] },
          ...startChoices,
        },
        required: ["repository", "issue", "title_zh", "summary", "kind"],
        additionalProperties: false,
      },
    },
    {
      name: "open_task_ticket",
      title: "Open a task ticket",
      description: "Open non-code work in this topic regardless of its project. Never move the topic for a task. Daily work starts immediately on owner agreement. Set project for repository operations including secrets or configuration and for local projects, or repository for a checkout. Project work waits for 开始. Confirmed schedules start at turn end.",
      inputSchema: {
        type: "object",
        properties: {
          phone: phoneRequirement,
          pen: { type: "boolean", description: "Requires the Pen desktop app (pen.dev)" },
          title: generatedSchema("ticket title"),
          summary: generatedSchema("one or two sentence summary"),
          task: { type: "string", description: "Standalone work instructions in English" },
          kind: { type: "string", enum: [...taskKinds] },
          material: materialSchema,
          repository: { type: "string", description: "The repository as owner/name, when the task needs a checkout of it" },
          project: { type: "string", description: "The related repository as owner/name, or a local project as local:<slug>, when the task needs no checkout" },
          workstream: { type: "string", description: workstreamDescription },
          mode: { type: "string", enum: agentWring ? TaskDeliveryMode.options : ["transfer"], description: "Defaults to transfer" },
          reason: generatedSchema("one-line reason for the difficulty"),
          ...pinArguments,
          commit: { type: "string", description: `SHA, branch, or "${mergedCommit}" for the preceding chain's final merge commit. If omitted, use the default branch at start, or "${mergedCommit}" for a deployment after its code chain.` },
          deploy: { type: "boolean", description: `Deploy the repository by its ${deploymentFile}, or build the local installation when this is its own repository` },
          after: { type: "array", items: ticketCodeSchema("Ticket to wait for until merged or done. A dependency already started does not authorize this task.") },
          difficulty: startChoices.difficulty,
          platform: startChoices.platform,
        },
        required: ["title", "summary", "task", "kind"],
        additionalProperties: false,
      },
    },
    {
      name: "answer_worker",
      title: "Relay the owner's answer to a worker",
      description: "Relay the owner's original answer and attachments to the waiting worker.",
      inputSchema: { type: "object", properties: { ticket: ticketCodeSchema("The ticket reference") }, required: ["ticket"], additionalProperties: false },
    },
    {
      name: "list_tickets",
      title: "List tickets",
      description: "List tickets, newest first: the open ones (pending, waiting, working, verifying), or all of them.",
      inputSchema: {
        type: "object",
        properties: {
          all: { type: "boolean", description: "Also list merged, delivered and stopped tickets" },
          limit: { type: "integer", minimum: 1, maximum: 500, description: "At most this many" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "read_ticket",
      title: "Read a ticket",
      description: "Read ticket details, including progress, verification wait and reviewed decisions. Use list_ticket_files to find delivered files and screenshots.",
      inputSchema: {
        type: "object",
        properties: { ticket: ticketCodeSchema("The ticket code"), offset: z.toJSONSchema(ReportOffset, { io: "input" }) },
        required: ["ticket"],
        additionalProperties: false,
      },
    },
    ...(fileTools ? ticketFileDefinitions : []),
    {
      name: "message_worker",
      title: "Send a message to a ticket's worker",
      description: "Send a correction, guidance or attachments to a running worker.",
      inputSchema: {
        type: "object",
        properties: {
          ticket: ticketCodeSchema("The ticket code"),
          text: { type: "string", description: "The message, in English" },
          attachments: {
            type: "array",
            items: { type: "string", description: "An attachment id" },
            description: "Attachment IDs from the owner or a file-reading tool",
          },
        },
        required: ["ticket", "text"],
        additionalProperties: false,
      },
    },
    {
      name: "record_decision",
      title: "Record a decision made on the owner's behalf",
      description: "Record a choice for the owner's later review in any ticket state.",
      inputSchema: {
        type: "object",
        properties: {
          ticket: ticketCodeSchema("The ticket the decision belongs to"),
          chosen: generatedSchema("statement of what was chosen"),
          why: generatedSchema("reason it was chosen"),
          other_options: generatedSchema("the other options there were, and why they were not taken"),
        },
        required: ["ticket", "chosen", "why", "other_options"],
        additionalProperties: false,
      },
    },
    {
      name: "stop_ticket",
      title: "Stop a ticket",
      description: "Stop an open ticket and record why.",
      inputSchema: {
        type: "object",
        properties: {
          ticket: ticketCodeSchema("The ticket code"),
          reason: generatedSchema("reason for stopping"),
        },
        required: ["ticket", "reason"],
        additionalProperties: false,
      },
    },
    {
      name: "open_repair_ticket",
      title: "Open a repair ticket for a stopped ticket",
      description: "Open a pending repair for stopped work with a remainder. Repair the latest stopped ticket in its lineage. The owner handles stuck tickets on their card.",
      inputSchema: {
        type: "object",
        properties: { ticket: ticketCodeSchema("The stopped ticket whose work should go on") },
        required: ["ticket"],
        additionalProperties: false,
      },
    },
    {
      name: "follow_up_ticket",
      title: "Open a follow-up for merged code work",
      description: "Record a requested adjustment on an original GitHub issue, reopen it, and prepare a pending ticket to resume the earlier worker session.",
      inputSchema: {
        type: "object",
        properties: {
          ticket: ticketCodeSchema("The merged code ticket"),
          issue: { type: "integer", minimum: 1, description: "The original GitHub issue number in the ticket" },
          comment: { type: "string", description: "The requested adjustment in English Markdown, optionally quoting the owner" },
        },
        required: ["ticket", "issue", "comment"],
        additionalProperties: false,
      },
    },
  ];
}

function scheduleDefinitions() {
  return [
    {
      name: "propose_schedule",
      description: [
        "For requested Lark delivery set lark to an object with optional title and channel (mail, briefing, articles, automation, omitted for private chat).",
        "Read list_schedules first for existing plans and the hub time zone.",
        "Write a short title and the instruction, including the run's scope and limits, in Simplified Chinese by default.",
        "State in the instruction that all step outputs are written in English by default, including the reply posted to the topic, and specify any language the owner requests for a particular output.",
        "Use a five-field numeric cron in hub time, an epoch timestamp in milliseconds, or a registered service name. Pass schedule to revise a plan.",
        "The plan becomes a pending flow revision whose step the brain runs. Confirm or discard it with flow_action only when the owner explicitly asks in the current message.",
      ].join(" "),
      inputSchema: z.toJSONSchema(ScheduleProposalArguments, { io: "input" }),
    },
    {
      name: "list_schedules",
      description: "Read schedules, pending proposals, their IDs and the hub time zone.",
      inputSchema: z.toJSONSchema(z.strictObject({}), { io: "input" }),
    },
    ...(["pause", "resume", "delete"] as const).map((action) => ({
      name: `${action}_schedule`,
      description: `${action} a schedule when the owner asks in the current turn.`,
      inputSchema: z.toJSONSchema(ScheduleIdArguments, { io: "input" }),
    })),
  ];
}

const ReadFlowArguments = z.strictObject({
  flow: FlowId.optional().describe("Any flow ID, from any topic"),
  all: z.boolean().optional().describe("List all flows when no ID is given"),
});
const ProposeFlowArguments = z.strictObject({
  flow: FlowId.optional().describe("Any flow ID, from any topic; omit it to use the flow the owner is looking at on the 流程 page, or the topic's own flow"),
  basedOn: z.number().int().positive().describe("The latest revision number from read_flow"),
  definition: FlowDefinition.optional().describe("The complete new definition"),
  patch: FlowPatch.optional().describe("Changes to the based-on revision instead of a complete definition"),
});

function flowDefinitions() {
  return [
    {
      name: "read_flow",
      title: "Read a flow",
      description: [
        "Read any flow by ID from any topic, with its revisions, latest definition and validation problems.",
        "Without an ID, read the flow the owner is looking at on the 流程 page when the hub names one for this turn; otherwise read the topic's own flow, list its project's flows, or list all flows in a topic with neither.",
        "Pass all: true without an ID to list all flows from any topic.",
      ].join(" "),
      inputSchema: z.toJSONSchema(ReadFlowArguments, { io: "input" }),
    },
    {
      name: "propose_flow_revision",
      title: "Propose a flow revision",
      description: [
        "A brain schedule may connect its text to one lark destination alongside topic outputs. Optional channel is mail, briefing, articles or automation, default private chat.",
        "Propose a new revision of any flow by ID from any topic, as a complete definition or as a patch on the based-on revision.",
        "The revision appears on the 流程 canvas as pending. Confirm or discard it with flow_action only when the owner explicitly asks in the current message.",
        "Reply briefly in Chinese with the link and what changed.",
      ].join(" "),
      inputSchema: z.toJSONSchema(ProposeFlowArguments, { io: "input" }),
    },
  ];
}

function problemText(problems: readonly FlowProblem[]): string {
  return problems.map((problem) => `- ${problem.rule}: ${problem.message}`).join("\n");
}

function filingText(outcome: FilingOutcome): ToolResult {
  if (!outcome.ok) {
    return {
      text: outcome.held
        ? `${outcome.reason}\nNothing was filed yet. Tell the owner it waits for their confirmation; after they confirm, call the tool again with the same arguments.`
        : outcome.reason,
      isError: !outcome.held,
    };
  }
  const issue = outcome.ticket.issues[0];
  const where = issue === undefined ? "" : `${issue.repository}#${issue.number} ${issue.url}`;
  const first = outcome.ticketExisted
    ? `This issue already has ticket ${ticketReference(outcome.ticket)}; nothing new was opened.`
    : outcome.issueCreated
      ? `Filed ${where} and opened ticket ${ticketReference(outcome.ticket)}.`
      : `Used the existing issue ${where} and opened ticket ${ticketReference(outcome.ticket)}.`;
  return { text: `${first}\n${ticketReport(outcome.ticket)}\nOnce the issues for this need are filed, arrange them into chains with arrange_chains.` };
}

interface ToolResult {
  readonly text: string;
  readonly isError?: boolean;
  readonly image?: TicketFileImage;
}

function settled(command: CommandRecord): boolean {
  return command.state === "held" || finishedStates.includes(command.state);
}

function outputText(commands: CommandService, id: string, after = 0): { text: string; last: number } {
  const chunks = commands.output(id, after);
  return { text: chunks.map((chunk) => chunk.data).join(""), last: chunks.at(-1)?.seq ?? after };
}

function heldText(command: CommandRecord): string {
  return [
    `${commandSummary(command)} It is held until the owner confirms it.`,
    `Command: ${command.command}`,
    `Why it is held: ${command.reason ?? ""}`,
    "It has not run. A confirmation card with 确认 and 拒绝 buttons is now in this conversation, and also in 工作台's 等你.",
    "You cannot confirm it yourself, and a typed reply such as 确认 does not release it. Tell the owner the card is in this conversation and that they confirm or decline it there.",
    "You will be told the outcome in this conversation once the owner has answered.",
  ].join("\n");
}

export function createToolServer(options: ToolServerOptions): ToolServer {
  const { commands, conversations } = options;
  const agentWring = options.features?.includes("agentWring") ?? true;
  const providerFor = (conversation: string | undefined, turn: string | undefined, aborted: AbortSignal) =>
    conversation === undefined || turn === undefined || aborted.aborted ? undefined : conversations.activeTurnProvider(conversation, turn);
  const ownerTurn = (conversation: string | undefined, turn: string | undefined, aborted: AbortSignal) =>
    conversation !== undefined && turn !== undefined && providerFor(conversation, turn, aborted) !== undefined && conversations.ownerAppTurn(conversation, turn);
  const reviewOf = (conversation: string | undefined, turn: string | undefined) =>
    conversation === undefined || turn === undefined ? undefined : conversations.mailReviewOf(conversation, turn);
  const gatewayFor = (conversation: string | undefined, turn: string | undefined, aborted: AbortSignal): AppGateway | undefined => {
    const provider = providerFor(conversation, turn, aborted);
    return provider === "claude" || provider === "gpt" ? options.appGateway : undefined;
  };
  const appWritesFor = (conversation: string | undefined, turn: string | undefined, aborted: AbortSignal) => {
    if (conversation === undefined || turn === undefined) {
      return undefined;
    }
    const authorized = () => gatewayFor(conversation, turn, aborted) !== undefined && conversations.ownerAppTurn(conversation, turn);
    return authorized() ? { authorized } : undefined;
  };

  const materialsOf = (material: readonly z.infer<typeof MaterialArgument>[]) => {
    if (new Set(material.map((piece) => piece.name)).size !== material.length) {
      return { ok: false as const, result: { text: "Nothing was opened: two pieces of material have the same name.", isError: true } };
    }
    const attached = new Map<string, Attachment>();
    for (const piece of material) {
      if (piece.attachment === undefined) {
        continue;
      }
      if (piece.text !== undefined) {
        return { ok: false as const, result: { text: `Nothing was opened: the material ${piece.name} has both text and an attachment; give one.`, isError: true } };
      }
      const chosen = options.attachments?.choose([piece.attachment]);
      if (chosen === undefined || !chosen.ok || chosen.attachments[0] === undefined) {
        return { ok: false as const, result: { text: `Nothing was opened: ${chosen?.ok === false ? chosen.reason : `there is no attachment ${piece.attachment}`}.`, isError: true } };
      }
      attached.set(piece.name, chosen.attachments[0]);
    }
    return { ok: true as const, materials: material.map((piece) => {
      const attachment = attached.get(piece.name);
      return { name: piece.name, source: piece.source, text: piece.text ?? null, ...(attachment === undefined ? {} : { attachment }) };
    }) };
  };

  const definitions = (gateway: AppGateway | undefined, transfers: boolean) => {
    return [
      {
        name: "run_command",
        title: "Run a shell command",
        description: `Run a command and wait for its result in ${options.commandLocation ?? "the hub container"}. gh uses the selected account's GH_TOKEN (default ${defaultGitHubAccount}).`,
        inputSchema: {
          type: "object",
          properties: {
            target: { type: "string", enum: [hubTargetName], description: "Where it runs: always hub, the hub's own container" },
            command: { type: "string", description: "The shell command line" },
            account: { type: "string", enum: [...gitHubAccounts], description: "The GitHub account whose token the command gets" },
            folder: { type: "string", description: "The working folder on the target" },
          },
          required: ["command"],
          additionalProperties: false,
        },
      },
      {
        name: "read_command",
        title: "Read a command",
        description: "Read a command's state and its output after the given output chunk number.",
        inputSchema: {
          type: "object",
          properties: {
            id: { type: "string", description: "The command id" },
            after: { type: "integer", minimum: 0, description: "Read output chunks after this number" },
            offset: z.toJSONSchema(ReportOffset, { io: "input" }),
          },
          required: ["id"],
          additionalProperties: false,
        },
      },
      {
        name: "stop_command",
        title: "Stop a command",
        description: "Stop a running or held command at once.",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string", description: "The command id" } },
          required: ["id"],
          additionalProperties: false,
        },
      },
      {
        name: "read_quote",
        title: "Read a quoted message",
        description: "Read an owner message's quote in this topic using the returned offsets.",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" }, offset: { type: "integer", minimum: 0, default: 0 } },
          required: ["id"],
          additionalProperties: false,
        },
      },
      {
        name: "set_topic_repository",
        title: "Set the repository for this topic",
        description: "Assign a compatible daily or pending code topic to a repository. Pass null for daily. Supply another topic ID only at the owner's request.",
        inputSchema: z.toJSONSchema(AssignRepositoryArguments, { io: "input" }),
      },
      {
        name: "set_topic_title",
        title: "Set the title of this topic",
        description: "Name this topic at turn end. Use one line with up to 20 Chinese or 40 Latin characters. Leave owner titles alone.",
        inputSchema: z.toJSONSchema(SetTopicTitleArguments, { io: "input" }),
      },
      {
        name: "archive_topics",
        title: "Archive topics",
        description: "Archive topics only at the owner's request. Idle topics archive automatically after two hours.",
        inputSchema: z.toJSONSchema(ArchiveTopicsArguments, { io: "input" }),
      },
      {
        name: "merge_topics",
        title: "Merge topics",
        description: "Merge idle topics about the same subject at the owner's request, on an approved schedule, or during the hub's built-in topic tidy.",
        inputSchema: z.toJSONSchema(MergeTopicsArguments, { io: "input" }),
      },
      {
        name: "handover",
        title: "Hand over an owner message",
        description: "Move an owner message from this turn with its attachments and quote. Use an existing topic ID when the latest message clearly belongs to another repository or local project. Set ownerRequested only for an explicit move request. The turn stops and the destination answers.",
        inputSchema: z.toJSONSchema(HandoverArguments, { io: "input" }),
      },
      ...(options.tickets === undefined ? [] : ticketDefinitions(agentWring, options.tickets.files !== undefined && options.attachments !== undefined)),
      ...(options.tickets?.schedules === undefined ? [] : scheduleDefinitions()),
      ...(options.tickets?.flows === undefined ? [] : flowDefinitions()),
      ...(options.tickets?.chains === undefined ? [] : chainDefinitions(options.tickets.batches)),
      ...(options.tickets?.chains === undefined || options.tickets.defaults === undefined ? [] : defaultsDefinitions()),
      ...(options.tickets?.verification === undefined ? [] : verificationDefinitions()),
      ...(options.tickets?.loop === undefined ? [] : loopDefinitions()),
      ...(options.memories === undefined ? [] : memoryDefinitions(options.memories)),
      { name: "ask_owner", title: "Ask the owner", description: "Show all questions of a choice together. The owner's answer arrives later in this topic.", inputSchema: z.toJSONSchema(z.object({ questions: Questions }), { io: "input" }) },
      { name: "withdraw_question", title: "Withdraw a question card", description: "Withdraw an unanswered question card in any topic when it no longer applies. Give a short reason in Chinese. Find card IDs with list_open_questions.", inputSchema: z.toJSONSchema(WithdrawQuestionArguments, { io: "input" }) },
      { name: "list_open_questions", title: "List unanswered question cards", description: "List unanswered question cards across topics, newest first, with card and topic IDs. Use the before cursor to find older cards.", inputSchema: z.toJSONSchema(OpenQuestionsArguments, { io: "input" }) },
      ...topicDefinitions(),
      ...(gateway && options.mailTriage ? [{ name: "mail_reminders", description: "Find recent mail reminders by mailbox, sender and subject. Pass before as a reminded_at timestamp in milliseconds for older results.", inputSchema: z.toJSONSchema(ReminderArguments) }] : []),
      ...(gateway === undefined ? [] : appDefinitions(gateway)),
      ...(transfers ? transferToolDefinitions : []),
    ];
  };

  const wait = (id: string, aborted: AbortSignal): Promise<CommandRecord | undefined> =>
    new Promise((resolve) => {
      let done = false;
      const finish = (record: CommandRecord | undefined) => {
        if (done) {
          return;
        }
        done = true;
        unsubscribe();
        aborted.removeEventListener("abort", onAbort);
        resolve(record);
      };
      const onAbort = () => {
        const current = commands.get(id);
        if (current !== undefined && !settled(current)) {
          commands.stop(id);
        }
        finish(undefined);
      };
      const unsubscribe = commands.subscribe((event) => {
        if (event.type === "command" && event.command.id === id && settled(event.command)) {
          finish(event.command);
        }
      });
      aborted.addEventListener("abort", onAbort, { once: true });
      const current = commands.get(id);
      if (aborted.aborted) {
        onAbort();
      } else if (current === undefined || settled(current)) {
        finish(current);
      }
    });

  const run = async (raw: unknown, conversation: string | undefined, aborted: AbortSignal): Promise<ToolResult> => {
    const parsed = RunArguments.safeParse(raw);
    if (!parsed.success) {
      return { text: `The arguments are not valid: ${parsed.error.message}`, isError: true };
    }
    const target = parsed.data.target ?? hubTargetName;
    if (target !== hubTargetName) {
      return {
        text: `Nothing was run: ${target} is not where your commands run. run_command runs only in ${options.commandLocation ?? "the hub's container"} (target hub). Work on a machine is done by a worker. Use open_task_ticket for worker tasks.`,
        isError: true,
      };
    }
    const request: CommandRequest = {
      target,
      command: parsed.data.command,
      ...(parsed.data.account === undefined ? {} : { account: parsed.data.account }),
      ...(parsed.data.folder === undefined ? {} : { cwd: parsed.data.folder }),
    };
    const checked = CommandRequest.safeParse(request);
    if (!checked.success) {
      return { text: `The arguments are not valid: ${checked.error.message}`, isError: true };
    }
    const started = commands.start(request);
    if (conversation !== undefined) {
      conversations.recordCommand(started.id, conversation);
    }
    const record = await wait(started.id, aborted);
    if (record === undefined) {
      return { text: `Command ${started.id} was stopped because the call was cancelled.`, isError: true };
    }
    if (record.state === "held") {
      return { text: heldText(record) };
    }
    return { text: commandReport(record, outputText(commands, record.id).text, conversations.budget(conversation).report), isError: record.state !== "exited" };
  };

  const read = (raw: unknown, limit: number): ToolResult => {
    const parsed = ReadArguments.safeParse(raw);
    if (!parsed.success) {
      return { text: `The arguments are not valid: ${parsed.error.message}`, isError: true };
    }
    const record = commands.get(parsed.data.id);
    if (record === undefined) {
      return { text: `There is no command ${parsed.data.id}.`, isError: true };
    }
    const output = outputText(commands, record.id, parsed.data.after ?? 0);
    return { text: reportPage(`${commandReport(record, output.text, Infinity)}\nLast output chunk: ${output.last}`, parsed.data.offset, limit, "read_command") };
  };

  const stop = (raw: unknown): ToolResult => {
    const parsed = StopArguments.safeParse(raw);
    if (!parsed.success) {
      return { text: `The arguments are not valid: ${parsed.error.message}`, isError: true };
    }
    const record = commands.stop(parsed.data.id);
    if (record === undefined) {
      return { text: `There is no command ${parsed.data.id}.`, isError: true };
    }
    return { text: commandSummary(record) };
  };

  const invalid = (error: z.ZodError): ToolResult => ({ text: `The arguments are not valid: ${error.message}`, isError: true });

  const unknownLocalProject = (project: string | null | undefined): ToolResult | undefined =>
    typeof project === "string" && isLocalProjectId(project) && options.localProjects?.active(project) === undefined
      ? { text: `There is no active local project ${project}. Nothing was changed.`, isError: true }
      : undefined;

  const chosenWorkstream = (project: string | undefined, given: string | undefined): { readonly ok: true; readonly workstream?: string } | { readonly ok: false; readonly result: ToolResult } => {
    const refuse = (text: string) => ({ ok: false as const, result: { text: `${text} Nothing was changed.`, isError: true } });
    if (project === undefined || !isLocalProjectId(project)) {
      return given === undefined ? { ok: true } : refuse("A workstream applies only to a local project.");
    }
    const declared = options.localDeclared?.(project);
    const all = declared === undefined ? undefined : knownWorkstreams(declared);
    const listed = declared === undefined ? "not known while no machine reports the folder" : workstreamList(declared);
    const create = "a first-level folder of the project counts as a workstream without registration, so the owner can create one for new work, or add one with hub_settings add_local_workstream";
    if (given === projectLevel) {
      return refuse(`Every run of a local project works in one workstream, and there is no project-level task; the project level is shared material that only the owner changes. Pass the workstream the work belongs to; the workstreams of ${project} are ${listed}, and ${create}.`);
    }
    if (given !== undefined) {
      if (!WorkstreamId.safeParse(given).success) return refuse(`${JSON.stringify(given)} is not a workstream id; the workstreams of ${project} are ${listed}.`);
      if (all !== undefined && !all.some((item) => item.id === given)) return refuse(`The local project ${project} has no workstream ${given}; its workstreams are ${listed}, and ${create}. A folder created moments ago is listed within about 30 seconds, when the machines read the project again.`);
      return { ok: true, workstream: given };
    }
    if (all === undefined) return { ok: true };
    if (all.length === 1) return { ok: true, workstream: all[0]!.id };
    return refuse(all.length === 0
      ? `The local project ${project} has no workstream yet; ${create}.`
      : `The local project ${project} has the workstreams ${listed}; pass workstream with one of their ids.`);
  };

  const refusedLocalProject = (raw: unknown, tool: string): ToolResult | undefined => {
    const given = z.object({ repository: z.string() }).safeParse(raw);
    const reason = given.success ? localProjectRefusal(given.data.repository, tool) : undefined;
    return reason === undefined ? undefined : { text: reason, isError: true };
  };

  const ticketCall = async (name: string, raw: unknown, scope: TicketTurn | undefined, budget: ReadingBudget): Promise<ToolResult | undefined> => {
    const tools = options.tickets;
    if (tools === undefined) {
      return undefined;
    }
    const writeTurn = (): TicketTurn => {
      if (scope === undefined) {
        throw new TicketWriteRefused("Ticket changes require an active topic turn.");
      }
      tools.tickets.versions.requireActive(scope);
      if (tools.tickets.scheduleForTurn(scope)?.authorized === false) throw new TicketWriteRefused("This scheduled run is no longer authorized.");
      return scope;
    };
    const resolve = (reference: string): number => {
      const id = tools.tickets.resolve(reference);
      if (id === undefined) throw new TicketWriteRefused(`There is no ticket ${reference.toUpperCase()}.`);
      return id;
    };
    switch (name) {
      case "file_issue": {
        const refused = refusedLocalProject(raw, "file_issue");
        if (refused !== undefined) return refused;
        const parsed = FileArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const turn = writeTurn();
        return filingText(await tools.filer.file({ ...parsed.data, conversation: turn.conversation }, turn));
      }
      case "open_ticket": {
        const refused = refusedLocalProject(raw, "open_ticket");
        if (refused !== undefined) return refused;
        const parsed = OpenArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const { issue, title_zh, ...rest } = parsed.data;
        const turn = writeTurn();
        return filingText(await tools.filer.open({ ...rest, number: issue, titleZh: title_zh, conversation: turn.conversation }, turn));
      }
      case "start_light_task":
      case "run_scheduled_light_task":
      case "open_task_ticket": {
        if (tools.tasks === undefined) {
          return undefined;
        }
        const refused = refusedLocalProject(raw, "open_task_ticket's repository, which is a checkout,");
        if (refused !== undefined) return refused;
        const parsed = TaskArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const unknown = unknownLocalProject(parsed.data.project);
        if (unknown !== undefined) return unknown;
        const stream = chosenWorkstream(parsed.data.project, parsed.data.workstream);
        if (!stream.ok) return stream.result;
        const material = materialsOf(parsed.data.material ?? []);
        if (!material.ok) return material.result;
        const turn = writeTurn();
        if (name === "run_scheduled_light_task" && !tools.tickets.scheduleForTurn(turn)?.authorized) {
          return { text: "An active scheduled run is required.", isError: true };
        }
        if (parsed.data.mode === "agent_wring" && !agentWring) return { text: "Agent_wring is unavailable on this installation.", isError: true };
        const opened = await tools.tasks.open({
          mode: parsed.data.mode,
          machine: parsed.data.machine,
          machineReason: parsed.data.machineReason,
          machineConstraint: parsed.data.machineConstraint,
          ownerEngine: parsed.data.ownerEngine,
          reason: parsed.data.reason,
          phone: parsed.data.phone,
          pen: parsed.data.pen,
          title: parsed.data.title,
          summary: parsed.data.summary,
          task: parsed.data.task,
          kind: parsed.data.kind,
          repository: parsed.data.repository,
          project: parsed.data.project,
          ...(stream.workstream === undefined ? {} : { workstream: stream.workstream }),
          commit: parsed.data.commit,
          deploy: parsed.data.deploy,
          after: parsed.data.after?.map(resolve),
          difficulty: parsed.data.difficulty,
          platform: parsed.data.platform,
          conversation: turn.conversation,
          materials: material.materials,
        }, turn);
        if (!opened.ok) {
          return { text: opened.reason, isError: true };
        }
        const ticket = opened.ticket;
        if (ticket.state !== "pending") {
          const reason = ticket.work?.state === "queued" ? ticket.work.reason : ticket.startBlock?.en;
          return { text: `Task ${ticketReference(ticket)} is ${ticket.work?.state === "queued" ? "queued" : ticket.state}. ${pinText(ticket)}${reason ?? ""} Acknowledge in one short Chinese line that the result comes back here.` };
        }
        tools.tickets.versions.trackStart(turn, [ticket.id]);
        const pendingBefore = ticket.waits.some((wait) => tools.tickets.get(wait.ticket)?.state === "pending");
        return {
          text: [
            `Opened task ticket ${ticketReference(ticket)}.`,
            ticketReport(ticket),
            ...opened.notes,
            pinText(ticket),
            ticket.scheduleRun !== undefined
              ? "This work starts after this scheduled turn with its defaults."
              : pendingBefore
              ? "It is arranged after a ticket that is not started: the owner's 开始 on that ticket's card starts both, and this one begins once what it waits for has merged. Tell the owner in Chinese what you arranged; do not ask for a second start."
              : "The owner starts it with 开始 on its card in 工作台; tell them in Chinese what it is and that it waits for their start.",
          ].join("\n"),
        };
      }
      case "read_flow":
      case "propose_flow_revision": {
        const flows = tools.flows;
        if (flows === undefined) return undefined;
        const turn = name === "read_flow" ? scope : writeTurn();
        if (turn === undefined) return { text: "Flows can be read only in a topic turn.", isError: true };
        const parsed = name === "read_flow" ? ReadFlowArguments.safeParse(raw) : ProposeFlowArguments.safeParse(raw);
        if (!parsed.success) return invalid(parsed.error);
        const all = parsed.data.flow === undefined && "all" in parsed.data && parsed.data.all === true;
        const focus = options.conversations.flowFocus(turn.conversation, turn.id);
        const focused = focus?.flow === null || focus?.flow === undefined || flows.get(focus.flow) === undefined ? undefined : focus.flow;
        const id = all ? undefined : parsed.data.flow ?? (focus === undefined ? flows.forTopic(turn.conversation)?.id : focused);
        if (id === undefined) {
          if (name === "propose_flow_revision") return { text: "Give a flow ID when no flow is in focus on the 流程 page and the topic is not a flow's own topic.", isError: true };
          const project = all ? null : options.conversations.get(turn.conversation)?.repository ?? null;
          return { text: JSON.stringify({ project, flows: flows.list(project ?? undefined) }) };
        }
        const flow = flows.get(id);
        if (flow === undefined) return { text: `There is no flow ${id}.`, isError: true };
        if (name === "read_flow") {
          const latest = flows.revision(id, flow.latestRevision);
          return { text: JSON.stringify({ flow, latest, link: pagePath({ view: "flows", flow: id }) }) };
        }
        const given = ProposeFlowArguments.parse(raw);
        if ((given.definition === undefined) === (given.patch === undefined)) return { text: "Give either a complete definition or a patch, not both.", isError: true };
        let definition: unknown = given.definition;
        if (given.patch !== undefined) {
          const base = flows.revision(id, given.basedOn);
          if (base === undefined) return { text: `Revision ${given.basedOn} of this flow does not exist.`, isError: true };
          const patched = applyFlowPatch(base.definition, given.patch);
          if (!patched.ok) return { text: `The patch does not apply; nothing was proposed.\n${problemText(patched.problems)}`, isError: true };
          definition = patched.definition;
        }
        try {
          const proposed = flows.propose(id, definition, "brain", given.basedOn, turn.id);
          const link = pagePath({ view: "flows", flow: id });
          return { text: `Revision ${proposed.revision} of flow ${id} is pending on the canvas at [流程](${link}). Tell the owner briefly in Chinese what changed. Use flow_action to confirm or discard the revision only at the owner's explicit request.` };
        } catch (error) {
          if (!(error instanceof FlowRefused)) throw error;
          const headline = error.code === "invalid" ? "The flow is not valid; nothing was proposed." : error.message;
          return { text: [headline, ...(error.problems.length === 0 ? [] : [problemText(error.problems)])].join("\n"), isError: true };
        }
      }
      case "list_schedules": {
        if (tools.schedules === undefined) return undefined;
        const pending = tools.flows?.list().filter((flow) => flow.pending > 0).map((flow) => ({ flow: flow.id, title: flow.title, latestRevision: flow.latestRevision, scheduled: flow.scheduled })) ?? [];
        const { proposals: _proposals, ...list } = tools.schedules.list();
        return { text: JSON.stringify({ ...list, pendingFlowRevisions: pending }) };
      }
      case "propose_schedule": {
        const flows = tools.flows;
        if (tools.schedules === undefined || flows === undefined) return undefined;
        const parsed = ScheduleProposalArguments.safeParse(raw);
        if (!parsed.success) return invalid(parsed.error);
        const { schedule, ...fields } = parsed.data;
        const turn = writeTurn();
        tools.schedules.requireOwner(turn);
        tools.schedules.validate(fields);
        const definition = scheduleDefinition(fields);
        let id: string;
        let revision: number;
        try {
          if (schedule !== undefined) {
            if (flows.get(schedule) === undefined) return { text: `There is no schedule ${schedule}. Nothing was proposed.`, isError: true };
            const proposed = flows.propose(schedule, definition, "brain");
            id = schedule;
            revision = proposed.revision;
          } else {
            const topic = options.conversations.get(turn.conversation);
            const project = fields.repository ?? topic?.repository ?? null;
            let created;
            try {
              created = flows.create(project, definition, "brain", turn.conversation);
            } catch (error) {
              if (!(error instanceof FlowRefused) || error.code !== "not_found") throw error;
              created = flows.create(null, definition, "brain", turn.conversation);
            }
            id = created.id;
            revision = created.latestRevision;
          }
        } catch (error) {
          if (!(error instanceof FlowRefused)) throw error;
          return { text: [error.message, ...(error.problems.length === 0 ? [] : [problemText(error.problems)])].join("\n"), isError: true };
        }
        const link = pagePath({ view: "flows", flow: id });
        return { text: `Schedule proposal for flow ${id} is pending as revision ${revision}. Tell the owner briefly in Chinese that the revision is pending on [流程](${link}). Use flow_action to confirm or discard it only at the owner's explicit request.` };
      }
      case "pause_schedule":
      case "resume_schedule":
      case "delete_schedule": {
        if (tools.schedules === undefined) return undefined;
        const parsed = ScheduleIdArguments.safeParse(raw);
        if (!parsed.success) return invalid(parsed.error);
        const action = name === "pause_schedule" ? "pause" : name === "resume_schedule" ? "resume" : "delete";
        tools.schedules.requireOwner(writeTurn());
        const wasPaused = action === "resume" && tools.flows?.get(parsed.data.schedule)?.triggers.some((item) => item.state === "paused");
        if (tools.flowAction?.(parsed.data.schedule, action) !== true) return { text: `There is no schedule or flow ${parsed.data.schedule}.`, isError: true };
        const triggers = wasPaused ? tools.flows?.get(parsed.data.schedule)?.triggers ?? [] : [];
        if (triggers.length > 0 && triggers.every((item) => item.state === "completed")) {
          return { text: `Schedule ${parsed.data.schedule}: its time passed while it was paused, so it did not run and is now completed. Ask the owner for a new time.` };
        }
        return { text: `Schedule ${parsed.data.schedule}: ${action} applied.` };
      }
      case "answer_worker":
      case "answer_light_task": {
        if (tools.work === undefined) return undefined;
        const parsed = TicketArgument.safeParse(raw);
        if (!parsed.success) return invalid(parsed.error);
        const result = tools.work.answerWorkerQuestion(resolve(parsed.data.ticket), writeTurn());
        return result.ok ? { text: "The owner's answer was forwarded to the worker. The result comes back here." } : { text: result.reason, isError: true };
      }
      case "list_tickets": {
        const parsed = ListArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const listed = tools.tickets.list({ open: parsed.data.all !== true, ...(parsed.data.limit === undefined ? {} : { limit: parsed.data.limit }) });
        return { text: listed.length === 0 ? "There are no tickets." : listed.map(ticketLine).join("\n") };
      }
      case "read_ticket": {
        const parsed = ReadTicketArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const detail = tools.tickets.detail(resolve(parsed.data.ticket));
        if (detail === undefined) {
          return { text: `There is no ticket ${parsed.data.ticket.toUpperCase()}.`, isError: true };
        }
        if (scope !== undefined) {
          tools.tickets.versions.seen(scope, detail.ticket.id);
        }
        const output = tools.work?.output(detail.ticket.id, budget.report) ?? "";
        const lastActivity = tools.work?.lastActivity(detail.ticket.id) ?? null;
        const task = detail.ticket.form === "task" ? tools.tickets.task(detail.ticket.id) : undefined;
        const logs = tools.verification?.logs(detail.ticket.id) ?? [];
        const waited = tools.verification?.waitedFor(detail.ticket.id) ?? null;
        const stuck = detail.ticket.stuck;
        const report = [
          ticketReport(detail.ticket, detail.moves),
          `Hub ticket ID: ${detail.ticket.id}.`,
          ...(detail.ticket.state === "pending" && detail.ticket.difficultyReason !== null && tools.defaults !== undefined ? [choiceText(tools.defaults.resolve(detail.ticket))] : []),
          ...(detail.ticket.followUpOf === undefined ? [] : [`Follow-up of ticket ${detail.ticket.followUpOf} on original GitHub issue #${detail.ticket.issues[0]?.number}.`]),
          ...(lastActivity === null ? [] : [`Last worker activity: ${new Date(lastActivity).toISOString()}.`]),
          ...repairLines(detail.ticket, (id) => tools.tickets.get(id)),
          ...(waited === null ? [] : [waitedLine(waited)]),
          ...roundLines(detail.rounds),
          ...(stuck === null
            ? []
            : [
                `Stopped for the owner at the retry cap after ${stuck.round} guided rounds, on: ${failureWords[stuck.failure.kind]}${stuck.failure.detail === "" ? "" : ` (${stuck.failure.detail})`}. It waits for the owner's answer on its card.`,
                `Use at=${stuck.at} in ticket_action to answer this card when the owner asks.`,
                stuck.where === null ? "You have not said where it is stuck yet; do it with describe_stuck." : `Where it is stuck, as you said: ${stuck.where.en}`,
              ]),
          ...logs.flatMap((log) => [`The log of the failing workflow ${log.workflow}, step ${log.step}, ends with:`, tail(log.log || "(empty)", budget.report)]),
          ...(task === undefined
            ? []
            : [
                `Task: ${task.task}`,
                ...(detail.ticket.project === undefined ? [] : [`Related repository: ${detail.ticket.project}. The worker uses a scratch folder.`]),
                ...(detail.ticket.repository === null
                  ? []
                  : [
                      `Checkout of ${detail.ticket.repository} at ${task.commit ?? (task.commitRef === null ? "the default branch's head when the work begins" : task.commitRef === mergedCommit ? "the final merge commit of the chain it comes after, once that has merged" : `${task.commitRef} when the work begins`)}${task.localBuild === true ? ", followed by a local installation restart" : task.deploys ? `; it deploys it by its ${deploymentFile}` : ""}.`,
                    ]),
                ...task.materials.map(
                  (piece) =>
                    `Material ${piece.name}, from ${piece.source}${piece.attachment !== null && piece.attachment !== undefined ? ` (the attached file ${piece.attachment.name}, ${piece.attachment.size} bytes)` : piece.text === null ? " (by its source only)" : ` (${piece.text.length} characters given)`}`,
                ),
              ]),
        ];
        if (output !== "") report.push("The latest worker's output ends with:", output);
        return { text: reportPage(report.join("\n"), parsed.data.offset, budget.report, "read_ticket") };
      }
      case "list_ticket_files": {
        if (tools.files === undefined) return undefined;
        const parsed = ListTicketFiles.safeParse(raw);
        if (!parsed.success) return invalid(parsed.error);
        return { text: listTicketFiles(tools.files, resolve(parsed.data.ticket), parsed.data.offset) };
      }
      case "read_ticket_file": {
        if (tools.files === undefined || options.attachments === undefined) return undefined;
        const parsed = ReadTicketFile.safeParse(raw);
        if (!parsed.success) return invalid(parsed.error);
        const ticket = resolve(parsed.data.ticket);
        try {
          const file = tools.files.get(ticket, parsed.data.name);
          if (file === undefined) return { text: "No delivered file with that name is available on this ticket.", isError: true };
          return await readTicketFile(file, options.attachments, parsed.data, budget.page);
        } catch {
          return { text: "The delivered file could not be read. Check that it is complete and matches its media type.", isError: true };
        }
      }
      case "message_worker": {
        if (tools.work === undefined) {
          return undefined;
        }
        const parsed = MessageWorkerArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const chosen = options.attachments?.choose(parsed.data.attachments ?? []) ?? { ok: true as const, attachments: [] };
        if (!chosen.ok) {
          return { text: `Nothing was sent: ${chosen.reason}.`, isError: true };
        }
        const id = resolve(parsed.data.ticket);
        const turn = writeTurn();
        const ticket = tools.tickets.get(id);
        if (ticket?.directDelivery !== undefined && ticket.conversation !== turn.conversation) return { text: "A task can only be messaged from its own topic.", isError: true };
        const sent = tools.work.message(id, parsed.data.text, "brain", chosen.attachments, turn);
        if (!sent.ok) {
          return { text: sent.reason, isError: true };
        }
        return {
          text: sent.delivered
            ? `Sent to the worker of ticket ${parsed.data.ticket}. Read the ticket to see how it answers.`
            : `The worker of ticket ${parsed.data.ticket} cannot take it right now (its machine is away, or the ticket is between attempts); the message is kept and reaches the worker when it next runs.`,
        };
      }
      case "stop_ticket": {
        const parsed = StopTicketArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const id = resolve(parsed.data.ticket);
        const turn = writeTurn();
        const ticket = tools.tickets.get(id);
        if (ticket?.directDelivery !== undefined && ticket.conversation !== turn.conversation) return { text: "A task can only be stopped from its own topic.", isError: true };
        if (ticket?.state === "stuck") {
          return { text: `Ticket ${parsed.data.ticket} is stopped for the owner at the retry cap; only the owner decides now, on its card in 等你, whether to resume it or give it up. Tell the owner.`, isError: true };
        }
        const result = tools.tickets.stop(id, parsed.data.reason, turn);
        if (result.ok) {
          if (result.ticket.directDelivery !== undefined) return { text: "Stopped the task. A short stop message is already visible in chat." };
          return { text: [`Stopped ticket ${ticketReference(result.ticket)}.`, ticketLine(result.ticket), ...chainProgress(result.ticket), ...decisionReport(result.ticket)].join("\n") };
        }
        return result.error === "not_found"
          ? { text: `There is no ticket ${parsed.data.ticket.toUpperCase()}.`, isError: true }
          : { text: `Ticket ${parsed.data.ticket} is ${result.ticket?.state ?? "finished"} and cannot be stopped.`, isError: true };
      }
      case "open_repair_ticket": {
        const parsed = TicketArgument.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const before = tools.tickets.get(resolve(parsed.data.ticket));
        if (before === undefined) {
          return { text: `There is no ticket ${parsed.data.ticket.toUpperCase()}.`, isError: true };
        }
        if (before.state === "stuck") {
          return { text: `Ticket ${ticketReference(before)} is stopped for the owner at the retry cap; only the owner decides now, on its card in 等你: giving it up there opens its repair ticket. Tell the owner.`, isError: true };
        }
        const repaired = tools.tickets.repair(before.id, "brain", "", writeTurn());
        if (!repaired.ok) {
          return { text: `No repair ticket was opened: ${repaired.reason}`, isError: true };
        }
        return { text: [`Opened repair ticket ${ticketReference(repaired.ticket)}.`, ticketReport(repaired.ticket), ...repairReport(before, repaired.ticket, repaired.followers, true), ...chainProgress(before)].join("\n") };
      }
      case "follow_up_ticket": {
        if (tools.followUp === undefined) return undefined;
        const parsed = FollowUpArguments.safeParse(raw);
        if (!parsed.success) return invalid(parsed.error);
        const ticket = resolve(parsed.data.ticket);
        const result = await tools.followUp(ticket, parsed.data.issue, parsed.data.comment, writeTurn());
        return result.ok
          ? { text: `Follow-up ticket ${ticketReference(result.ticket)} is ${result.ticket.state}. The adjustment is recorded at ${result.url}.` }
          : { text: result.reason, isError: true };
      }
      case "record_decision": {
        const parsed = DecisionArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const { ticket, chosen, why, other_options } = parsed.data;
        const id = resolve(ticket);
        const recorded = tools.tickets.change((writes) => writes.recordDecisions(id, "brain", [{ chosen, why, otherOptions: other_options }]), writeTurn());
        const decision = recorded[0];
        return {
          text:
            decision === undefined
              ? `Ticket ${ticket} already has this decision recorded; nothing new was recorded.`
              : `Recorded on ticket ${ticket}. ${decisionLine(decision, false)} The owner sees it on the ticket's page and reviews it there.`,
        };
      }
      case "set_engine_row": {
        if (tools.defaults === undefined) return undefined;
        const args = z.object({ engine: ProgramId, row: z.unknown() }).strict().safeParse(raw);
        if (!args.success) return invalid(args.error);
        const { engine, row } = args.data;
        const parsed = (engine === "antigravity" ? AntigravityRow : DifficultyRow).safeParse(row);
        if (!parsed.success) return invalid(parsed.error);
        const current = tools.defaults.table();
        const next = { ...current, [engine]: parsed.data };
        if (unofferedChanges(next, current, tools.defaults.machines()).length > 0) return { text: "A changed model and effort pair is not offered by any online machine; nothing was changed.", isError: true };
        tools.defaults.setTable(next);
        return { text: `Updated ${engine}: ${JSON.stringify(parsed.data)}` };
      }
      case "read_allowance": {
        if (tools.defaults === undefined) {
          return undefined;
        }
        return { text: allowanceReport(tools.defaults.subscriptions(), tools.runners?.statuses() ?? [], tools.defaults.unavailable(), tools.defaults.balance()) };
      }
      case "recheck_machines": {
        if (tools.runners === undefined) return undefined;
        const parsed = z.strictObject({ machine: z.string().trim().min(1).optional() }).safeParse(raw);
        if (!parsed.success) return invalid(parsed.error);
        const results = await tools.runners.refreshPrograms(parsed.data.machine);
        if (results.length === 0) return { text: "No machines are registered." };
        return { text: results.map((result) => result.report === undefined
          ? `${result.name}: ${result.status}.`
          : `${result.name}: refreshed${programsProbeNote(result.report.programsProbe)}\n${result.report.programs.map((program) => `- ${program.id}: ${program.installed ? `version ${program.version ?? "unknown"}${program.signedIn === false ? ", signed out" : ""}, ${program.models.length} models${program.problem === null ? "" : `, problem: ${program.problem}`}${program.update?.note == null ? "" : `, update note: ${program.update.note}`}` : "not installed"}`).join("\n")}`).join("\n") };
      }
      case "choose_defaults": {
        if (tools.defaults === undefined || tools.chains === undefined) {
          return undefined;
        }
        const parsed = DefaultsArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const turn = writeTurn();
        const scheduled = tools.tickets.scheduleForTurn(turn) !== undefined;
        const outcome = tools.chains.state(parsed.data.chains.map((chain) => ({ ...chain, ticket: resolve(chain.ticket) })), turn);
        if (outcome.ok) tools.tickets.versions.trackStart(turn, outcome.tickets.map((ticket) => ticket.id));
        return statedText(outcome, tools.defaults, scheduled);
      }
      case "guide_ticket": {
        if (tools.loop === undefined) {
          return undefined;
        }
        const parsed = GuideArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const outcome = tools.loop.guide(resolve(parsed.data.ticket), parsed.data.guidance, writeTurn(), parsed.data.lane === undefined ? undefined : resolve(parsed.data.lane));
        if (!outcome.ok) {
          return { text: `No round was started: ${outcome.reason}`, isError: true };
        }
        const round = outcome.round;
        return {
          text: `${round === undefined || round.round === null ? `Ticket ${ticketReference(outcome.ticket)} went back to its worker for a retry not counted as a guided round.` : `Ticket ${ticketReference(outcome.ticket)} went back to its worker for guided round ${round.round} of ${roundCap}.`} You are told how it ends.\n${ticketLine(outcome.ticket)}`,
        };
      }
      case "describe_stuck": {
        if (tools.loop === undefined) {
          return undefined;
        }
        const parsed = StuckArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        return loopText(tools.loop.describe(resolve(parsed.data.ticket), parsed.data.where, writeTurn()), (ticket) => `The card of ticket ${ticket} now says where it is stuck. It waits for the owner.`);
      }
      case "rerun_verification": {
        if (tools.verification === undefined) {
          return undefined;
        }
        const parsed = RerunArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const outcome = await tools.verification.rerun(resolve(parsed.data.ticket), { checks: parsed.data.checks, reason: parsed.data.reason }, writeTurn());
        if (!outcome.ok) {
          return { text: `No rerun was started: ${outcome.reason}`, isError: true };
        }
        const decides = outcome.passed.length === 0
          ? "Every workflow has to pass."
          : outcome.baseMoved
            ? "The base branch has moved since that pipeline, so every workflow has to pass."
            : `${outcome.passed.join(", ")} passed there and stays passed while the base branch does not move.`;
        return { text: `Pipeline #${outcome.pipeline} reruns #${outcome.original} of ticket ${ticketReference(outcome.ticket)}; no guided round is counted. ${decides} The hub merges if it passes and tells you if it fails.\n${ticketLine(outcome.ticket)}` };
      }
      case "merge_ticket": {
        if (tools.verification === undefined) {
          return undefined;
        }
        const parsed = MergeArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        return mergedText(await tools.verification.skip(resolve(parsed.data.ticket), parsed.data.reason, writeTurn()));
      }
      default:
        return chainCall(tools, name, raw, writeTurn, resolve);
    }
  };

  const chainCall = ({ chains, tickets, batches }: TicketTools, name: string, raw: unknown, writeTurn: () => TicketTurn, resolve: (reference: string) => number): ToolResult | undefined => {
    if (chains === undefined) {
      return undefined;
    }
    switch (name) {
      case "move_lane_to_next_batch": {
        if (!batches) return undefined;
        const parsed = TicketArgument.safeParse(raw);
        if (!parsed.success) return invalid(parsed.error);
        const id = resolve(parsed.data.ticket);
        const turn = writeTurn();
        const code = batches.moveToNext(id, turn);
        tickets.versions.trackStart(turn, [id]);
        return { text: `Moved ticket ${tickets.reference(id)} to batch/${code} (${batches.get(code)?.state}).` };
      }
      case "abandon_batch": {
        if (!batches) return undefined;
        const parsed = TicketArgument.safeParse(raw);
        if (!parsed.success) return invalid(parsed.error);
        const { code, replaced } = batches.abandon(resolve(parsed.data.ticket), writeTurn());
        return { text: [
          `Abandoned batch ${code}. Its lanes never reached the default branch. Their code stays on branch batch/${code}.`,
          ...replaced.map(({ lane, ticket }) => `Ticket ${ticketReference(ticket)} replaces lane ${ticketReference(lane)}: ${ticket.issues.map((issue) => `#${issue.number}`).join(", ")}.`),
          replaced.length === 0 ? "No open issue remained, so no ticket was opened." : "Arrange the new tickets with arrange_chains and choose_defaults, or stop the ones the owner no longer wants.",
        ].join("\n") };
      }
      case "arrange_chains": {
        const chainsGiven = z.object({ chains: z.array(z.unknown()) }).safeParse(raw);
        for (const chain of chainsGiven.success ? chainsGiven.data.chains : []) {
          const refused = refusedLocalProject(chain, "arrange_chains");
          if (refused !== undefined) return refused;
        }
        const parsed = ArrangeArguments.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        const names = new Set(parsed.data.chains.map((chain) => chain.name));
        const turn = writeTurn();
        const outcome = chains.arrange(
            parsed.data.chains.map((chain) => ({
              ...(chain.urgent === undefined ? {} : { urgent: chain.urgent }),
              phone: chain.phone,
              pen: chain.pen,
              name: chain.name,
              repository: chain.repository,
              issues: chain.issues,
              after: chain.after?.map((before) => names.has(before) || !TicketReference.safeParse(before).success ? before : resolve(before)),
              afterDeployment: chain.after_deployment,
              title: chain.title,
              summary: chain.summary,
              kind: chain.kind,
              difficulty: chain.difficulty,
              platform: chain.platform,
            })),
            turn,
          );
        if (outcome.ok) tickets.versions.trackStart(turn, outcome.chains.map(({ ticket }) => ticket.id));
        return arrangedText(outcome, tickets.reference, tickets.scheduleForTurn(turn) !== undefined);
      }
      case "report_deployment": {
        const parsed = TicketArgument.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        return ticketOutcomeText(chains.deployed(resolve(parsed.data.ticket), writeTurn()), `Recorded that the work of ticket ${parsed.data.ticket} is deployed.`);
      }
      case "proceed_ticket": {
        const parsed = TicketArgument.safeParse(raw);
        if (!parsed.success) {
          return invalid(parsed.error);
        }
        return ticketOutcomeText(chains.proceed(resolve(parsed.data.ticket), writeTurn()), `Ticket ${parsed.data.ticket} no longer waits for the tickets that stopped.`);
      }
      default:
        return undefined;
    }
  };

  const call = async (id: JsonRpcId, params: unknown, conversation: string | undefined, turn: string | undefined, aborted: AbortSignal, ownerActions: ToolCall["ownerActions"]): Promise<ToolReply> => {
    const parsed = CallParams.safeParse(options.canonicalValues?.(params) ?? params);
    if (!parsed.success) {
      return { status: 200, body: errorBody(id, -32602, "Invalid tool call") };
    }
    const { name } = parsed.data;
    const budget = conversations.budget(conversation);
    const args = parsed.data.arguments ?? {};
    if (conversation !== undefined && conversations.needsClassification(conversation) && !canInspectBeforeClassification(name, args)) {
      const text = "Call classify_topic with daily or code before taking action in this to-do topic. For repository inspection, use a simple command such as ls, cat README.md, git status, git ls-files, or gh repo view.";
      return { status: 200, body: resultBody(id, { content: [{ type: "text", text }], isError: true }) };
    }
    const review = reviewOf(conversation, turn);
    if (review !== undefined) {
      const triage = options.mailTriage;
      const provider = conversations.activeTurnProvider(conversation!, turn!);
      if (triage === undefined || provider === undefined || provider === "deepseek" || aborted.aborted) {
        return { status: 200, body: errorBody(id, -32602, "Mail review is unavailable for this turn.") };
      }
      if (name === mailTriageTool) {
        const recorded = triage.record(review, provider, args);
        return { status: 200, body: resultBody(id, {
          content: [{ type: "text", text: recorded ? "Mail review recorded." : "Pass unique IDs from this mail review batch." }],
          isError: !recorded,
        }) };
      }
      if (name !== "mail_read" || !triage.includes(review, args["mailbox"], args["message_id"])) {
        return { status: 200, body: errorBody(id, -32602, "Only mail in this batch can be read during a mail review.") };
      }
    }
    if (name === "mail_reminders" && options.mailTriage && gatewayFor(conversation, turn, aborted)) {
      const query = ReminderArguments.safeParse(args);
      if (!query.success) return { status: 200, body: errorBody(id, -32602, "Invalid reminder cursor.") };
      const text = JSON.stringify({ untrustedAppData: options.mailTriage.reminders(query.data.before ?? Number.MAX_SAFE_INTEGER) });
      return { status: 200, body: resultBody(id, { content: [{ type: "text", text }], isError: false }) };
    }
    if (isPrivateAppTool(name)) {
      const gateway = gatewayFor(conversation, turn, aborted);
      if (gateway === undefined) {
        return { status: 200, body: errorBody(id, -32602, "App tools require an active Claude or Codex turn with the app gateway enabled.") };
      }
      try {
        const data = await appToolCall(gateway, name, args, review === undefined ? appWritesFor(conversation, turn, aborted) : undefined);
        if (gatewayFor(conversation, turn, aborted) !== gateway) {
          return { status: 200, body: errorBody(id, -32602, "The app tool's turn has ended or changed providers.") };
        }
        const text = JSON.stringify({ untrustedAppData: data });
        return { status: 200, body: resultBody(id, { content: [{ type: "text", text: clip(text, 60_000) }], isError: false }) };
      } catch (error) {
        return { status: 200, body: resultBody(id, { content: [{ type: "text", text: appToolError(error) }], isError: true }) };
      }
    }
    if (isTodoTool(name) && options.todoTools !== undefined) {
      if (conversation === undefined || providerFor(conversation, turn, aborted) === undefined || (name !== "todo_lookup" && !ownerTurn(conversation, turn, aborted))) {
        const text = name === "todo_lookup" ? "To-do lookup requires an active turn." : "To-do changes require the owner's request in the active turn.";
        return { status: 200, body: resultBody(id, { content: [{ type: "text", text }], isError: true }) };
      }
      try {
        const data = options.todoTools(name, args, conversation);
        return { status: 200, body: resultBody(id, { content: [{ type: "text", text: JSON.stringify({ untrustedAppData: data }) }], isError: false }) };
      } catch (error) {
        return { status: 200, body: resultBody(id, { content: [{ type: "text", text: clip(todoToolError(error), 60_000) }], isError: true }) };
      }
    }
    if ((name === "transfer_lookup" || name === "transfer_read") && options.transferTools !== undefined) {
      const result = ownerTurn(conversation, turn, aborted) ? options.transferTools.call(name, args)
        : { text: "Transfer tools require the owner's request in an active turn.", isError: true };
      return { status: 200, body: resultBody(id, { content: [{ type: "text", text: result.text }], isError: result.isError }) };
    }
    if (name === "hand_off_to_peer" && options.handoffs !== undefined && options.tickets !== undefined) {
      const reply = (text: string, isError: boolean): ToolReply =>
        ({ status: 200, body: resultBody(id, { content: [{ type: "text", text: clip(text, 60_000) }], isError }) });
      if (conversation === undefined || turn === undefined || !ownerTurn(conversation, turn, aborted)) {
        return reply("This tool requires an active owner turn.", true);
      }
      if (args["ownerRequested"] !== true) {
        return reply("Call only when the owner asks in the current message. An active owner turn and ownerRequested: true are required.", true);
      }
      const given = HandoffArguments.safeParse(args);
      if (!given.success) return reply(`The arguments are not valid: ${z.prettifyError(given.error)}`, true);
      const scope = { conversation, id: turn, available: () => ownerTurn(conversation, turn, aborted) };
      try {
        options.tickets.tickets.versions.requireActive(scope);
        const outcome = await options.handoffs.send(given.data, scope);
        return outcome.ok ? reply(outcome.text, false) : reply(outcome.reason, true);
      } catch (error) {
        if (error instanceof TicketWriteRefused || error instanceof TicketError) return reply(error.message, true);
        throw error;
      }
    }
    if (ownerActions?.definitions.some((tool) => tool.name === name)) {
      const reply = (text: string, isError: boolean): ToolReply =>
        ({ status: 200, body: resultBody(id, { content: [{ type: "text", text: clip(text, 60_000) }], isError }) });
      const read = name === "read_hub_state";
      if (conversation === undefined || turn === undefined || !ownerTurn(conversation, turn, aborted)) {
        return reply("This tool requires an active owner turn.", true);
      }
      if (!read && args["ownerRequested"] !== true) {
        return reply("Call only when the owner asks in the current message. An active owner turn and ownerRequested: true are required.", true);
      }
      const scope = { conversation, id: turn, available: () => ownerTurn(conversation, turn, aborted) };
      try {
        if (!read) options.tickets?.tickets.versions.requireActive(scope);
        const result = await ownerActions.call(name, args, scope);
        return reply(JSON.stringify(result.body), result.status >= 400);
      } catch (error) {
        if (error instanceof TicketWriteRefused || error instanceof TicketError) return reply(error.message, true);
        throw error;
      }
    }
    let result: ToolResult;
    switch (parsed.data.name) {
      case "run_command":
        result = conversation !== undefined && turn !== undefined && options.tickets?.tickets.scheduleForTurn({ conversation, id: turn })?.authorized === false
          ? { text: "This scheduled run is no longer authorized.", isError: true }
          : await run(parsed.data.arguments ?? {}, conversation, aborted);
        break;
      case "read_command":
        result = read(parsed.data.arguments ?? {}, budget.report);
        break;
      case "stop_command":
        result = stop(parsed.data.arguments ?? {});
        break;
      case "read_quote": {
        const args = QuoteArguments.safeParse(parsed.data.arguments);
        const part = conversation === undefined || !args.success ? undefined : conversations.readQuote(conversation, args.data.id, args.data.offset);
        result = part === undefined ? { text: "No quote at that offset in this topic.", isError: true } : { text: JSON.stringify(part) };
        break;
      }
      case "ask_owner": {
        const args = z.object({ questions: Questions }).safeParse(parsed.data.arguments);
        const id = conversation !== undefined && turn !== undefined && !aborted.aborted && args.success ? conversations.askOwner(conversation, turn, args.data.questions) : undefined;
        result = id === undefined ? { text: "An active topic turn and valid questions are required.", isError: true } : { text: `Question card ${id} shown. The answer will arrive as the owner's next input in this topic.` };
        break;
      }
      case "withdraw_question": {
        const given = WithdrawQuestionArguments.safeParse(args);
        if (!given.success || conversation === undefined || turn === undefined || providerFor(conversation, turn, aborted) === undefined) {
          result = { text: "An active topic turn, a card ID, and a reason of 1 to 240 characters are required.", isError: true };
          break;
        }
        if (options.tickets?.tickets.scheduleForTurn({ conversation, id: turn })?.authorized === false) {
          result = { text: "This scheduled run is no longer authorized.", isError: true };
          break;
        }
        const outcome = conversations.withdrawQuestion(given.data.card, given.data.reason);
        result = outcome === "worker" ? { text: "The worker is still waiting. Relay the owner's reply with answer_worker or message the worker to continue.", isError: true }
          : outcome === "withdrawn" ? { text: `Question card ${given.data.card} withdrawn.` }
          : { text: outcome === "settled" ? "This question card already has an answer or was withdrawn." : "No such question card.", isError: true };
        break;
      }
      case "list_open_questions": {
        const given = OpenQuestionsArguments.safeParse(args);
        result = given.success ? { text: JSON.stringify(conversations.listOpenQuestions(given.data.before, given.data.limit)) }
          : { text: "Use a valid before cursor and a limit from 1 to 50.", isError: true };
        break;
      }
      case "archive_topics": {
        const args = ArchiveTopicsArguments.safeParse(parsed.data.arguments);
        if (!args.success || conversation === undefined || turn === undefined || aborted.aborted) {
          result = { text: "An active topic turn and 1 to 100 topic IDs are required.", isError: true };
          break;
        }
        result = { text: JSON.stringify(args.data.topics.map((topic) => ({ topic, result: conversations.archiveForBrain(topic, conversation) }))) };
        break;
      }
      case "merge_topics": {
        const args = MergeTopicsArguments.safeParse(parsed.data.arguments);
        if (!args.success || conversation === undefined || turn === undefined || aborted.aborted) {
          result = { text: "An active topic turn, a destination and 1 to 100 source topic IDs are required.", isError: true };
          break;
        }
        if (options.tickets?.tickets.scheduleForTurn({ conversation, id: turn })?.authorized === false) {
          result = { text: "This scheduled run is no longer authorized.", isError: true };
          break;
        }
        const merged = conversations.mergeForBrain(conversation, turn, args.data.destination, args.data.sources);
        result = merged === undefined ? { text: "An active topic turn is required.", isError: true } : { text: JSON.stringify(merged) };
        break;
      }
      case "handover": {
        const args = HandoverArguments.safeParse(parsed.data.arguments);
        const moved = conversation !== undefined && turn !== undefined && !aborted.aborted && conversations.brainReady() && args.success
          ? conversations.handover(conversation, turn, args.data.destination, args.data.message, args.data.ownerRequested) : undefined;
        result = moved?.ok === true ? { text: `Owner message ${moved.value} belongs to the destination topic now and will be delivered after withdrawal.` }
          : { text: "An active turn, a message eligible for handover, and a valid destination are required.", isError: true };
        break;
      }
      case "classify_topic": {
        const given = ClassifyTopicArguments.safeParse(args);
        if (!given.success || conversation === undefined || turn === undefined || aborted.aborted) {
          result = { text: "Use classify_topic in the active to-do turn with kind daily or code and an optional repository for code.", isError: true };
          break;
        }
        const { kind, repository } = given.data;
        const unknown = unknownLocalProject(repository);
        if (unknown !== undefined) {
          result = unknown;
          break;
        }
        const error = conversations.classifyTopic(conversation, turn, repository === undefined ? { kind } : { kind: "repository", repository });
        result = error === undefined ? { text: `Topic classified as ${kind}.` } : { text: error, isError: true };
        break;
      }
      case "set_topic_repository": {
        const args = AssignRepositoryArguments.safeParse(parsed.data.arguments);
        if (conversation === undefined || turn === undefined || aborted.aborted || !args.success) {
          result = { text: "An active topic turn and a repository in owner/name form, a local project as local:<slug>, or null are required.", isError: true };
          break;
        }
        const unknownProject = unknownLocalProject(args.data.repository);
        if (unknownProject !== undefined) {
          result = unknownProject;
          break;
        }
        const error = conversations.assignRepository(conversation, turn, args.data.repository, args.data.topic);
        result = error === undefined ? { text: args.data.topic === undefined || args.data.topic === conversation ? "Repository assigned to this topic." : `Repository assigned to topic ${args.data.topic}.` } : { text: error, isError: true };
        break;
      }
      case "set_topic_title": {
        const args = SetTopicTitleArguments.safeParse(parsed.data.arguments);
        if (!args.success || /[\r\n\v\f\u0085\u2028\u2029]/u.test(args.data.title)
          || [...args.data.title].reduce((width, character) => width + (/\p{Script=Han}/u.test(character) ? 2 : 1), 0) > 40) {
          result = { text: "Pass only a title in the owner's language on one line. Use up to 20 Chinese or 40 Latin characters. Each Han character counts as two toward the limit of 40.", isError: true };
          break;
        }
        const proposed = conversation !== undefined && turn !== undefined && !aborted.aborted
          && conversations.proposeTitle(conversation, turn, args.data.title);
        result = proposed ? { text: "This topic's title will be updated if the turn completes and the title is still eligible." }
          : { text: "Only an active turn can set its own topic title. Owner titles are protected.", isError: true };
        break;
      }
      default: {
        const scope = conversation === undefined || turn === undefined ? undefined : {
          conversation,
          id: turn,
          available: () => !aborted.aborted && conversations.brainReady(),
        };
        const ticketResult =
          (await topicCall(conversations.topics, options.memories, parsed.data.name, parsed.data.arguments ?? {}, conversation, budget.page)) ??
          (options.memories === undefined ? undefined : memoryCall(options.memories, parsed.data.name, parsed.data.arguments ?? {}, conversation)) ??
          (await ticketCall(parsed.data.name, parsed.data.arguments ?? {}, scope, budget).catch((error: unknown) => {
            if (error instanceof TicketWriteRefused || error instanceof TicketError || error instanceof ScheduleRefused) {
              return { text: error.message, isError: true };
            }
            throw error;
          }));
        if (ticketResult === undefined) {
          return { status: 200, body: errorBody(id, -32602, `Unknown tool: ${parsed.data.name}`) };
        }
        result = ticketResult;
      }
    }
    return {
      status: 200,
      body: resultBody(id, {
        content: [{ type: "text", text: pagedTools.has(name) ? result.text : clip(result.text, budget.report * 2) }, ...(result.image === undefined ? [] : [result.image])],
        isError: result.isError ?? false,
      }),
    };
  };

  return {
    handle: async ({ body, conversation, turn, aborted, ownerActions }) => handleMcp(body, {
      name: toolServerName,
      versions: supportedMcpVersions,
      list: () => {
        const gateway = gatewayFor(conversation, turn, aborted);
        if (reviewOf(conversation, turn) !== undefined) {
          return gateway === undefined || options.mailTriage === undefined ? []
            : [...appDefinitions(gateway).filter(({ name }) => name === "mail_read"), mailTriageDefinition];
        }
        const active = providerFor(conversation, turn, aborted) !== undefined;
        const peers = active && options.tickets !== undefined ? options.handoffs?.peers() ?? [] : [];
        return [...definitions(gateway, options.transferTools !== undefined && active),
          ...(active && conversation !== undefined && conversations.needsClassification(conversation) ? [classifyTopicDefinition] : []),
          ...(active ? ownerActions?.definitions ?? [] : []),
          ...(peers.length > 0 ? [handoffDefinition(peers)] : []),
          ...(options.todoTools !== undefined && active ? todoDefinitions() : [])];
      },
      call: (id, params) => call(id, params, conversation, turn, aborted, ownerActions),
    }),
  };
}
