import type { Conversation, ConversationList } from "@super-agent2/protocol";

function order(a: Conversation, b: Conversation): number {
  return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function pick(current: Conversation | undefined, incoming: Conversation, ties: boolean): Conversation {
  if (current === undefined || incoming.updatedAt > current.updatedAt || (ties && incoming.updatedAt === current.updatedAt)) {
    return incoming;
  }
  if (incoming.updatedAt === current.updatedAt && current.preview && incoming.preview
    && current.preview.incoming === incoming.preview.incoming && incoming.preview.unread < current.preview.unread) {
    return { ...current, preview: { ...current.preview, unread: incoming.preview.unread } };
  }
  return current;
}

export function upsertConversation(list: readonly Conversation[], incoming: Conversation): readonly Conversation[] {
  const current = list.find((conversation) => conversation.id === incoming.id);
  const chosen = pick(current, incoming, true);
  if (chosen === current) {
    return list;
  }
  return [...list.filter((conversation) => conversation.id !== incoming.id), chosen].sort(order);
}

export function mergeConversations(list: readonly Conversation[], fetched: readonly Conversation[]): readonly Conversation[] {
  const byId = new Map(list.map((conversation) => [conversation.id, conversation]));
  for (const incoming of fetched) {
    byId.set(incoming.id, pick(byId.get(incoming.id), incoming, false));
  }
  return [...byId.values()].sort(order);
}

export function overlayConversations(base: readonly Conversation[], live: readonly Conversation[]): readonly Conversation[] {
  return [...new Map([...base, ...live].map((conversation) => [conversation.id, conversation])).values()].sort(order);
}

export function completeList(base: ConversationList | undefined, answer: ConversationList): ConversationList | undefined {
  if (answer.since === undefined) return answer;
  if (base === undefined || base.revision !== answer.since) return undefined;
  const { since: _, removed = [], ...list } = answer;
  const changed = new Map(answer.conversations.map((conversation) => [conversation.id, conversation]));
  const gone = new Set(removed);
  const kept = base.conversations.flatMap((conversation) => {
    const next = changed.get(conversation.id) ?? conversation;
    changed.delete(conversation.id);
    return gone.has(conversation.id) ? [] : [next];
  });
  return { ...list, conversations: [...kept, ...changed.values()] };
}
