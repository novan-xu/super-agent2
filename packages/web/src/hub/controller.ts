import type { AdoptionDecision, FlowFocus, FlowOrderChange, FlowPinChange, LocalProjectCreate, LocalProjectCreateReply, MemoryScope, RepositoryProject, RepositoryProjectAdded } from "@super-agent2/protocol";
import {
  type BrainChoice, type ReviewedStreamDestination,
  type StreamPreviewRequest,
  type ChoiceChange,
  type ConversationResponse,
  type Conversation,
  type DecisionReview,
  type EngineTable,
  type GitHubAccount,
  type MachineAdded,
  type ReassignOptions,
  type MachineAllowance,
  type MachineLoadSettings,
  type ProgramAutoUpdateChange,
  type MachineRevoked,
  type ProgramUpdateReply,
  type ProgramUpdateRequest,
  type MachineSystem,
  type StorageSettings,
  type MemoryList,
  type Provider,
  type StoredWorkEvent,
  type StuckAnswer,
  type TodoReminderChange,
  type HiddenLevelsChange,
  type PushCategoryChange,
  type TopicMove,
  type ToolEntry,
  type TopicScope,
  topicInScope,
} from "@super-agent2/protocol";
import { startedWith } from "../live/chains.js";
import { cachedConversation, resumeOf, shownEntries } from "../live/conversation.js";
import { cachedDetail, isUnchanged, needsMoves } from "../live/detail.js";
import { canLoadMore, needsCatchUp } from "../live/history.js";
import { completeList } from "../live/list.js";
import { createPageStore, knownTicket, type PageState, type PageStore } from "../live/page.js";
import { topicScopeKey } from "../live/topic-scope.js";
import { resumeStream, trimStream } from "../live/topic-stream.js";
import { lastEventId } from "../live/work.js";
import { canAnswer, canStart, cardOf, type Verdict } from "../live/waiting.js";
import type { Answer, Failure, HubApi } from "./api.js";
import { PageCache } from "./page-cache.js";
import { HubSocket, type HubSocketOptions } from "./socket.js";

export interface ControllerOptions {
  readonly api: HubApi;
  readonly socket: Pick<HubSocketOptions, "url" | "create" | "schedule">;
  readonly onFailure: (failure: Failure) => void;
  readonly frame?: (run: () => void) => void;
  readonly sendLimit?: number;
  readonly notifyTransfers?: boolean;
  readonly cache?: PageCache;
  readonly primary?: boolean;
}

const prefetchedTopics = 3;

export const defaultSendLimit = 20_000;

export class PageController {
  readonly store: PageStore = createPageStore();
  private readonly socket: HubSocket;
  private opened: string | null = null;
  private focus: string | undefined;
  private sought = true;
  private scope: TopicScope | undefined;
  private openedTicket: number | null = null;
  private visit = 0;
  private pendingWork: StoredWorkEvent[] = [];
  private flushing = false;
  private resuming: number | null = null;
  private remembered: PageState = this.store.getState();
  private readonly cache: PageCache;

  constructor(private readonly options: ControllerOptions) {
    this.cache = options.cache ?? new PageCache();
    this.socket = new HubSocket({
      ...options.socket,
      streamRevision: () => {
        const { stream } = this.store.getState();
        return stream.stale === "replaced" ? undefined : stream.revision;
      },
      streamBounded: () => this.store.getState().stream.stale === "cached",
      topicFrom: (conversation) => {
        const current = this.store.getState().current;
        return (current?.id === conversation && current.stale !== "cached" ? current.entries[0]?.id : undefined) ?? this.focus;
      },
      resumeTopic: (conversation) => {
        const current = this.store.getState().current;
        return current?.id === conversation ? resumeOf(current) : undefined;
      },
      openedTool: () => this.store.getState().tool,
      resumeStream: () => resumeStream(this.store.getState().stream),
      resumeTicket: (ticket) => {
        const detail = this.store.getState().detail;
        return detail?.id === ticket ? lastEventId(detail.log) : 0;
      },
      onMessage: (message) => {
        if (message.type === "transfer.changed") {
          if (options.notifyTransfers !== false && typeof window !== "undefined") window.dispatchEvent(new Event("transfer.changed"));
          return;
        }
        if (message.type === "work") {
          this.queueWork(message.event);
          return;
        }
        const previous = this.store.getState();
        const before = previous.detail;
        if (message.type === "topic.history") this.cache.dropTopics(message.topics);
        this.store.dispatch({ type: "server", message });
        if (message.type === "topic.detail" || message.type === "topic.resumed" || message.type === "topic.page") {
          this.seekFocus();
        }
        if (message.type === "topic.history" && this.store.getState().streaming) {
          this.socket.watchStream(true, this.scope, true);
        }
        if (message.type === "conversation") {
          this.recheckStream(previous.list, [message.conversation]);
        }
        if (message.type === "ticket" && before !== null && message.ticket.id === before.id && needsMoves(before, message.ticket)) {
          void this.readTicket(before.id);
        }
        if (message.type === "ticket" && needsCatchUp(this.store.getState().history, message.ticket)) {
          void this.refreshHistory();
        }
      },
      onStatus: (status) => this.store.dispatch({ type: "status", status }),
      onOpen: () => {
        if (options.notifyTransfers !== false && typeof window !== "undefined") window.dispatchEvent(new Event("transfer.changed"));
        void this.refresh();
      },
    });
    this.hydrate();
    this.cache.whenLoaded(() => {
      this.hydrate();
      this.showCached();
    });
    this.remembered = this.store.getState();
    this.store.subscribe(() => this.remember());
  }

