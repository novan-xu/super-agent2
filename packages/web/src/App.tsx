import { text } from "@super-agent2/catalog";
import { isLocalProjectId, remotePeerRoute, ticketProject, type ChoiceChange, type LocalProjectCreate, type PageRoute, type RepositoryProject, type PageView, type ReviewedStreamDestination, type StreamPreviewRequest, type StuckAnswer } from "@super-agent2/protocol";
import { appPath, pagePath, remoteName } from "./parts/app-path.js";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type Failure, flowApi, hubApi } from "./hub/api.js";
import { PageController } from "./hub/controller.js";
import { browserPush } from "./hub/browser-push.js";
import { PushController } from "./hub/push.js";
import { browserSocket } from "./hub/socket.js";
import { destinationOfMessage } from "./live/address.js";
import { emptyFeatures, FeatureContext, featureEnabled, transferEnabled } from "./live/features.js";
import { initialPage, type PageState } from "./live/page.js";
import { codeScope, conversationRepositories, dailyScope, scopeOfTopic, topicScopeKey, workbenchScope } from "./live/topic-scope.js";
import { initialPushFacts, pushPhase } from "./live/push.js";
import type { Verdict } from "./live/waiting.js";
import { Icon } from "./parts/icons.js";
import { AllowanceDetails, AllowanceRings } from "./parts/Allowance.js";
import { addressOf, addressPath, conversationPage, type Address, type Navigate, type TicketOrigin } from "./parts/route.js";
import { followLink, HubStatus, iconOf, workspaceDestinations, PageFrame, Shell, type Toast, titleOf as viewTitle, viewOf } from "./parts/Shell.js";
import { TicketPopup } from "./parts/TicketPopup.js";
import { DesktopWorkspace } from "./parts/Workspace.js";
import { FilePreviewPage, FilePreviewProvider } from "./parts/FilePreview.js";
import { defaultWorkspace, storageOf, useNavigation } from "./parts/useNavigation.js";
import { activeTab, closeTab, moveTab, switchLayout, type PageTab } from "./live/workspace.js";
import { ticketTitle } from "./live/workspace-links.js";
import { failureText } from "./views/HoldCard.js";
import { ConversationView } from "./views/ConversationView.js";
import { TransferView } from "./views/TransferView.js";
import { type TopicActions, titleOf as topicTitle } from "./views/TopicActions.js";
import { HistoryView } from "./views/HistoryView.js";
import { type MemoryActions, MemoryView } from "./views/MemoryView.js";
import { type TicketActions, TicketView } from "./views/TicketView.js";
import { repositoryOptions } from "./views/RepositoryFilter.js";
import { type ProjectItem, ProjectTabs } from "./views/ProjectTabs.js";
import { FlowsView } from "./views/FlowsView.js";
import { NewLocalProjectDialog, NewRepositoryDialog } from "./views/NewProjectDialogs.js";
import { CanvasWorkbench } from "./views/CanvasWorkbench.js";
import { type SettingsActions, settingsRoute, settingsSectionEnabled, SettingsView, type ToastTone } from "./views/SettingsView.js";
import { RemoteView } from "./views/RemoteView.js";
import { MoreView } from "./views/MoreView.js";
import { TodosView } from "./views/TodosView.js";
import { type Appearance, appearanceEvent, readAppearance, writeAppearance, themeKey, accentKey, chatFontKey } from "./live/appearance.js";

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

function destinationOf(view: PageView): PageRoute {
  if (view === "code" || view === "daily" || view === "conversations") return { view, conversation: null };
  if (view === "tickets") return { view };
  return { view };
}
const hrefOf = (view: PageView) => pagePath(destinationOf(view));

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

interface RoutedPageProps {
  readonly address: Address;
  readonly controller: PageController;
  readonly page: PageState;
  readonly openAddress: OpenAddress;
  readonly openBoardTicket: OpenBoardTicket;
  readonly backOnPhone: ReturnType<typeof useNavigation>["backOnPhone"];
  readonly clearTopicPicker: (tab: string) => void;
  readonly requestPicker?: boolean | undefined;
  readonly selectedTicket?: number | undefined;
  readonly pane?: number | undefined;
  readonly tabId?: string | undefined;
  readonly origin?: TicketOrigin | undefined;
  readonly desktop?: boolean;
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
  const controller = usePageController(showFailure, false);
  const page = useSyncExternalStore(controller.store.subscribe, controller.store.getState, () => initialPage);
  return <RoutedPage {...props} controller={controller} page={page} />;
}

