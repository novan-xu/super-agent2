import { pagePath, remotePeerPrefix } from "@super-agent2/protocol";
import { z } from "zod";
import { newSendId } from "./drafts.js";
import { type ViewFile, previewFiles, viewFiles } from "./file-preview.js";
import { addressOf, addressPath, type Address, type TicketOrigin } from "../parts/route.js";

export const layouts = {
  single: { count: 1, axis: "columns" },
  columnsTwo: { count: 2, axis: "columns" },
  columnsThree: { count: 3, axis: "columns" },
  rowsTwo: { count: 2, axis: "rows" },
  rowsThree: { count: 3, axis: "rows" },
} as const;
export type Layout = keyof typeof layouts;

export interface PageTab {
  readonly id: string;
  readonly address: Address;
  readonly origin?: TicketOrigin | undefined;
  readonly title?: string | undefined;
  readonly selectedTicket?: number | undefined;
  readonly previewFiles?: readonly ViewFile[] | undefined;
}

export interface Pane {
  readonly linked: boolean;
  readonly active: string | null;
  readonly tabs: readonly PageTab[];
}

export interface Workspace {
  readonly layout: Layout;
  readonly focused: number;
  readonly panes: readonly Pane[];
  readonly sizes: Readonly<Partial<Record<Layout, readonly number[]>>>;
  readonly topicPicker?: string | undefined;
}

const storageKey = "desktop.workspace";
const emptyPane: Pane = { linked: true, tabs: [], active: null };
const home: Address = { route: { view: "home" } };
function keyOf({ route, preview }: Address): string {
  if (preview !== undefined) return preview.file.url;
  if (route.view === "home") return "/code";
  if (route.view === "code" || route.view === "daily") {
    return route.conversation === null ? pagePath(route) : `/${route.view}/${route.conversation}`;
  }
  return pagePath(route);
}

export function activeTab(workspace: Workspace, index = workspace.focused): PageTab | undefined {
  const pane = workspace.panes[index];
  return pane?.tabs.find(({ id }) => id === pane.active);
}

export function freshWorkspace(address?: Address): Workspace {
  if (address === undefined) return defaultPages({ layout: "single", focused: 0, panes: [emptyPane], sizes: {} });
  const tab = { id: newSendId(), address };
  return { layout: "single", focused: 0, panes: [{ ...emptyPane, active: tab.id, tabs: [tab] }], sizes: {} };
}

export function defaultPages(workspace: Workspace): Workspace {
  const columns = switchLayout(workspace, "columnsTwo");
  const code = openTab(columns, 0, { route: { view: "code", conversation: null } });
  return { ...openTab(code, 1, { route: { view: "tickets" } }), focused: 0 };
}

export function switchLayout(workspace: Workspace, layout: Layout): Workspace {
  if (layout === workspace.layout) return workspace;
  const count = layouts[layout].count;
  const panes = Array.from({ length: count }, (_, index) => workspace.panes[index] ?? emptyPane);
  const focused = Math.min(workspace.focused, count - 1);
  const last = panes[count - 1]!;
  const removed = workspace.panes.slice(count);
  if (removed.length > 0) {
    panes[count - 1] = {
      ...last,
      tabs: [...last.tabs, ...removed.flatMap(({ tabs }) => tabs)],
      active: workspace.focused >= count
        ? activeTab(workspace)?.id ?? last.active ?? removed.find(({ active }) => active !== null)?.active ?? null
        : last.active ?? removed.find(({ active }) => active !== null)?.active ?? null,
    };
  }
  return { ...workspace, layout, focused, panes };
}

export function withPane(workspace: Workspace, index: number, next: Pane): Workspace {
  return { ...workspace, panes: workspace.panes.map((pane, at) => at === index ? next : pane) };
}

export function locateTab(workspace: Workspace, id: string): number {
  return workspace.panes.findIndex((pane) => pane.tabs.some((tab) => tab.id === id));
}

