import {
  AttachmentUpload,
  attachmentsPath,
  ticketFileResource,
  type ChainStartItem,
  type ChoiceChange,
  CommandResponse,
  ConversationDetail,
  ConversationList,
  ConversationResponse,
  type DecisionReview,
  EntryResponse,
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
  FlowConversationAnswer,
  FlowDetail,
  type FlowFocus,
  FlowList,
  FlowPeers,
  FlowRevision,
  FlowRun,
  FlowRunList,
  FlowProposalCard,
  FlowProposalList,
  ModuleLibraryState,
  ModulePromotion,
  type FlowApprovalDecision,
  type FlowRunInputs,
  type FlowTriggerAction,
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
  Todo,
  type TodoCreate,
  type TodoEdit,
  TodoHandoff,
  TodoList,
  type TodoListEdit,
  type TodoReminderChange,
  type TodoReorder,
  TodoSnapshot,
  todoListsPath,
  todoReminderSettingsPath,
  tickTickSyncPath,
  todosPath,
} from "@super-agent2/protocol";
import { z } from "zod";

const AdoptionDecided = z.object({ decision: z.object({ id: z.string(), approved: z.boolean() }) });
import { appPath } from "../parts/app-path.js";

export type Failure = Refusal["error"] | "network" | "timeout";

export type Answer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Failure; readonly reason?: string };

export interface SendAttempt {
  readonly brainChoice?: import("@super-agent2/protocol").BrainChoice | null | undefined;
  readonly id?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly flowFocus?: FlowFocus | undefined;
}