  private hydrate(): void {
    const list = this.cache.list();
    const messages = this.cache.snapshots();
    if (list !== undefined || messages.length > 0) {
      this.store.dispatch({ type: "hydrate", list: list?.rows ?? [], known: list?.base, messages });
    }
  }

  private showCached(): void {
    const { current, detail } = this.store.getState();
    if (this.opened !== null && current?.conversation === undefined) {
      this.store.dispatch({ type: "open", conversation: this.opened, cached: this.cachedTopic(this.opened) });
    }
    if (this.openedTicket !== null && detail?.ticket == null) {
      this.store.dispatch({ type: "ticket.open", ticket: this.openedTicket, cached: this.cachedTicket(this.openedTicket) });
    }
  }

  private cachedTopic(id: string) {
    const cached = this.cache.topic(id);
    return cached === undefined ? undefined : cachedConversation(cached, this.store.getState().list.find((topic) => topic.id === id));
  }

  private cachedTicket(id: number) {
    const cached = this.cache.ticket(id);
    return cached === undefined ? undefined : cachedDetail(cached, knownTicket(this.store.getState(), id));
  }

  private cachedStream(key: string) {
    const cached = key === "" ? undefined : this.cache.stream(key);
    return cached === undefined ? undefined : { ...trimStream(cached), loading: false, stale: "cached" as const };
  }

  private remember(): void {
    const before = this.remembered;
    const { current, stream, streaming, streamKey, detail, ...page } = this.store.getState();
    this.remembered = this.store.getState();
    if (current !== before.current && current?.conversation !== undefined && current.stale === undefined) this.cache.setTopic(current);
    if (stream !== before.stream && streaming && streamKey !== "" && stream.stale === undefined && stream.revision !== undefined) this.cache.setStream(streamKey, stream);
    if (detail !== before.detail && detail !== null && detail.ticket !== null && detail.paged && detail.stale === undefined && detail.revision !== undefined) this.cache.setTicket(detail);
    if (this.options.primary !== true) return;
    if (page.list !== before.list) {
      const base = this.cache.list()?.base;
      if (base !== undefined) this.cache.setList({ base, rows: page.list });
    }
    if (page.settings !== before.settings && page.settings !== null) this.cache.setSnapshot({ type: "settings", settings: page.settings });
    if (page.allowance !== before.allowance && page.allowance !== null) this.cache.setSnapshot({ type: "allowance", allowance: page.allowance });
    if (page.schedules !== before.schedules && page.schedules !== null) this.cache.setSnapshot(page.schedules);
    if (page.board !== before.board && page.board !== undefined) this.cache.setSnapshot(page.board);
    if (page.waiting.cards !== before.waiting.cards) this.cache.setSnapshot({ type: "waiting", cards: [...page.waiting.cards] });
    if (page.tickets !== before.tickets) {
      const { open, recent = [], reviews } = page.tickets;
      this.cache.setSnapshot({ type: "tickets", tickets: [...open], recent: [...recent], reviews: [...reviews] });
    }
    if (page.memory !== before.memory) {
      const { memories, suggestions, sharing } = page.memory;
      this.cache.setSnapshot({ type: "memories", memories: [...memories], suggestions: [...suggestions], ...(sharing === undefined ? {} : { sharing }) });
    }
  }

  readonly prefetchTopic = async (id: string): Promise<void> => {
    const row = this.store.getState().list.find((topic) => topic.id === id);
    if (row === undefined || id === this.opened || this.cache.list()?.base.revision === undefined) return;
    const cached = this.cache.topic(id)?.conversation;
    if (cached !== undefined && cached.updatedAt >= row.updatedAt && cached.preview?.incoming === row.preview?.incoming) return;
    const fetched = await this.cache.prefetchTopic(id, () => this.options.api.conversation(id));
    if (fetched !== undefined && this.opened === id) this.showCached();
  };