export function App() {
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
  const controller = usePageController(showFailure, true);
  const page = useSyncExternalStore(controller.store.subscribe, controller.store.getState, () => initialPage);
  const { desktop, standalone, phone, workspace, apply, open, select, toggleLink, clearTopicPicker, openBoardTicket, openPreview, closePreview, backOnPhone, openPage, returnToWorkspace, closeTicket } = useNavigation(page.list);
  const peer = remoteName();
  const reportedFeatures = page.settings === null ? emptyFeatures : page.settings.features;
  const features = peer === undefined || reportedFeatures === undefined ? reportedFeatures
    : { ...reportedFeatures, enabled: reportedFeatures.enabled.filter((feature) => feature !== "push") };
  const pushEnabled = featureEnabled(features, "push");
  const canTransfer = transferEnabled(features);
  const [pushController] = useState(() => new PushController({ api: hubApi, browser: browserPush(), onFailure: showFailure }));
  const pushFacts = useSyncExternalStore(pushController.store.subscribe, pushController.store.getState, () => initialPushFacts);
  const togglePush = useCallback(() => void pushController.toggle(), [pushController]);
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
  const primaryTab = activeTab(workspace, 0);
  const primaryIdle = standalone || desktop && (primaryTab === undefined || primaryTab.address.preview !== undefined);
  useEffect(() => {
    if (!primaryIdle) return;
    controller.open(null);
    void controller.openTicket(null);
  }, [controller, primaryIdle]);
  const previewVisible = standalone || (desktop
    ? workspace.panes.some((_, pane) => activeTab(workspace, pane)?.address.preview !== undefined)
    : phone.address.preview !== undefined);
  useEffect(() => {
    if (previewVisible && page.settings === null && page.status === "open") void controller.loadSettings();
  }, [previewVisible, controller, page.settings, page.status]);

  const selected = desktop ? activeTab(workspace) : undefined;
  const workspaceAddress = selected?.address ?? { route: { view: "home" } } as const;
  const address = desktop && !standalone ? workspace.outside?.address ?? workspaceAddress : phone.address;
  const fullscreenPreview = standalone || !desktop ? phone.address.preview : undefined;
  const popupTitle = workspace.ticket === undefined ? undefined : knownTitle(workspace.ticket.address.route, page);
  const pageTitle = workspace.ticket !== undefined ? popupTitle ?? text("ticket.popup")
    : workspace.outside !== undefined ? viewTitle(viewOf(workspace.outside.address.route))
    : selected === undefined ? "" : selected.address.preview !== undefined ? tabTitle(selected)
    : knownTitle(selected.address.route, page) ?? tabTitle(selected);
  const title = fullscreenPreview !== undefined ? `${fullscreenPreview.file.name} · ${text("app.name")}`
    : desktop && pageTitle !== "" ? `${pageTitle} · ${text("app.name")}` : text("app.name");
  useEffect(() => { document.title = title; }, [title]);
  const hasPeers = Boolean(page.peers?.length);
  const routed = { openAddress: open, openBoardTicket, backOnPhone, clearTopicPicker, now, pushEnabled, transferAvailable: page.settings === null ? undefined : canTransfer, push: pushPhase(pushFacts), togglePush, showToast };
  const navigate: Navigate = (route) => openPage({ route });
  const contents = desktop
    ? <>
      <DesktopWorkspace workspace={workspace} title={tabTitle} icon={(tab) => iconOf(viewOf(tab.address.route))} hidden={workspace.outside !== undefined}
        layout={(mode) => apply((state) => switchLayout(state, mode), "replace")}
        reset={() => apply(defaultWorkspace)}
        resize={(mode, sizes) => apply((state) => ({ ...state, sizes: { ...state.sizes, [mode]: sizes } }), "none")}
        focus={focus}
        select={select}
        toggleLink={toggleLink}
        close={(pane, id) => apply((state) => closeTab(state, pane, id), "replace")}
        move={(id, pane, before) => apply((state) => moveTab(state, id, pane, before), "replace")}
        launcher={<div className="workspace-launcher"><span>{text("workspace.launcher")}</span><div>
          {workspaceDestinations(canTransfer).map(({ view, label, icon }) => <a className="ui-button ui-button-variant-outline ui-button-size-sm" href={hrefOf(view)} key={view}
            onClick={(event) => followLink(event, () => openPage({ route: destinationOf(view) }))}><Icon name={icon} size={15} />{label}</a>)}
        </div></div>}
        page={(pane, tab) => {
          if (tab === undefined) return null;
          if (tab.address.preview !== undefined) return <FilePreviewPage address={tab.address} files={tab.previewFiles}
            open={(files, index) => openPreview(files, index, pane, tab.id)} />;
          const props = { ...routed, address: tab.address, desktop: true, pane, tabId: tab.id,
            requestPicker: workspace.outside === undefined && workspace.ticket === undefined && workspace.topicPicker === tab.id,
            selectedTicket: tab.selectedTicket };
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
        <RoutedPage {...routed} address={address} origin={phone.origin} controller={controller} page={page} />
      </FilePreviewProvider>;

  return <FeatureContext.Provider value={features}>
    {standalone ? null : <div className="shell-host" hidden={fullscreenPreview !== undefined}>
      <Shell route={address.route} ticketFrom={phone.origin ?? "tickets"}
        navigate={navigate} destinationOf={destinationOf} hrefOf={hrefOf} fill={false}
        toast={toast}
        waiting={page.waiting.cards.length + page.list.reduce((count, topic) => count + (topic.pendingQuestions?.length ?? 0), 0)} settingsCount={page.memory.suggestions.length} hasPeers={hasPeers} peers={page.peers ?? []} hasTransfer={canTransfer}
        allowance={<AllowanceRings report={page.allowance} now={now} />}
        status={<HubStatus status={page.status} linked={page.brain.linked} model={page.brain.model} rail />} content={contents} />
    </div>}
    {!desktop || standalone || workspace.ticket === undefined ? null : <TicketPopup close={closeTicket}>
      <FilePreviewProvider open={openPreview}>
        <SecondaryPage {...routed} showFailure={showFailure} address={workspace.ticket.address} origin={workspace.ticket.origin} desktop popup />
      </FilePreviewProvider>
    </TicketPopup>}
    {fullscreenPreview === undefined ? null : <FilePreviewPage address={phone.address} files={phone.files} open={openPreview} close={closePreview} />}
  </FeatureContext.Provider>;
}

function RoutedPage({ address, controller, page, openAddress, openBoardTicket, backOnPhone, clearTopicPicker, requestPicker, selectedTicket, pane, tabId, desktop = false, popup = false, back, origin = "tickets", now, pushEnabled, transferAvailable, push, togglePush, showToast }: RoutedPageProps) {
  const { route } = address;
  const navigate = useCallback<Navigate>((next, replace) => openAddress({ route: next }, { replace, replaceTab: replace ? tabId : undefined }), [openAddress, tabId]);
  const changePage = useCallback((next: PageRoute) => openAddress({ route: next }, { replaceTab: tabId }), [openAddress, tabId]);
  const historyScroll = useRef(0);
  const [appearance, setAppearance] = useState<Appearance>(() => readAppearance(storageOf()));
  const peer = remoteName();
  const pickerOpened = useCallback(() => { if (tabId !== undefined) clearTopicPicker(tabId); }, [clearTopicPicker, tabId]);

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
  const selectWorkRepository = useCallback((repository: string | null | undefined) => changePage({ view: "tickets", repository }), [changePage]);
  const focusCard = useCallback((repository: string | null | undefined, ticket?: number) => {
    openAddress({ route: { view: "tickets", repository }, hash: address.hash }, { replace: true, replaceTab: tabId });
    if (ticket !== undefined) {
      const card = page.waiting.cards.find((entry) => entry.kind !== "hold" && entry.ticket.id === ticket);
      const known = page.tickets.open.find((entry) => entry.id === ticket) ?? (card?.kind === "stuck" ? card.ticket : undefined);
      openBoardTicket(pane, tabId, known ?? { id: ticket, repository: null, conversation: null }, true);
    }
  }, [address.hash, openAddress, openBoardTicket, page.tickets.open, page.waiting.cards, pane, tabId]);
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
    for (const row of repositories) byKey.set(row.repository.toLowerCase(), { id: row.repository, label: row.alias ?? row.repository.split("/").at(-1) ?? row.repository, pinned: false });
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
  const inFlows = route.view === "flows";
  const isTopic = route.view === "code" || route.view === "daily";
  const codeRepository = route.view === "code" ? route.repository : undefined;
  const inConversation = isTopic || route.view === "home";
  const codePage = route.view === "code" || route.view === "home";
  const inTransfer = route.view === "transfer";
  const conversationId = inFlows && flowId !== undefined ? flowTopic : isTopic ? route.conversation : null;
  useEffect(() => {
    if (desktop && inTransfer && transferAvailable === false) navigate({ view: "code", conversation: null }, true);
  }, [desktop, inTransfer, navigate, transferAvailable]);
  const topicListOnly = !desktop && inConversation && conversationId === null && (!isTopic || route.stream !== true);
  const inStream = inConversation && conversationId === null && !topicListOnly;
  const currentTopic = page.current?.id === conversationId ? page.current : null;
  const selectedTopic = currentTopic?.conversation ?? page.list.find((topic) => topic.id === conversationId);
  const preferredScope = useMemo(() => route.view === "daily" ? dailyScope
    : codeRepository === undefined ? (codePage ? codeScope : undefined) : { kind: "repository" as const, repository: codeRepository },
    [route.view, codePage, codeRepository]);
  const scope = useMemo(() => scopeOfTopic(selectedTopic, preferredScope), [selectedTopic, preferredScope]);
  useEffect(() => {
    if (!isTopic || conversationId === null || selectedTopic === undefined || preferredScope === scope) return;
    navigate(conversationPage(conversationId, scope, route.entry), true);
  }, [conversationId, isTopic, navigate, preferredScope, route, scope, selectedTopic]);
  const listRoute = useMemo(() => conversationPage(null, scope), [scope]);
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
    const locals = new Set(page.settings?.localProjects?.filter((project) => project.active).map((project) => project.id.toLowerCase()));
    return repositories.map(({ repository, label }) => {
      const key = repository.toLowerCase();
      return { id: repository, label: label === repository ? repository.split("/").at(-1) ?? repository : label, pinned: configured.get(key) === true, local: locals.has(key), fixed: locals.has(key) };
    });
  }, [page.settings, repositories]);
  const openWorkProject = useCallback((project: string) => {
    selectWorkRepository(project);
    if (!isLocalProjectId(project)) void controller.setPinned(project, true);
  }, [controller, selectWorkRepository]);
  const projectCreations = [
    { key: "repository", label: text("flows.newRepository"), open: () => setRepositoryDialog(true) },
    { key: "local", label: text("flows.newLocal"), open: () => setLocalDialog(true) },
  ];
  const selectCodeRepository = useCallback((repository: string | null | undefined) =>
    changePage(conversationPage(null, workbenchScope(repository ?? undefined))), [changePage]);
  const ticketId = route.view === "ticket" ? route.ticket : null;
  const detail = page.detail?.id === ticketId ? page.detail : null;

  useEffect(() => {
    void controller.openTicket(ticketId);
  }, [controller, ticketId]);

  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === null || event.key === themeKey || event.key === accentKey || event.key === chatFontKey) {
        setAppearance(readAppearance(storageOf()));
      }
    };
    const changedHere = () => setAppearance(readAppearance(storageOf()));
    window.addEventListener("storage", changed);
    window.addEventListener(appearanceEvent, changedHere);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener(appearanceEvent, changedHere);
    };
  }, []);

  useEffect(() => {
    if ((route.view === "more" || route.view === "settings" || route.view === "tickets" || route.view === "code" || route.view === "home" || route.view === "flows"
      || (!desktop && inTransfer)) && page.settings === null && page.status === "open") {
      void controller.loadSettings();
    }
  }, [controller, desktop, inTransfer, route.view, page.settings, page.status]);

  const inRepositories = route.view === "settings" && "section" in route && route.section === "repositories";
  const section = route.view === "settings" && "section" in route ? route.section : null;
  const settingsDetail = route.view === "settings" && "detail" in route ? route.detail : undefined;
  const [settingsTitle, setSettingsTitle] = useState<string | null>(null);
  const phoneSettingsIndex = !desktop && route.view === "settings" && section === null;
  const inMore = route.view === "more" || phoneSettingsIndex;
  useEffect(() => {
    if (phoneSettingsIndex) navigate({ view: "more" }, true);
    if (desktop && page.settings !== null && section !== null && !settingsSectionEnabled(section, page.settings)) {
      navigate({ view: "settings" }, true);
    }
  }, [desktop, navigate, page.settings, phoneSettingsIndex, section]);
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
      navigate(conversationPage(redirect.to.id, scopeOfTopic(redirect.to, preferredScope)), true);
    }
  }, [conversationId, navigate, page.topicRedirect, preferredScope]);

  const topicActions = useMemo<TopicActions>(() => ({
    rename: (source: string, title: string) => controller.renameTopic(source, title),
    archive: (source: string) => controller.archiveTopic(source),
    merge: (source: string, destination: string) => controller.mergeTopic(source, destination),
    undoMerge: (source: string, destination: string) => controller.undoTopicMerge(source, destination),
    move: (source, message, destination) => controller.moveMessage(source, message, destination),
  }), [controller]);

  const topicRoute = useCallback((conversation: string): PageRoute =>
    conversationPage(conversation, scopeOfTopic(page.list.find((topic) => topic.id === conversation), scope)), [page.list, scope]);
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
      start: (keys: readonly string[], fingerprints?: Readonly<Record<string, string>>) => void controller.startChains(keys, fingerprints),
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
    void flowApi.legacyProposal(legacySchedules).then((answer) => {
      if (active) navigate(answer.ok ? { view: "flows", flow: answer.value.flow } : { view: "flows", filter: "triggers" }, true);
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
      notify: (message, tone) => showToast(message, tone),
    }),
    [controller, showToast],
  );
  const known = useMemo(() => new Map(page.tickets.open.map((ticket) => [ticket.id, ticket])), [page.tickets.open]);

  const { linked, model } = page.brain;
  const phoneSettingsDetail = !desktop && section !== null && settingsDetail !== undefined && settingsTitle !== null;
  const backTarget: PageRoute = phoneSettingsDetail ? settingsRoute(section) : { view: "more" };
  const backLabel = phoneSettingsDetail ? text("settings.backTo", { name: text(`settings.section.${section}`) }) : text("navigation.backToMore");
  const backToMore = !desktop && (section !== null || inFlows || route.view === "remote") ? (
    <a className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button top-back" href={pagePath(backTarget)}
      aria-label={backLabel} title={backLabel}
      onClick={(event) => followLink(event, () => backOnPhone(backTarget))}><Icon name="back" /></a>
  ) : undefined;
  const inSettings = route.view === "settings" && !inMore;
  const remoteReturn = peer === undefined ? null : <a className="ui-button ui-button-variant-outline ui-button-size-sm remote-return" href="/remote" aria-label={text("remote.back")}><Icon name="screen" /><span className="ui-text-truncate">{peer}</span><span>{text("remote.back")}</span></a>;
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
      fill={inConversation || inTransfer || inWorkbench || inFlows || inSettings}
      bare={desktop && inSettings}
      back={desktop && inSettings ? undefined : back ?? backToMore}
      heading={!desktop && section !== null ? (phoneSettingsDetail ? settingsTitle : null) ?? text(`settings.section.${section}`) : undefined}
      headerTabs={inFlows ? <ProjectTabs compact projects={flowItems} daily={false} label={text("flows.tabs")} addLabel={text("flows.openProject")} filterLabel={text("flows.filterProjects")} closeLabel={(project) => text("flows.closeProject", { project })}
        creations={projectCreations}
        tickets={page.tickets.open} topics={page.list} waiting={page.waiting} selected={flowProject} select={selectFlowProject}
        pin={(project, pinned) => controller.setFlowPinned(project, pinned)} order={(projects) => controller.setFlowOrder(projects)} /> : inWorkbench ? <ProjectTabs compact projects={workProjects} creations={projectCreations} closeLabel={(repository) => text("repositories.unpinLabel", { repository })}
        tickets={page.tickets.open} topics={page.list} waiting={page.waiting} selected={workRepository} select={selectWorkRepository}
        pin={(project, pinned) => controller.setPinned(project, pinned)} order={(projects) => controller.setRepositoryOrder(projects)} /> : undefined}
      actions={newMemory === null && remoteReturn === null ? undefined : <>{remoteReturn}{newMemory}</>}
    >
      {inConversation ? (
        <ConversationView
          waiting={page.waiting} tickets={page.tickets.open} stopTicket={cardActions.stop} startChains={(keys, fingerprints) => void controller.startChains(keys, fingerprints)}
          conversation={conversationId}
          focusEntry={isTopic ? route.entry : undefined}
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
          requestPicker={requestPicker} pickerOpened={pickerOpened}
          browser={{ phone: !desktop, listOnly: topicListOnly, listHref: pagePath(listRoute), backToList: () => backOnPhone(listRoute), create: createTopic,
            repositoryLabel: (repository) => repositories.find((project) => project.repository === repository)?.label.split("/").at(-1) ?? repository.split("/").at(-1) ?? repository,
            repositories: codePage ? { options: repositories, value: codeRepository, select: selectCodeRepository } : undefined }}
          send={send}
          previewStream={previewStream}
          stop={stop}
          topicActions={topicActions}
          loadOlder={() => controller.loadOlderStream()}
          now={now}
        />
      ) : inTransfer ? (
        transferAvailable ? <TransferView /> : !desktop && transferAvailable === false ? <div className="page"><p className="empty">{text("transfer.unavailable")}</p></div> : null
      ) : inWorkbench ? (
        <>
          <CanvasWorkbench
            tickets={page.tickets.open}
            waiting={page.waiting}
            actions={cardActions}
            repository={workRepository}
            topics={page.list}
            topicHref={conversationHref}
            openTopic={openConversation}
            selected={selectedTicket}
            openTicket={(ticket, detail) => openBoardTicket(pane, tabId, ticket, detail)}
            ticketHref={ticketHref}
            openLinked={openLinked}
            focus={address.card ?? null}
            focused={focusCard}
            push={pushEnabled ? push : "hidden"}
            togglePush={togglePush}
            rearrange={rearrange}
            rearranging={rearranging}
          />
          <NewRepositoryDialog open={repositoryDialog} close={() => setRepositoryDialog(false)} actions={projectActions} done={openWorkProject} />
          <NewLocalProjectDialog open={localDialog} close={() => setLocalDialog(false)} actions={projectActions} machines={page.settings?.machines ?? []} projects={page.settings?.localProjects ?? []} done={openWorkProject} />
        </>
      ) : route.view === "flows" ? (
        <>
          <FlowsView projects={flowItems} selected={flowProject} localProjects={page.settings?.localProjects ?? []} machines={page.settings?.machines ?? []}
            flow={flowId} selectFlow={selectFlow} triggersOnly={route.view === "flows" && "filter" in route} openProject={openProject} topicChanged={setFlowTopic} update={page.flowsChanged}
            conversation={flowTopic === null ? null : <ConversationView
              waiting={page.waiting} tickets={page.tickets.open} stopTicket={cardActions.stop} startChains={(keys, fingerprints) => void controller.startChains(keys, fingerprints)}
              conversation={conversationId} scope={scope} state={currentTopic} stream={null}
              list={page.list} status={page.status} showBrainStatus={!desktop} linked={linked} model={model}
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
        <TicketView detail={detail} known={known} actions={ticketActions} origin={origin} popup={popup} backLabel={desktop ? undefined : text("navigation.back")}
          backHref={pagePath(backRoute)} back={backFromTicket} ticketHref={ticketHref} openTicket={openLinked} now={now} />
      ) : inMore ? (
        <MoreView navigate={navigate} settings={page.settings} memoryCount={settingsCounts.memory} peers={page.peers ?? []}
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
