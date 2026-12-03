import { remotePeerPrefix } from "@super-agent2/protocol";
import { z } from "zod";
import { type ViewFile, previewFiles, viewFiles } from "./file-preview.js";
import { addressOf, addressPath, type Address, type TicketOrigin } from "../parts/route.js";

export type Preset = "tickets" | "todos" | "flows";

export interface PageTab {
  readonly id: string;
  readonly address: Address;
  readonly selectedTicket?: number | undefined;
  readonly previewFiles?: readonly ViewFile[] | undefined;
}

export interface OutsidePage {
  readonly address: Address;
  readonly origin?: TicketOrigin | undefined;
}

export interface Workspace {
  readonly preset: Preset;
  readonly second: "tickets" | "todos";
  readonly conversation: PageTab;
  readonly tickets: PageTab;
  readonly todos: PageTab;
  readonly flows: PageTab;
  readonly previews: readonly PageTab[];
  readonly preview?: string | undefined;
  readonly focused: number;
  readonly sizes: Readonly<Record<string, readonly number[]>>;
  readonly repository?: string | null | undefined;
  readonly outside?: OutsidePage | undefined;
  readonly ticket?: OutsidePage | undefined;
}

const storageKey = "desktop.workspace";

export function activeTab(workspace: Workspace, index = workspace.focused): PageTab | undefined {
  if (index === 0) return workspace.conversation;
  if (index === 1) return workspace[workspace.preset];
  return workspace.previews.find((tab) => tab.id === workspace.preview);
}

export function isWorkspacePage({ route, preview }: Address): boolean {
  return preview !== undefined || ["code", "daily", "home", "transfer", "tickets", "todos", "flows"].includes(route.view);
}

export function freshWorkspace(): Workspace {
  return { preset: "tickets", second: "tickets", focused: 0, sizes: {}, previews: [],
    conversation: { id: "conversation", address: { route: { view: "code", conversation: null } } },
    tickets: { id: "tickets", address: { route: { view: "tickets" } } },
    todos: { id: "todos", address: { route: { view: "todos" } } },
    flows: { id: "flows", address: { route: { view: "flows" } } } };
}

export function openFileTab(workspace: Workspace, route: Address["route"], files: readonly ViewFile[], index: number): Workspace {
  const file = files[index];
  if (file === undefined) return workspace;
  const tab = { id: file.url, address: { route, preview: { file } }, previewFiles: files };
  const previews = workspace.previews.some(({ id }) => id === tab.id)
    ? workspace.previews.map((old) => old.id === tab.id ? tab : old) : [...workspace.previews, tab];
  return { ...workspace, previews, preview: tab.id, focused: 2 };
}

export function closePreviewTab(workspace: Workspace, id: string): Workspace {
  const index = workspace.previews.findIndex((tab) => tab.id === id);
  if (index < 0) return workspace;
  const previews = workspace.previews.filter((tab) => tab.id !== id);
  const preview = workspace.preview === id ? (previews[index] ?? previews.at(-1))?.id : workspace.preview;
  return { ...workspace, previews, preview, focused: preview === undefined && workspace.focused === 2 ? 1 : workspace.focused };
}

export function restoreAddress(workspace: Workspace, address: Address, origin?: TicketOrigin): Workspace {
  const view = address.route.view;
  if (address.preview === undefined && view === "ticket") return { ...workspace, ticket: { address, origin } };
  if (!isWorkspacePage(address)) return { ...workspace, outside: { address }, ticket: undefined };
  const base = { ...workspace, outside: undefined, ticket: undefined };
  if (address.preview !== undefined) {
    const file = address.preview.file;
    const existing = workspace.previews.find((tab) => tab.id === file.url);
    const files = previewFiles(file, existing?.previewFiles);
    return openFileTab(base, address.route, files, files.findIndex((item) => item.url === file.url));
  }
  if (view === "tickets" || view === "todos" || view === "flows") {
    const current = workspace[view];
    const tab = addressPath(current.address) === addressPath(address) ? current : { id: view, address };
    return { ...base, preset: view, second: view === "flows" ? base.second : view, focused: 1, [view]: tab };
  }
  return { ...base, preset: base.second, focused: 0, conversation: { id: "conversation", address } };
}

