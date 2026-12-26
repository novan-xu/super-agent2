import { type Conversation, type ConversationDetail, type ConversationEntry, type ServerMessage, type TopicResume, topicResumeLimit, type TopicResumed, topicWindowSize, type Turn } from "@super-agent2/protocol";

export interface ConversationState {
  readonly id: string;
  readonly conversation: Conversation | undefined;
  readonly turns: readonly Turn[];
  readonly entries: readonly ConversationEntry[];
  readonly pending: readonly ConversationEntry[];
  readonly before: number | null;
  readonly loading: boolean;
  readonly through: number;
  readonly revision?: number | undefined;
  readonly stale?: "cached" | "offline" | undefined;
}

export function emptyConversation(id: string): ConversationState {
  return { id, conversation: undefined, turns: [], entries: [], pending: [], before: null, loading: false, through: 0 };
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

const liveTypes: ReadonlySet<ServerMessage["type"]> = new Set(["turn", "entry", "delta", "topic.page"]);

export function receive(state: ConversationState, message: ServerMessage): ConversationState {
  if (state.stale !== undefined && liveTypes.has(message.type)) return state;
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
      return { ...state, entries: placeEntry(state.entries, message.entry, true), through: Math.max(state.through, message.entry.seq) };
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

export function openWindow({ conversation, turns, entries, pending, before, revision }: ConversationDetail): ConversationState {
  return { id: conversation.id, conversation, turns, entries, pending, before, loading: false, through: entries.at(-1)?.seq ?? 0, revision };
}

export function suspend(state: ConversationState): ConversationState {
  return state.conversation === undefined || state.stale !== undefined ? state : { ...state, stale: "offline" };
}

export function trimConversation(state: ConversationState): ConversationState {
  const cut = state.entries.length - topicWindowSize * 2;
  const first = state.entries[cut];
  if (cut <= 0 || first === undefined) return state;
  const waiting = state.entries.slice(0, cut).filter((entry) => (entry.kind === "question" && entry.answer === null) || (entry.kind === "hold" && entry.state === "waiting"));
  const entries = state.entries.slice(cut);
  const shown = new Set(entries.flatMap((entry) => (entry.kind === "owner" || entry.turn === null ? [] : [entry.turn])));
  const turns = state.turns.filter((turn) => shown.has(turn.id) || turn.state === "running" || turn.startedAt >= first.at);
  return { ...state, entries, turns, pending: [...state.pending, ...waiting], before: first.seq };
}

export function cachedConversation(state: ConversationState, row: Conversation | undefined): ConversationState {
  return { ...trimConversation(state), conversation: row === undefined ? state.conversation : newer(state.conversation, row, true), loading: false, stale: "cached" };
}

const recentEntries = 20;

export function resumeOf(state: ConversationState): TopicResume | undefined {
  if (state.conversation === undefined || state.revision === undefined) return undefined;
  const turns = new Map(state.turns.map((turn) => [turn.id, turn.state !== "running"]));
  const settled = new Set(state.turns.filter((turn) => turn.state !== "running").map((turn) => turn.id));
  const recent = state.entries.length - recentEntries;
  const open = state.entries.flatMap((entry, index) => {
    if (entry.kind === "notice") return index >= recent && entry.id.startsWith("task-work-") ? [entry.id] : [];
    if ((entry.kind === "text" || entry.kind === "tool") && !turns.has(entry.turn) && index < recent) return [];
    return unsettled(entry, settled) ? [entry.id] : [];
  });
  open.push(...state.turns.filter((turn) => turn.state === "running").map((turn) => turn.id));
  if (open.length > topicResumeLimit) return undefined;
  const start = state.entries[0]?.id;
  return { revision: state.revision, after: state.through, before: state.before, open, ...(start === undefined ? {} : { start }) };
}

export function receiveResumed(state: ConversationState, message: TopicResumed): ConversationState {
  const inside = message.entries.filter((entry) => state.before === null || entry.seq >= state.before);
  return {
    ...state,
    conversation: message.conversation,
    entries: inside.reduce<readonly ConversationEntry[]>((entries, entry) => placeEntry(entries, entry, true), state.entries),
    turns: message.turns.reduce(mergeTurn, state.turns),
    pending: message.pending,
    through: inside.reduce((through, entry) => Math.max(through, entry.seq), state.through),
    loading: false,
    stale: undefined,
  };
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
