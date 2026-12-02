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

export function useTopicReading(topic: string | null, position: number) {
  const [key] = useState(() => `topics.read:${remoteName() ?? ""}`);
  const [read, setRead] = useState(() => readPositions(key));
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setRead(readPositions(key));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);
  useEffect(() => {
    if (topic === null || position === 0) return;
    const mark = () => {
      if (document.hidden) return;
      const saved = readPositions(key);
      const through = Math.max(saved[topic] ?? 0, position);
      if (through !== saved[topic]) {
        try { localStorage.setItem(key, JSON.stringify({ ...saved, [topic]: through })); } catch {}
      }
      setRead((previous) => (previous[topic] ?? 0) >= through ? previous : { ...previous, [topic]: through });
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [key, position, topic]);
  return read;
}
