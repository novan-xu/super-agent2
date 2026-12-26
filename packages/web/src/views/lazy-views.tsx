import type { PageRoute } from "@super-agent2/protocol";
import { chunk, lazyView } from "../parts/lazy.js";
import { addressOf } from "../parts/route.js";
import { fileViewerChunk } from "../parts/FilePreview.js";
import { imageEditorChunk } from "../parts/annotations/AnnotationHost.js";

const flows = chunk(() => import("./FlowsView.js").then((module) => module.FlowsView));
const settings = chunk(() => import("./SettingsView.js").then((module) => module.SettingsView));
const history = chunk(() => import("./HistoryView.js").then((module) => module.HistoryView));
const memory = chunk(() => import("./MemoryView.js").then((module) => module.MemoryView));
const todos = chunk(() => import("./TodosView.js").then((module) => module.TodosView));
const transfer = chunk(() => import("./TransferView.js").then((module) => module.TransferView));
const ticket = chunk(() => import("./TicketView.js").then((module) => module.TicketView));
const workbench = chunk(() => import("./CanvasWorkbench.js").then((module) => module.CanvasWorkbench));

const pending = <div className="view-pending" aria-busy="true" />;

export const FlowsView = lazyView(flows, pending);
export const SettingsView = lazyView(settings, pending);
export const HistoryView = lazyView(history, pending);
export const MemoryView = lazyView(memory, pending);
export const TodosView = lazyView(todos, pending);
export const TransferView = lazyView(transfer, pending);
export const TicketView = lazyView(ticket, pending);
export const CanvasWorkbench = lazyView(workbench, pending);

const viewChunks: Partial<Record<PageRoute["view"], readonly { readonly load: () => Promise<void> }[]>> = {
  tickets: [workbench],
  ticket: [ticket],
  todos: [todos],
  flows: [flows],
  settings: [settings, history, memory],
  transfer: [transfer],
};

const idleOrder = [workbench, fileViewerChunk, ticket, todos, settings, flows, transfer, history, memory, imageEditorChunk];

const intentEvents = ["pointerover", "touchstart", "focusin"] as const;

function loadForTarget(target: EventTarget | null): void {
  if (!(target instanceof Element)) return;
  const link = target.closest<HTMLAnchorElement>("a[href]");
  if (link === null) return;
  const url = new URL(link.href, window.location.href);
  if (url.origin !== window.location.origin) return;
  const address = addressOf(url);
  if (address === undefined) return;
  if (address.preview !== undefined) void fileViewerChunk.load();
  for (const source of viewChunks[address.route.view] ?? []) void source.load();
}

function whenIdle(run: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(run);
    return () => window.cancelIdleCallback(handle);
  }
  const timer = window.setTimeout(run, 1000);
  return () => window.clearTimeout(timer);
}

export async function loadEveryView(): Promise<void> {
  await Promise.all(idleOrder.map((source) => source.load()));
}

export function preloadOnIntent(): () => void {
  const listen = (event: Event) => loadForTarget(event.target);
  for (const name of intentEvents) document.addEventListener(name, listen, { capture: true, passive: true });
  return () => {
    for (const name of intentEvents) document.removeEventListener(name, listen, { capture: true });
  };
}

export function preloadWhenIdle(): () => void {
  let stopped = false;
  let cancel: (() => void) | undefined;
  const step = (index: number) => {
    const source = idleOrder[index];
    if (stopped || source === undefined || navigator.onLine === false) return;
    cancel = whenIdle(() => { void source.load().then(() => step(index + 1)); });
  };
  step(0);
  return () => {
    stopped = true;
    cancel?.();
  };
}
