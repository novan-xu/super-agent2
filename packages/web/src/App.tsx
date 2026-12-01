import { text } from "@super-agent2/catalog";
import { chineseOf, remotePeerRoute, type ChoiceChange, type LocalProjectCreate, type PageRoute, type RepositoryProject, type PageView, type ReviewedStreamDestination, type StreamPreviewRequest, type StuckAnswer } from "@super-agent2/protocol";
import { appPath, pagePath, remoteName } from "./parts/app-path.js";
import { type MouseEvent, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type Failure, flowApi, hubApi } from "./hub/api.js";
import { PageController } from "./hub/controller.js";
import { browserPush } from "./hub/browser-push.js";
import { PushController } from "./hub/push.js";
import { browserSocket } from "./hub/socket.js";
import { destinationOfMessage } from "./live/address.js";
import { emptyFeatures, FeatureContext, featureEnabled, transferEnabled } from "./live/features.js";
import { initialPage, type PageState } from "./live/page.js";
import { conversationRepositories, scopeOfTopic, topicScopeKey, workbenchScope } from "./live/topic-scope.js";
import { initialPushFacts, pushPhase } from "./live/push.js";
import type { Verdict } from "./live/waiting.js";
import { Icon } from "./parts/icons.js";
import { AllowanceSidebar, AllowanceRings } from "./parts/Allowance.js";
import { addressOf, addressPath, type Address, type Navigate, type TicketOrigin } from "./parts/route.js";
import { followLink, pageDestinations, PageFrame, Shell, titleOf as viewTitle, viewOf } from "./parts/Shell.js";
import { DesktopWorkspace } from "./parts/Workspace.js";
import { FilePreviewProvider } from "./parts/FilePreview.js";
import { storageOf, useNavigation } from "./parts/useNavigation.js";
import { activeTab, closeTab, editTab, freshWorkspace, moveTab, selectTab, switchLayout, type PageTab } from "./live/workspace.js";
import { failureText } from "./views/HoldCard.js";
import { ConversationView } from "./views/ConversationView.js";
import { TransferView } from "./views/TransferView.js";
import { ConversationTabs } from "./views/ConversationTabs.js";
import { type TopicActions, titleOf as topicTitle } from "./views/TopicActions.js";
import { HistoryView } from "./views/HistoryView.js";
import { type MemoryActions, MemoryView } from "./views/MemoryView.js";
import { type TicketActions, TicketView } from "./views/TicketView.js";
import { RepositoryTabs } from "./views/RepositoryTabs.js";
import { type ProjectItem, ProjectTabs } from "./views/ProjectTabs.js";
import { FlowsView } from "./views/FlowsView.js";
import { NewLocalProjectDialog, NewRepositoryDialog } from "./views/NewProjectDialogs.js";
import { CanvasWorkbench } from "./views/CanvasWorkbench.js";
import { type SettingsActions, settingsSectionEnabled, SettingsView } from "./views/SettingsView.js";
import { RemoteView } from "./views/RemoteView.js";
import { TodosView } from "./views/TodosView.js";
import { type Appearance, appearanceEvent, readAppearance, writeAppearance, themeKey, accentKey } from "./live/appearance.js";

const toastDuration = 4000;

const workFlushDelay = 40;

