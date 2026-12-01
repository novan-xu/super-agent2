import type { Conversation } from "@super-agent2/protocol";
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { activeTab, defaultPages, editTab, freshWorkspace, locateTab, openTab, readWorkspace, restoreAddress, selectTab, writeWorkspace, type Workspace } from "../live/workspace.js";
import { type CanvasTicket, openCanvasTicket, syncFromPane, togglePaneLink } from "../live/workspace-links.js";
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

export function useNavigation(topics: readonly Conversation[]) {
  const liveTopics = useRef(topics);
  liveTopics.current = topics;
  const desktop = useSyncExternalStore(listenSize, isDesktop, () => false);
  const [key] = useState(() => remoteName() === undefined ? "" : `:${remoteName()}`);
  const [phone, setPhone] = useState<{ address: Address; origin?: TicketOrigin | undefined }>(() => ({ address: browserAddress() }));
  const [workspace, setWorkspace] = useState(() => {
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
    const tab = activeTab(next);
    writeAddress(tab?.address ?? home, mode, { tab: tab?.id ?? null, pane: next.focused });
  }, [key]);

  useLayoutEffect(() => {
    const tab = activeTab(current.current);
    if (desktop) {
      writeWorkspace(key, current.current, storageOf());
      writeAddress(tab?.address ?? home, "replace", { tab: tab?.id ?? null, pane: current.current.focused });
    }
    const changed = () => {
      const address = browserAddress();
      if (!desktop) {
        setPhone((previous) => addressPath(previous.address) === addressPath(address) ? previous : { address, origin: previous.origin });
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
      const active = activeTab(current.current);
      writeAddress(active?.address ?? home, "replace", { tab: active?.id ?? null, pane: current.current.focused });
    };
    if (!desktop) changed();
    window.addEventListener("popstate", changed);
    return () => window.removeEventListener("popstate", changed);
  }, [apply, desktop, key]);

  const previousDesktop = useRef(desktop);
  useLayoutEffect(() => {
    if (desktop && !previousDesktop.current && phone.address.route.view !== "home") apply((state) => restoreAddress(state, phone.address), "replace");
    previousDesktop.current = desktop;
  }, [apply, desktop, phone.address]);

  const open = useCallback((requested: Address, options: { pane?: number; replaceTab?: string; replace?: boolean; origin?: TicketOrigin } = {}) => {
    const address = { ...requested, route: namedPage(requested.route) };
    if (!desktop) {
      writeAddress(address, options.replace ? "replace" : "push");
      setPhone((previous) => ({ address, origin: options.origin ?? previous.origin }));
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
  return { desktop, phone, workspace, apply, open, select, toggleLink, clearTopicPicker, openBoardTicket };
}
