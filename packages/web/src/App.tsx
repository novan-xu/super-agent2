import { AnnotationHost, useAnnotationDestination } from "./parts/annotations/AnnotationHost.js";
import { text } from "@super-agent2/catalog";
import { defaultHiddenLevels, knownWorkstreams, isLocalProjectId, remotePeerRoute, ticketProject, type BrainChoice, type ChoiceChange, type LocalProjectCreate, type PageRoute, type RepositoryProject, type PageView, type ReviewedStreamDestination, type StreamPreviewRequest, type StuckAnswer } from "@super-agent2/protocol";
import { appPath, pagePath, remoteName } from "./parts/app-path.js";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type Failure, hubApi } from "./hub/api.js";
import { PageController } from "./hub/controller.js";
import { PageCache } from "./hub/page-cache.js";
import { browserPush } from "./hub/browser-push.js";
import { PushController } from "./hub/push.js";
import { browserSocket } from "./hub/socket.js";
import { destinationOfMessage } from "./live/address.js";
import { emptyFeatures, FeatureContext, HiddenLevelsContext, featureEnabled, transferEnabled } from "./live/features.js";
import { initialPage, type PageState } from "./live/page.js";
import { codeScope, conversationRepositories, dailyScope, scopeOfTopic, topicScopeKey, workbenchScope } from "./live/topic-scope.js";
import { initialPushFacts, pushPhase } from "./live/push.js";
import type { Verdict } from "./live/waiting.js";
import { useWaitingList, waitingFlows } from "./live/waiting-rows.js";
import { Icon } from "./parts/icons.js";
import { AllowanceDetails, AllowanceRings } from "./parts/Allowance.js";
import { addressOf, addressPath, conversationPage, type Address, type Navigate, type TicketOrigin } from "./parts/route.js";
import { followLink, HubStatus, PageFrame, Shell, type Toast, titleOf as viewTitle, viewOf } from "./parts/Shell.js";
import { TicketPopup } from "./parts/TicketPopup.js";
import { DesktopWorkspace } from "./parts/Workspace.js";
import { FilePreviewPage, FilePreviewProvider, MediaPopup } from "./parts/FilePreview.js";
import { storageOf } from "./parts/browser-storage.js";
import { useAppearance } from "./parts/useAppearance.js";
import { useNavigation } from "./parts/useNavigation.js";
import { PageNotice } from "./parts/PageNotice.js";
import { useShell } from "./parts/useShell.js";
import { activeTab, closePreviewTab, type PageTab } from "./live/workspace.js";
import { type Project, ticketTitle } from "./live/workspace-links.js";
import { failureText } from "./views/HoldCard.js";
import { sidebarEntries } from "./views/sidebar-order.js";
import { ConversationView } from "./views/ConversationView.js";
import { type TopicActions, titleOf as topicTitle } from "./views/TopicActions.js";
import type { MemoryActions } from "./views/MemoryView.js";
import type { TicketActions } from "./views/TicketView.js";
import { repositoryOptions, shortRepositoryName } from "./views/RepositoryFilter.js";
import { projectLabel } from "./views/ProjectSelect.js";
import { type ProjectItem, transferRow } from "./views/ProjectTabs.js";
import { NewLocalProjectDialog, NewRepositoryDialog } from "./views/NewProjectDialogs.js";
import type { SettingsActions, ToastTone } from "./views/SettingsView.js";
import { settingsRoute, settingsSectionEnabled } from "./views/settings-sections.js";
import { CanvasWorkbench, FlowsView, HistoryView, MemoryView, preloadOnIntent, preloadWhenIdle, SettingsView, TicketView, TodosView, TransferView } from "./views/lazy-views.js";
import { RemoteView } from "./views/RemoteView.js";
import { MoreView } from "./views/MoreView.js";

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

function usePageController(showFailure: (failure: Failure) => void, primary: boolean, cache: PageCache): PageController {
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
        notifyTransfers: primary,
        primary,
        cache,
        frame: (run) => {
          window.setTimeout(run, workFlushDelay);
        },
      }),
  );

  useEffect(() => {
    controller.start();
    const online = () => controller.reconnect();
    const visible = () => {
      if (document.visibilityState === "visible") {
        controller.wake();
      }
    };
    window.addEventListener("online", online);
    window.addEventListener("focus", visible);
    window.addEventListener("pageshow", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("focus", visible);
      window.removeEventListener("pageshow", visible);
      document.removeEventListener("visibilitychange", visible);
      controller.stop();
    };
  }, [controller]);

  return controller;
}

function destinationOf(view: PageView, selection?: Project): PageRoute {
  if (view === "code" || view === "daily" || view === "conversations") return { view, conversation: null };
  if (view === "flows") return { view };
  if (view === "tickets") return selection === undefined ? { view } : { view, repository: selection };
  return { view };
}

function readFlowProject(key: string): Project {
  try {
    const value: unknown = JSON.parse(storageOf()?.getItem(key) ?? "false");
    if (value === null || typeof value === "string") return value;
  } catch {}
  return undefined;
}

function saveFlowProject(key: string, project: Project): void {
  try {
    if (project === undefined) storageOf()?.removeItem(key);
    else storageOf()?.setItem(key, JSON.stringify(project));
  } catch {}
}

