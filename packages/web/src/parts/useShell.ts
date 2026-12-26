import { useCallback, useEffect, useRef, useState } from "react";
import { pageBuildName } from "@super-agent2/protocol/page-paths";
import type { PageCache } from "../hub/page-cache.js";
import { arrivedBySignIn, SessionGuard, signInAddress } from "../hub/session.js";
import { type ShellUpdates, watchShellUpdates } from "../hub/shell-update.js";
import type { SocketStatus } from "../hub/socket.js";
import { onSuspectSession } from "../hub/suspicion.js";
import { remoteName } from "./app-path.js";
import type { PageNoticeKind } from "./PageNotice.js";

export function prepareShell(): void {
  const address = arrivedBySignIn(window.location.href);
  if (address !== undefined) window.history.replaceState(window.history.state, "", address);
  if (remoteName() !== undefined) return;
  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
  }
}

const reloadedBuildKey = "update.reloadedBuild";

function reloadFrom(build: string): boolean {
  try {
    if (window.sessionStorage.getItem(reloadedBuildKey) === build) return false;
    window.sessionStorage.setItem(reloadedBuildKey, build);
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

const lostAfter = 5_000;

export interface PageShell {
  readonly notice: PageNoticeKind | undefined;
  readonly act: () => void;
}

export function useShell(status: SocketStatus, cache: PageCache): PageShell {
  const [expired, setExpired] = useState(false);
  const [updated, setUpdated] = useState(false);
  const [lost, setLost] = useState(false);
  const updates = useRef<ShellUpdates | undefined>(undefined);
  const [guard] = useState(() => new SessionGuard({
    request: (address, init) => fetch(address, init),
    expired: (now) => {
      setExpired(now);
      if (now) void cache.suspend().catch(() => undefined);
      else cache.resume();
    },
    deployed: (build) => updates.current?.deployed(build),
  }));
  useEffect(() => {
    const build = document.querySelector<HTMLMetaElement>(`meta[name="${pageBuildName}"]`)?.content;
    if (!build) return;
    updates.current = watchShellUpdates({
      worker: remoteName() === undefined && "serviceWorker" in navigator ? navigator.serviceWorker : undefined,
      page: document,
      build,
      schedule: (run, delay) => {
        const timer = window.setTimeout(run, delay);
        return () => window.clearTimeout(timer);
      },
      reload: () => reloadFrom(build),
      offer: setUpdated,
    });
    return () => {
      updates.current?.stop();
      updates.current = undefined;
    };
  }, []);
  useEffect(() => onSuspectSession(() => void guard.check()), [guard]);
  useEffect(() => {
    if (status === "open") void guard.connected();
    if (status === "closed") void guard.check();
  }, [guard, status]);
  const connected = status === "open";
  useEffect(() => {
    if (connected) return;
    const timer = window.setTimeout(() => setLost(true), lostAfter);
    return () => {
      window.clearTimeout(timer);
      setLost(false);
    };
  }, [connected]);
  useEffect(() => {
    if (!expired) return;
    const shown = () => { if (document.visibilityState === "visible") void guard.check(); };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [expired, guard]);
  const act = useCallback(() => {
    if (expired) window.location.replace(signInAddress(window.location.href));
    else window.location.reload();
  }, [expired]);
  return { notice: expired ? "expired" : lost ? "lost" : updated ? "updated" : undefined, act };
}
