import { useCallback, useEffect, useRef, useState } from "react";
import type { Failure } from "../hub/api.js";
import type { PageCache } from "../hub/page-cache.js";
import { arrivedBySignIn, SessionGuard, signInAddress } from "../hub/session.js";
import { watchShellUpdates } from "../hub/shell-update.js";
import type { SocketStatus } from "../hub/socket.js";
import { remoteName } from "./app-path.js";

export function prepareShell(): boolean {
  if (remoteName() !== undefined) return false;
  const address = arrivedBySignIn(window.location.href);
  if (address !== undefined) window.history.replaceState(window.history.state, "", address);
  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
  }
  return address !== undefined;
}

const clearingLimit = 1_000;

function forget(cache: PageCache): Promise<void> {
  return Promise.race([
    cache.suspend().catch(() => undefined),
    new Promise<void>((resolve) => window.setTimeout(resolve, clearingLimit)),
  ]);
}

export function useShell(signedIn: boolean, cache: PageCache): { status(status: SocketStatus): void; failed(failure: Failure): void } {
  const [guard] = useState(() => new SessionGuard({
    request: (address, init) => fetch(address, init),
    signIn: () => {
      const cleared = forget(cache);
      if (remoteName() === undefined) void cleared.then(() => window.location.replace(signInAddress(window.location.href)));
    },
    signedIn,
  }));
  const updates = useRef<ReturnType<typeof watchShellUpdates> | undefined>(undefined);
  useEffect(() => {
    const entry = document.querySelector('script[type="module"][src]')?.getAttribute("src");
    if (remoteName() !== undefined || !entry || !("serviceWorker" in navigator)) return;
    updates.current = watchShellUpdates({ worker: navigator.serviceWorker, page: document, entry, reload: () => window.location.reload() });
    return () => {
      updates.current?.stop();
      updates.current = undefined;
    };
  }, []);
  const status = useCallback((next: SocketStatus) => {
    if (next === "closed") void guard.check();
    if (next !== "open") return;
    guard.connected();
    cache.resume();
    updates.current?.check();
  }, [cache, guard]);
  const failed = useCallback((failure: Failure) => {
    if (failure === "network" || failure === "forbidden") void guard.check();
  }, [guard]);
  return { status, failed };
}
