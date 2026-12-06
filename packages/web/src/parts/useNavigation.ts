import { kindOf } from "@super-agent2/catalog";
import type { Conversation, PageRoute } from "@super-agent2/protocol";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { activeTab, freshWorkspace, isWorkspacePage, openFileTab, readWorkspace, restoreAddress, writeWorkspace, type Workspace } from "../live/workspace.js";
import { type CanvasTicket, followProject, openCanvasTicket, type Project, showPage, syncFromPane } from "../live/workspace-links.js";
import { isMedia, type MediaView, mediaView, type ViewFile, previewFiles } from "../live/file-preview.js";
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
  readonly preset?: Workspace["preset"];
  readonly files?: readonly ViewFile[] | undefined;
  readonly background?: Address | undefined;
  readonly ticketBack?: true | undefined;
  readonly fromPage?: true;
  readonly from?: string | undefined;
  readonly origin?: TicketOrigin | undefined;
}
interface PhonePage {
  readonly address: Address;
  readonly from?: string | undefined;
  readonly origin?: TicketOrigin | undefined;
  readonly files?: readonly ViewFile[] | undefined;
}
const home: Address = { route: { view: "home" } };

function browserEntry(): Partial<BrowserEntry> {
  const entry = history.state?.superAgentPane;
  return typeof entry === "object" && entry !== null ? entry : {};
}

function mediaEntry(): MediaView | undefined {
  return mediaView(history.state?.superAgentMedia);
}

function writeAddress(address: Address, mode: HistoryMode, entry?: BrowserEntry): void {
  if (mode === "none") return;
  const path = addressPath(address);
  const same = path === location.pathname + location.search + location.hash;
  const previous = browserEntry();
  if (same && JSON.stringify(previous) === JSON.stringify(entry)) return;
  const media = same ? mediaEntry() : undefined;
  if (mode === "replace" || same) history.replaceState(media === undefined ? { superAgentPane: entry } : { superAgentPane: entry, superAgentMedia: media }, "", path);
  else history.pushState({ superAgentPane: entry }, "", path);
}

function focusedAddress(workspace: Workspace): Address {
  return workspace.outside?.address ?? activeTab(workspace)?.address ?? home;
}

function writeDesktopAddress(workspace: Workspace, mode: HistoryMode): void {
  const tab = activeTab(workspace);
  const ticketBack = workspace.ticket !== undefined
    && (mode === "push" || browserEntry().ticketBack === true) ? true : undefined;
  writeAddress(workspace.ticket?.address ?? focusedAddress(workspace), mode, {
    tab: tab?.id ?? null, preset: workspace.preset, files: tab?.previewFiles, origin: workspace.ticket?.origin,
    background: workspace.ticket === undefined ? undefined : focusedAddress(workspace), ticketBack,
  });
}

function restoreEntry(workspace: Workspace, address: Address, entry: Partial<BrowserEntry>): Workspace {
  const { preset, background, origin, files } = entry;
  const base = { ...workspace, outside: undefined, ticket: undefined };
  const restored = preset === "tickets" || preset === "todos" || preset === "flows"
    ? showPage(base, base[preset].address) : base;
  if (address.route.view === "ticket" && address.preview === undefined) {
    return restoreAddress(background === undefined ? restored : restoreAddress(restored, background), address, origin);
  }
  if (address.preview !== undefined) {
    const file = address.preview.file;
    const group = previewFiles(file, files ?? restored.previews.find((tab) => tab.id === file.url)?.previewFiles);
    const source = { route: address.route };
    const background = preset === undefined && isWorkspacePage(source) ? restoreAddress(restored, source) : restored;
    return openFileTab(background, address.route, group, group.findIndex((item) => item.url === file.url));
  }
  return restoreAddress(restored, address);
}

function phonePage(address: Address): PhonePage {
  const entry = browserEntry();
  return { address, from: entry.from, origin: entry.origin, files: address.preview === undefined ? undefined : previewFiles(address.preview.file, entry.files) };
}

