import { useEffect, useState } from "react";
import { remoteName } from "../parts/app-path.js";

type ReadingPositions = Readonly<Record<string, number>>;

function readPositions(key: string): ReadingPositions {
  try {
    const source: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    if (typeof source !== "object" || source === null || Array.isArray(source)) return {};
    return Object.fromEntries(Object.entries(source).filter(([, value]) => Number.isSafeInteger(value) && value >= 0));
  } catch { return {}; }
}

export function useTopicReading(positions: Readonly<Record<string, number>>) {
  const [key] = useState(() => `topics.read:${remoteName() ?? ""}`);
  const [read, setRead] = useState(() => readPositions(key));
  const wanted = JSON.stringify(Object.entries(positions).filter(([, position]) => position > 0).sort(([a], [b]) => a.localeCompare(b)));
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setRead(readPositions(key));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);
  useEffect(() => {
    const marks = JSON.parse(wanted) as [string, number][];
    if (marks.length === 0) return;
    const behind = (known: ReadingPositions) => marks.filter(([topic, position]) => (known[topic] ?? 0) < position);
    const mark = () => {
      if (document.hidden) return;
      const saved = readPositions(key);
      const missing = behind(saved);
      if (missing.length > 0) {
        try { localStorage.setItem(key, JSON.stringify({ ...saved, ...Object.fromEntries(missing) })); } catch {}
      }
      setRead((previous) => {
        const stale = behind(previous);
        return stale.length === 0 ? previous : { ...previous, ...Object.fromEntries(stale) };
      });
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [key, wanted]);
  return read;
}