  private async prefetchRecent(): Promise<void> {
    const recent = this.store.getState().list.filter((topic) => topic.topicState === "active" && topic.mergedInto === undefined).slice(0, prefetchedTopics);
    for (const { id } of recent) await this.prefetchTopic(id);
  }

  start(): void {
    this.socket.start();
  }

  stop(): void {
    this.socket.stop();
  }

  reconnect(): void {
    this.socket.reconnect();
  }

  wake(): void {
    this.socket.wake();
  }

  open(conversation: string | null, stream = false, scope?: TopicScope, focus?: string): void {
    const key = topicScopeKey(scope);
    if (conversation !== this.opened || (stream && key !== this.store.getState().streamKey)) {
      this.openTool(null);
    }
    this.scope = scope;
    this.store.dispatch({ type: "stream.open", watching: stream, key, ...(stream && key !== this.store.getState().streamKey ? { cached: this.cachedStream(key) } : {}) });
    this.socket.watchStream(stream, scope);
    if (conversation === this.opened) {
      if (focus !== this.focus) {
        this.focus = focus;
        this.sought = false;
        this.seekFocus();
      }
      return;
    }
    this.opened = conversation;
    this.focus = focus;
    const cached = conversation === null ? undefined : this.cachedTopic(conversation);
    this.sought = cached === undefined;
    this.store.dispatch({ type: "open", conversation, cached });
    this.socket.watch(conversation);
  }

  private seekFocus(): void {
    const { current, status } = this.store.getState();
    const focus = this.focus;
    if (this.sought || focus === undefined || current === null || current.conversation === undefined || current.stale !== undefined || current.loading || status !== "open") {
      return;
    }
    this.sought = true;
    if (current.before !== null && !shownEntries(current).some((entry) => entry.id === focus)) {
      this.store.dispatch({ type: "topic.more" });
      this.socket.readTopic(current.id, current.before, focus);
    }
  }

  readonly openTool = (tool: ToolEntry | null): void => {
    const opened = this.store.getState().tool;
    if (opened?.id === tool?.id) return;
    if (opened !== null) this.socket.unwatchTool(opened);
    this.store.dispatch({ type: "tool.open", tool });
    if (tool !== null) this.socket.watchTool(tool);
  };

  private recheckStream(previous: readonly Conversation[], topics: readonly Conversation[]): void {
    const scope = this.scope;
    if (scope === undefined || !this.store.getState().streaming) {
      return;
    }
    const old = new Set(previous.filter((topic) => topicInScope(topic, scope)).map((topic) => topic.id));
    const seen = new Set(previous.map((topic) => topic.id));
    const streamed = new Set(this.store.getState().stream.entries.map(({ topic }) => topic.id));
    if (topics.some((topic) => seen.has(topic.id) ? old.has(topic.id) !== topicInScope(topic, scope)
      : streamed.has(topic.id) || topicInScope(topic, scope))) {
      this.store.dispatch({ type: "stream.open", watching: true, key: topicScopeKey(scope), restart: true });
      this.socket.watchStream(true, scope, true);
    }
  }

  readonly markRead = (conversation: string, through: number) => this.socket.markRead(conversation, through);

  readonly loadOlder = (): void => {
    const { status, stream, streaming, current } = this.store.getState();
    if (!streaming) {
      if (status === "open" && current !== null && current.stale === undefined && !current.loading && current.before !== null) {
        this.store.dispatch({ type: "topic.more" });
        this.socket.readTopic(current.id, current.before);
      }
      return;
    }
    if (status === "open" && stream.stale === undefined && !stream.loading && stream.before !== null) {
      this.store.dispatch({ type: "stream.more" });
      this.socket.readStream(stream.before);
    }
  };

  openTicket(ticket: number | null): Promise<void> {
    if (ticket === this.openedTicket) {
      return Promise.resolve();
    }
    this.openedTicket = ticket;
    this.visit += 1;
    this.pendingWork = [];
    this.socket.watchTicket(null);
    this.store.dispatch({ type: "ticket.open", ticket, cached: ticket === null ? undefined : this.cachedTicket(ticket) });
    return ticket === null ? Promise.resolve() : this.loadTicket(ticket);
  }

  async refresh(): Promise<void> {
    await Promise.all([
      this.refreshTopics(),
      ...(this.openedTicket === null ? [] : [this.readTicket(this.openedTicket), this.refreshWork()]),
      ...(this.store.getState().history.status === "idle" ? [] : [this.refreshHistory()]),
    ]);
    if (this.options.primary === true) void this.prefetchRecent();
  }

