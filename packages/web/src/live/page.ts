import type { AllowanceReport, BoardUpdate, BrainStatus, Conversation, ConversationEntry, ConversationList, FlowsUpdate, PeerStatus, SchedulesUpdate, ServerMessage, SettingsSnapshot, StoredWorkEvent, Ticket, TicketDetail, TicketHistory, TodoChanged, ToolEntry, WorkEventList } from "@super-agent2/protocol";
import type { SocketStatus } from "../hub/socket.js";
import { type ConversationState, emptyConversation, openWindow, receive, receiveOwn, receiveResumed, suspend } from "./conversation.js";
import { type HistoryState, initialHistory, moreFailed, moreStarted, pageFailed, receiveEnded, receiveMore, receivePage, startLoading, typeQuery } from "./history.js";
import { mergeConversations, upsertConversation } from "./list.js";
import { initialMemory, type MemoryState, receiveMemories } from "./memory.js";
import { type DetailState, openDetail, receiveDetail as receiveTicketDetail, receiveDetailWork, receiveFailed, receiveLatestWork, receiveMissing, receiveTicketChange, receiveWorkPage, retryDetail } from "./detail.js";
import { receiveTool } from "./opened-tool.js";
import { initialTickets, receiveTicket, receiveTickets, type TicketsState } from "./tickets.js";
import { initialTopicStream, receiveStream, type TopicStreamState } from "./topic-stream.js";
import { initialWaiting, type WaitingAction, type WaitingState, waitingReducer } from "./waiting.js";

export interface PageState {
  readonly status: SocketStatus;
  readonly connections: number;
  readonly brain: BrainStatus;
  readonly list: readonly Conversation[];
  readonly repositories: readonly string[];
  readonly current: ConversationState | null;
  readonly tool: ToolEntry | null;
  readonly topicRedirect: { readonly from: string; readonly to: Conversation } | null;
  readonly streaming: boolean;
  readonly streamKey: string;
  readonly stream: TopicStreamState;
  readonly waiting: WaitingState;
  readonly tickets: TicketsState;
  readonly detail: DetailState | null;
  readonly history: HistoryState;
  readonly memory: MemoryState;
  readonly settings: SettingsSnapshot | null;
  readonly allowance: AllowanceReport | null;
  readonly schedules: SchedulesUpdate | null;
  readonly todosChanged?: TodoChanged;
  readonly board?: BoardUpdate;
  readonly flowsChanged?: FlowsUpdate;
  readonly peers?: readonly PeerStatus[];
}

export type PageAction =
  | { readonly type: "status"; readonly status: SocketStatus }
  | { readonly type: "server"; readonly message: ServerMessage }
  | { readonly type: "list"; readonly list: ConversationList; readonly known?: readonly Conversation[]; readonly preserveBrain?: boolean }
  | { readonly type: "hydrate"; readonly list: readonly Conversation[]; readonly known: ConversationList | undefined; readonly messages: readonly ServerMessage[] }
  | { readonly type: "open"; readonly conversation: string | null; readonly cached?: ConversationState | undefined }
  | { readonly type: "topic.more" }
  | { readonly type: "tool.open"; readonly tool: ToolEntry | null }
  | { readonly type: "own"; readonly entry: ConversationEntry }
  | { readonly type: "stream.open"; readonly watching: boolean; readonly key: string; readonly restart?: boolean; readonly cached?: TopicStreamState | undefined }
  | { readonly type: "stream.more" }
  | { readonly type: "waiting"; readonly action: WaitingAction }
  | { readonly type: "ticket.open"; readonly ticket: number | null; readonly cached?: DetailState | undefined }
  | { readonly type: "ticket.latest"; readonly page: WorkEventList; readonly after: number }
  | { readonly type: "ticket.detail"; readonly detail: TicketDetail }
  | { readonly type: "ticket.missing"; readonly ticket: number }
  | { readonly type: "ticket.failed"; readonly ticket: number }
  | { readonly type: "ticket.retry"; readonly ticket: number }
  | { readonly type: "ticket.work"; readonly events: readonly StoredWorkEvent[] }
  | { readonly type: "ticket.page"; readonly page: WorkEventList }
  | { readonly type: "ticket.paging"; readonly paging: "loading" | "failed" }
  | { readonly type: "history.query"; readonly query: string }
  | { readonly type: "history.loading" }
  | { readonly type: "history.page"; readonly applied: string; readonly page: TicketHistory }
  | { readonly type: "history.failed"; readonly applied: string }
  | { readonly type: "history.more"; readonly applied: string; readonly before: string; readonly page: TicketHistory }
  | { readonly type: "history.more.started" }
  | { readonly type: "history.more.failed"; readonly applied: string }
  | { readonly type: "settings"; readonly settings: SettingsSnapshot };

