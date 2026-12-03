import { remotePeerPrefix } from "@super-agent2/protocol";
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
  readonly selectedTicket?: number | undefined;
  readonly previewFiles?: readonly ViewFile[] | undefined;
}

export interface Pane {
  readonly linked: boolean;
  readonly active: string | null;
  readonly tabs: readonly PageTab[];
}

export interface OutsidePage {
  readonly address: Address;
  readonly origin?: TicketOrigin | undefined;
}

export interface Workspace {
  readonly layout: Layout;
  readonly focused: number;
  readonly panes: readonly Pane[];
  readonly sizes: Readonly<Partial<Record<Layout, readonly number[]>>>;
  readonly placements: Readonly<Record<string, number>>;
  readonly repository?: string | null | undefined;
  readonly outside?: OutsidePage | undefined;
  readonly ticket?: OutsidePage | undefined;
}

const storageKey = "desktop.workspace";
const emptyPane: Pane = { linked: true, tabs: [], active: null };
const home: Address = { route: { view: "home" } };
const pagePriorities = new Map<string, number>([
  ["code", 0], ["tickets", 1], ["todos", 2], ["flows", 3], ["transfer", 4],
]);
const previewPriority = 5;

function priority(tab: PageTab): number {
  return tab.address.preview === undefined ? pagePriorities.get(tabKey(tab.address))! : previewPriority;
}

export function tabKey({ route, preview }: Address): string {
  return preview?.file.url ?? (route.view === "home" || route.view === "daily" ? "code" : route.view);
}

export function isWorkspacePage(address: Address): boolean {
  return address.preview !== undefined || pagePriorities.has(tabKey(address));
}

export function activeTab(workspace: Workspace, index = workspace.focused): PageTab | undefined {
  const pane = workspace.panes[index];
  return pane?.tabs.find(({ id }) => id === pane.active);
}

export function findTab(workspace: Workspace, address: Address): PageTab | undefined {
  return workspace.panes.flatMap(({ tabs }) => tabs).find((tab) => tabKey(tab.address) === tabKey(address));
}

export function freshWorkspace(address?: Address): Workspace {
  const empty: Workspace = { layout: "single", focused: 0, panes: [emptyPane], sizes: {}, placements: {} };
  if (address === undefined) return defaultPages(empty);
  const single = isWorkspacePage(address) || address.route.view === "schedules";
  return restoreAddress(single ? empty : defaultPages(empty), address);
}

export function defaultPages(workspace: Workspace): Workspace {
  const columns = reflow(workspace, "columnsTwo");
  const codeAddress: Address = { route: { view: "code", conversation: null } };
  const ticketsAddress: Address = { route: { view: "tickets" } };
  const code = openTab(columns, findTab(columns, codeAddress)?.address ?? codeAddress);
  return openTab(code, findTab(code, ticketsAddress)?.address ?? ticketsAddress, false);
}

function byPriority(left: PageTab, right: PageTab): number {
  return priority(left) - priority(right);
}

function homePanes(tabs: readonly PageTab[], layout: Layout): Map<string, number> {
  let slot = 0;
  return new Map([...tabs].sort(byPriority).map((tab) =>
    [tab.id, priority(tab) === 0 ? 0 : Math.min(++slot, layouts[layout].count - 1)]));
}

function arrange(workspace: Workspace, layout: Layout, tabs = workspace.panes.flatMap((pane) => pane.tabs)): Workspace {
  const homes = homePanes(tabs, layout);
  const grouped: PageTab[][] = Array.from({ length: layouts[layout].count }, () => []);
  const activeIds = [activeTab(workspace)?.id, ...workspace.panes.map(({ active }) => active)];
  for (const tab of tabs) grouped[workspace.placements[tab.id] ?? homes.get(tab.id)!]!.push(tab);
  const panes = grouped.map((entries, index): Pane => {
    const previous = workspace.panes[index] ?? emptyPane;
    return {
      ...previous,
      tabs: entries,
      active: activeIds.find((id) => entries.some((tab) => tab.id === id)) ?? entries[0]?.id ?? null,
    };
  });
  const focused = activeIds[0] === undefined ? -1 : panes.findIndex((pane) => pane.active === activeIds[0]);
  return { ...workspace, layout, panes, focused: focused < 0 ? Math.min(workspace.focused, panes.length - 1) : focused };
}

function reflow(workspace: Workspace, layout: Layout): Workspace {
  const tabs = workspace.panes.flatMap((pane) => pane.tabs).sort(byPriority);
  return arrange({ ...workspace, placements: {} }, layout, tabs);
}

export function switchLayout(workspace: Workspace, layout: Layout): Workspace {
  return layout === workspace.layout ? workspace : reflow(workspace, layout);
}

export function withPane(workspace: Workspace, index: number, next: Pane): Workspace {
  return { ...workspace, panes: workspace.panes.map((pane, at) => at === index ? next : pane) };
}

export function locateTab(workspace: Workspace, id: string): number {
  return workspace.panes.findIndex((pane) => pane.tabs.some((tab) => tab.id === id));
}

export function openTab(workspace: Workspace, address: Address, activate = true): Workspace {
  if (!isWorkspacePage(address)) return workspace;
  const found = findTab(workspace, address);
  if (found !== undefined) {
    const next = addressPath(found.address) === addressPath(address) ? workspace : editTab(workspace, found.id, (tab) => ({
      ...tab, address, selectedTicket: undefined,
    }));
    return activate ? selectTab(next, locateTab(next, found.id), found.id) : next;
  }
  const tab = { id: newSendId(), address };
  const tabs = [...workspace.panes.flatMap((pane) => pane.tabs), tab].sort(byPriority);
  const next = arrange(workspace, workspace.layout, tabs);
  return activate ? selectTab(next, locateTab(next, tab.id), tab.id) : next;
}