  private async refreshTopics(): Promise<void> {
    const { list: known, brain } = this.store.getState();
    const base = this.cache.list()?.base;
    const answer = await this.options.api.conversations(base?.revision);
    const list = answer.ok ? completeList(base, answer.value) : undefined;
    if (list === undefined) return;
    const current = this.store.getState();
    const previous = current.list;
    if (this.options.primary === true) this.cache.setList({ base: list, rows: list.conversations });
    this.store.dispatch({ type: "list", list, preserveBrain: current.brain !== brain, ...(list.repositories === undefined ? {} : { known }) });
    this.recheckStream(previous, this.store.getState().list);
  }

  openHistory(): Promise<void> {
    const status = this.store.getState().history.status;
    return status === "idle" || status === "failed" ? this.loadHistory() : Promise.resolve();
  }

  searchHistory(query: string): Promise<void> {
    const before = this.store.getState().history.applied;
    this.store.dispatch({ type: "history.query", query });
    return this.store.getState().history.applied === before ? Promise.resolve() : this.loadHistory();
  }

  async loadHistory(): Promise<void> {
    this.store.dispatch({ type: "history.loading" });
    const applied = this.store.getState().history.applied;
    const answer = await this.options.api.history({ query: applied, before: null });
    this.store.dispatch(answer.ok && !isUnchanged(answer.value) ? { type: "history.page", applied, page: answer.value } : { type: "history.failed", applied });
  }

  async moreHistory(): Promise<void> {
    const history = this.store.getState().history;
    const before = history.next;
    if (!canLoadMore(history) || before === null) {
      return;
    }
    this.store.dispatch({ type: "history.more.started" });
    const answer = await this.options.api.history({ query: history.applied, before });
    this.store.dispatch(
      answer.ok && !isUnchanged(answer.value) ? { type: "history.more", applied: history.applied, before, page: answer.value } : { type: "history.more.failed", applied: history.applied },
    );
  }

  private async refreshHistory(): Promise<void> {
    const { applied, status, revision } = this.store.getState().history;
    const answer = await this.options.api.history({ query: applied, before: null, ...(status === "ready" ? { revision } : {}) });
    if (answer.ok && !isUnchanged(answer.value)) {
      this.store.dispatch({ type: "history.page", applied, page: answer.value });
    }
  }

  private async memoryCall(run: () => Promise<Answer<MemoryList>>): Promise<boolean> {
    const answer = await run();
    if (!answer.ok) {
      this.options.onFailure(answer.error);
      return false;
    }
    return true;
  }

  addMemory(text: string, scope?: MemoryScope): Promise<boolean> {
    return this.memoryCall(() => this.options.api.addMemory(text, scope));
  }

  editMemory(id: number, text: string, scope?: MemoryScope): Promise<boolean> {
    return this.memoryCall(() => this.options.api.editMemory(id, text, scope));
  }

  deleteMemory(id: number): Promise<boolean> {
    return this.memoryCall(() => this.options.api.deleteMemory(id));
  }

  decideSuggestion(id: number, decision: "confirm" | "decline", scope?: MemoryScope): Promise<boolean> {
    return this.memoryCall(() => this.options.api.decideSuggestion(id, decision, scope));
  }

  async refreshAllowance(): Promise<void> {
    const answer = await this.options.api.refreshAllowance();
    if (!answer.ok) this.options.onFailure(answer.error);
  }

  async loadSettings(): Promise<void> {
    const before = this.store.getState().settings;
    const answer = await this.options.api.settings();
    if (answer.ok && this.store.getState().settings === before) {
      this.store.dispatch({ type: "settings", settings: answer.value });
    }
  }

  async addMachine(name: string, system: MachineSystem): Promise<MachineAdded | { readonly refused: string } | undefined> {
    const answer = await this.options.api.addMachine(name, system);
    if (!answer.ok) {
      if (answer.error === "cloudflare_refused" && answer.reason !== undefined) {
        return { refused: answer.reason };
      }
      this.options.onFailure(answer.error);
      return undefined;
    }
    void this.loadSettings();
    return answer.value;
  }

  async revokeMachine(name: string): Promise<MachineRevoked | undefined> {
    const answer = await this.options.api.revokeMachine(name);
    if (!answer.ok) {
      this.options.onFailure(answer.error);
      return undefined;
    }
    void this.loadSettings();
    return answer.value;
  }