function knownTitle(route: PageRoute, page: PageState): string | undefined {
  if (route.view === "ticket") {
    const ticket = page.detail?.ticket?.id === route.ticket ? page.detail.ticket
      : page.tickets.open.find(({ id }) => id === route.ticket) ?? page.history.tickets.find(({ id }) => id === route.ticket);
    if (ticket !== undefined) return ticketTitle(ticket);
  }
  if ((route.view === "code" || route.view === "daily") && route.conversation !== null) {
    const topic = page.list.find(({ id }) => id === route.conversation);
    if (topic !== undefined) return topicTitle(topic);
  }
  return undefined;
}

function tabTitle(tab: PageTab): string {
  if (tab.address.preview !== undefined) return `${tab.address.preview.file.name} · ${viewTitle(viewOf(tab.address.route))}`;
  return viewTitle(viewOf(tab.address.route));
}

type OpenAddress = ReturnType<typeof useNavigation>["open"];
type OpenBoardTicket = ReturnType<typeof useNavigation>["openBoardTicket"];

interface RoutedPageProps extends ReturnType<typeof useAppearance> {
  readonly waitingList: ReturnType<typeof useWaitingList>;
  readonly address: Address;
  readonly controller: PageController;
  readonly cache: PageCache;
  readonly page: PageState;
  readonly openAddress: OpenAddress;
  readonly openBoardTicket: OpenBoardTicket;
  readonly backOnPhone: ReturnType<typeof useNavigation>["backOnPhone"];
  readonly localPins: readonly string[];
  readonly visible?: boolean;
  readonly mediaOpen: boolean;
  readonly shareProject: (project: Project) => void;
  readonly selectedTicket?: number | undefined;
  readonly pane?: number | undefined;
  readonly tabId?: string | undefined;
  readonly origin?: TicketOrigin | undefined;
  readonly desktop?: boolean;
  readonly fromSettingsIndex?: boolean;
  readonly popup?: boolean;
  readonly back?: ReactNode;
  readonly now: number;
  readonly pushEnabled: boolean;
  readonly transferAvailable: boolean | undefined;
  readonly push: ReturnType<typeof pushPhase>;
  readonly togglePush: () => void;
  readonly showToast: (message: string, tone?: ToastTone) => void;
}

type SecondaryProps = Omit<RoutedPageProps, "controller" | "page"> & { readonly showFailure: (failure: Failure) => void };

function SecondaryPage({ showFailure, ...props }: SecondaryProps) {
  const controller = usePageController(showFailure, false, props.cache);
  const page = useSyncExternalStore(controller.store.subscribe, controller.store.getState, () => initialPage);
  return <RoutedPage {...props} controller={controller} page={page} />;
}