export function openTab(workspace: Workspace, index: number, address: Address, origin?: TicketOrigin, activate = true): Workspace {
  const pane = workspace.panes[index];
  if (pane === undefined) return workspace;
  const found = pane.tabs.find((tab) => keyOf(tab.address) === keyOf(address));
  const tab = found === undefined ? { id: newSendId(), address, origin } : { ...found, address, origin: origin ?? found.origin };
  return withPane(activate ? { ...workspace, focused: index } : workspace, index, {
    ...pane,
    active: activate ? tab.id : pane.active ?? tab.id,
    tabs: found === undefined ? [...pane.tabs, tab] : pane.tabs.map((item) => item.id === tab.id ? tab : item),
  });
}

export function openFileTab(workspace: Workspace, source: number, files: readonly ViewFile[], index: number, update?: string): Workspace {
  const file = files[index];
  const tab = activeTab(workspace, source);
  if (file === undefined || tab === undefined || update !== undefined && update !== tab.id) return workspace;

  const destination = workspace.panes.findIndex((pane) => pane.tabs.some(({ address }) => address.preview?.file.url === file.url));
  const existing = workspace.panes[destination]?.tabs.find(({ address }) => address.preview?.file.url === file.url);
  if (existing !== undefined) {
    const next = editTab(workspace, existing.id, (entry) => ({ ...entry, previewFiles: files }));
    return selectTab(next, destination, existing.id);
  }
  const address: Address = { route: tab.address.route, preview: { file } };
  if (update !== undefined) return editTab(workspace, update, (entry) => ({ ...entry, address, previewFiles: files }));
  const neighbor = workspace.panes.length === 1 ? source : source < workspace.panes.length - 1 ? source + 1 : source - 1;
  const next = openTab(workspace, neighbor, address, tab.origin);
  const opened = activeTab(next, neighbor)!;
  return editTab(next, opened.id, (entry) => ({ ...entry, previewFiles: files }));
}

export function editTab(workspace: Workspace, id: string, edit: (tab: PageTab) => PageTab): Workspace {
  const index = locateTab(workspace, id);
  const pane = workspace.panes[index];
  if (pane === undefined) return workspace;
  return withPane(workspace, index, { ...pane, tabs: pane.tabs.map((tab) => tab.id === id ? edit(tab) : tab) });
}

export function selectTab(workspace: Workspace, index: number, id: string): Workspace {
  const pane = workspace.panes[index];
  if (pane === undefined || !pane.tabs.some((tab) => tab.id === id)) return workspace;
  return withPane({ ...workspace, focused: index }, index, { ...pane, active: id });
}

function withoutTab(pane: Pane, id: string): Pane {
  const position = pane.tabs.findIndex((tab) => tab.id === id);
  const tabs = pane.tabs.filter((tab) => tab.id !== id);
  return { ...pane, tabs, active: pane.active === id ? (tabs[position] ?? tabs[position - 1])?.id ?? null : pane.active };
}

export function closeTab(workspace: Workspace, index: number, id: string): Workspace {
  const pane = workspace.panes[index];
  return pane === undefined ? workspace : withPane(workspace, index, withoutTab(pane, id));
}

export function moveTab(workspace: Workspace, id: string, target: number, before?: string): Workspace {
  const source = locateTab(workspace, id);
  const original = workspace.panes[source];
  const tab = original?.tabs.find((item) => item.id === id);
  if (original === undefined || tab === undefined || workspace.panes[target] === undefined || before === id) return workspace;
  const next = withPane(workspace, source, withoutTab(original, id));
  const destination = next.panes[target]!;
  const at = before === undefined ? -1 : destination.tabs.findIndex((item) => item.id === before);
  const tabs = [...destination.tabs];
  tabs.splice(at < 0 ? tabs.length : at, 0, tab);
  return withPane({ ...next, focused: target }, target, { ...destination, tabs, active: id });
}

export function restoreAddress(workspace: Workspace, address: Address, target?: string | null): Workspace {
  const index = typeof target === "string" ? locateTab(workspace, target) : -1;
  if (index >= 0 && target !== undefined && target !== null) {
    return selectTab(editTab(workspace, target, (tab) => ({
      ...tab, address, title: keyOf(tab.address) === keyOf(address) ? tab.title : undefined,
    })), index, target);
  }
  if (sameActiveAddress(workspace, address)) return workspace;
  return openTab(workspace, workspace.focused, address);
}