export function useNavigation(topics: readonly Conversation[]) {
  const liveTopics = useRef(topics);
  liveTopics.current = topics;
  const desktop = useSyncExternalStore(listenSize, isDesktop, () => false);
  const [key] = useState(() => remoteName() === undefined ? "" : `:${remoteName()}`);
  const [phone, setPhone] = useState<PhonePage>(() => phonePage(browserAddress()));
  const [standalone] = useState(phone.address.preview?.standalone === true);
  const [media, setMedia] = useState(() => standalone ? undefined : mediaEntry());
  const [workspace, setWorkspace] = useState(() => {
    if (standalone) return freshWorkspace();
    const stored = readWorkspace(key, storageOf());
    const entry = phone.address.preview === undefined ? workspaceEntry(new URL(window.location.href)) : undefined;
    if (!desktop) return stored ?? freshWorkspace();
    if (stored === undefined && entry !== undefined) return freshWorkspace();
    const settled = (restored: Workspace) => restored.outside === undefined && restored.ticket === undefined ? syncFromPane(restored, restored.focused) : restored;
    if (stored === undefined) return settled(restoreEntry(freshWorkspace(), phone.address, browserEntry()));
    if (browserEntry().tab === undefined) {
      if (entry === "home") return stored;
      if (entry === "workbench") return showPage(stored, { route: { view: "tickets" } });
    }
    return settled(restoreEntry(stored, phone.address, browserEntry()));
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

  const previousDesktop = useRef(desktop);
  useLayoutEffect(() => {
    if (standalone) return;
    if (desktop) {
      writeWorkspace(key, current.current, storageOf());
      if (previousDesktop.current) writeDesktopAddress(current.current, "replace");
    }
    const changed = () => {
      const address = browserAddress();
      if (!desktop) {
        setPhone((previous) => addressPath(previous.address) === addressPath(address) ? previous : phonePage(address));
        if (addressPath(address) !== location.pathname + location.search + location.hash) writeAddress(address, "replace");
        return;
      }
      apply((workspace) => {
        const restored = restoreEntry(workspace, address, browserEntry());
        const plainWorkspace = restored.outside === undefined && restored.ticket === undefined;
        return plainWorkspace ? syncFromPane(restored, restored.focused) : restored;
      }, "none");
      writeDesktopAddress(current.current, "replace");
    };
    if (!desktop) changed();
    window.addEventListener("popstate", changed);
    return () => window.removeEventListener("popstate", changed);
  }, [apply, desktop, key, standalone]);

  useLayoutEffect(() => {
    if (!standalone && desktop && !previousDesktop.current) {
      apply((state) => restoreEntry(state, phone.address, browserEntry()), "replace");
    }
    previousDesktop.current = desktop;
  }, [apply, desktop, phone.address, standalone]);

  useEffect(() => {
    if (standalone) return;
    const sync = () => setMedia(mediaEntry());
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [standalone]);
  const showMedia = useCallback((view: MediaView) => {
    const state: Record<string, unknown> = typeof history.state === "object" && history.state !== null ? history.state : {};
    const entry = { ...state, superAgentMedia: view };
    if (mediaEntry() === undefined) history.pushState(entry, "");
    else history.replaceState(entry, "");
    setMedia(view);
  }, []);
  const closeMedia = useCallback(() => {
    if (mediaEntry() !== undefined) history.back();
    else setMedia(undefined);
  }, []);

  const open = useCallback((requested: Address, options: { replace?: boolean; origin?: TicketOrigin } = {}) => {
    setMedia(undefined);
    const address = { ...requested, route: namedPage(requested.route) };
    if (!desktop) {
      const previous = browserAddress();
      const entry = browserEntry();
      const from = options.replace ? entry.from : addressPath(previous);
      const origin = address.route.view === "ticket" ? options.origin ?? (previous.route.view === "ticket" ? entry.origin : undefined) : undefined;
      if (addressPath(address) === addressPath(previous) && origin === entry.origin) return;
      writeAddress(address, options.replace ? "replace" : "push", { tab: null, from, origin });
      setPhone({ address, from, origin });
      return;
    }
    apply((state) => {
      const next = restoreAddress(state, address, options.origin);
      return isWorkspacePage(address) ? syncFromPane(next, next.focused) : next;
    }, options.replace || current.current.ticket !== undefined && address.route.view === "ticket" && address.preview === undefined ? "replace" : "push");
  }, [apply, desktop]);
  const openPage = useCallback((address: Address) => {
    if (!desktop || !isWorkspacePage(address)) {
      open(address);
      return;
    }
    apply((state) => showPage(state, address));
  }, [apply, desktop, open]);
  const shareProject = useCallback((project: Project) => {
    apply((state) => followProject(state, project), desktop ? "replace" : "none");
  }, [apply, desktop]);
  const returnToWorkspace = useCallback(() => {
    apply((state) => ({ ...state, outside: undefined, ticket: undefined }));
  }, [apply]);
  const closeTicket = useCallback(() => {
    if (browserEntry().ticketBack) history.back();
    else apply((state) => ({ ...state, ticket: undefined }), "replace");
  }, [apply]);
  const backOnPhone = useCallback((fallback: PageRoute, returnToSource = false) => {
    const from = browserEntry().from;
    if (from !== undefined && (returnToSource || from === addressPath({ route: fallback }))) history.back();
    else open({ route: fallback }, { replace: true });
  }, [open]);
  const openBoardTicket = useCallback((pane: number | undefined, tab: string | undefined, ticket: CanvasTicket, detail: boolean) => {
    if (pane === undefined || tab === undefined) {
      if (detail) open({ route: { view: "ticket", ticket: ticket.id } }, { origin: "tickets" });
      return;
    }
    const selected = openCanvasTicket(current.current, pane, tab, ticket, liveTopics.current, detail);
    if (detail && selected.ticket !== undefined) writeDesktopAddress({ ...selected, ticket: undefined }, "replace");
    apply(() => selected, detail ? "push" : "replace");
  }, [apply, open]);
  const openPreview = useCallback((files: readonly ViewFile[], index: number, pane?: number, update?: string) => {
    const file = files[index];
    if (file === undefined) return;
    if (!standalone && isMedia(file)) {
      const gallery = files.filter(isMedia);
      showMedia({ files: gallery, index: gallery.indexOf(file) });
      return;
    }
    const group = standalone ? files : files.filter((item) => !isMedia(item));
    if (desktop && !standalone) {
      apply((state) => {
        const source = pane === undefined ? state.ticket?.address ?? focusedAddress(state) : activeTab(state, pane)?.address;
        if (source === undefined) return state;
        return openFileTab({ ...state, outside: undefined, ticket: undefined }, source.route, group, group.indexOf(file));
      }, update === undefined ? "push" : "replace");
      return;
    }
    const address: Address = { ...phone.address, preview: { file, ...(standalone ? { standalone: true } : {}) } };
    const paging = phone.address.preview !== undefined;
    const entry = browserEntry();
    const fromPage = !standalone && (!paging || entry.fromPage) ? true : undefined;
    writeAddress(address, paging ? "replace" : "push", { tab: null, files: group, origin: phone.origin, from: entry.from, ...(fromPage === undefined ? {} : { fromPage }) });
    setPhone({ address, files: group, from: entry.from, origin: phone.origin });
  }, [apply, desktop, phone, showMedia, standalone]);
  const closePreview = useCallback(() => {
    const address = { ...phone.address, preview: undefined };
    if (standalone) {
      window.location.replace(addressPath(address));
      return;
    }
    const returnToSource = () => open(address, { replace: true });
    if (!browserEntry().fromPage) {
      returnToSource();
    } else if (window.navigation?.canGoBack) {
      const { committed, finished } = window.navigation.back();
      void Promise.all([committed, finished]).catch(() => {
        if (browserAddress().preview !== undefined) returnToSource();
      });
    } else if (phone.files?.every((file) => file.mime !== "" && kindOf(file) !== "html")) {
      history.back();
    } else {
      returnToSource();
    }
  }, [open, phone.address, phone.files, standalone]);
  return { desktop, standalone, phone, workspace, media, apply, open, shareProject, openBoardTicket, openPreview, showMedia, closeMedia, closePreview, backOnPhone, openPage, returnToWorkspace, closeTicket };
}