function socketUrl(): string {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${window.location.host}${appPath("/ws")}`;
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function usePageController(showFailure: (failure: Failure) => void, notifyTransfers: boolean): PageController {
  const [controller] = useState(
    () =>
      new PageController({
        api: hubApi,
        socket: {
          url: socketUrl(),
          create: browserSocket,
          schedule: (run, delay) => {
            const timer = window.setTimeout(run, delay);
            return () => window.clearTimeout(timer);
          },
        },
        onFailure: showFailure,
        notifyTransfers,
        frame: (run) => {
          window.setTimeout(run, workFlushDelay);
        },
      }),
  );

  useEffect(() => {
    controller.start();
    const online = () => controller.reconnect(true);
    const visible = () => {
      if (document.visibilityState === "visible") {
        controller.reconnect(false);
      }
    };
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", visible);
      controller.stop();
    };
  }, [controller]);

  return controller;
}

const destinationOf = (view: PageView): PageRoute => view === "conversations" ? { view, conversation: null } : { view };
const hrefOf = (view: PageView) => pagePath(destinationOf(view));

function knownTitle(route: PageRoute, page: PageState): string | undefined {
  if (route.view === "ticket") {
    const ticket = page.detail?.ticket?.id === route.ticket ? page.detail.ticket
      : page.tickets.open.find(({ id }) => id === route.ticket) ?? page.history.tickets.find(({ id }) => id === route.ticket);
    if (ticket !== undefined) return `${ticket.code.toUpperCase()} ${chineseOf(ticket.title)}`;
  }
  if (route.view === "conversations" && route.conversation !== null) {
    const topic = page.list.find(({ id }) => id === route.conversation);
    if (topic !== undefined) return topicTitle(topic);
  }
  return undefined;
}

function tabTitle(tab: PageTab, page: PageState): string {
  const { route } = tab.address;
  const known = knownTitle(route, page) ?? tab.title;
  if (known !== undefined) return known;
  if (route.view === "ticket") return text("workspace.ticket", { number: route.ticket });
  if (route.view === "settings" && "section" in route) return text(`settings.section.${route.section}`);
  if (route.view === "transfer") return text("conversation.transfer");
  if (route.view === "conversations" && route.scope?.kind === "daily") return text("conversation.daily");
  if (route.view === "schedules") return text("navigation.flows");
  return viewTitle(viewOf(route, tab.origin));
}

type OpenAddress = ReturnType<typeof useNavigation>["open"];
type PublishTitle = (id: string, title: string) => void;

interface RoutedPageProps {
  readonly address: Address;
  readonly controller: PageController;
  readonly page: PageState;
  readonly openAddress: OpenAddress;
  readonly pane?: number | undefined;
  readonly tabId?: string | undefined;
  readonly origin?: TicketOrigin | undefined;
  readonly publish?: PublishTitle | undefined;
  readonly now: number;
  readonly pushEnabled: boolean;
  readonly push: ReturnType<typeof pushPhase>;
  readonly togglePush: () => void;
  readonly showToast: (message: string) => void;
}

type SecondaryProps = Omit<RoutedPageProps, "controller" | "page"> & { readonly showFailure: (failure: Failure) => void };

function SecondaryPage({ showFailure, ...props }: SecondaryProps) {
  const controller = usePageController(showFailure, false);
  const page = useSyncExternalStore(controller.store.subscribe, controller.store.getState, () => initialPage);
  return <RoutedPage {...props} controller={controller} page={page} />;
}

export function App() {
  const { desktop, phone, workspace, apply, open } = useNavigation();
  const now = useNow();
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const showToast = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), toastDuration);
  }, []);
  const showFailure = useCallback((failure: Failure) => showToast(failureText(failure)), [showToast]);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  const controller = usePageController(showFailure, true);
  const page = useSyncExternalStore(controller.store.subscribe, controller.store.getState, () => initialPage);
  const peer = remoteName();
  const reportedFeatures = page.settings === null ? emptyFeatures : page.settings.features;
  const features = peer === undefined || reportedFeatures === undefined ? reportedFeatures
    : { ...reportedFeatures, enabled: reportedFeatures.enabled.filter((feature) => feature !== "push") };
  const pushEnabled = featureEnabled(features, "push");
  const [pushController] = useState(() => new PushController({ api: hubApi, browser: browserPush(), onFailure: showFailure }));
  const pushFacts = useSyncExternalStore(pushController.store.subscribe, pushController.store.getState, () => initialPushFacts);
  const togglePush = useCallback(() => void pushController.toggle(), [pushController]);
  useEffect(() => {
    if (page.status === "open" && pushEnabled) void pushController.start();
  }, [page.status, pushController, pushEnabled]);
  useEffect(() => {
    if (peer !== undefined || !("serviceWorker" in navigator)) return;
    const received = (event: MessageEvent) => {
      const destination = destinationOfMessage(event.data, window.location.origin);
      if (destination !== undefined) open({ route: destination.route, card: destination.card ?? undefined }, { origin: "workbench" });
    };
    navigator.serviceWorker.addEventListener("message", received);
    return () => navigator.serviceWorker.removeEventListener("message", received);
  }, [open, peer]);

  const publish = useCallback<PublishTitle>((id, title) => {
    apply((state) => editTab(state, id, (tab) => ({ ...tab, title })), "none");
  }, [apply]);
  const focus = useCallback((index: number) => {
    apply((state) => state.focused === index ? state : { ...state, focused: index }, "replace");
  }, [apply]);
  const primaryTab = activeTab(workspace, 0);
  const primaryEmpty = desktop && primaryTab === undefined;
  useEffect(() => {
    if (!primaryEmpty) return;
    controller.open(null);
    void controller.openTicket(null);
  }, [controller, primaryEmpty]);

  const selected = desktop ? activeTab(workspace) : undefined;
  const address = desktop ? selected?.address ?? { route: { view: "home" } } as const : phone.address;
  const title = selected === undefined ? text("app.name") : `${tabTitle(selected, page)} · ${text("app.name")}`;
  useEffect(() => { document.title = title; }, [title]);
  const hasPeers = Boolean(page.peers?.length);
  const routed = { openAddress: open, now, pushEnabled, push: pushPhase(pushFacts), togglePush, showToast };
  const navigate: Navigate = (route, replace) => open({ route }, { replace });
  const contents = desktop
    ? <DesktopWorkspace workspace={workspace} title={(tab) => tabTitle(tab, page)}
        layout={(mode) => apply((state) => switchLayout(state, mode), "replace")}
        reset={() => apply(() => freshWorkspace())}
        resize={(mode, sizes) => apply((state) => ({ ...state, sizes: { ...state.sizes, [mode]: sizes } }), "none")}
        focus={focus}
        select={(pane, id) => apply((state) => selectTab(state, pane, id))}
        close={(pane, id) => apply((state) => closeTab(state, pane, id), "replace")}
        move={(id, pane, before) => apply((state) => moveTab(state, id, pane, before), "replace")}
        launcher={(pane) => <div className="workspace-launcher"><span>{text("workspace.launcher")}</span><div>
          {pageDestinations(hasPeers).map(({ view, label, icon }) => <a className="btn btn-sm" href={hrefOf(view)} key={view}
            onClick={(event) => followLink(event, () => open({ route: destinationOf(view) }, { pane }))}><Icon name={icon} size={15} />{label}</a>)}
        </div></div>}
        page={(pane, tab) => {
          if (tab === undefined) return null;
          const props = { ...routed, address: tab.address, origin: tab.origin, pane, tabId: tab.id, publish };
          return pane === 0 ? <RoutedPage {...props} controller={controller} page={page} /> : <SecondaryPage {...props} showFailure={showFailure} />;
        }} />
    : <RoutedPage {...routed} address={address} origin={phone.origin} controller={controller} page={page} />;

  return <FeatureContext.Provider value={features}>
    <FilePreviewProvider page={`${selected?.id ?? ""}:${addressPath(address)}`}>
      <Shell route={address.route} ticketFrom={(desktop ? selected?.origin : phone.origin) ?? "workbench"}
        navigate={navigate} destinationOf={destinationOf} hrefOf={hrefOf} fill={false}
        status={page.status} linked={page.brain.linked} model={page.brain.model} toast={toast}
        waiting={page.waiting.cards.length} settingsCount={page.memory.suggestions.length} hasPeers={hasPeers}
        allowance={<AllowanceSidebar report={page.allowance} now={now} />}
        collapsedAllowance={<AllowanceRings report={page.allowance} now={now} />} content={contents} />
    </FilePreviewProvider>
  </FeatureContext.Provider>;
}

function RoutedPage({ address, controller, page, openAddress, pane, tabId, publish, origin = "workbench", now, pushEnabled, push, togglePush, showToast }: RoutedPageProps) {
  const { route } = address;
  const desktop = pane !== undefined;
  const navigate = useCallback<Navigate>((next, replace) => openAddress({ route: next }, { pane, replace, replaceTab: replace ? tabId : undefined }), [openAddress, pane, tabId]);
  const historyScroll = useRef(0);
  const [appearance, setAppearance] = useState<Appearance>(() => readAppearance(storageOf()));
  const detected = tabId === undefined ? undefined : knownTitle(route, page);
  useEffect(() => {
    if (tabId !== undefined && detected !== undefined) publish?.(tabId, detected);
  }, [detected, publish, tabId]);
  const canTransfer = transferEnabled(useContext(FeatureContext));
  const peer = remoteName();
  const [focus, setFocus] = useState<string | null>(address.card ?? null);
  useEffect(() => { setFocus(address.card ?? null); }, [address.card, tabId]);
  const clearFocus = useCallback(() => setFocus(null), []);

  const linkedClick = (event: MouseEvent) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>("a[href]");
    if (link === null || link.hasAttribute("download") || !["", "_self", "_blank"].includes(link.target) || link.getAttribute("href")?.startsWith("#")) return;
    const url = new URL(link.href, window.location.href);
    if (url.origin !== window.location.origin || remotePeerRoute(url.pathname)?.name !== remoteName()) return;
    const target = addressOf(url);
    if (target !== undefined) followLink(event, () => openAddress(target, { pane }));
  };

  const [workRepository, setWorkRepository] = useState<string | null | undefined>(undefined);
  const [workTopic, setWorkTopic] = useState<string | null>(null);
  const [rearranging, setRearranging] = useState(false);
  const rearrangeInFlight = useRef(false);
  const [workPane, setWorkPane] = useState<"canvas" | "panel">("canvas");
  const [workTicket, setWorkTicket] = useState<number | null>(null);
  const pinnedRepositories = useMemo(() => page.settings?.repositories.filter((row) => row.pinned).map(({ repository, alias }) => ({ repository, alias })) ?? [], [page.settings?.repositories]);
  const workRepositories = useMemo(() => [...pinnedRepositories, ...(page.settings?.localProjects ?? []).filter((project) => project.active).map((project) => ({ repository: project.id, alias: project.name }))], [pinnedRepositories, page.settings?.localProjects]);
  const selectWorkRepository = useCallback((repository: string | null | undefined) => { setWorkRepository(repository); setWorkTopic(null); }, []);
  useEffect(() => {
    if (typeof workRepository !== "string" || page.settings === null) return;
    const current = workRepositories.find((row) => row.repository.toLowerCase() === workRepository.toLowerCase())?.repository;
    if (current !== workRepository) selectWorkRepository(current);
  }, [page.settings, workRepositories, selectWorkRepository, workRepository]);
  const [flowProject, setFlowProject] = useState<string | undefined>(undefined);
  const [flowTopic, setFlowTopic] = useState<string | null>(null);
  const flowId = route.view === "flows" && "flow" in route ? route.flow : undefined;
  const selectFlow = useCallback((flow: string | null) => navigate(flow === null ? { view: "flows" } : { view: "flows", flow }), [navigate]);
  const selectFlowProject = useCallback((project: string | null | undefined) => {
    setFlowProject(project ?? undefined);
    if (flowId !== undefined) navigate({ view: "flows" }, true);
  }, [flowId, navigate]);
  const [repositoryDialog, setRepositoryDialog] = useState(false);
  const [localDialog, setLocalDialog] = useState(false);
  const flowItems = useMemo<ProjectItem[]>(() => {
    const repositories = page.settings?.repositories ?? [];
    const locals = (page.settings?.localProjects ?? []).filter((project) => project.active);
    const byKey = new Map<string, ProjectItem>();
    for (const row of repositories) byKey.set(row.repository.toLowerCase(), { id: row.repository, label: row.alias ?? row.repository, pinned: false });
    for (const project of locals) byKey.set(project.id.toLowerCase(), { id: project.id, label: project.name, pinned: false, local: true });
    const pinned = (page.settings?.flowProjects ?? []).flatMap((id) => {
      const item = byKey.get(id.toLowerCase());
      if (item === undefined) return [];
      byKey.delete(id.toLowerCase());
      return [{ ...item, pinned: true }];
    });
    return [...pinned, ...byKey.values()];
  }, [page.settings?.repositories, page.settings?.localProjects, page.settings?.flowProjects]);
  useEffect(() => {
    if (flowProject === undefined || page.settings === null) return;
    const current = flowItems.find((item) => item.pinned && item.id.toLowerCase() === flowProject.toLowerCase())?.id;
    if (current !== flowProject) setFlowProject(current);
  }, [page.settings, flowItems, flowProject]);
  const projectActions = useMemo(() => ({
    addRepository: (request: RepositoryProject) => controller.addRepositoryProject(request),
    createLocal: (request: LocalProjectCreate) => controller.createLocalProject(request),
  }), [controller]);
  const openProject = useCallback((project: string) => {
    void controller.setFlowPinned(project, true).then((pinned) => { if (pinned) setFlowProject(project); });
  }, [controller]);
  const workScope = useMemo(() => workbenchScope(workRepository), [workRepository]);
  const inWorkbench = route.view === "workbench";
  const inFlows = route.view === "flows";
  const conversationId = inWorkbench ? workTopic : inFlows ? (flowId === undefined ? null : flowTopic) : route.view === "conversations" ? route.conversation : null;
  const inConversation = route.view === "conversations" || route.view === "home";
  const inTransfer = route.view === "transfer";
  useEffect(() => {
    if (inTransfer && page.settings !== null && !canTransfer) {
      navigate({ view: "conversations", conversation: null }, true);
    }
  }, [inTransfer, page.settings, canTransfer, navigate]);
  const inStream = (inConversation || inWorkbench) && conversationId === null;
  const currentTopic = page.current?.id === conversationId ? page.current : null;
  const selectedTopic = currentTopic?.conversation ?? page.list.find((topic) => topic.id === conversationId);
  const preferredScope = inWorkbench ? workScope : route.view === "conversations" ? route.scope : undefined;
  const scope = useMemo(() => scopeOfTopic(selectedTopic, preferredScope), [selectedTopic, preferredScope]);
  const streamRoute = useMemo<PageRoute>(() => ({ view: "conversations", conversation: null, scope }), [scope]);
  const repositories = useMemo(
    () => conversationRepositories(page.repositories, [...page.tickets.open, ...page.list], scope),
    [page.repositories, page.tickets.open, page.list, scope],
  );
  const projectLabels = useMemo(
    () => new Map((page.settings?.localProjects ?? []).map((project) => [project.id.toLowerCase(), text("workbench.localProject", { name: project.name })] as const)),
    [page.settings?.localProjects],
  );
  const ticketId = inWorkbench ? workTicket : route.view === "ticket" ? route.ticket : null;
  const detail = page.detail?.id === ticketId ? page.detail : null;

  useEffect(() => {
    void controller.openTicket(ticketId);
  }, [controller, ticketId]);

  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === null || event.key === themeKey || event.key === accentKey) {
        setAppearance(readAppearance(storageOf()));
      }
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);

  useEffect(() => {
    if ((route.view === "settings" || route.view === "workbench" || route.view === "flows") && page.settings === null && page.status === "open") {
      void controller.loadSettings();
    }
  }, [controller, route.view, page.settings, page.status]);

  const inRepositories = route.view === "settings" && "section" in route && route.section === "repositories";
  const section = route.view === "settings" && "section" in route ? route.section : null;
  useEffect(() => {
    if (page.settings !== null && section !== null && !settingsSectionEnabled(section, page.settings)) {
      navigate({ view: "settings" }, true);
    }
  }, [navigate, page.settings, section]);
  useEffect(() => {
    if (inRepositories && page.status === "open") void hubApi.refreshRepositories();
  }, [inRepositories, page.status]);

  const inHistory = route.view === "settings" && "section" in route && route.section === "history";
  useEffect(() => {
    if (inHistory) void controller.openHistory();
  }, [controller, inHistory]);

  useEffect(() => {
    controller.open(conversationId, inStream, scope);
  }, [controller, conversationId, inStream, scope]);

  useEffect(() => {
    const redirect = page.topicRedirect;
    if (redirect !== null && redirect.from === conversationId) {
      if (inWorkbench) setWorkTopic(redirect.to.id);
      else navigate({ view: "conversations", conversation: redirect.to.id, scope: scopeOfTopic(redirect.to, preferredScope) }, true);
    }
  }, [conversationId, inWorkbench, navigate, page.topicRedirect, preferredScope]);

  const topicActions = useMemo<TopicActions>(() => ({
    rename: (source: string, title: string) => controller.renameTopic(source, title),
    archive: (source: string) => controller.archiveTopic(source),
    merge: (source: string, destination: string) => controller.mergeTopic(source, destination),
    undoMerge: (source: string, destination: string) => controller.undoTopicMerge(source, destination),
    move: (source, message, destination) => controller.moveMessage(source, message, destination),
  }), [controller]);

  const topicRoute = useCallback((conversation: string): PageRoute => ({
    view: "conversations", conversation, scope: scopeOfTopic(page.list.find((topic) => topic.id === conversation), scope),
  }), [page.list, scope]);
  const conversationHref = useCallback((conversation: string) => pagePath(topicRoute(conversation)), [topicRoute]);
  const openConversation = useCallback((conversation: string) => { if (inWorkbench && !desktop) setWorkTopic(conversation); else navigate(topicRoute(conversation)); }, [desktop, inWorkbench, navigate, topicRoute]);
  const openStream = useCallback(() => { if (inWorkbench) setWorkTopic(null); else navigate(streamRoute); }, [inWorkbench, navigate, streamRoute]);
  const send = useCallback(
    (message: string, attachments: readonly string[] = [], quotedMessage?: string, destination?: ReviewedStreamDestination, id?: string) =>
      controller.send(message, attachments, quotedMessage, conversationId, scope, destination, id),
    [controller, conversationId, scope],
  );
  const previewStream = useCallback((request: StreamPreviewRequest, signal?: AbortSignal) => controller.previewStream(request, signal), [controller]);
  const stop = useCallback(() => void controller.interrupt(), [controller]);
  const cardActions = useMemo(
    () => ({
      stop: (ticket: number) => controller.stopTicket(ticket),
      answer: (key: string, verdict: Verdict) => void controller.answer(key, verdict),
      start: (keys: readonly string[]) => void controller.startChains(keys),
      choose: (key: string, change: ChoiceChange) => void controller.chooseChain(key, change),
      answerStuck: (key: string, verdict: StuckAnswer, words: string) => void controller.answerStuck(key, verdict, words),
    }),
    [controller],
  );
  const rearrange = useCallback(async () => {
    if (rearrangeInFlight.current) return false;
    rearrangeInFlight.current = true;
    setRearranging(true);
    try {
      const result = await hubApi.rearrange(workRepository);
      if (!result.ok) {
        showToast(text("workbench.rearrangeFailed"));
        return false;
      }
      setWorkRepository(workRepository);
      setWorkTicket(null);
      setWorkTopic(result.value.conversation.id);
      return true;
    } finally {
      rearrangeInFlight.current = false;
      setRearranging(false);
    }
  }, [showToast, workRepository]);
  const ticketHref = useCallback((ticket: number) => pagePath({ view: "ticket", ticket }), []);
  const openFromHistory = useCallback(
    (ticket: number) => {
      openAddress({ route: { view: "ticket", ticket } }, { pane, origin: "history" });
    },
    [openAddress, pane],
  );
  const openLinked = useCallback((ticket: number) => navigate({ view: "ticket", ticket }), [navigate]);
  const legacySchedules = route.view === "schedules" ? ("proposal" in route ? route.proposal : "") : undefined;
  useEffect(() => {
    if (legacySchedules === undefined) return;
    if (legacySchedules === "") {
      navigate({ view: "flows", filter: "triggers" }, true);
      return;
    }
    let active = true;
    void flowApi.legacyProposal(legacySchedules).then((answer) => {
      if (active) navigate(answer.ok ? { view: "flows", flow: answer.value.flow } : { view: "flows", filter: "triggers" }, true);
    });
    return () => { active = false; };
  }, [legacySchedules, navigate]);
  const backRoute: PageRoute = origin === "history" ? { view: "settings", section: "history" } : { view: origin };
  const backFromTicket = useCallback(() => navigate(backRoute), [navigate, origin]);
  const searchHistory = useCallback((query: string) => void controller.searchHistory(query), [controller]);
  const moreHistory = useCallback(() => void controller.moreHistory(), [controller]);
  const retryHistory = useCallback(() => void controller.loadHistory(), [controller]);
  const historyScrolled = useCallback((top: number) => {
    historyScroll.current = top;
  }, []);
  const ticketActions = useMemo<TicketActions>(
    () => ({
      stop: (ticket) => controller.stopTicket(ticket),
      reassign: (ticket, change) => controller.reassignTicket(ticket, change),
      message: (ticket, message, attachments) => controller.messageTicket(ticket, message, attachments),
      review: (ticket, decision, review) => controller.reviewDecision(ticket, decision, review),
      machines: () => controller.machines(),
    }),
    [controller],
  );
  const memoryActions = useMemo<MemoryActions>(
    () => ({
      add: (words, scope) => controller.addMemory(words, scope),
      edit: (id, words, scope) => controller.editMemory(id, words, scope),
      remove: (id) => controller.deleteMemory(id),
      decide: (id, decision, scope) => controller.decideSuggestion(id, decision, scope),
    }),
    [controller],
  );
  const [addingMemory, setAddingMemory] = useState(false);
  const openAdding = useCallback(() => setAddingMemory(true), []);
  const closeAdding = useCallback(() => setAddingMemory(false), []);
  const settingsCounts = { memory: page.memory.suggestions.length };
  const settingsActions = useMemo<SettingsActions>(
    () => ({
      addMachine: (name, system) => controller.addMachine(name, system),
      revokeMachine: (name) => controller.revokeMachine(name),
      setMachineStorage: (name, storage) => controller.setMachineStorage(name, storage),
      setMachineLoad: (limits) => controller.setMachineLoad(limits),
      setTodoReminders: (settings) => controller.setTodoReminders(settings),
      setTickTickSync: (enabled) => controller.setTickTickSync(enabled),
      setOrder: (role, order) => controller.setOrder(role, order),
      setAccount: (repository, account) => controller.setAccount(repository, account),
      setPinned: (repository, pinned) => controller.setPinned(repository, pinned),
      setAlias: (repository, alias) => controller.setAlias(repository, alias),
      setTable: (table) => controller.setTable(table),
      setAppearance: (change) => {
        writeAppearance(storageOf(), change);
        setAppearance((current) => ({ ...current, ...change }));
        window.dispatchEvent(new Event(appearanceEvent));
      },
    }),
    [controller],
  );
  const known = useMemo(() => new Map(page.tickets.open.map((ticket) => [ticket.id, ticket])), [page.tickets.open]);

  const { linked, model } = page.brain;
  const conversationTabs = <ConversationTabs scope={scope} transfer={inTransfer} repositories={repositories} labels={projectLabels} navigate={navigate} />;

  return (
    <PageFrame
      view={viewOf(route, origin)}
      desktop={desktop}
      onClick={desktop ? linkedClick : undefined}
      fill={inConversation || inTransfer || inWorkbench || inFlows}
      subtitle={section === null ? null : text(`settings.section.${section}`)}
      headerTabs={inFlows ? <ProjectTabs projects={flowItems} daily={false} label={text("flows.tabs")} addLabel={text("flows.openProject")} filterLabel={text("flows.filterProjects")} closeLabel={(project) => text("flows.closeProject", { project })}
        creations={[{ key: "repository", label: text("flows.newRepository"), open: () => setRepositoryDialog(true) }, { key: "local", label: text("flows.newLocal"), open: () => setLocalDialog(true) }]}
        tickets={page.tickets.open} topics={page.list} waiting={page.waiting} selected={flowProject} select={selectFlowProject}
        pin={(project, pinned) => controller.setFlowPinned(project, pinned)} order={(projects) => controller.setFlowOrder(projects)} /> : inWorkbench ? <RepositoryTabs repositories={page.settings?.repositories ?? []} localProjects={page.settings?.localProjects ?? []} tickets={page.tickets.open} topics={page.list} waiting={page.waiting} selected={workRepository} select={(repository) => { selectWorkRepository(repository); setWorkTicket(null); setWorkPane("canvas"); }} pin={(repository, pinned) => controller.setPinned(repository, pinned)} order={(repositories) => controller.setRepositoryOrder(repositories)} /> : undefined}
      actions={section !== "memory" && peer === undefined ? undefined : <>
        {peer === undefined ? null : <a className="btn btn-sm remote-return" href="/remote" aria-label={text("remote.back")}><Icon name="screen" /><span className="od-truncate">{peer}</span><span>{text("remote.back")}</span></a>}
        {section === "memory" ? (
          <button className="btn btn-sm" type="button" onClick={openAdding}>
            <Icon name="plus" />
            {text("memory.new")}
          </button>
        ) : null}
      </>}
    >
      {inConversation ? (
        <ConversationView
          waiting={page.waiting} tickets={page.tickets.open} stopTicket={cardActions.stop} startChains={(keys, fingerprints) => void controller.startChains(keys, fingerprints)}
          conversation={conversationId}
          focusEntry={route.view === "conversations" ? route.entry : undefined}
          scope={scope}
          state={currentTopic}
          stream={inStream && page.streamKey === topicScopeKey(scope) ? page.stream : null}
          list={page.list}
          status={page.status}
          linked={linked}
          model={model}
          hrefOf={conversationHref}
          open={openConversation}
          streamHref={pagePath(streamRoute)}
          openStream={openStream}
          navigation={conversationTabs}
          send={send}
          previewStream={previewStream}
          stop={stop}
          topicActions={topicActions}
          loadOlder={() => controller.loadOlderStream()}
          now={now}
        />
      ) : inTransfer ? (
        canTransfer ? <TransferView navigation={conversationTabs} /> : null
      ) : route.view === "workbench" ? (
        <CanvasWorkbench
          tickets={page.tickets.open}
          pane={workPane}
          setPane={setWorkPane}
          pinnedRepositories={workRepositories}
          waiting={page.waiting}
          actions={cardActions}
          repository={workRepository}
          selectRepository={selectWorkRepository}
          selected={workTicket}
          selectTicket={setWorkTicket}
          openTicket={desktop ? openLinked : undefined}
          ticketHref={ticketHref}
          focus={focus}
          focused={clearFocus}
          push={pushEnabled ? push : "hidden"}
          togglePush={togglePush}
          rearrange={rearrange}
          rearranging={rearranging}
          panel={workTicket === null ? <ConversationView
            waiting={page.waiting} tickets={page.tickets.open} stopTicket={cardActions.stop} startChains={(keys, fingerprints) => void controller.startChains(keys, fingerprints)}
            compact conversation={conversationId} scope={scope} state={currentTopic}
            stream={inStream && page.streamKey === topicScopeKey(scope) ? page.stream : null}
            list={page.list} status={page.status} linked={linked} model={model}
            hrefOf={conversationHref} open={openConversation} streamHref={pagePath(streamRoute)} openStream={openStream}
            send={send} previewStream={previewStream} stop={stop} topicActions={topicActions} loadOlder={() => controller.loadOlderStream()} now={now}
          /> : <TicketView detail={detail} known={known} actions={ticketActions} origin="workbench"
            backHref={pagePath({ view: "workbench" })} back={() => setWorkTicket(null)} ticketHref={ticketHref}
            openTicket={desktop ? openLinked : setWorkTicket} now={now} />}
        />
      ) : route.view === "flows" ? (
        <>
          <FlowsView projects={flowItems} selected={flowProject} localProjects={page.settings?.localProjects ?? []} machines={page.settings?.machines ?? []}
            flow={flowId} selectFlow={selectFlow} triggersOnly={route.view === "flows" && "filter" in route} openProject={openProject} topicChanged={setFlowTopic} update={page.flowsChanged}
            conversation={flowTopic === null ? null : <ConversationView
              waiting={page.waiting} tickets={page.tickets.open} stopTicket={cardActions.stop} startChains={(keys, fingerprints) => void controller.startChains(keys, fingerprints)}
              compact conversation={conversationId} scope={scope} state={currentTopic} stream={null}
              list={page.list} status={page.status} linked={linked} model={model}
              hrefOf={conversationHref} open={openConversation} streamHref={pagePath(streamRoute)} openStream={openStream}
              send={send} previewStream={previewStream} stop={stop} topicActions={topicActions} loadOlder={() => controller.loadOlderStream()} now={now}
            />} />
          <NewRepositoryDialog open={repositoryDialog} close={() => setRepositoryDialog(false)} actions={projectActions} done={openProject} />
          <NewLocalProjectDialog open={localDialog} close={() => setLocalDialog(false)} actions={projectActions} machines={page.settings?.machines ?? []} projects={page.settings?.localProjects ?? []} done={openProject} />
        </>
      ) : route.view === "remote" ? (
        <RemoteView peers={page.peers ?? []} online={page.status === "open"} />
      ) : route.view === "todos" ? (
        <TodosView selection={"selection" in route ? route.selection : "today"} focused={"todo" in route ? route.todo : undefined}
          navigate={navigate} topicRoute={topicRoute} online={page.status === "open"} update={page.todosChanged} now={now} />
      ) : route.view === "ticket" ? (
        <TicketView detail={detail} known={known} actions={ticketActions} origin={origin} backHref={pagePath(backRoute)} back={backFromTicket} ticketHref={ticketHref} openTicket={openLinked} now={now} />
      ) : route.view === "settings" ? (
        <SettingsView
          history={<HistoryView
          history={page.history}
          ticketHref={ticketHref}
          openTicket={openFromHistory}
          search={searchHistory}
          more={moreHistory}
          retry={retryHistory}
          scroll={historyScroll.current}
          scrolled={historyScrolled}
          now={now}
        />}
          memory={<MemoryView memory={page.memory} actions={memoryActions} adding={addingMemory} closeAdding={closeAdding} now={now} />}
          section={section}
          sectionCounts={settingsCounts}
          settings={page.settings}
          tickets={page.tickets.open}
          appearance={appearance}
          actions={settingsActions}
          navigate={navigate}
          now={now}
        />
      ) : (
        <div className="page" />
      )}
    </PageFrame>
  );
}
