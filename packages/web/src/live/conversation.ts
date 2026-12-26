import type { Conversation, ConversationDetail, ConversationEntry, ServerMessage, Turn } from "@super-agent2/protocol";

export interface ConversationState {
  readonly id: string;
  readonly conversation: Conversation | undefined;
  readonly turns: readonly Turn[];
  readonly entries: readonly ConversationEntry[];
  readonly pending: readonly ConversationEntry[];
  readonly before: number | null;
  readonly loading: boolean;
}

export function emptyConversation(id: string): ConversationState {
  return { id, conversation: undefined, turns: [], entries: [], pending: [], before: null, loading: false };
}

export function shownEntries({ entries, pending, before }: ConversationState): readonly ConversationEntry[] {
  const earlier = before === null ? [] : pending.filter((entry) => entry.seq < before);
  return earlier.length === 0 ? entries : [...earlier, ...entries];
}

function newer(current: Conversation | undefined, incoming: Conversation, ties: boolean): Conversation | undefined {
  if (current === undefined || incoming.updatedAt > current.updatedAt || (ties && incoming.updatedAt === current.updatedAt)) {
    return incoming;
  }
  return current;
}

export function mergeTurn(turns: readonly Turn[], incoming: Turn): readonly Turn[] {
  const index = turns.findIndex((turn) => turn.id === incoming.id);
  if (index === -1) {
    return [...turns, incoming].sort((a, b) => a.startedAt - b.startedAt);
  }
  const current = turns[index];
  if (current === undefined || (current.state !== "running" && incoming.state === "running")) {
    return turns;
  }
  const next = [...turns];
  next[index] = incoming;
  return next;
}

function indexOfEntry(entries: readonly ConversationEntry[], id: string): number {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (entries[index]?.id === id) {
      return index;
    }
  }
  return -1;
}

function placeEntry(entries: readonly ConversationEntry[], incoming: ConversationEntry, replace: boolean): readonly ConversationEntry[] {
  const index = indexOfEntry(entries, incoming.id);
  if (index !== -1) {
    if (!replace) {
      return entries;
    }
    const next = [...entries];
    next[index] = incoming;
    return next;
  }
  let position = entries.length;
  while (position > 0 && (entries[position - 1]?.seq ?? 0) > incoming.seq) {
    position -= 1;
  }
  return [...entries.slice(0, position), incoming, ...entries.slice(position)];
}

export function appendTo(entry: ConversationEntry, field: "text" | "output", text: string): ConversationEntry | undefined {
  return field === "text" && entry.kind === "text" ? { ...entry, text: entry.text + text } : undefined;
}

export function receive(state: ConversationState, message: ServerMessage): ConversationState {
  switch (message.type) {
    case "conversation": {
      if (message.conversation.id !== state.id) {
        return state;
      }
      const conversation = newer(state.conversation, message.conversation, true);
      return conversation === state.conversation ? state : { ...state, conversation };
    }
    case "turn": {
      if (message.turn.conversation !== state.id) {
        return state;
      }
      const turns = mergeTurn(state.turns, message.turn);
      return turns === state.turns ? state : { ...state, turns };
    }
    case "entry": {
      if (message.entry.conversation !== state.id) {
        return state;
      }
      if (state.before !== null && message.entry.seq < state.before) {
        const pending = state.pending.some(({ id }) => id === message.entry.id);
        return pending ? { ...state, pending: placeEntry(state.pending, message.entry, true) } : state;
      }
      return { ...state, entries: placeEntry(state.entries, message.entry, true) };
    }
    case "topic.page": {
      if (message.conversation !== state.id || message.through !== state.before) {
        return state;
      }
      return {
        ...state, entries: [...message.entries, ...state.entries], turns: message.turns.reduce(mergeTurn, state.turns),
        before: message.before, loading: false,
      };
    }
    case "delta": {
      if (message.conversation !== state.id) {
        return state;
      }
      const index = indexOfEntry(state.entries, message.entry);
      const current = state.entries[index];
      const changed = current === undefined ? undefined : appendTo(current, message.field, message.text);
      if (changed === undefined) {
        return state;
      }
      const entries = [...state.entries];
      entries[index] = changed;
      return { ...state, entries };
    }
    default:
      return state;
  }
}

export function openWindow({ conversation, turns, entries, pending, before }: ConversationDetail): ConversationState {
  return { id: conversation.id, conversation, turns, entries, pending, before, loading: false };
}

export function receiveOwn(state: ConversationState, entry: ConversationEntry): ConversationState {
  if (entry.conversation !== state.id) {
    return state;
  }
  const entries = placeEntry(state.entries, entry, false);
  return entries === state.entries ? state : { ...state, entries };
}

export function unsettled(entry: ConversationEntry, finished: ReadonlySet<string>): boolean {
  switch (entry.kind) {
    case "owner":
      return !entry.taken;
    case "tool":
      return entry.state === "running" || !finished.has(entry.turn);
    case "text":
      return !finished.has(entry.turn);
    case "question":
      return entry.answer === null;
    case "hold":
      return entry.state === "waiting";
    case "notice":
    case "delivery":
    case "chains":
      return false;
  }
}

export function runningTurn(state: ConversationState): Turn | undefined {
  return state.turns.findLast((turn) => turn.state === "running");
}

export function isWorking(state: ConversationState): boolean {
  return state.conversation === undefined ? runningTurn(state) !== undefined : state.conversation.state === "working";
}
