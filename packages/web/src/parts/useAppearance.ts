import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { appearanceEvent, concernsAppearance } from "../live/appearance-model.js";
import { type Appearance, readAppearance, writeAppearance } from "../live/appearance.js";
import { applyAppearance, lightScheme } from "../theme/apply-appearance.js";
import { storageOf } from "./browser-storage.js";

function prefersLight(): boolean {
  return window.matchMedia(lightScheme).matches;
}

function listenScheme(change: () => void): () => void {
  const query = window.matchMedia(lightScheme);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}

export function useAppearance() {
  const [appearance, setAppearance] = useState(() => readAppearance(storageOf()));
  const light = useSyncExternalStore(listenScheme, prefersLight);

  useLayoutEffect(() => {
    applyAppearance(document, appearance, light);
    window.dispatchEvent(new Event(appearanceEvent));
  }, [appearance, light]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (concernsAppearance(event.key)) setAppearance(readAppearance(storageOf()));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  const chooseAppearance = useCallback((change: Partial<Appearance>) => {
    writeAppearance(storageOf(), change);
    setAppearance((current) => ({ ...current, ...change }));
  }, []);

  return { appearance, chooseAppearance };
}
