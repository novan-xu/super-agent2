import {
  AttachmentUpload,
  attachmentsPath,
  ticketFileResource,
  approvalImageResource,
  type ChainStartItem,
  type ChoiceChange,
  CommandResponse,
  ConversationDetail,
  ConversationList,
  ConversationResponse,
  type DecisionReview,
  EntryResponse,
  type FlowApprovalDecision,
  ReassignOptions,
  type MachineAllowance,
  type MachineLoadSettings,
  programAutoUpdatePath,
  type ProgramAutoUpdateChange,
  MemoryList,
  type MemoryScope,
  PushKey,
  type PushSubscriptionRequest,
  PushState,
  Refusal,
  type ReviewedStreamDestination,
  type StuckAnswerRequest,
  StreamEntry,
  streamPath,
  StreamPreview,
  streamPreviewPath,
  type StreamPreviewRequest,
  type TopicMove,
  type TopicScope,
  QuestionEntry,
  type QuestionAnswer,
  TicketDetail,
  TicketHistory,
  TicketList,
  TicketResponse,
  Unchanged,
  WaitingList,
  WorkerMessageResponse,
  WorkEventList,
  type EngineTable,
  EngineTableBody,
  type FlowFocus,
  type FlowOrderChange,
  type FlowPinChange,
  type GitHubAccount,
  LocalProjectCreateReply,
  type LocalProjectCreate,
  type AdoptionDecision,
  RepositoryProjectAdded,
  type RepositoryProject,
  MachineAdded,
  MachineRevoked,
  ProgramUpdateReply,
  type ProgramUpdateRequest,
  type MachineSystem,
  type Provider,
  type PushCategoryChange,
  hiddenLevelsPath,
  type HiddenLevelsChange,
  pushCategorySettingsPath,
  SettingsSnapshot,
  StorageSettings,
  type TodoReminderChange,
  todoReminderSettingsPath,
  tickTickSyncPath,
} from "@super-agent2/protocol";
import { z } from "zod";

const AdoptionDecided = z.object({ decision: z.object({ id: z.string(), approved: z.boolean() }) });
import { appPath } from "../parts/app-path.js";
import { suspectSession } from "./suspicion.js";

export type Failure = Refusal["error"] | "network" | "timeout";

export type Answer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Failure; readonly reason?: string };

export interface SendAttempt {
  readonly brainChoice?: import("@super-agent2/protocol").BrainChoice | null | undefined;
  readonly id?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly flowFocus?: FlowFocus | undefined;
}

type Method = "POST" | "PUT" | "DELETE";

function noticed<T>(answer: Answer<T>, signal?: AbortSignal): Answer<T> {
  if (!answer.ok && (answer.error === "network" || answer.error === "forbidden") && signal?.aborted !== true) suspectSession();
  return answer;
}

export async function call<T>(path: string, schema: z.ZodType<T>, body?: unknown, method: Method = "POST", signal?: AbortSignal): Promise<Answer<T>> {
  return noticed(await ask(path, schema, body, method, signal), signal);
}

async function ask<T>(path: string, schema: z.ZodType<T>, body: unknown, method: Method, signal: AbortSignal | undefined): Promise<Answer<T>> {
  let response: Response;
  try {
    response = await fetch(
      appPath(path),
      {
        ...(body === undefined
          ? { headers: { accept: "application/json" }, cache: "no-store" }
          : { method, headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(body) }),
        ...(signal === undefined ? {} : { signal }),
      },
    );
  } catch {
    return { ok: false, error: "network" };
  }
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    return { ok: false, error: "network" };
  }
  if (!response.ok) {
    const refusal = Refusal.safeParse(value);
    if (!refusal.success) {
      return { ok: false, error: "network" };
    }
    return refusal.data.reason === undefined ? { ok: false, error: refusal.data.error } : { ok: false, error: refusal.data.error, reason: refusal.data.reason };
  }
  const parsed = schema.safeParse(value);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: "network" };
}

const commandPath = (id: string) => `/api/commands/${encodeURIComponent(id)}`;

const conversationPath = (id: string) => `/api/conversations/${encodeURIComponent(id)}`;