export function sameActiveAddress(workspace: Workspace, address: Address): boolean {
  return addressPath(activeTab(workspace)?.address ?? home) === addressPath(address);
}

export function equalSizes(count: number): number[] {
  return Array.from({ length: count }, () => 1 / count);
}

export const dividerSize = 8;

export function paneMinimum(axis: "columns" | "rows", available: number, count: number): number {
  return Math.min(axis === "columns" ? 240 : 230, available / count);
}

export function fitSizes(sizes: readonly number[], minimum: number): number[] {
  const excess = sizes.map((size) => Math.max(0, size - minimum));
  const total = excess.reduce((sum, size) => sum + size, 0);
  if (total === 0) return equalSizes(sizes.length);
  const space = Math.max(0, 1 - minimum * sizes.length);
  return excess.map((size) => minimum + size * space / total);
}

export function resizePanes(sizes: readonly number[], index: number, delta: number, minimum: number): number[] {
  const next = [...sizes];
  const left = next[index]!;
  const right = next[index + 1]!;
  const change = Math.max(minimum - left, Math.min(delta, right - minimum));
  next[index] = left + change;
  next[index + 1] = right - change;
  return next;
}

const savedTab = z.object({
  id: z.string().min(1),
  path: z.string().startsWith("/"),
  origin: z.enum(["tickets", "history", "flows", "workbench", "schedules"]).optional(),
  title: z.string().optional(),
  selectedTicket: z.number().int().positive().optional(),
  previewFiles: viewFiles.optional(),
});
const saved = z.object({
  layout: z.enum(layoutsKeys()),
  focused: z.number().int(),
  panes: z.array(z.object({ linked: z.boolean().optional(), active: z.string().nullable(), tabs: z.array(savedTab) })),
  sizes: z.record(z.string(), z.array(z.number().nonnegative())),
});

function layoutsKeys() {
  return Object.keys(layouts) as Layout[];
}

export function readWorkspace(key: string, storage: Storage | undefined): Workspace | undefined {
  try {
    const value = saved.safeParse(JSON.parse(storage?.getItem(storageKey + key) ?? "null"));
    if (!value.success) return undefined;
    const { layout, focused, panes, sizes } = value.data;
    if (panes.length !== layouts[layout].count || focused < 0 || focused >= panes.length) return undefined;
    const seen = new Set<string>();
    const restored = panes.map((pane): Pane => {
      const tabs = pane.tabs.flatMap(({ id, path, origin, title, selectedTicket, previewFiles: files }) => {
        const url = new URL(key === "" ? path : remotePeerPrefix(key.slice(1)) + path, "https://workspace.invalid");
        const address = addressOf(url);
        if (address === undefined || url.origin !== "https://workspace.invalid" || seen.has(id)) return [];
        seen.add(id);
        return [{ id, address, origin: origin === "workbench" ? "tickets" : origin === "schedules" ? "flows" : origin, title, selectedTicket,
          previewFiles: address.preview === undefined ? undefined : previewFiles(address.preview.file, files) }];
      });
      const active = tabs.some((tab) => tab.id === pane.active) ? pane.active : tabs[0]?.id ?? null;
      return { linked: pane.linked !== false, tabs, active };
    });
    const validSizes: Partial<Record<Layout, readonly number[]>> = {};
    for (const mode of layoutsKeys()) {
      const track = sizes[mode];
      if (track?.length === layouts[mode].count && Math.abs(track.reduce((sum, size) => sum + size, 0) - 1) < 0.0001) validSizes[mode] = track;
    }
    return { layout, focused, panes: restored, sizes: validSizes };
  } catch {
    return undefined;
  }
}

export function writeWorkspace(key: string, workspace: Workspace, storage: Storage | undefined): void {
  try {
    const { topicPicker: _topicPicker, ...savedWorkspace } = workspace;
    const panes = workspace.panes.map((pane) => ({ active: pane.active, linked: pane.linked, tabs: pane.tabs.map(({ address, ...tab }) => ({
      ...tab, path: addressPath(address, false),
    })) }));
    storage?.setItem(storageKey + key, JSON.stringify({ ...savedWorkspace, panes }));
  } catch {}
}
