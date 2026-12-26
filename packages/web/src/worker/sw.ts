import { openMessage, pickWindow, readPush, targetOf } from "./notification.js";
import { Shell, type ShellCaches, shellTarget } from "./shell.js";
import { readShellCheck, shellStaleType } from "./shell-contract.js";

interface WorkerEvent {
  waitUntil(work: Promise<unknown>): void;
}

interface PushWorkerEvent extends WorkerEvent {
  readonly data: { json(): unknown } | null;
}

interface ClickWorkerEvent extends WorkerEvent {
  readonly notification: { close(): void; readonly data: unknown };
}

interface FetchWorkerEvent extends WorkerEvent {
  readonly request: Request;
  respondWith(response: Promise<Response>): void;
}

interface MessageWorkerEvent extends WorkerEvent {
  readonly data: unknown;
  readonly source: { readonly url: string; postMessage(message: unknown): void } | null;
}

interface WorkerPage {
  readonly url: string;
  readonly focused: boolean;
  readonly visibilityState: string;
  focus(): Promise<unknown>;
  postMessage(message: unknown): void;
}

interface WorkerScope {
  readonly location: { readonly origin: string };
  readonly caches: ShellCaches;
  fetch(request: string | Request, init?: RequestInit): Promise<Response>;
  readonly registration: { showNotification(title: string, options: ShownOptions): Promise<void> };
  readonly clients: {
    matchAll(options: { readonly type: "window"; readonly includeUncontrolled: boolean }): Promise<WorkerPage[]>;
    openWindow(url: string): Promise<unknown>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: "install", listener: (event: WorkerEvent) => void): void;
  addEventListener(type: "fetch", listener: (event: FetchWorkerEvent) => void): void;
  addEventListener(type: "message", listener: (event: MessageWorkerEvent) => void): void;
  addEventListener(type: "activate", listener: (event: WorkerEvent) => void): void;
  addEventListener(type: "push", listener: (event: PushWorkerEvent) => void): void;
  addEventListener(type: "notificationclick", listener: (event: ClickWorkerEvent) => void): void;
}

type ShownOptions = NonNullable<ReturnType<typeof readPush>>["options"];

const scope = self as unknown as WorkerScope;

const shell = new Shell({ origin: scope.location.origin, caches: scope.caches, fetch: (request, init) => scope.fetch(request, init) });

async function openAddress(url: string): Promise<void> {
  const pages = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
  const page = pickWindow(pages.filter((client) => !/^\/remote\/[^/]/.test(new URL(client.url).pathname)));
  if (page === undefined) {
    await scope.clients.openWindow(url);
    return;
  }
  page.postMessage(openMessage(url));
  await page.focus().catch(() => undefined);
}

scope.addEventListener("install", (event) => {
  event.waitUntil(Promise.all([scope.skipWaiting(), shell.refresh()]));
});

scope.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([scope.clients.claim(), shell.clean()]));
});

scope.addEventListener("fetch", (event) => {
  const target = shellTarget(event.request, scope.location.origin);
  if (target === "file") {
    event.respondWith(shell.file(event.request.url).catch(() => scope.fetch(event.request)));
  } else if (target === "page") {
    const cached = shell.page().catch(() => undefined);
    const answered = cached.then((response) => response ?? scope.fetch(event.request));
    event.respondWith(answered);
    event.waitUntil(answered.then(() => shell.refresh(), () => false));
  }
});

scope.addEventListener("message", (event) => {
  const check = readShellCheck(event.data);
  const source = event.source;
  if (check === undefined || source === null || /^\/remote\/[^/]/.test(new URL(source.url).pathname)) return;
  event.waitUntil(shell.refresh().then(async (refreshed) => {
    if (refreshed && !(await shell.references(check.entry))) source.postMessage({ type: shellStaleType });
  }));
});

scope.addEventListener("push", (event) => {
  let payload: unknown;
  try {
    payload = event.data?.json();
  } catch {
    payload = undefined;
  }
  const shown = readPush(payload);
  if (shown !== undefined) {
    event.waitUntil(scope.registration.showNotification(shown.title, shown.options));
  }
});

scope.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = targetOf(event.notification.data);
  if (url !== undefined) {
    event.waitUntil(openAddress(url));
  }
});