export const initialPage: PageState = { status: "connecting", connections: 0, brain: { linked: false, model: null }, list: [], repositories: [], current: null, tool: null, topicRedirect: null, streaming: false, streamKey: "", stream: initialTopicStream, waiting: initialWaiting, tickets: initialTickets, detail: null, history: initialHistory, memory: initialMemory, settings: null, allowance: null, schedules: null };

function updatedBrain(current: BrainStatus, update: BrainStatus): BrainStatus {
  return current.linked === update.linked && current.model === update.model ? current : update;
}

function withDetail(state: PageState, detail: DetailState | null): PageState {
  return detail === state.detail ? state : { ...state, detail };
}

function withHistory(state: PageState, history: HistoryState): PageState {
  return history === state.history ? state : { ...state, history };
}

function withCurrent(state: PageState, current: ConversationState | null): PageState {
  return current === state.current ? state : { ...state, current };
}

function isUntouched(state: PageState, message: ServerMessage): boolean {
  switch (message.type) {
    case "settings":
      return state.settings === null;
    case "allowance":
      return state.allowance === null;
    case "schedules.changed":
      return state.schedules === null;
    case "board":
      return state.board === undefined;
    case "tickets":
      return !state.tickets.known;
    case "waiting":
      return !state.waiting.known;
    case "memories":
      return !state.memory.loaded;
    default:
      return false;
  }
}

export function knownTicket(state: PageState, id: number): Ticket | null {
  return [...state.tickets.open, ...(state.tickets.recent ?? []), ...state.history.tickets].find((ticket) => ticket.id === id) ?? null;
}

function withStatus(current: ConversationState | null, status: SocketStatus): ConversationState | null {
  if (current === null) return null;
  const settled = current.loading ? { ...current, loading: false } : current;
  return status === "open" ? settled : suspend(settled);
}

