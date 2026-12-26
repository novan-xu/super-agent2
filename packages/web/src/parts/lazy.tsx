import { holdsUnsentWork } from "../hub/shell-update.js";
import { text } from "@super-agent2/catalog";
import { type ComponentType, type ReactNode, useEffect, useState, useSyncExternalStore } from "react";

export type ChunkState<T> = { readonly status: "waiting" } | { readonly status: "failed" } | { readonly status: "ready"; readonly value: T };

export interface Chunk<T> {
  readonly load: () => Promise<void>;
  readonly read: () => ChunkState<T>;
  readonly subscribe: (listener: () => void) => () => void;
}

export function chunk<T>(importer: () => Promise<T>): Chunk<T> {
  let state: ChunkState<T> = { status: "waiting" };
  let pending: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  const settle = (next: ChunkState<T>) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    load: () => pending ??= importer().then((value) => settle({ status: "ready", value }), () => settle({ status: "failed" })),
    read: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const reloadedBuildKey = "chunk.reloadedBuild";
let reloading = false;

export function reloadOnce(build: string = import.meta.url): boolean {
  if (reloading) return true;
  if (navigator.onLine === false || holdsUnsentWork(document)) return false;
  try {
    if (window.sessionStorage.getItem(reloadedBuildKey) === build) return false;
    window.sessionStorage.setItem(reloadedBuildKey, build);
  } catch {
    return false;
  }
  reloading = true;
  window.location.reload();
  return true;
}

function ChunkFailure({ placeholder }: { readonly placeholder: ReactNode }) {
  const [stuck, setStuck] = useState(false);
  useEffect(() => { if (!reloadOnce()) setStuck(true); }, []);
  if (!stuck) return placeholder;
  return <div className="chunk-failure" role="alert">
    <p>{text("page.chunkFailed")}</p>
    <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" onClick={() => window.location.reload()}>{text("page.reload")}</button>
  </div>;
}

export function lazyView<P extends object>(source: Chunk<ComponentType<P>>, placeholder: ReactNode) {
  return function LazyView(props: P) {
    const state = useSyncExternalStore(source.subscribe, source.read, source.read);
    useEffect(() => { void source.load(); }, []);
    if (state.status === "failed") return <ChunkFailure placeholder={placeholder} />;
    if (state.status === "waiting") return placeholder;
    const View = state.value;
    return <View {...props} />;
  };
}