export function openFileTab(workspace: Workspace, route: Address["route"], files: readonly ViewFile[], index: number, update?: string): Workspace {
  const file = files[index];
  if (file === undefined) return workspace;
  const address: Address = { route, preview: { file } };
  const existing = findTab(workspace, address);
  if (existing !== undefined) {
    const next = editTab(workspace, existing.id, (entry) => ({ ...entry, previewFiles: files }));
    return selectTab(next, locateTab(next, existing.id), existing.id);
  }
  if (update !== undefined) return editTab(workspace, update, (entry) => ({ ...entry, address, previewFiles: files }));
  const next = openTab(workspace, address);
  return editTab(next, activeTab(next)!.id, (entry) => ({ ...entry, previewFiles: files }));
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
  if (workspace.focused === index && pane.active === id) return workspace;
  return withPane({ ...workspace, focused: index }, index, { ...pane, active: id });
}

function withoutTab(pane: Pane, id: string): Pane {
  const position = pane.tabs.findIndex((tab) => tab.id === id);
  const tabs = pane.tabs.filter((tab) => tab.id !== id);
  return { ...pane, tabs, active: pane.active === id ? (tabs[position] ?? tabs[position - 1])?.id ?? null : pane.active };
}

export function closeTab(workspace: Workspace, index: number, id: string): Workspace {
  const pane = workspace.panes[index];
  if (pane === undefined || !pane.tabs.some((tab) => tab.id === id)) return workspace;
  const placements = { ...workspace.placements };
  delete placements[id];
  return arrange({ ...withPane(workspace, index, withoutTab(pane, id)), placements }, workspace.layout);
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
  const placements = { ...workspace.placements };
  const homes = homePanes(workspace.panes.flatMap((pane) => pane.tabs), workspace.layout);
  if (homes.get(id) === target) delete placements[id];
  else placements[id] = target;
  return withPane({ ...next, placements, focused: target }, target, { ...destination, tabs, active: id });
}

export function restoreAddress(workspace: Workspace, address: Address, origin?: TicketOrigin): Workspace {
  if (address.preview === undefined && address.route.view === "ticket") return { ...workspace, ticket: { address, origin } };
  if (!isWorkspacePage(address)) return { ...workspace, outside: { address }, ticket: undefined };
  if (addressPath(activeTab(workspace)?.address ?? home) === addressPath(address)) return { ...workspace, outside: undefined, ticket: undefined };
  return openTab({ ...workspace, outside: undefined, ticket: undefined }, address);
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
  selectedTicket: z.number().int().positive().optional(),
  previewFiles: viewFiles.optional(),
});
const saved = z.object({
  layout: z.enum(layoutsKeys()),
  focused: z.number().int(),
  panes: z.array(z.object({ linked: z.boolean().optional(), active: z.string().nullable(), tabs: z.array(savedTab) })),
  sizes: z.record(z.string(), z.array(z.number().nonnegative())),
  placements: z.record(z.string(), z.number().int().nonnegative()).optional(),
  repository: z.string().min(1).nullable().optional(),
});

function layoutsKeys() {
  return Object.keys(layouts) as Layout[];
}

export function readWorkspace(key: string, storage: Storage | undefined): Workspace | undefined {
  try {
    const value = saved.safeParse(JSON.parse(storage?.getItem(storageKey + key) ?? "null"));
    if (!value.success) return undefined;
    const { layout, focused, panes, sizes, placements, repository } = value.data;
    if (panes.length !== layouts[layout].count || focused < 0 || focused >= panes.length) return undefined;
    const seen = new Set<string>();
    const restored = panes.map((pane): Pane => {
      const tabs = pane.tabs.flatMap(({ id, path, selectedTicket, previewFiles: files }) => {
        const url = new URL(key === "" ? path : remotePeerPrefix(key.slice(1)) + path, "https://workspace.invalid");
        const address = addressOf(url);
        if (address === undefined || !isWorkspacePage(address) || url.origin !== "https://workspace.invalid" || seen.has(id)) return [];
        seen.add(id);
        return [{ id, address, selectedTicket,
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
    const workspace: Workspace = { layout, focused, panes: restored, sizes: validSizes, placements: {}, ...(repository === undefined ? {} : { repository }) };
    const inSavedOrder = restored.flatMap((pane) => pane.tabs);
    if (placements !== undefined && new Set(inSavedOrder.map((tab) => tabKey(tab.address))).size === inSavedOrder.length) {
      return { ...workspace, placements: Object.fromEntries(Object.entries(placements).filter(([id, index]) => seen.has(id) && index < panes.length)) };
    }
    const preferred = [activeTab(workspace), ...restored.map((_, index) => activeTab(workspace, index)), ...inSavedOrder.toReversed()];
    const unique = new Map(preferred.filter((tab): tab is PageTab => tab !== undefined)
      .toReversed().map((tab) => [tabKey(tab.address), tab]));
    const kept = inSavedOrder.filter((tab) => unique.get(tabKey(tab.address)) === tab);
    return arrange(workspace, layout, kept.sort(byPriority));
  } catch {
    return undefined;
  }
}

export function writeWorkspace(key: string, workspace: Workspace, storage: Storage | undefined): void {
  try {
    const { outside: _outside, ticket: _ticket, ...savedWorkspace } = workspace;
    const panes = workspace.panes.map((pane) => ({ active: pane.active, linked: pane.linked, tabs: pane.tabs.map(({ address, ...tab }) => ({
      ...tab, path: addressPath(address, false),
    })) }));
    storage?.setItem(storageKey + key, JSON.stringify({ ...savedWorkspace, panes }));
  } catch {}
}