export function pageReducer(state: PageState, action: PageAction): PageState {
  switch (action.type) {
    case "status":
      return action.status === state.status ? state : { ...state, status: action.status, connections: state.connections + (action.status === "open" ? 1 : 0), current: withStatus(state.current, action.status), stream: state.stream.loading ? { ...state.stream, loading: false } : state.stream };
    case "hydrate": {
      const { known } = action;
      const listed = state.list.length > 0 || known === undefined ? state : { ...state, list: action.list, brain: known.brain, repositories: known.repositories ?? [] };
      return action.messages.reduce((next, message) => (isUntouched(next, message) ? pageReducer(next, { type: "server", message }) : next), listed);
    }
    case "list": {
      const known = new Set(action.known);
      const retained = state.list.filter((topic) => !known.has(topic));
      const brain = action.preserveBrain ? state.brain : updatedBrain(state.brain, action.list.brain);
      return { ...state, brain, list: mergeConversations(retained, action.list.conversations), repositories: action.list.repositories ?? [] };
    }
    case "open":
      if (state.current?.id === action.conversation && (action.cached === undefined || state.current?.conversation !== undefined)) {
        return state;
      }
      return { ...state, topicRedirect: null, current: action.conversation === null ? null : action.cached ?? emptyConversation(action.conversation) };
    case "topic.more":
      return state.current === null ? state : { ...state, current: { ...state.current, loading: true } };
    case "tool.open":
      return action.tool?.id === state.tool?.id ? state : { ...state, tool: action.tool };
    case "own":
      return withCurrent(state, state.current === null ? null : receiveOwn(state.current, action.entry));
    case "stream.open":
      if (action.watching && action.key !== state.streamKey) {
        return { ...state, streaming: true, streamKey: action.key, stream: action.cached ?? initialTopicStream };
      }
      if (action.watching && action.restart === true) {
        return { ...state, streaming: true, stream: { ...state.stream, loading: false, stale: "replaced" } };
      }
      return state.streaming === action.watching ? state : { ...state, streaming: action.watching, stream: state.stream.loading ? { ...state.stream, loading: false } : state.stream };
    case "stream.more":
      return { ...state, stream: { ...state.stream, loading: true } };
    case "waiting": {
      const waiting = waitingReducer(state.waiting, action.action);
      return waiting === state.waiting ? state : { ...state, waiting };
    }
    case "ticket.open":
      if ((state.detail?.id ?? null) === action.ticket && (action.cached === undefined || state.detail?.ticket != null)) {
        return state;
      }
      return withDetail(state, action.ticket === null ? null : action.cached ?? openDetail(action.ticket, knownTicket(state, action.ticket)));
    case "ticket.detail":
      return withDetail(state, state.detail === null ? null : receiveTicketDetail(state.detail, action.detail));
    case "ticket.missing":
      return withDetail(state, state.detail?.id === action.ticket ? receiveMissing(state.detail) : state.detail);
    case "ticket.failed":
      return withDetail(state, state.detail?.id === action.ticket ? receiveFailed(state.detail) : state.detail);
    case "ticket.retry":
      return withDetail(state, state.detail?.id === action.ticket ? retryDetail(state.detail) : state.detail);
    case "ticket.work":
      return withDetail(state, state.detail === null ? null : receiveDetailWork(state.detail, action.events));
    case "ticket.page":
      return withDetail(state, state.detail === null ? null : receiveWorkPage(state.detail, action.page));
    case "ticket.latest":
      return withDetail(state, state.detail === null ? null : receiveLatestWork(state.detail, action.page, action.after));
    case "ticket.paging":
      return withDetail(state, state.detail === null ? null : { ...state.detail, paging: action.paging });
    case "history.query":
      return withHistory(state, typeQuery(state.history, action.query));
    case "history.loading":
      return withHistory(state, startLoading(state.history));
    case "history.page":
      return withHistory(state, receivePage(state.history, action.applied, action.page));
    case "history.failed":
      return withHistory(state, pageFailed(state.history, action.applied));
    case "history.more":
      return withHistory(state, receiveMore(state.history, action.applied, action.before, action.page));
    case "history.more.started":
      return withHistory(state, moreStarted(state.history));
    case "history.more.failed":
      return withHistory(state, moreFailed(state.history, action.applied));
    case "settings":
      return { ...state, settings: action.settings };
    case "server": {
      const { message } = action;
      const tool = receiveTool(state.tool, message);
      if (tool !== state.tool) state = { ...state, tool };
      if (message.type === "topic.detail") {
        if (state.current?.id !== message.requested) {
          return state;
        }
        const { conversation } = message;
        const list = upsertConversation(state.list, conversation);
        if (conversation.id !== message.requested) {
          return { ...state, list, topicRedirect: { from: message.requested, to: conversation } };
        }
        return { ...state, list, current: openWindow(message) };
      }
      if (message.type === "topic.resumed") {
        const list = upsertConversation(state.list, message.conversation);
        return { ...state, list, current: state.current?.id === message.conversation.id ? receiveResumed(state.current, message) : state.current };
      }
      if (message.type === "hello" && state.peers !== undefined) return { ...state, peers: [] };
      if (message.type === "peers") return { ...state, peers: message.peers };
      if (message.type === "allowance") return { ...state, allowance: message.allowance };
      if (message.type === "schedules.changed") return { ...state, schedules: message };
      if (message.type === "todos.changed") return { ...state, todosChanged: message };
      if (message.type === "flows.changed") return { ...state, flowsChanged: message };
      if (message.type === "settings") {
        return { ...state, settings: message.settings };
      }
      if (message.type === "work") {
        return withDetail(state, state.detail === null ? null : receiveDetailWork(state.detail, [message.event]));
      }
      if (message.type === "waiting") {
        const waiting = waitingReducer(state.waiting, { type: "snapshot", cards: message.cards });
        return waiting === state.waiting ? state : { ...state, waiting };
      }
      if (message.type === "board") return { ...state, board: message };
      if (message.type === "board.activity") {
        if (!state.board) return state;
        const changes = new Map(message.changes.map((change) => [change.id, change]));
        const refresh = <T extends { id: number; update: string | null }>(item: T) => {
          const change = changes.get(item.id);
          return change ? { ...item, update: change.update } : item;
        };
        const batches = state.board.batches.map((batch) => ({ ...batch, lanes: batch.lanes.map(refresh) }));
        return { ...state, board: { ...state.board, batches, work: state.board.work.map(refresh) } };
      }
      if (message.type === "tickets") {
        const detail = state.detail;
        const changed = detail === null ? undefined : message.tickets.find((ticket) => ticket.id === detail.id);
        return withDetail({ ...state, tickets: receiveTickets(message.tickets, message.reviews, message.recent) }, detail === null || changed === undefined ? detail : receiveTicketChange(detail, changed));
      }
      if (message.type === "ticket") {
        const tickets = receiveTicket(state.tickets, message.ticket);
        const history = receiveEnded(state.history, message.ticket);
        const next = tickets === state.tickets && history === state.history ? state : { ...state, tickets, history };
        return withDetail(next, state.detail === null ? null : receiveTicketChange(state.detail, message.ticket));
      }
      if (message.type === "memories") {
        return { ...state, memory: receiveMemories(message) };
      }
      if (message.type === "brain") {
        const brain = updatedBrain(state.brain, message.brain);
        return brain === state.brain ? state : { ...state, brain };
      }
      const list = message.type === "conversation" ? upsertConversation(state.list, message.conversation) : state.list;
      const stream = state.streaming ? receiveStream(state.stream, message) : state.stream;
      const next = list === state.list && stream === state.stream ? state : { ...state, list, stream };
      return withCurrent(next, state.current === null ? null : receive(state.current, message));
    }
  }
}

export interface PageStore {
  getState(): PageState;
  dispatch(action: PageAction): void;
  subscribe(listener: () => void): () => void;
}

export function createPageStore(initial: PageState = initialPage): PageStore {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch: (action) => {
      const next = pageReducer(state, action);
      if (next !== state) {
        state = next;
        for (const listener of listeners) {
          listener();
        }
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
