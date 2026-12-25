import { useCallback, useEffect, useRef, useState } from "react";
import type { Failure } from "../hub/api.js";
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

export function useShell(signedIn: boolean): { status(status: SocketStatus): void; failed(failure: Failure): void } {
  const [guard] = useState(() => remoteName() !== undefined ? undefined : new SessionGuard({
    request: (address, init) => fetch(address, init),
    signIn: () => window.location.replace(signInAddress(window.location.href)),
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
    if (next === "closed") void guard?.check();
    if (next !== "open") return;
    guard?.connected();
    updates.current?.check();
  }, [guard]);
  const failed = useCallback((failure: Failure) => {
    if (failure === "network" || failure === "forbidden") void guard?.check();
  }, [guard]);
  return { status, failed };
}
