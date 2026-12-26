import { isShellStale, shellCheckType } from "../worker/shell-contract.js";
import type { Schedule } from "./socket.js";

type Listener = (event: { readonly data: unknown }) => void;

export interface ShellWorker {
  readonly controller: { postMessage(message: unknown): void } | null;
  addEventListener(type: "message", listener: Listener): void;
  removeEventListener(type: "message", listener: Listener): void;
}

export interface ShellUpdateOptions {
  readonly worker?: ShellWorker | undefined;
  readonly page: Document;
  readonly build: string;
  readonly schedule: Schedule;
  readonly reload: () => boolean;
  readonly offer: (offered: boolean) => void;
}

export interface ShellUpdates {
  deployed(build: string): void;
  stop(): void;
}

const recheckInterval = 60_000;

const idleLimit = 5 * 60_000;

const touches = ["pointerdown", "keydown", "input", "wheel", "touchmove"] as const;

export function holdsUnsentWork(page: Document): boolean {
  if (page.querySelector("dialog[open], iframe, [data-unsaved], .composer-attachment, .question-card input:checked") !== null) return true;
  if ([...page.querySelectorAll<HTMLMediaElement>("audio, video")].some((media) => !media.paused)) return true;
  const fields = page.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "textarea, input:not([type]), input[type=text], input[type=search], input[type=url], input[type=email], input[type=number], input[type=password]",
  );
  if ([...fields].some((field) => field.value !== "")) return true;
  return [...page.querySelectorAll("[contenteditable=true]")].some((field) => field.textContent !== "");
}

export function watchShellUpdates({ worker, page, build, schedule, reload, offer }: ShellUpdateOptions): ShellUpdates {
  let state: "current" | "asked" | "ready" = "current";
  let touchedAt: number | undefined;
  let cancel: (() => void) | undefined;
  const settle = () => {
    cancel?.();
    cancel = undefined;
    if (state === "current") return offer(false);
    cancel = schedule(settle, recheckInterval);
    if (state === "asked") {
      worker?.controller?.postMessage({ type: shellCheckType, entry: build });
      return;
    }
    if (page.visibilityState !== "visible") return;
    const idle = touchedAt === undefined || Date.now() - touchedAt >= idleLimit;
    if (!idle || holdsUnsentWork(page) || !reload()) offer(true);
  };
  const received: Listener = (event) => {
    if (state !== "asked" || !isShellStale(event.data)) return;
    state = "ready";
    settle();
  };
  const touched = () => { touchedAt = Date.now(); };
  const shown = () => {
    if (page.visibilityState !== "visible") return;
    touchedAt = undefined;
    if (state !== "current") settle();
  };
  worker?.addEventListener("message", received);
  page.addEventListener("visibilitychange", shown);
  for (const touch of touches) page.addEventListener(touch, touched, { capture: true, passive: true });
  return {
    deployed: (latest) => {
      if (latest === build) state = "current";
      else if (state === "current") state = worker?.controller == null ? "ready" : "asked";
      settle();
    },
    stop: () => {
      cancel?.();
      worker?.removeEventListener("message", received);
      page.removeEventListener("visibilitychange", shown);
      for (const touch of touches) page.removeEventListener(touch, touched, true);
    },
  };
}
