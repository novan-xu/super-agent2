import type { Conversation } from "@super-agent2/protocol";
import { useEffect } from "react";

export function useTopicReading(topics: readonly Conversation[], markRead?: (id: string, through: number) => void) {
  useEffect(() => {
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("topics.read:")) localStorage.removeItem(key);
      }
    } catch {}
  }, []);
  const pending = JSON.stringify(topics.flatMap(({ id, preview }) => preview?.unread ? [[id, preview.incoming]] : []));
  useEffect(() => {
    if (!markRead || pending === "[]") return;
    const marks = JSON.parse(pending) as [string, number][];
    const mark = () => {
      if (document.hidden) return;
      for (const [id, through] of marks) markRead(id, through);
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [markRead, pending]);
}
