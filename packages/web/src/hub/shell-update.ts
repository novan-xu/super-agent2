import { isShellStale, shellCheckType } from "../worker/shell-contract.js";

export interface ShellWorker {
  readonly ready: Promise<{ readonly active: { postMessage(message: unknown): void } | null }>;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
}

export interface ShellUpdateOptions {
  readonly worker: ShellWorker;
  readonly page: Document;
  readonly entry: string;
  readonly reload: () => void;
}

export function holdsUnsentWork(page: Document): boolean {
  if (page.querySelector("dialog[open], .composer-attachment") !== null) return true;
  const fields = page.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "textarea, input:not([type]), input[type=text], input[type=search], input[type=url], input[type=email], input[type=number], input[type=password]",
  );
  if ([...fields].some((field) => field.value !== "")) return true;
  return [...page.querySelectorAll("[contenteditable=true]")].some((field) => field.textContent !== "");
}

export function watchShellUpdates({ worker, page, entry, reload }: ShellUpdateOptions): { check(): void; stop(): void } {
  let stale = false;
  const check = () => {
    void worker.ready.then((registration) => registration.active?.postMessage({ type: shellCheckType, entry }));
  };
  const received = (event: { readonly data: unknown }) => {
    if (isShellStale(event.data)) stale = true;
  };
  const visibility = () => {
    if (page.visibilityState === "visible" && stale && !holdsUnsentWork(page)) reload();
    else check();
  };
  worker.addEventListener("message", received);
  page.addEventListener("visibilitychange", visibility);
  return {
    check,
    stop: () => {
      worker.removeEventListener("message", received);
      page.removeEventListener("visibilitychange", visibility);
    },
  };
}
