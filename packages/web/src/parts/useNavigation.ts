import type { Conversation, PageRoute } from "@super-agent2/protocol";
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { activeTab, defaultPages, editTab, freshWorkspace, locateTab, openFileTab, openTab, readWorkspace, restoreAddress, selectTab, writeWorkspace, type Workspace } from "../live/workspace.js";
import { type CanvasTicket, openCanvasTicket, syncFromPane, togglePaneLink } from "../live/workspace-links.js";
import { type ViewFile, previewFiles } from "../live/file-preview.js";
import { remoteName } from "./app-path.js";
import { type Address, type TicketOrigin, addressPath, browserAddress, namedPage, workspaceEntry } from "./route.js";

const desktopQuery = "(min-width: 768px)";
const isDesktop = () => window.matchMedia(desktopQuery).matches;
function listenSize(change: () => void) {
  const query = window.matchMedia(desktopQuery);
  query.addEventListener?.("change", change);
  return () => query.removeEventListener?.("change", change);
}

export function storageOf(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

type Update = (workspace: Workspace) => Workspace;
type HistoryMode = "push" | "replace" | "none";
interface BrowserEntry {
  readonly tab: string | null;
  readonly pane: number;
  readonly files?: readonly ViewFile[] | undefined;
  readonly fromPage?: true;
  readonly from?: string | undefined;
  readonly origin?: TicketOrigin | undefined;
}
interface PhonePage {
  readonly address: Address;
  readonly origin?: TicketOrigin | undefined;
  readonly files?: readonly ViewFile[] | undefined;
}
const home: Address = { route: { view: "home" } };

function browserEntry(): Partial<BrowserEntry> {
  const entry = history.state?.superAgentPane;
  return typeof entry === "object" && entry !== null ? entry : {};
}

function writeAddress(address: Address, mode: HistoryMode, entry?: BrowserEntry): void {
  if (mode === "none") return;
  const path = addressPath(address);
  const same = path === location.pathname + location.search + location.hash;
  const previous = browserEntry();
  if (same && previous.tab === entry?.tab && previous.pane === entry?.pane) return;
  if (mode === "replace") history.replaceState({ superAgentPane: entry }, "", path);
  else history.pushState({ superAgentPane: entry }, "", path);
}

function writeDesktopAddress(workspace: Workspace, mode: HistoryMode): void {
  const tab = activeTab(workspace);
  writeAddress(tab?.address ?? home, mode, { tab: tab?.id ?? null, pane: workspace.focused, files: tab?.previewFiles });
}

function phonePage(address: Address): PhonePage {
  const entry = browserEntry();
  return { address, origin: entry.origin, files: address.preview === undefined ? undefined : previewFiles(address.preview.file, entry.files) };
}

export function useNavigation(topics: readonly Conversation[]) {
  const liveTopics = useRef(topics);
  liveTopics.current = topics;
  const desktop = useSyncExternalStore(listenSize, isDesktop, () => false);
  const [key] = useState(() => remoteName() === undefined ? "" : `:${remoteName()}`);
  const [phone, setPhone] = useState<PhonePage>(() => phonePage(browserAddress()));
  const [standalone] = useState(phone.address.preview?.standalone === true);
  const [workspace, setWorkspace] = useState(() => {
    if (standalone) return freshWorkspace();
    const stored = readWorkspace(key, storageOf());
    const entry = workspaceEntry(new URL(window.location.href));
    if (stored === undefined) return freshWorkspace(entry === undefined ? phone.address : undefined);
    if (!desktop) return stored;
    if (browserEntry().tab === undefined) {
      if (entry === "home") return stored;
      if (entry === "workbench") return defaultPages(stored);
    }
    return restoreAddress(stored, phone.address);
  });
  const current = useRef(workspace);
  const apply = useCallback((update: Update, mode: HistoryMode = "push") => {
    const next = update(current.current);
    if (next === current.current) return;
    current.current = next;
    setWorkspace(next);
    writeWorkspace(key, next, storageOf());
    writeDesktopAddress(next, mode);
  }, [key]);

  useLayoutEffect(() => {
    if (standalone) return;
    if (desktop) {
      writeWorkspace(key, current.current, storageOf());
      writeDesktopAddress(current.current, "replace");
    }
    const changed = () => {
      const address = browserAddress();
      if (!desktop) {
        setPhone((previous) => addressPath(previous.address) === addressPath(address) ? previous : phonePage(address));
        if (addressPath(address) !== location.pathname + location.search + location.hash) writeAddress(address, "replace");
        return;
      }
      const entry = browserEntry();
      apply((workspace) => {
        if (entry.tab === null && typeof entry.pane === "number" && workspace.panes[entry.pane]?.active === null) {
          return { ...workspace, focused: entry.pane };
        }
        const next = restoreAddress(workspace, address, entry.tab);
        return syncFromPane(next, next.focused, liveTopics.current);
      }, "none");
      writeDesktopAddress(current.current, "replace");
    };
    if (!desktop) changed();
    window.addEventListener("popstate", changed);
    return () => window.removeEventListener("popstate", changed);
  }, [apply, desktop, key, standalone]);

  const previousDesktop = useRef(desktop);
  useLayoutEffect(() => {
    if (!standalone && desktop && !previousDesktop.current && (phone.address.route.view !== "home" || phone.address.preview !== undefined)) {
      apply((state) => {
        const next = restoreAddress(state, phone.address);
        const tab = activeTab(next);
        return tab === undefined || phone.files === undefined ? next : editTab(next, tab.id, (entry) => ({ ...entry, previewFiles: phone.files }));
      }, "replace");
    }
    previousDesktop.current = desktop;
  }, [apply, desktop, phone.address, phone.files, standalone]);

  const open = useCallback((requested: Address, options: { pane?: number; replaceTab?: string; replace?: boolean; origin?: TicketOrigin } = {}) => {
    const address = { ...requested, route: namedPage(requested.route) };
    if (!desktop) {
      const previous = browserAddress();
      const entry = browserEntry();
      const from = options.replace ? entry.from : addressPath(previous);
      const origin = address.route.view === "ticket" ? options.origin ?? (previous.route.view === "ticket" ? entry.origin : undefined) : undefined;
      if (addressPath(address) === addressPath(previous) && origin === entry.origin) return;
      writeAddress(address, options.replace ? "replace" : "push", { tab: null, pane: 0, from, origin });
      setPhone({ address, origin });
      return;
    }
    apply((state) => {
      const index = options.replaceTab === undefined ? options.pane ?? state.focused : locateTab(state, options.replaceTab);
      if (index < 0) return state;
      const next = options.replaceTab === undefined ? openTab(state, index, address, options.origin)
        : editTab(state, options.replaceTab, (tab) => ({
          ...tab, address, title: undefined, selectedTicket: addressPath(tab.address) === addressPath(address) ? tab.selectedTicket : undefined,
        }));
      return options.replace ? next : syncFromPane(next, index, liveTopics.current);
    }, options.replace ? "replace" : "push");
  }, [apply, desktop]);
  const backOnPhone = useCallback((fallback: PageRoute, returnToSource = false) => {
    const from = browserEntry().from;
    if (from !== undefined && (returnToSource || from === addressPath({ route: fallback }))) history.back();
    else open({ route: fallback }, { replace: true });
  }, [open]);
  const select = useCallback((pane: number, id: string) => {
    apply((state) => syncFromPane(selectTab(state, pane, id), pane, liveTopics.current));
  }, [apply]);
  const toggleLink = useCallback((pane: number) => {
    apply((state) => togglePaneLink(state, pane, liveTopics.current), "replace");
  }, [apply]);
  const clearTopicPicker = useCallback((tab: string) => {
    apply((state) => state.topicPicker === tab ? { ...state, topicPicker: undefined } : state, "none");
  }, [apply]);
  const openBoardTicket = useCallback((pane: number | undefined, tab: string | undefined, ticket: CanvasTicket, detail: boolean) => {
    if (pane === undefined || tab === undefined) {
      if (detail) open({ route: { view: "ticket", ticket: ticket.id } }, { origin: "tickets" });
      return;
    }
    apply((state) => openCanvasTicket(state, pane, tab, ticket, liveTopics.current, detail));
  }, [apply, open]);
  const openPreview = useCallback((files: readonly ViewFile[], index: number, pane?: number, update?: string) => {
    const file = files[index];
    if (file === undefined) return;
    if (desktop && !standalone) {
      apply((state) => openFileTab(state, pane ?? state.focused, files, index, update), update === undefined ? "push" : "replace");
      return;
    }
    const address: Address = { ...phone.address, preview: { file, ...(standalone ? { standalone: true } : {}) } };
    const paging = phone.address.preview !== undefined;
    const fromPage = !standalone && (!paging || browserEntry().fromPage) ? true : undefined;
    writeAddress(address, paging ? "replace" : "push", { tab: null, pane: 0, files, origin: phone.origin, ...(fromPage === undefined ? {} : { fromPage }) });
    setPhone({ address, files, origin: phone.origin });
  }, [apply, desktop, phone, standalone]);
  const closePreview = useCallback(() => {
    const address = { ...phone.address, preview: undefined };
    if (standalone) window.location.replace(addressPath(address));
    else if (browserEntry().fromPage) history.back();
    else open(address, { replace: true });
  }, [open, phone.address, standalone]);
  return { desktop, standalone, phone, workspace, apply, open, select, toggleLink, clearTopicPicker, openBoardTicket, openPreview, closePreview, backOnPhone };
}
