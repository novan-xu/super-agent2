import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { activeTab, defaultPages, editTab, freshWorkspace, locateTab, openTab, readWorkspace, restoreAddress, writeWorkspace, type Workspace } from "../live/workspace.js";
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

export function useNavigation() {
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
        return restoreAddress(workspace, address, entry.tab);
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
      if (options.replaceTab !== undefined) {
        if (locateTab(state, options.replaceTab) < 0) return state;
        return editTab(state, options.replaceTab, (tab) => ({ ...tab, address, title: undefined }));
      }
      return openTab(state, options.pane ?? state.focused, address, options.origin);
    }, options.replace ? "replace" : "push");
  }, [apply, desktop]);
  return { desktop, phone, workspace, apply, open };
}