  async updatePrograms(request: ProgramUpdateRequest): Promise<ProgramUpdateReply | undefined> {
    const answer = await this.options.api.updatePrograms(request);
    if (!answer.ok) {
      this.options.onFailure(answer.error);
      return undefined;
    }
    return answer.value;
  }

  async setMachineStorage(name: string, storage: StorageSettings): Promise<boolean> {
    const answer = await this.options.api.setMachineStorage(name, storage);
    if (!answer.ok) {
      this.options.onFailure(answer.error);
      return false;
    }
    await this.loadSettings();
    return true;
  }

  setMachineAllowance(name: string, change: MachineAllowance): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setMachineAllowance(name, change));
  }

  setMachineLoad(limits: MachineLoadSettings): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setMachineLoad(limits));
  }

  setProgramAutoUpdate(change: ProgramAutoUpdateChange): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setProgramAutoUpdate(change));
  }

  setTodoReminders(change: TodoReminderChange): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setTodoReminders(change));
  }

  setPushCategories(change: PushCategoryChange): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setPushCategories(change));
  }

  setHiddenLevels(change: HiddenLevelsChange): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setHiddenLevels(change));
  }

  setTickTickSync(enabled: boolean): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setTickTickSync(enabled));
  }

  setBrainDefault(choice: BrainChoice): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setBrainDefault(choice));
  }

  setOrder(role: "brain" | "worker", order: readonly Provider[]): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setOrder(role, order));
  }

  setAccount(repository: string, account: GitHubAccount): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setAccount(repository, account));
  }

  setAlias(repository: string, alias: string | null): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setAlias(repository, alias));
  }

  async setContributor(repository: string, contributor: boolean): Promise<"saved" | "busy" | "failed"> {
    const before = this.store.getState().settings;
    const answer = await this.options.api.setContributor(repository, contributor);
    if (!answer.ok) {
      if (answer.error === "conflict") return "busy";
      this.options.onFailure(answer.error);
      return "failed";
    }
    if (this.store.getState().settings === before) this.store.dispatch({ type: "settings", settings: answer.value });
    return "saved";
  }

  setSidebarOrder(sidebar: readonly string[]): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setSidebarOrder(sidebar));
  }

  setFlowPinned(project: string, pinned: boolean): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setFlowPinned(project as FlowPinChange["project"], pinned));
  }

  setFlowOrder(projects: readonly string[]): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setFlowOrder(projects as FlowOrderChange["projects"]));
  }

  async addRepositoryProject(request: RepositoryProject): Promise<Answer<RepositoryProjectAdded>> {
    const answer = await this.options.api.addRepositoryProject(request);
    if (answer.ok) this.store.dispatch({ type: "settings", settings: answer.value.settings });
    return answer;
  }

  async createLocalProject(request: LocalProjectCreate): Promise<Answer<LocalProjectCreateReply>> {
    const answer = await this.options.api.createLocalProject(request);
    if (answer.ok) void this.loadSettings();
    return answer;
  }

  setPinned(repository: string, pinned: boolean): Promise<boolean> {
    return this.changeSettings(() => this.options.api.setPinned(repository, pinned));
  }

  private async changeSettings(update: HubApi["settings"]): Promise<boolean> {
    const before = this.store.getState().settings;
    const answer = await update();
    if (!answer.ok) {
      this.options.onFailure(answer.error);
      return false;
    }
    if (this.store.getState().settings === before) {
      this.store.dispatch({ type: "settings", settings: answer.value });
    }
    return true;
  }

  async setTable(table: EngineTable): Promise<"saved" | "unsupported" | "failed"> {
    const answer = await this.options.api.setTable(table);
    if (!answer.ok) {
      if (answer.error === "unsupported") {
        return "unsupported";
      }
      this.options.onFailure(answer.error);
      return "failed";
    }
    void this.loadSettings();
    return "saved";
  }

  async messageTicket(ticket: number, text: string, attachments: readonly string[] = [], id?: string): Promise<boolean> {
    const sent = await this.limited((signal) => this.options.api.messageWorker(ticket, text, attachments, { id, signal }));
    if (!sent.ok) {
      this.options.onFailure(sent.error);
      return false;
    }
    return true;
  }

  async stopTicket(ticket: number): Promise<boolean> {
    const stopped = await this.options.api.stopTicket(ticket);
    if (!stopped.ok) {
      this.options.onFailure(stopped.error);
      return false;
    }
    this.store.dispatch({ type: "server", message: { type: "ticket", ticket: stopped.value.ticket } });
    void this.readTicket(ticket);
    return true;
  }

  async decideAdoption(ticket: number, plan: string, decision: AdoptionDecision): Promise<boolean> {
    const decided = await this.options.api.decideAdoption(ticket, plan, decision);
    if (!decided.ok) {
      this.options.onFailure(decided.error);
      return false;
    }
    void this.readTicket(ticket);
    return true;
  }

  async reviewDecision(ticket: number, decision: number, review: DecisionReview): Promise<boolean> {
    const reviewed = await this.options.api.reviewDecision(ticket, decision, review);
    if (!reviewed.ok) {
      this.options.onFailure(reviewed.error);
      return false;
    }
    this.store.dispatch({ type: "server", message: { type: "ticket", ticket: reviewed.value.ticket } });
    return true;
  }

  async reassignTicket(ticket: number, change: ChoiceChange): Promise<boolean> {
    const answer = await this.options.api.reassign(ticket, change);
    if (!answer.ok) {
      this.options.onFailure(answer.error);
      return false;
    }
    for (const changed of answer.value.tickets) {
      this.store.dispatch({ type: "server", message: { type: "ticket", ticket: changed } });
    }
    void this.readTicket(ticket);
    return true;
  }

  async reassignOptions(ticket: number): Promise<ReassignOptions | undefined> {
    const answer = await this.options.api.reassignOptions(ticket);
    if (!answer.ok) {
      this.options.onFailure(answer.error);
      return undefined;
    }
    return answer.value;
  }

  private queueWork(event: StoredWorkEvent): void {
    if (this.options.frame === undefined) {
      this.store.dispatch({ type: "ticket.work", events: [event] });
      return;
    }
    this.pendingWork.push(event);
    if (this.flushing) {
      return;
    }
    this.flushing = true;
    this.options.frame(() => {
      this.flushing = false;
      const events = this.pendingWork;
      this.pendingWork = [];
      if (events.length > 0) {
        this.store.dispatch({ type: "ticket.work", events });
      }
    });
  }

  retryTicket(ticket: number): Promise<void> {
    if (ticket !== this.openedTicket) {
      return Promise.resolve();
    }
    const detail = this.store.getState().detail;
    this.store.dispatch({ type: "ticket.retry", ticket });
    return detail?.paged === true || detail?.paging === "loading" ? this.readTicket(ticket) : this.loadTicket(ticket);
  }

  private async loadTicket(ticket: number): Promise<void> {
    await Promise.all([this.readTicket(ticket), this.openWork(ticket)]);
  }

  private async openWork(ticket: number): Promise<void> {
    const visit = this.visit;
    const cached = this.store.getState().detail?.stale === true;
    if (await (cached ? this.resumeWork(ticket) : this.readWorkPage(ticket, null)) && this.visit === visit) {
      this.socket.watchTicket(ticket);
    }
  }

  private async resumeWork(ticket: number): Promise<boolean> {
    const visit = this.visit;
    const detail = this.store.getState().detail;
    if (detail === null || this.resuming === visit) return false;
    this.resuming = visit;
    const after = lastEventId(detail.log);
    const page = await this.options.api.workPage(ticket, null, after);
    if (this.resuming === visit) this.resuming = null;
    if (this.visit !== visit || !page.ok) return false;
    this.store.dispatch({ type: "ticket.latest", page: page.value, after });
    if (page.value.before === undefined) await this.catchUp(ticket);
    return true;
  }

  private async refreshWork(): Promise<void> {
    const detail = this.store.getState().detail;
    if (detail === null || detail.id !== this.openedTicket) return;
    if (detail.stale === true) await this.openWork(detail.id);
    else if (detail.paged) await this.catchUp(detail.id);
    else if (detail.paging !== "loading") await this.openWork(detail.id);
  }

  async loadOlderWork(): Promise<void> {
    const detail = this.store.getState().detail;
    if (detail === null || detail.id !== this.openedTicket || detail.stale === true || detail.paging === "loading") return;
    if (!detail.paged) await this.openWork(detail.id);
    else if (detail.before !== null) await this.readWorkPage(detail.id, detail.before);
  }

  private async readWorkPage(ticket: number, before: number | null): Promise<boolean> {
    const visit = this.visit;
    this.store.dispatch({ type: "ticket.paging", paging: "loading" });
    for (let cursor = before; ;) {
      const page = await this.options.api.workPage(ticket, cursor);
      if (this.visit !== visit) return false;
      if (!page.ok) {
        this.store.dispatch({ type: "ticket.paging", paging: "failed" });
        return false;
      }
      const next = page.value.before;
      if (next === undefined || next === null || page.value.events.length > 0) {
        this.store.dispatch({ type: "ticket.page", page: page.value });
        if (next === undefined) await this.catchUp(ticket);
        return true;
      }
      cursor = next;
    }
  }

  private async readTicket(ticket: number): Promise<void> {
    const known = this.store.getState().detail;
    const detail = await this.options.api.ticket(ticket, known?.id === ticket ? known.revision : undefined);
    if (this.openedTicket !== ticket) {
      return;
    }
    if (detail.ok) {
      if (!isUnchanged(detail.value)) this.store.dispatch({ type: "ticket.detail", detail: detail.value });
    } else {
      this.store.dispatch({ type: detail.error === "not_found" ? "ticket.missing" : "ticket.failed", ticket });
    }
  }

  private async catchUp(ticket: number): Promise<void> {
    for (;;) {
      const detail = this.store.getState().detail;
      if (this.openedTicket !== ticket || detail?.id !== ticket) {
        return;
      }
      const page = await this.options.api.work(ticket, lastEventId(detail.log));
      if (!page.ok || page.value.events.length === 0 || this.openedTicket !== ticket) {
        return;
      }
      const before = lastEventId(detail.log);
      this.store.dispatch({ type: "ticket.work", events: page.value.events });
      const after = this.store.getState().detail;
      if (after === null || lastEventId(after.log) === before) {
        return;
      }
    }
  }

  async previewStream(request: StreamPreviewRequest, signal?: AbortSignal) {
    const preview = await this.options.api.previewStream(request, signal);
    return preview.ok ? preview.value : undefined;
  }

  private async limited<T>(run: (signal: AbortSignal) => Promise<Answer<T>>): Promise<Answer<T>> {
    const abort = new AbortController();
    const cancel = this.options.socket.schedule(() => abort.abort(), this.options.sendLimit ?? defaultSendLimit);
    const answer = await Promise.race([
      run(abort.signal),
      new Promise<Answer<T>>((resolve) => abort.signal.addEventListener("abort", () => resolve({ ok: false, error: "timeout" }), { once: true })),
    ]);
    cancel();
    return answer;
  }

  async send(text: string, attachments: readonly string[] = [], quotedMessage?: string, conversation = this.opened, scope = this.scope, destination?: ReviewedStreamDestination, id?: string, flowFocus?: FlowFocus, brainChoice?: BrainChoice | null): Promise<boolean | "stale"> {
    if (conversation === null) {
      const sent = await this.limited((signal) => this.options.api.sendToStream(text, attachments, quotedMessage, scope, destination, { id, signal, brainChoice }));
      if (!sent.ok) {
        this.options.onFailure(sent.error);
        if (sent.error === "not_found" && destination?.topic !== undefined) return "stale";
      }
      return sent.ok;
    }
    const sent = await this.limited((signal) => this.options.api.send(conversation, text, attachments, quotedMessage, { id, signal, brainChoice, ...(flowFocus === undefined ? {} : { flowFocus }) }));
    if (!sent.ok) {
      this.options.onFailure(sent.error);
      return false;
    }
    this.store.dispatch({ type: "own", entry: sent.value.entry });
    return true;
  }

  renameTopic(source: string, title: string): Promise<boolean> {
    return this.editTopic(() => this.options.api.renameTopic(source, title));
  }

  async createTopic(title: string, scope: TopicScope) {
    const answer = await this.options.api.createTopic(title, scope);
    if (!answer.ok) {
      this.options.onFailure(answer.error);
      return undefined;
    }
    const conversation = answer.value.conversation;
    this.store.dispatch({ type: "server", message: { type: "conversation", conversation } });
    return conversation;
  }

  archiveTopic(source: string): Promise<boolean> {
    return this.editTopic(() => this.options.api.archiveTopic(source));
  }

  mergeTopic(source: string, destination: string): Promise<boolean> {
    return this.editTopic(() => this.options.api.mergeTopic(source, destination));
  }

  undoTopicMerge(source: string, destination: string): Promise<boolean> {
    return this.editTopic(() => this.options.api.undoTopicMerge(source, destination));
  }

  moveMessage(source: string, message: string, destination: TopicMove["destination"]): Promise<boolean> {
    return this.editTopic(() => this.options.api.moveMessage(source, message, destination));
  }

  private async editTopic(run: () => Promise<Answer<ConversationResponse>>): Promise<boolean> {
    const answer = await run();
    if (!answer.ok) {
      this.options.onFailure(answer.error);
    }
    return answer.ok;
  }

  async interrupt(conversation: string | null = this.opened): Promise<void> {
    if (conversation === null) {
      return;
    }
    const answer = await this.options.api.interrupt(conversation);
    if (!answer.ok) {
      this.options.onFailure(answer.error);
    }
  }

  retryWaiting(conversation: string, choice: BrainChoice): Promise<boolean> {
    return this.editTopic(() => this.options.api.retryWaiting(conversation, choice));
  }

  async answer(key: string, verdict: Verdict): Promise<boolean> {
    const waiting = this.store.getState().waiting;
    const card = cardOf(waiting, key);
    if (card === undefined || card.kind !== "hold" || !canAnswer(waiting, key)) {
      return false;
    }
    this.store.dispatch({ type: "waiting", action: { type: "sending", key, verdict } });
    const send = verdict === "release" ? this.options.api.release : this.options.api.refuse;
    const answer = await send(card.command.id, card.hold.fingerprint);
    if (!answer.ok) {
      this.store.dispatch({ type: "waiting", action: { type: "failed", key, failure: answer.error } });
      return false;
    }
    this.store.dispatch({ type: "waiting", action: { type: "answered", key } });
    return true;
  }

  async answerApproval(key: string, approved: boolean, comment: string): Promise<boolean> {
    const waiting = this.store.getState().waiting;
    const card = cardOf(waiting, key);
    if (card === undefined || card.kind !== "approval" || !canAnswer(waiting, key)) {
      return false;
    }
    this.store.dispatch({ type: "waiting", action: { type: "sending", key, verdict: approved ? "approve" : "return" } });
    const trimmed = comment.trim();
    const send = card.request.type === "flow" ? this.options.api.decideFlowApproval : this.options.api.decideAdoption;
    const answer = await send(card.ticket.id, card.request.id, { approved, ...(approved || trimmed === "" ? {} : { comment: trimmed }) });
    if (!answer.ok) {
      this.store.dispatch({ type: "waiting", action: { type: "failed", key, failure: answer.error } });
      return false;
    }
    this.store.dispatch({ type: "waiting", action: { type: "answered", key } });
    return true;
  }

  async answerStuck(key: string, verdict: StuckAnswer, words: string): Promise<boolean> {
    const waiting = this.store.getState().waiting;
    const card = cardOf(waiting, key);
    const at = card?.kind === "stuck" ? card.ticket.stuck?.at : undefined;
    if (card === undefined || card.kind !== "stuck" || at === undefined || !canAnswer(waiting, key)) {
      return false;
    }
    this.store.dispatch({ type: "waiting", action: { type: "sending", key, verdict } });
    const trimmed = words.trim();
    const answer = await this.options.api.answerStuck(card.ticket.id, { at, answer: verdict, ...(trimmed === "" ? {} : { words: trimmed }) });
    if (!answer.ok) {
      this.store.dispatch({ type: "waiting", action: { type: "failed", key, failure: answer.error } });
      return false;
    }
    this.store.dispatch({ type: "waiting", action: { type: "answered", key } });
    return true;
  }

  async startChains(keys: readonly string[], fingerprints?: Readonly<Record<string, string>>): Promise<boolean> {
    const waiting = this.store.getState().waiting;
    if (!canStart(waiting, keys)) {
      return false;
    }
    const cards = startedWith(waiting.cards, keys);
    const fail = (failure: Failure) => {
      for (const key of keys) {
        this.store.dispatch({ type: "waiting", action: { type: "failed", key, failure } });
      }
      return false;
    };
    if (fingerprints !== undefined && cards.some((card) => fingerprints[card.key] !== card.fingerprint)) return fail("conflict");
    this.store.dispatch({ type: "waiting", action: { type: "starting", keys } });
    const answer = await this.options.api.startChains(cards.map((card) => ({ ticket: card.ticket.id, fingerprint: fingerprints?.[card.key] ?? card.fingerprint })));
    if (!answer.ok) {
      if (answer.error === "conflict") {
        const before = this.store.getState().waiting.cards;
        const latest = await this.options.api.waiting();
        if (latest.ok && this.store.getState().waiting.cards === before) {
          this.store.dispatch({ type: "waiting", action: { type: "snapshot", cards: latest.value.cards } });
        }
      }
      return fail(answer.error);
    }
    for (const key of keys) {
      this.store.dispatch({ type: "waiting", action: { type: "answered", key } });
    }
    return true;
  }

  async chooseChain(key: string, change: ChoiceChange): Promise<boolean> {
    const card = cardOf(this.store.getState().waiting, key);
    if (card === undefined || card.kind !== "start") {
      return false;
    }
    this.store.dispatch({ type: "waiting", action: { type: "choosing", key } });
    const answer = await this.options.api.chooseChain(card.ticket.id, change);
    if (!answer.ok) {
      this.store.dispatch({ type: "waiting", action: { type: "failed", key, failure: answer.error } });
      return false;
    }
    this.store.dispatch({ type: "waiting", action: { type: "chosen", key } });
    return true;
  }
}
