import { createHash } from "node:crypto";
import type { Conversation } from "@super-agent2/protocol";

const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 22);

export function revised<T extends object>(value: T, known: string | null): (T & { readonly revision: string }) | { readonly revision: string; readonly unchanged: true } {
  const revision = digest(value);
  return revision === known ? { revision, unchanged: true } : { ...value, revision };
}

export interface TopicListChange {
  readonly revision: string;
  readonly conversations: readonly Conversation[];
  readonly since?: string;
  readonly removed?: readonly string[];
}

export function createTopicListRevisions(remembered = 64): (topics: readonly Conversation[], since: string | null) => TopicListChange {
  const lists = new Map<string, ReadonlyMap<string, string>>();
  return (topics, since) => {
    const rows = new Map(topics.map((topic) => [topic.id, digest(topic)]));
    const revision = digest([...rows].sort(([a], [b]) => (a < b ? -1 : 1)));
    lists.delete(revision);
    lists.set(revision, rows);
    const oldest = lists.keys().next().value;
    if (lists.size > remembered && oldest !== undefined) lists.delete(oldest);
    const base = since === null ? undefined : lists.get(since);
    if (since === null || base === undefined) return { revision, conversations: topics };
    return {
      revision, since,
      conversations: topics.filter(({ id }) => base.get(id) !== rows.get(id)),
      removed: [...base.keys()].filter((id) => !rows.has(id)),
    };
  };
}