export function App({ cache: stored }: { readonly cache?: PageCache }) {
  const [cache] = useState(() => stored ?? new PageCache());
  const appearance = useAppearance();
  const now = useNow();
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const showToast = useCallback((message: string, tone: ToastTone = "error") => {
    setToast({ message, tone });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), toastDuration);
  }, []);
  const showFailure = useCallback((failure: Failure) => showToast(failureText(failure)), [showToast]);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  useEffect(() => preloadOnIntent(), []);
  const controller = usePageController(showFailure, true, cache);
  const page = useSyncExternalStore(controller.store.subscribe, controller.store.getState, () => initialPage);
  const { notice, act } = useShell(page.status, cache);
  const { desktop, standalone, phone, workspace, media, apply, open, shareProject, openBoardTicket, openPreview, showMedia, closeMedia, closePreview, backOnPhone, openPage, returnToWorkspace, closeTicket } = useNavigation();
  const selection = workspace.repository;
  const routeOf = useCallback((view: PageView) => destinationOf(view, selection), [selection]);
  const hrefOf = useCallback((view: PageView) => pagePath(routeOf(view)), [routeOf]);
  const peer = remoteName();
  const localPinKey = `conversation.localPins:${peer ?? ""}`;
  const [localPins] = useState<string[]>(() => {
    try {
      const names: unknown = JSON.parse(storageOf()?.getItem(localPinKey) ?? "[]");
      return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : [];
    } catch { return []; }
  });
  const reportedFeatures = page.settings === null ? emptyFeatures : page.settings.features;
  const features = peer === undefined || reportedFeatures === undefined ? reportedFeatures
    : { ...reportedFeatures, enabled: reportedFeatures.enabled.filter((feature) => feature !== "push") };
  const pushEnabled = featureEnabled(features, "push");
  const canTransfer = transferEnabled(features);
  const [pushController] = useState(() => new PushController({ api: hubApi, browser: browserPush(), onFailure: showFailure }));
  const pushFacts = useSyncExternalStore(pushController.store.subscribe, pushController.store.getState, () => initialPushFacts);
  const togglePush = useCallback(() => void pushController.toggle(), [pushController]);
  const connected = page.status === "open";
  useEffect(() => {
    if (connected) return preloadWhenIdle();
    return undefined;
  }, [connected]);
  useEffect(() => {
    if (page.status === "open" && pushEnabled) void pushController.start();
  }, [page.status, pushController, pushEnabled]);
  useEffect(() => {
    if (standalone || peer !== undefined || !("serviceWorker" in navigator)) return;
    const received = (event: MessageEvent) => {
      const destination = destinationOfMessage(event.data, window.location.origin);
      if (destination !== undefined) open({ route: destination.route, card: destination.card ?? undefined }, { origin: "tickets" });
    };
    navigator.serviceWorker.addEventListener("message", received);
    return () => navigator.serviceWorker.removeEventListener("message", received);
  }, [open, peer, standalone]);

  const focus = useCallback((index: number) => {
    apply((state) => state.focused === index ? state : { ...state, focused: index }, "replace");
  }, [apply]);
  const previewVisible = standalone || (desktop
    ? workspace.previews.length > 0
    : phone.address.preview !== undefined);
  useEffect(() => {
    if (previewVisible && page.settings === null && page.status === "open") void controller.loadSettings();
  }, [previewVisible, controller, page.settings, page.status]);

  const selected = desktop ? activeTab(workspace) : undefined;
  const workspaceAddress = selected?.address ?? { route: { view: "home" } } as const;
  const address = desktop && !standalone ? workspace.outside?.address ?? workspaceAddress : phone.address;
  const route = phone.address.route;
  const standaloneDraft = !standalone || (route.view !== "code" && route.view !== "daily") ? undefined
    : route.conversation ? `topic:${route.conversation}` : `scope:${topicScopeKey(route.view === "daily" ? dailyScope : workbenchScope(route.repository))}`;
  const fullscreenPreview = standalone || !desktop ? phone.address.preview : undefined;
  const previewPage = fullscreenPreview === undefined ? null
    : <FilePreviewPage address={phone.address} files={phone.files} open={openPreview} close={closePreview} />;
  const popupTitle = workspace.ticket === undefined ? undefined : knownTitle(workspace.ticket.address.route, page);
  const pageTitle = workspace.ticket !== undefined ? popupTitle ?? text("ticket.popup")
    : workspace.outside !== undefined ? viewTitle(viewOf(workspace.outside.address.route))
    : selected === undefined ? "" : selected.address.preview !== undefined ? tabTitle(selected)
    : knownTitle(selected.address.route, page) ?? tabTitle(selected);
  const title = fullscreenPreview !== undefined ? `${fullscreenPreview.file.name} · ${text("app.name")}`
    : desktop && pageTitle !== "" ? `${pageTitle} · ${text("app.name")}` : text("app.name");
  useEffect(() => { document.title = title; }, [title]);
  const waitingList = useWaitingList({ waiting: page.waiting, tickets: page.tickets.open, topics: page.list, batches: page.board?.batches });
  const hasPeers = Boolean(page.peers?.length);
  const routed = { ...appearance, cache, waitingList, localPins, openAddress: open, openBoardTicket, backOnPhone, shareProject, now, pushEnabled, transferAvailable: page.settings === null ? undefined : canTransfer, push: pushPhase(pushFacts), togglePush, showToast, mediaOpen: media !== undefined };
  const navigate: Navigate = (route) => openPage({ route });
  const contents = desktop
    ? <>
      <DesktopWorkspace workspace={workspace} title={tabTitle} hidden={workspace.outside !== undefined}
        resize={(key, sizes) => apply((state) => ({ ...state, sizes: { ...state.sizes, [key]: sizes } }), "none")}
        focus={focus}
        select={(slot, value) => {
          if (slot === 2) apply((state) => ({ ...state, focused: 2, preview: value }));
          else navigate(routeOf(value === "tickets" ? "tickets" : "todos"));
        }}
        close={(id) => apply((state) => closePreviewTab(state, id))}
        page={(pane, tab) => {
          if (tab.address.preview !== undefined) return <FilePreviewPage address={tab.address} files={tab.previewFiles}
            open={(files, index) => openPreview(files, index, pane, tab.id)} dismiss={() => apply((state) => closePreviewTab(state, tab.id))} />;
          const props = { ...routed, address: tab.address, desktop: true, visible: workspace.outside === undefined && (pane !== 0 || workspace.preset !== "flows"), pane, tabId: tab.id, selectedTicket: tab.selectedTicket };
          return <FilePreviewProvider open={(files, index) => openPreview(files, index, pane)}>
            {pane === 0 ? <RoutedPage {...props} controller={controller} page={page} /> : <SecondaryPage {...props} showFailure={showFailure} />}
          </FilePreviewProvider>;
        }} />
      {workspace.outside === undefined ? null : <div className="desktop-outside">
        <FilePreviewProvider open={openPreview}>
          <SecondaryPage {...routed} showFailure={showFailure} address={workspace.outside.address} desktop back={workspace.outside.address.route.view === "settings"
            ? <a className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button settings-page-close" href={addressPath(workspaceAddress)} aria-label={text("settings.close")} title={text("settings.close")}
              onClick={(event) => followLink(event, returnToWorkspace)}><Icon name="x" /></a>
            : <a className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button top-back" href={addressPath(workspaceAddress)} aria-label={text("workspace.back")} title={text("workspace.back")}
              onClick={(event) => followLink(event, returnToWorkspace)}><Icon name="back" /></a>
          } />
        </FilePreviewProvider>
      </div>}
    </>
    : <FilePreviewProvider open={openPreview}>
        <RoutedPage {...routed} address={address} origin={phone.origin} fromSettingsIndex={phone.from === pagePath({ view: "settings" })} controller={controller} page={page} />
      </FilePreviewProvider>;

  return <FeatureContext.Provider value={features}><HiddenLevelsContext.Provider value={page.settings?.hiddenLevels ?? defaultHiddenLevels}><AnnotationHost standaloneDraft={standaloneDraft}>
    {standalone ? null : <div className="shell-host">
      <Shell phone={!desktop} route={address.route} preset={desktop && workspace.outside === undefined ? workspace.preset : undefined} ticketFrom={phone.origin ?? "tickets"}
        navigate={navigate} destinationOf={routeOf} hrefOf={hrefOf} fill={false}
        toast={notice === "expired" ? null : toast}
        notice={<PageNotice kind={notice} act={act} />}
        waiting={waitingList.rows.length} flowsWaiting={waitingFlows(page.waiting).size} settingsCount={page.memory.suggestions.length} hasPeers={hasPeers} peers={page.peers ?? []}
        allowance={<AllowanceRings report={page.allowance} now={now} />}
        status={<HubStatus status={page.status} linked={page.brain.linked} model={page.brain.model} rail />}
        content={desktop ? contents : <><div className="phone-page" hidden={fullscreenPreview !== undefined}>{contents}</div>{previewPage}</>} />
    </div>}
    {!desktop || standalone || workspace.ticket === undefined ? null : <TicketPopup close={closeTicket}>
      <FilePreviewProvider open={openPreview}>
        <SecondaryPage {...routed} showFailure={showFailure} address={workspace.ticket.address} origin={workspace.ticket.origin} desktop popup />
      </FilePreviewProvider>
    </TicketPopup>}
    {standalone ? <>{previewPage}<PageNotice kind={notice} act={act} floating /></> : null}
    {media === undefined ? null : <MediaPopup view={media} select={(index) => showMedia({ ...media, index })} close={closeMedia} />}
  </AnnotationHost></HiddenLevelsContext.Provider></FeatureContext.Provider>;
}