export function equalSizes(count: number): number[] {
  return Array.from({ length: count }, () => 1 / count);
}

export function layoutKey(preset: Preset, axis: "columns" | "rows", count: number): string {
  return `${preset === "flows" ? "flows" : "split"}-${axis}-${count}`;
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

const saved = z.object({
  preset: z.enum(["tickets", "todos", "flows"]),
  second: z.enum(["tickets", "todos"]),
  focused: z.number().int().min(0).max(2),
  conversation: z.string(), tickets: z.string(), todos: z.string(), flows: z.string(),
  repository: z.string().nullable().optional(),
  previews: z.array(z.object({ path: z.string(), files: viewFiles.optional() })),
  preview: z.string().optional(),
  sizes: z.record(z.string(), z.array(z.number().nonnegative())),
});

export function readWorkspace(key: string, storage: Storage | undefined): Workspace | undefined {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(storageKey + key) ?? "null");
    if (raw !== null && typeof raw === "object" && "layout" in raw) return freshWorkspace();
    const parsed = saved.safeParse(raw);
    if (!parsed.success) return undefined;
    const data = parsed.data;
    const decode = (path: string) => {
      if (!path.startsWith("/") || path.startsWith("//")) return undefined;
      const url = new URL(key === "" ? path : remotePeerPrefix(key.slice(1)) + path, "https://workspace.invalid");
      return url.origin === "https://workspace.invalid" ? addressOf(url) : undefined;
    };
    let workspace = freshWorkspace();
    for (const name of ["conversation", "tickets", "todos", "flows"] as const) {
      const address = decode(data[name]);
      if (address === undefined || address.preview !== undefined || !(name === "conversation"
        ? ["code", "home", "daily", "transfer"].includes(address.route.view) : address.route.view === name)) return undefined;
      workspace = { ...workspace, [name]: { id: name, address } };
    }
    for (const { path, files } of data.previews) {
      const address = decode(path);
      if (!address?.preview) continue;
      const file = address.preview.file;
      const group = previewFiles(file, files);
      workspace = openFileTab(workspace, address.route, group, group.findIndex((item) => item.url === file.url));
    }
    const sizes = Object.fromEntries(Object.entries(data.sizes).filter(([, ratios]) => ratios.length >= 1 && ratios.length <= 3
      && Math.abs(ratios.reduce((a, b) => a + b, 0) - 1) < 0.0001));
    const previous = data.preset === "flows" ? data.second : data.preset;
    for (const axis of ["columns", "rows"] as const) {
      for (const count of [2, 3]) {
        const shared = layoutKey(previous, axis, count);
        const old = sizes[`${previous}-${axis}-${count}`];
        if (sizes[shared] === undefined && old?.length === count) sizes[shared] = old;
        delete sizes[`tickets-${axis}-${count}`];
        delete sizes[`todos-${axis}-${count}`];
      }
    }
    const preview = workspace.previews.some((tab) => tab.id === data.preview) ? data.preview : workspace.preview;
    const focused = data.focused === 0 && data.preset === "flows" || data.focused === 2 && !preview ? 1 : data.focused;
    return { ...workspace, preset: data.preset, second: data.preset === "flows" ? data.second : data.preset, sizes, focused, preview, repository: data.repository };
  } catch {
    return undefined;
  }
}

export function writeWorkspace(key: string, workspace: Workspace, storage: Storage | undefined): void {
  try {
    const { preset, second, focused, sizes, repository, preview } = workspace;
    const path = (tab: PageTab) => addressPath(tab.address, false);
    storage?.setItem(storageKey + key, JSON.stringify({ preset, second, focused, sizes, repository, preview,
      conversation: path(workspace.conversation), tickets: path(workspace.tickets), todos: path(workspace.todos), flows: path(workspace.flows),
      previews: workspace.previews.map((tab) => ({ path: path(tab), files: tab.previewFiles })) }));
  } catch {}
}