async function call<T>(path: string, schema: z.ZodType<T>, body?: unknown, method: "POST" | "PUT" | "DELETE" = "POST", signal?: AbortSignal): Promise<Answer<T>> {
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
  release: (id: string, fingerprint: string) => call(`${commandPath(id)}/release`, CommandResponse, { fingerprint }),
  refuse: (id: string, fingerprint: string) => call(`${commandPath(id)}/refuse`, CommandResponse, { fingerprint }),
  tickets: (scope: "open" | "all" = "open") => call(`/api/tickets?scope=${scope}`, TicketList),
  history: (page: HistoryRequest) => call(historyPath(page), z.union([Unchanged, TicketHistory])),
  ticket: (id: number, revision?: string) => call(`/api/tickets/${id}${revision === undefined ? "" : `?revision=${encodeURIComponent(revision)}`}`, z.union([Unchanged, TicketDetail])),
  work: (id: number, after: number) => call(`/api/tickets/${id}/work?after=${after}`, WorkEventList),
  workPage: (id: number, before: number | null, after?: number) => call(`/api/tickets/${id}/work?order=newest${before === null ? "" : `&before=${before}`}${after === undefined ? "" : `&after=${after}`}`, WorkEventList),
  messageWorker: (id: number, text: string, attachments: readonly string[] = []) => call(`/api/tickets/${id}/messages`, WorkerMessageResponse, { text, attachments }),
  createAttachment: (name: string, size: number, mediaType: string) => call(attachmentsPath, AttachmentUpload, { name, size, mediaType }),
  uploadState: (id: string) => call(`${attachmentResource(id)}/upload`, AttachmentUpload),
  uploadPart: (id: string, offset: number, part: Blob) => uploadPart(id, offset, part),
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

const flowPath = (id: string) => `/api/flows/${encodeURIComponent(id)}`;
const FlowAnswer = z.object({ flow: FlowDetail });
const ModuleLibraryAnswer = z.object({ library: ModuleLibraryState });
const FlowProposed = z.object({ flow: FlowDetail, revision: z.number().int().positive() });

export const flowApi = {
  flows: (project: string) => call(`/api/flows?project=${encodeURIComponent(project)}`, FlowList),
  all: () => call("/api/flows", FlowList),
  peers: () => call("/api/flows/sync", z.object({ peers: FlowPeers })),
  sync: (peer: string) => call("/api/flows/sync", z.object({ peers: FlowPeers, blocked: z.number().int() }), { peer }),
  setSync: (id: string, enabled: boolean, peer: string) => call(`${flowPath(id)}/sync`, FlowAnswer, { enabled, peer }),
  act: (id: string, action: FlowTriggerAction) => call(`${flowPath(id)}/${action}`, z.object({ flow: FlowDetail.optional(), deleted: z.literal(true).optional() }), {}),
  legacyProposal: (proposal: string) => call(`/api/flows/schedule-proposals/${encodeURIComponent(proposal)}`, z.object({ flow: z.string() })),
  conversation: (project: string | null) => call("/api/flows/conversation", FlowConversationAnswer, { project }),
  flow: (id: string, open = false) => open ? call(`${flowPath(id)}/open`, FlowAnswer, {}) : call(flowPath(id), FlowAnswer),
  revision: (id: string, revision: number) => call(`${flowPath(id)}/revisions/${revision}`, z.object({ revision: FlowRevision })),
  create: (project: string | null, definition: unknown, origin?: "import") => call("/api/flows", FlowAnswer, { project, definition, origin }),
  layout: (id: string, node: string, position: { x: number; y: number }) => call(`${flowPath(id)}/layout`, z.object({}), { node, position }),
  propose: (id: string, definition: unknown, basedOn: number) => call(`${flowPath(id)}/revisions`, FlowProposed, { definition, basedOn }),
  confirm: (id: string, revision: number) => call(`${flowPath(id)}/revisions/${revision}/confirm`, FlowAnswer, {}),
  discard: (id: string, revision: number) => call(`${flowPath(id)}/revisions/${revision}/discard`, FlowAnswer, {}),
  importFile: (id: string, file: unknown) => call(`${flowPath(id)}/import`, FlowProposed, file),
  exportHref: (id: string, revision: number) => appPath(`${flowPath(id)}/revisions/${revision}/export`),
  runs: (id: string) => call(`${flowPath(id)}/runs`, FlowRunList),
  startRun: (id: string, inputs: FlowRunInputs) => call(`${flowPath(id)}/runs`, z.object({ run: FlowRun.nullable() }), { inputs }),
  decide: (ticket: number, approval: string, decision: FlowApprovalDecision) => call(`/api/flows/runs/${ticket}/approvals/${encodeURIComponent(approval)}`, z.object({ run: FlowRun }), decision),
  resume: (ticket: number) => call(`/api/flows/runs/${ticket}/resume`, z.object({ run: FlowRun.nullable() }), {}),
  proposals: (id: string) => call(`${flowPath(id)}/proposals`, FlowProposalList),
  modules: () => call("/api/modules", ModuleLibraryAnswer),
  enableModules: (library: string) => call("/api/modules/library", ModuleLibraryAnswer, { library }),
  refreshModules: () => call("/api/modules/refresh", ModuleLibraryAnswer, {}),
  promote: (flow: string, node: string) => call("/api/modules/promote", z.object({ promotion: ModulePromotion }), { flow, node }),
  promotions: (flow: string) => call(`/api/modules/promotions?flow=${encodeURIComponent(flow)}`, z.object({ promotions: z.array(ModulePromotion) })),
  decideProposal: (ticket: number, index: number, accept: boolean) => call(`/api/flows/runs/${ticket}/proposals/${index}`, z.object({ proposal: FlowProposalCard }), { accept }),
};
export type FlowApi = typeof flowApi;

const todoResource = (id: string) => `${todosPath}/${encodeURIComponent(id)}`;
const todoListResource = (id: string) => `${todoListsPath}/${encodeURIComponent(id)}`;
const todoAck = z.object({ ok: z.literal(true) });

export const todoApi = {
  snapshot: (signal: AbortSignal, id?: string) => call(id === undefined ? todosPath : `${todosPath}?todo=${encodeURIComponent(id)}`, TodoSnapshot, undefined, "POST", signal),
  add: (input: TodoCreate) => call(todosPath, Todo, input),
  edit: (id: string, patch: TodoEdit) => call(todoResource(id), Todo, patch, "PUT"),
  remove: (id: string) => call(todoResource(id), todoAck, {}, "DELETE"),
  handoff: (id: string) => call(`${todoResource(id)}/handoff`, TodoHandoff, {}),
  reorder: (id: string, placement: TodoReorder) => call(`${todoResource(id)}/reorder`, todoAck, placement),
  addList: (name: string) => call(todoListsPath, TodoList, { name }),
  editList: (id: string, patch: TodoListEdit) => call(todoListResource(id), TodoList, patch, "PUT"),
  reorderList: (id: string, placement: TodoReorder) => call(`${todoListResource(id)}/reorder`, todoAck, placement),
};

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

export function ticketFilePath(ticket: number, name: string): string {
  return appPath(ticketFileResource(ticket, name));
}