function RoutedPage({ address, controller, cache, page, waitingList, appearance, chooseAppearance, openAddress, openBoardTicket, backOnPhone, shareProject, localPins, visible = true, selectedTicket, pane, tabId, desktop = false, fromSettingsIndex = false, popup = false, back, origin = "tickets", now, pushEnabled, transferAvailable, push, togglePush, showToast, mediaOpen }: RoutedPageProps) {
  const { route } = address;
  const navigate = useCallback<Navigate>((next, replace) => openAddress({ route: next }, { replace }), [openAddress]);
  const changePage = useCallback((next: PageRoute) => openAddress({ route: next }), [openAddress]);
  const historyScroll = useRef(0);
  const peer = remoteName();

  const awaitingFlows = useMemo(() => waitingFlows(page.waiting), [page.waiting]);
  const openApproval = useCallback((card: string) => openAddress({ route: { view: "tickets" }, card }), [openAddress]);

  const linkedClick = (event: MouseEvent) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>("a[href]");
    if (link === null || link.hasAttribute("download") || !["", "_self", "_blank"].includes(link.target) || link.getAttribute("href")?.startsWith("#")) return;
    const url = new URL(link.href, window.location.href);
    if (url.origin !== window.location.origin || remotePeerRoute(url.pathname)?.name !== remoteName()) return;
    const target = addressOf(url);
    if (target === undefined || (!desktop && (target.route.view !== "ticket" || link.target === "_blank"))) return;
    followLink(event, () => openAddress(target, { origin: inFlows ? "flows" : undefined }));
  };

  const inWorkbench = route.view === "tickets";
  const workRepository = inWorkbench ? route.repository : undefined;
  const [rearranging, setRearranging] = useState(false);
  const rearrangeInFlight = useRef(false);
  const focusCard = useCallback((repository: string | null | undefined, ticket?: number) => {
    openAddress({ route: { view: "tickets", repository }, hash: address.hash }, { replace: true });
    if (ticket !== undefined) openBoardTicket(pane, tabId, ticket, true);
  }, [address.hash, openAddress, openBoardTicket, pane, tabId]);
  const [flowTopic, setFlowTopic] = useState<string | null>(null);
  const flowId = route.view === "flows" && "flow" in route ? route.flow : undefined;
  const flowProjectKey = `flows.project:${remoteName() ?? ""}`;
  const explicitProject = route.view === "flows" ? route.repository : undefined;
  const flowRepository = explicitProject === undefined && route.view === "flows" ? readFlowProject(flowProjectKey) : explicitProject;
  useEffect(() => {
    if (explicitProject !== undefined) saveFlowProject(flowProjectKey, explicitProject);
  }, [explicitProject, flowProjectKey]);
  const chooseFlowProject = useCallback((project: Project, flow?: string) => {
    saveFlowProject(flowProjectKey, project);
    navigate({ view: "flows", repository: project, ...(flow === undefined ? {} : { flow }) });
  }, [flowProjectKey, navigate]);
  const selectFlow = useCallback((flow: string | null) => navigate({ view: "flows", ...(flow === null ? {} : { flow }), ...(flowRepository === undefined ? {} : { repository: flowRepository }) }), [flowRepository, navigate]);
  const [repositoryDialog, setRepositoryDialog] = useState(false);
  const [localDialog, setLocalDialog] = useState(false);
  const projectActions = useMemo(() => ({
    addRepository: (request: RepositoryProject) => controller.addRepositoryProject(request),
    createLocal: (request: LocalProjectCreate) => controller.createLocalProject(request),
  }), [controller]);
  const inFlows = route.view === "flows";
  const isTopic = route.view === "code" || route.view === "daily";
  const codeRepository = route.view === "code" ? route.repository : undefined;
  const inConversation = isTopic || route.view === "home";
  const codePage = route.view === "code" || route.view === "home";
  const inTransfer = route.view === "transfer";
  const conversationId = inFlows ? flowTopic : isTopic ? route.conversation : null;
  const topicListOnly = !desktop && codePage && conversationId === null && (route.view === "home" || route.stream !== true);
  const focusEntry = isTopic ? route.entry : undefined;
  const currentTopic = page.current?.id === conversationId ? page.current : null;
  const selectedTopic = currentTopic?.conversation ?? page.list.find((topic) => topic.id === conversationId);
  const inStream = inConversation && !topicListOnly && (conversationId === null
    || (isTopic && route.stream === true && selectedTopic !== undefined));
  const preferredScope = useMemo(() => route.view === "daily" ? dailyScope
    : codeRepository === undefined ? (codePage ? codeScope : undefined) : { kind: "repository" as const, repository: codeRepository },
    [route.view, codePage, codeRepository]);
  const scope = useMemo(() => scopeOfTopic(selectedTopic, conversationId !== null && preferredScope?.kind === "code" ? undefined : preferredScope), [conversationId, selectedTopic, preferredScope]);
  useAnnotationDestination(visible && (inConversation || (inFlows && flowTopic !== null))
    ? conversationId ? `topic:${conversationId}` : `scope:${topicScopeKey(scope)}` : undefined);
  useEffect(() => {
    if (!visible || !isTopic || conversationId === null || selectedTopic === undefined || preferredScope === scope) return;
    navigate(conversationPage(conversationId, scope, route.entry, route.stream), true);
  }, [conversationId, isTopic, navigate, preferredScope, route, scope, selectedTopic, visible]);
  const listRoute = useMemo<PageRoute>(() => route.view === "daily" ? { view: "code", conversation: null } : conversationPage(null, scope), [route.view, scope]);
  const streamRoute = useMemo(() => conversationPage(null, scope, undefined, desktop ? undefined : true), [desktop, scope]);
  const repositories = useMemo(() => {
    const workProjects = page.tickets.open.map((ticket) => ({ repository: ticketProject(ticket) }));
    for (const card of page.waiting.cards) if (card.kind !== "hold") workProjects.push({ repository: ticketProject(card.ticket) });
    const known = conversationRepositories(page.repositories, [...workProjects, ...page.list],
      typeof workRepository === "string" ? workbenchScope(workRepository) : scope);
    return repositoryOptions(page.settings?.repositories ?? [], page.settings?.localProjects ?? [], known);
  }, [page.list, page.repositories, page.settings, page.tickets.open, page.waiting.cards, scope, workRepository]);
  const workProjects = useMemo<ProjectItem[]>(() => {
    const configured = new Map(page.settings?.repositories.map((row) => [row.repository.toLowerCase(), row.pinned]));
    const pins = new Set(page.settings?.sidebarOrder ?? localPins);
    const locals = new Set(page.settings?.localProjects?.filter((project) => project.active).map((project) => project.id.toLowerCase()));
    return repositories.map(({ repository, label }) => {
      const key = repository.toLowerCase();
      return { id: repository, label: label === repository ? shortRepositoryName(repository) : label, pinned: configured.get(key) === true || locals.has(key) && pins.has(key), local: locals.has(key) };
    });
  }, [localPins, page.settings, repositories]);
  const sidebar = useMemo(() => sidebarEntries(workProjects, page.list, page.settings?.sidebarOrder), [workProjects, page.list, page.settings?.sidebarOrder]);
  const pinProject = useCallback((project: string, pinned: boolean) => {
    if (!isLocalProjectId(project)) return controller.setPinned(project, pinned);
    const ids = sidebar.map((item) => item.id);
    if (ids.includes(project) === pinned) return Promise.resolve(true);
    return controller.setSidebarOrder(pinned ? [...ids, project] : ids.filter((id) => id !== project));
  }, [controller, sidebar]);
  const codeSelection: Project = route.view === "daily" ? null : codeRepository;
  const selectProject = useCallback((project: Project) => {
    if (!desktop) shareProject(project);
    if (route.view === "tickets") changePage({ view: "tickets", repository: project });
    else changePage(conversationPage(null, workbenchScope(project), undefined, desktop ? undefined : true));
  }, [changePage, desktop, route.view, shareProject]);
  const openCreated = useCallback((id: string) => {
    selectProject(id);
    void pinProject(id, true);
  }, [pinProject, selectProject]);
  const projectCreations = useMemo(() => [
    { key: "repository", label: text("flows.newRepository"), open: () => setRepositoryDialog(true) },
    { key: "local", label: text("flows.newLocal"), open: () => setLocalDialog(true) },
  ], []);
  const projectHref = useCallback((project: Project) => project === transferRow ? pagePath({ view: "transfer" }) : pagePath(conversationPage(null, workbenchScope(project), undefined, desktop ? undefined : true)), [desktop]);
  const ticketId = route.view === "ticket" ? route.ticket : null;
  const detail = page.detail?.id === ticketId ? page.detail : null;

  useLayoutEffect(() => {
    void controller.openTicket(ticketId);
  }, [controller, ticketId]);

  useEffect(() => {
    if ((route.view === "more" || route.view === "settings" || route.view === "tickets" || route.view === "code" || route.view === "daily" || route.view === "home" || route.view === "flows"
      || inTransfer) && page.settings === null && page.status === "open") {
      void controller.loadSettings();
    }
  }, [controller, desktop, inTransfer, route.view, page.settings, page.status]);

  const inRepositories = route.view === "settings" && "section" in route && route.section === "repositories";
  const section = route.view === "settings" && "section" in route ? route.section : null;
  const settingsDetail = route.view === "settings" && "detail" in route ? route.detail : undefined;
  const [settingsTitle, setSettingsTitle] = useState<string | null>(null);
  const phoneSettingsIndex = !desktop && route.view === "settings" && section === null;
  const inMore = route.view === "more";
  useEffect(() => {
    if (desktop && page.settings !== null && section !== null && !settingsSectionEnabled(section, page.settings)) {
      navigate({ view: "settings" }, true);
    }
  }, [desktop, navigate, page.settings, section]);
  useEffect(() => {
    if (inRepositories && page.status === "open") void hubApi.refreshRepositories();
  }, [inRepositories, page.status]);

  const inHistory = route.view === "settings" && "section" in route && route.section === "history";
  useEffect(() => {
    if (inHistory) void controller.openHistory();
  }, [controller, inHistory]);

  useLayoutEffect(() => {
    controller.open(conversationId, inStream, scope, focusEntry);
  }, [controller, conversationId, focusEntry, inStream, scope]);

  useEffect(() => {
    const redirect = page.topicRedirect;
    if (visible && redirect !== null && redirect.from === conversationId) {
      navigate(conversationPage(redirect.to.id, scopeOfTopic(redirect.to, preferredScope), undefined, isTopic ? route.stream : undefined), true);
    }
  }, [conversationId, isTopic, navigate, page.topicRedirect, preferredScope, route, visible]);

  const topicActions = useMemo<TopicActions>(() => ({
    rename: (source: string, title: string) => controller.renameTopic(source, title),
    archive: (source: string) => controller.archiveTopic(source),
    merge: (source: string, destination: string) => controller.mergeTopic(source, destination),
    undoMerge: (source: string, destination: string) => controller.undoTopicMerge(source, destination),
    move: (source, message, destination) => controller.moveMessage(source, message, destination),
  }), [controller]);

  const topicRoute = useCallback((conversation: string, stream?: true): PageRoute =>
    conversationPage(conversation, scopeOfTopic(page.list.find((topic) => topic.id === conversation), scope.kind === "code" ? undefined : scope), undefined, stream), [page.list, scope]);
  const conversationHref = useCallback((conversation: string) => pagePath(topicRoute(conversation)), [topicRoute]);
  const openConversation = useCallback((conversation: string) => navigate(topicRoute(conversation)), [navigate, topicRoute]);
  const openStream = useCallback(() => navigate(streamRoute), [navigate, streamRoute]);
  const createTopic = async (title: string) => {
    const topic = await controller.createTopic(title, scope);
    if (topic === undefined) return false;
    navigate(conversationPage(topic.id, scopeOfTopic(topic, scope)));
    return true;
  };
  const send = useCallback(
    (message: string, attachments: readonly string[] = [], quotedMessage?: string, destination?: ReviewedStreamDestination, id?: string, brainChoice?: BrainChoice | null) =>
      controller.send(message, attachments, quotedMessage, conversationId, scope, destination, id, undefined, brainChoice),
    [controller, conversationId, scope],
  );
  const sendFromFlows = useCallback(
    (message: string, attachments: readonly string[] = [], quotedMessage?: string, destination?: ReviewedStreamDestination, id?: string, brainChoice?: BrainChoice | null) =>
      controller.send(message, attachments, quotedMessage, conversationId, scope, destination, id, { flow: flowId ?? null }, brainChoice),
    [controller, conversationId, flowId, scope],
  );
  const previewStream = useCallback((request: StreamPreviewRequest, signal?: AbortSignal) => controller.previewStream(request, signal), [controller]);
  const stop = useCallback((conversation?: string) => void controller.interrupt(conversation), [controller]);
  const held = useMemo(() => ({
    cancel: (conversation: string) => void controller.interrupt(conversation),
    retry: (conversation: string, choice: BrainChoice) => void controller.retryWaiting(conversation, choice),
  }), [controller]);
  const cardActions = useMemo(
    () => ({
      stop: (ticket: number) => controller.stopTicket(ticket),
      answer: (key: string, verdict: Verdict) => void controller.answer(key, verdict),
      start: (keys: readonly string[], fingerprints?: Readonly<Record<string, string>>) => void controller.startChains(keys, fingerprints),
      choose: (key: string, change: ChoiceChange) => void controller.chooseChain(key, change),
      answerApproval: (key: string, approved: boolean, comment: string) => void controller.answerApproval(key, approved, comment),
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
      const topic = result.value.conversation;
      navigate(conversationPage(topic.id, scopeOfTopic(topic, workbenchScope(workRepository))));
      return true;
    } finally {
      rearrangeInFlight.current = false;
      setRearranging(false);
    }
  }, [navigate, showToast, workRepository]);
  const ticketHref = useCallback((ticket: number) => pagePath({ view: "ticket", ticket }), []);
  const openFromHistory = useCallback(
    (ticket: number) => {
      openAddress({ route: { view: "ticket", ticket } }, { origin: "history" });
    },
    [openAddress],
  );
  const openLinked = useCallback((ticket: number) =>
    openAddress({ route: { view: "ticket", ticket } }, { origin }), [openAddress, origin]);
  const legacySchedules = route.view === "schedules" ? ("proposal" in route ? route.proposal : "") : undefined;
  useEffect(() => {
    if (legacySchedules === undefined) return;
    if (legacySchedules === "") {
      navigate({ view: "flows", filter: "triggers" }, true);
      return;
    }
    let active = true;
    void import("./hub/flow-api.js").then(({ flowApi }) => flowApi.legacyProposal(legacySchedules)).then((answer) => {
      if (active) navigate(answer.ok ? { view: "flows", flow: answer.value.flow } : { view: "flows", filter: "triggers" }, true);
    }, () => {
      if (active) navigate({ view: "flows", filter: "triggers" }, true);
    });
    return () => { active = false; };
  }, [legacySchedules, navigate]);
  const backRoute: PageRoute = origin === "history" ? { view: "settings", section: "history" } : destinationOf(origin);
  const backFromTicket = () => desktop ? navigate(backRoute) : backOnPhone(backRoute, true);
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
      message: (ticket, message, attachments, id) => controller.messageTicket(ticket, message, attachments, id),
      review: (ticket, decision, review) => controller.reviewDecision(ticket, decision, review),
      decideAdoption: (ticket, plan, decision) => controller.decideAdoption(ticket, plan, decision),
      reassignOptions: (ticket) => controller.reassignOptions(ticket),
      retry: (ticket) => void controller.retryTicket(ticket),
      loadOlder: () => void controller.loadOlderWork(),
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
      updatePrograms: (request) => controller.updatePrograms(request),
      setProgramAutoUpdate: (change) => controller.setProgramAutoUpdate(change),
      setMachineStorage: (name, storage) => controller.setMachineStorage(name, storage),
      setMachineAllowance: (name, change) => controller.setMachineAllowance(name, change),
      setMachineLoad: (limits) => controller.setMachineLoad(limits),
      setTodoReminders: (settings) => controller.setTodoReminders(settings),
      setPushCategories: (change) => controller.setPushCategories(change),
      setTickTickSync: (enabled) => controller.setTickTickSync(enabled),
      setBrainDefault: (choice) => controller.setBrainDefault(choice),
      setHiddenLevels: (change) => controller.setHiddenLevels(change),
      setOrder: (role, order) => controller.setOrder(role, order),
      setAccount: (repository, account) => controller.setAccount(repository, account),
      setPinned: (repository, pinned) => controller.setPinned(repository, pinned),
      setAlias: (repository, alias) => controller.setAlias(repository, alias),
      setContributor: (repository, contributor) => controller.setContributor(repository, contributor),
      setTable: (table) => controller.setTable(table),
      setAppearance: chooseAppearance,
      clearCache: async () => {
        const cleared = await cache.clear().then(() => true, () => false);
        showToast(text(cleared ? "cache.cleared" : "cache.clearFailed"), cleared ? "success" : "error");
        return cleared;
      },
      notify: (message, tone) => showToast(message, tone),
    }),
    [cache, controller, showToast, chooseAppearance],
  );
  const known = useMemo(() => new Map(page.tickets.open.map((ticket) => [ticket.id, ticket])), [page.tickets.open]);

  const { linked, model } = page.brain;
  const phoneSettingsDetail = !desktop && section !== null && settingsDetail !== undefined && settingsTitle !== null;
  const settingsBack = section === null ? null : phoneSettingsDetail ? section : fromSettingsIndex ? "index" : null;
  const backTarget: PageRoute = settingsBack === null ? { view: "more" } : settingsRoute(settingsBack === "index" ? null : settingsBack);
  const backLabel = settingsBack === null ? text("navigation.backToMore")
    : text("settings.backTo", { name: text(settingsBack === "index" ? "navigation.settings" : `settings.section.${settingsBack}`) });
  const backToMore = !desktop && (section !== null || inFlows || route.view === "remote") ? (
    <a className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button top-back" href={pagePath(backTarget)}
      aria-label={backLabel} title={backLabel}
      onClick={(event) => followLink(event, () => backOnPhone(backTarget))}><Icon name="back" /></a>
  ) : undefined;
  const inSettings = route.view === "settings" && !phoneSettingsIndex;
  const remoteReturn = peer === undefined ? null : <a className="ui-button ui-button-variant-outline ui-button-size-sm remote-return" href="/remote" aria-label={text("remote.back")} title={peer}><Icon name="screen" /><span className="ui-text-truncate">{peer}</span><span>{text("remote.back")}</span></a>;
  const newMemory = section === "memory" ? (
    <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" onClick={openAdding}>
      <Icon name="plus" />
      {text("memory.new")}
    </button>
  ) : null;

  return (
    <PageFrame
      view={inMore ? "more" : viewOf(route, origin)}
      desktop={desktop}
      onClick={linkedClick}
      fill={inConversation || inTransfer || inWorkbench || inFlows || inSettings || route.view === "todos"}
      bare={desktop && inSettings}
      hideHeader={!desktop && (inConversation || (inTransfer && transferAvailable === true))}
      back={desktop && inSettings ? undefined : back ?? backToMore}
      heading={!desktop && section !== null ? (phoneSettingsDetail ? settingsTitle : null) ?? text(`settings.section.${section}`) : undefined}
      actions={newMemory === null && remoteReturn === null ? undefined : <>{remoteReturn}{newMemory}</>}
    >
      {inConversation || inTransfer ? (
        <ConversationView brain={page.settings?.brain}
          mediaOpen={mediaOpen}
          waiting={page.waiting} tickets={page.tickets.open} stopTicket={cardActions.stop} startChains={(keys, fingerprints) => void controller.startChains(keys, fingerprints)} answerHold={cardActions.answer}
          conversation={conversationId}
          focusEntry={focusEntry}
          scope={scope}
          state={currentTopic}
          stream={inStream && page.streamKey === topicScopeKey(scope) ? page.stream : null}
          list={page.list}
          status={page.status}
          showBrainStatus={!desktop}
          linked={linked}
          model={model}
          hrefOf={conversationHref}
          open={openConversation}
          streamHref={pagePath(streamRoute)}
          openStream={openStream}
          phoneHeaderAction={remoteReturn}
          transferContent={inTransfer ? (transferAvailable ? <TransferView phone={!desktop} headerAction={remoteReturn} /> : <div className="page"><p className="empty">{transferAvailable === false ? text("transfer.unavailable") : null}</p></div>) : undefined}
          browser={{ visible, markRead: controller.markRead, prefetch: (topic) => void controller.prefetchTopic(topic), openTransfer: () => changePage({ view: "transfer" }), phone: !desktop, listOnly: topicListOnly, listHref: pagePath(listRoute), backToList: () => backOnPhone(listRoute), create: createTopic,
            repositoryLabel: (repository) => projectLabel(repository, workProjects),
            projects: workProjects, selected: codeSelection, projectHref, choose: selectProject, pin: pinProject,
            sidebar, order: (ids) => controller.setSidebarOrder(ids), creations: projectCreations }}
          send={send}
          previewStream={previewStream}
          stop={stop}
          held={held}
          topicActions={topicActions}
          loadOlder={controller.loadOlder} tool={page.tool} openTool={controller.openTool}
          now={now}
        />

      ) : inWorkbench ? (
        <>
          <CanvasWorkbench
            waitingList={waitingList}
            now={now}
            history={() => navigate({ view: "settings", section: "history" })}
            streamName={(project, stream) => {
              const declared = page.settings?.machines.flatMap((machine) => machine.report?.localProjects ?? [])
                .find((item) => item.id === project && item.declared)?.declared;
              return declared && knownWorkstreams(declared).find((item) => item.id === stream)?.name || stream;
            }}
            board={page.board} tickets={page.tickets.open} recent={page.tickets.recent}
            waiting={page.waiting}
            actions={cardActions}
            repository={workRepository}
            topics={page.list}
            topicHref={conversationHref}
            openTopic={openConversation}
            selected={selectedTicket}
            openFlow={(flow) => changePage({ view: "flows", flow })}
            openTicket={(ticket, detail) => openBoardTicket(pane, tabId, ticket.id, detail)}
            ticketHref={ticketHref}
            openLinked={openLinked}
            focus={address.card ?? null}
            focused={focusCard}
            rearrange={rearrange}
            rearranging={rearranging}
            projects={workProjects}
            selectRepository={selectProject}
          />
        </>
      ) : route.view === "flows" ? (
        <>
          <FlowsView projects={workProjects} selected={flowRepository} localProjects={page.settings?.localProjects ?? []} machines={page.settings?.machines ?? []}
            awaiting={awaitingFlows} flow={flowId} selectFlow={selectFlow} triggersOnly={route.view === "flows" && "filter" in route} selectProject={chooseFlowProject} followLinkedProject={explicitProject === undefined} topicChanged={setFlowTopic} update={page.flowsChanged} connections={page.connections}
            conversation={flowTopic === null ? null : <ConversationView key={flowTopic} brain={page.settings?.brain}
              phone={!desktop}
              mediaOpen={mediaOpen}
              waiting={page.waiting} tickets={page.tickets.open} stopTicket={cardActions.stop} startChains={(keys, fingerprints) => void controller.startChains(keys, fingerprints)} answerHold={cardActions.answer}
              conversation={conversationId} scope={scope} state={currentTopic} stream={null}
              list={page.list} status={page.status} showBrainStatus={!desktop} linked={linked} model={model}
              hrefOf={conversationHref} open={openConversation} streamHref={pagePath(streamRoute)} openStream={openStream}
              send={sendFromFlows} previewStream={previewStream} stop={stop} held={held} topicActions={topicActions} loadOlder={controller.loadOlder} tool={page.tool} openTool={controller.openTool} now={now}
            />} />
        </>
      ) : route.view === "remote" ? (
        <RemoteView peers={page.peers ?? []} online={page.status === "open"} />
      ) : route.view === "todos" ? (
        <TodosView selection={"selection" in route ? route.selection : "today"} focused={"todo" in route ? route.todo : undefined}
          navigate={navigate} topicRoute={topicRoute} online={page.status === "open"} update={page.todosChanged} now={now} />
      ) : route.view === "ticket" ? (
        <TicketView detail={detail} known={known} actions={ticketActions} origin={origin} popup={popup} backLabel={desktop ? undefined : text("navigation.back")}
          backHref={pagePath(backRoute)} back={backFromTicket} ticketHref={ticketHref} openTicket={openLinked} openApproval={openApproval} now={now} />
      ) : inMore || phoneSettingsIndex ? (
        <MoreView navigate={navigate} settings={page.settings} memoryCount={settingsCounts.memory} peers={page.peers ?? []} settingsOnly={phoneSettingsIndex}
          allowance={<AllowanceDetails report={page.allowance} now={now} refresh={() => void controller.refreshAllowance()} />}
          status={<HubStatus status={page.status} linked={linked} model={model} />} />
      ) : route.view === "settings" ? (
        <SettingsView
          phone={!desktop}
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
          allowance={<AllowanceDetails report={page.allowance} now={now} refresh={() => void controller.refreshAllowance()} />}
          section={section}
          detail={settingsDetail}
          close={desktop ? back : undefined}
          pageActions={desktop && (newMemory !== null || remoteReturn !== null) ? <>{remoteReturn}{newMemory}</> : undefined}
          titleChanged={setSettingsTitle}
          push={pushEnabled ? push : "hidden"}
          togglePush={togglePush}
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
      {inConversation ? <>
        <NewRepositoryDialog open={repositoryDialog} close={() => setRepositoryDialog(false)} actions={projectActions} done={openCreated} />
        <NewLocalProjectDialog open={localDialog} close={() => setLocalDialog(false)} actions={projectActions} machines={page.settings?.machines ?? []} projects={page.settings?.localProjects ?? []} done={openCreated} ticketHref={ticketHref} openTicket={openLinked} />
      </> : null}
    </PageFrame>
  );
}