export interface HistoryRequest {
  readonly query: string;
  readonly before: string | null;
  readonly revision?: string | undefined;
}

export function historyPath(page: HistoryRequest): string {
  const parameters = new URLSearchParams({ scope: "ended" });
  if (page.query !== "") {
    parameters.set("q", page.query);
  }
  if (page.before !== null) {
    parameters.set("before", page.before);
  }
  if (page.revision !== undefined) {
    parameters.set("revision", page.revision);
  }
  return `/api/tickets?${parameters.toString()}`;
}

export const switchMachineEngine = (id: string, engine: import("@super-agent2/protocol").MachineEngine | null) =>
  call(`${conversationPath(id)}/engine`, ConversationResponse, { engine });

export const flowApprovalPath = (ticket: number, approval: string) => `/api/flows/runs/${ticket}/approvals/${encodeURIComponent(approval)}`;

export const hubApi = {
  moveLane: (ticket: number, batch: string) => call(`/api/tickets/${ticket}/next-batch`, z.object({ batch: z.string() }), { batch }),
  rearrange: (repository: string | null | undefined) => call("/api/workbench/rearrange", ConversationResponse, { repository }),
  conversations: (since?: string) => call(`/api/conversations?all=1${since === undefined ? "" : `&since=${encodeURIComponent(since)}`}`, ConversationList),
  conversation: (id: string) => call(conversationPath(id), ConversationDetail),
  createTopic: (title: string, scope: TopicScope) => call("/api/conversations", ConversationResponse, { title, scope }),
  send: (conversation: string, text: string, attachments: readonly string[] = [], quotedMessage?: string, { id, signal, flowFocus, brainChoice }: SendAttempt = {}) =>
    call(`${conversationPath(conversation)}/messages`, EntryResponse, { id, text, attachments, quotedMessage, flowFocus, brainChoice }, "POST", signal),
  dismissQuestion: (conversation: string, id: string) => call(`${conversationPath(conversation)}/questions/dismiss`, QuestionEntry, { id }),
  answerQuestions: (conversation: string, id: string, answers: readonly QuestionAnswer[]) => call(`${conversationPath(conversation)}/questions`, EntryResponse, { id, answers }),
  previewStream: (request: StreamPreviewRequest, signal?: AbortSignal) => call(streamPreviewPath, StreamPreview, request, "POST", signal),
  sendToStream: (text: string, attachments: readonly string[], quotedMessage?: string, scope?: TopicScope, destination?: ReviewedStreamDestination, { id, signal, brainChoice }: SendAttempt = {}) =>
    call(streamPath, StreamEntry, { id, text, attachments, quotedMessage, scope, brainChoice, ...destination }, "POST", signal),
  renameTopic: (source: string, title: string) => call(`${conversationPath(source)}/rename`, ConversationResponse, { title }),
  archiveTopic: (source: string) => call(`${conversationPath(source)}/archive`, ConversationResponse, {}),
  mergeTopic: (source: string, destination: string) => call(`${conversationPath(source)}/merge`, ConversationResponse, { destination }),
  undoTopicMerge: (source: string, destination: string) => call(`${conversationPath(source)}/undo-merge`, ConversationResponse, { destination }),
  moveMessage: (source: string, message: string, destination: TopicMove["destination"]) => call(`${conversationPath(source)}/move`, ConversationResponse, { message, destination }),
  interrupt: (id: string) => call(`${conversationPath(id)}/interrupt`, ConversationResponse, {}),
    retryWaiting: (id: string, brainChoice: import("@super-agent2/protocol").BrainChoice) => call(`${conversationPath(id)}/retry`, ConversationResponse, { brainChoice }),
  release: (id: string, fingerprint: string) => call(`${commandPath(id)}/release`, CommandResponse, { fingerprint }),
  refuse: (id: string, fingerprint: string) => call(`${commandPath(id)}/refuse`, CommandResponse, { fingerprint }),
  tickets: (scope: "open" | "all" = "open") => call(`/api/tickets?scope=${scope}`, TicketList),
  history: (page: HistoryRequest) => call(historyPath(page), z.union([Unchanged, TicketHistory])),
  ticket: (id: number, revision?: string) => call(`/api/tickets/${id}${revision === undefined ? "" : `?revision=${encodeURIComponent(revision)}`}`, z.union([Unchanged, TicketDetail])),
  work: (id: number, after: number) => call(`/api/tickets/${id}/work?after=${after}`, WorkEventList),
  workPage: (id: number, before: number | null, after?: number) => call(`/api/tickets/${id}/work?order=newest${before === null ? "" : `&before=${before}`}${after === undefined ? "" : `&after=${after}`}`, WorkEventList),
  messageWorker: (ticket: number, text: string, attachments: readonly string[] = [], { id, signal }: Pick<SendAttempt, "id" | "signal"> = {}) =>
    call(`/api/tickets/${ticket}/messages`, WorkerMessageResponse, { id, text, attachments }, "POST", signal),
  createAttachment: (name: string, size: number, mediaType: string) => call(attachmentsPath, AttachmentUpload, { name, size, mediaType }),
  uploadState: (id: string) => call(`${attachmentResource(id)}/upload`, AttachmentUpload),
  uploadPart: async (id: string, offset: number, part: Blob) => noticed(await uploadPart(id, offset, part)),
  stopTicket: (id: number) => call(`/api/tickets/${id}/stop`, TicketResponse, {}),
  answerStuck: (id: number, request: StuckAnswerRequest) => call(`/api/tickets/${id}/answer`, TicketResponse, request),
  reviewDecision: (id: number, decision: number, review: DecisionReview) => call(`/api/tickets/${id}/decisions/${decision}`, TicketResponse, review),
  waiting: () => call("/api/waiting", WaitingList),
  startChains: (chains: readonly ChainStartItem[]) => call("/api/chains/start", TicketList, { chains }),
  chooseChain: (ticket: number, change: ChoiceChange) => call("/api/chains/choice", TicketList, { ticket, ...change }),
  reassign: (ticket: number, change: ChoiceChange) => call(`/api/tickets/${ticket}/reassign`, TicketList, change),
  reassignOptions: (ticket: number) => call(`/api/tickets/${ticket}/reassign`, ReassignOptions),
  addMemory: (text: string, scope?: MemoryScope) => call("/api/memories", MemoryList, { text, scope }),
  editMemory: (id: number, text: string, scope?: MemoryScope) => call(`/api/memories/${id}`, MemoryList, { text, scope }, "PUT"),
  deleteMemory: (id: number) => call(`/api/memories/${id}`, MemoryList, {}, "DELETE"),
  decideSuggestion: (id: number, decision: "confirm" | "decline", scope?: MemoryScope) => call(`/api/memories/suggestions/${id}/${decision}`, MemoryList, { scope }),
  refreshAllowance: () => call("/api/allowance", z.object({ requested: z.number() }), {}),
  settings: () => call("/api/settings", SettingsSnapshot),
  addMachine: (name: string, system: MachineSystem) => call("/api/machines", MachineAdded, { name, system }),
  revokeMachine: (name: string) => call(`/api/machines/${encodeURIComponent(name)}/revoke`, MachineRevoked, {}),
  updatePrograms: (request: ProgramUpdateRequest) => call("/api/program-updates", ProgramUpdateReply, request),
  setMachineStorage: (name: string, storage: StorageSettings) => call(`/api/machines/${encodeURIComponent(name)}/storage`, StorageSettings, storage, "PUT"),
  setMachineAllowance: (name: string, change: MachineAllowance) => call(`/api/machines/${encodeURIComponent(name)}/allowance`, SettingsSnapshot, change, "PUT"),
  setMachineLoad: (limits: MachineLoadSettings) => call("/api/settings/machine-load", SettingsSnapshot, limits, "PUT"),
  setTodoReminders: (change: TodoReminderChange) => call(todoReminderSettingsPath, SettingsSnapshot, change, "PUT"),
  setPushCategories: (change: PushCategoryChange) => call(pushCategorySettingsPath, SettingsSnapshot, change, "PUT"),
  setProgramAutoUpdate: (change: ProgramAutoUpdateChange) => call(programAutoUpdatePath, SettingsSnapshot, change, "PUT"),
  setHiddenLevels: (change: HiddenLevelsChange) => call(hiddenLevelsPath, SettingsSnapshot, change, "PUT"),
  setTickTickSync: (enabled: boolean) => call(tickTickSyncPath, SettingsSnapshot, { enabled }, "PUT"),
  setBrainDefault: (choice: import("@super-agent2/protocol").BrainChoice) => call("/api/brain/default", SettingsSnapshot, choice, "PUT"),
  setOrder: (role: "brain" | "worker", order: readonly Provider[]) => call(role === "brain" ? "/api/brain/order" : "/api/workers/order", SettingsSnapshot, { order }, "PUT"),
  setAccount: (repository: string, account: GitHubAccount) => call("/api/repositories/account", SettingsSnapshot, { repository, account }, "PUT"),
  setSidebarOrder: (sidebar: readonly string[]) => call("/api/repositories/order", SettingsSnapshot, { sidebar }),
  setPinned: (repository: string, pinned: boolean) => call("/api/repositories/pin", SettingsSnapshot, { repository, pinned }),
  addRepositoryProject: (request: RepositoryProject) => call("/api/repositories", RepositoryProjectAdded, request),
  createLocalProject: (request: LocalProjectCreate) => call("/api/local-projects", LocalProjectCreateReply, request),
  decideAdoption: (ticket: number, plan: string, decision: AdoptionDecision) => call(`/api/tickets/${ticket}/adoption/${plan}`, AdoptionDecided, decision),
  decideFlowApproval: (ticket: number, approval: string, decision: FlowApprovalDecision) => call(flowApprovalPath(ticket, approval), z.looseObject({}), decision),
  setFlowPinned: (project: FlowPinChange["project"], pinned: boolean) => call("/api/flows/pin", SettingsSnapshot, { project, pinned }),
  setFlowOrder: (projects: FlowOrderChange["projects"]) => call("/api/flows/order", SettingsSnapshot, { projects }),
  setAlias: (repository: string, alias: string | null) => call("/api/repositories/alias", SettingsSnapshot, { repository, alias }),
  setContributor: (repository: string, contributor: boolean) => call("/api/repositories/contributor", SettingsSnapshot, { repository, contributor }),
  refreshRepositories: () => call("/api/repositories/refresh", z.object({}), {}),
  setTable: (table: EngineTable) => call("/api/engine-table", EngineTableBody, { table }, "PUT"),
  pushKey: () => call("/api/push", PushKey),
  subscribePush: (subscription: PushSubscriptionRequest) => call("/api/push/subscription", PushState, subscription),
  unsubscribePush: (endpoint: string) => call("/api/push/subscription", PushState, { endpoint }, "DELETE"),
};

export type HubApi = typeof hubApi;

function attachmentResource(id: string): string {
  return `${attachmentsPath}/${encodeURIComponent(id)}`;
}

export function attachmentPath(id: string): string {
  return appPath(attachmentResource(id));
}

async function uploadPart(id: string, offset: number, part: Blob): Promise<Answer<AttachmentUpload>> {
  let response: Response;
  try {
    response = await fetch(`${attachmentPath(id)}/upload?offset=${offset}`, {
      method: "PUT",
      headers: { accept: "application/json", "content-type": "application/octet-stream" },
      body: part,
    });
  } catch {
    return { ok: false, error: "network" };
  }
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    return { ok: false, error: "network" };
  }
  const parsed = AttachmentUpload.safeParse(value);
  if (response.ok && parsed.success) {
    return { ok: true, value: parsed.data };
  }
  const refusal = Refusal.safeParse(value);
  return { ok: false, error: refusal.success ? refusal.data.error : "network" };
}

export function approvalImagePath(ticket: number, approval: string, index: number): string {
  return appPath(approvalImageResource(ticket, approval, index));
}

export function ticketFilePath(ticket: number, name: string): string {
  return appPath(ticketFileResource(ticket, name));
}
