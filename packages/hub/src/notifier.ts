import { text } from "@super-agent2/catalog";
import { cardAddress, type PushPayload, type WaitingCard } from "@super-agent2/protocol";
import type { HubDatabase } from "./database.js";
import { maximumPlaintext, type PushSender } from "./push.js";
import type { SubscriptionStore } from "./subscriptions.js";
import type { Waiting } from "./waiting.js";

export interface Notifier {
  idle(): Promise<void>;
  close(): Promise<void>;
}

export interface NotifiedCards {
  keys(): Set<string>;
  add(keys: readonly string[]): void;
  remove(keys: readonly string[]): void;
}

const adoptOpenCards = "";

export function createNotifiedCards({ connection }: HubDatabase): NotifiedCards {
  const select = connection.prepare("SELECT key FROM notified_cards");
  const insert = connection.prepare("INSERT OR IGNORE INTO notified_cards (key) VALUES (?)");
  const remove = connection.prepare("DELETE FROM notified_cards WHERE key = ?");
  return {
    keys: () => new Set(select.all().map((row) => String(row["key"]))),
    add: (keys) => {
      for (const key of keys) insert.run(key);
    },
    remove: (keys) => {
      for (const key of keys) remove.run(key);
    },
  };
}

export interface NotifierOptions {
  readonly waiting: Waiting;
  readonly notified: NotifiedCards;
  readonly store: SubscriptionStore;
  readonly sender: PushSender;
  readonly vapidKey: string;
  readonly allowed?: () => boolean;
}

const ellipsis = "…";

export function fitsPush(payload: PushPayload): boolean {
  return Buffer.byteLength(JSON.stringify(payload), "utf8") <= maximumPlaintext;
}

const titleLength = 80;
const bodyLength = 160;

function clip(value: string, length: number): string {
  const characters = [...value.slice(0, length * 2 + 1)];
  return characters.length <= length ? value : `${characters.slice(0, length - 1).join("")}${ellipsis}`;
}

export function fitted(payload: PushPayload): PushPayload {
  const shaped = { ...payload, title: clip(payload.title, titleLength), body: clip(payload.body, bodyLength) };
  if (fitsPush(shaped)) return shaped;
  const characters = [...shaped.body];
  const clipped = (count: number): PushPayload => ({ ...shaped, body: `${characters.slice(0, count).join("")}${ellipsis}` });
  let low = 0;
  let high = characters.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fitsPush(clipped(middle))) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return clipped(low);
}

export function holdPayload(key: string, target: string, command: string): PushPayload {
  const shaped = (shown: string): PushPayload => ({
    title: text("waiting.title"),
    body: text("notice.waiting.hold", { target, command: shown }),
    url: cardAddress(key),
    tag: key,
  });
  const whole = shaped(command);
  if (fitsPush(whole)) {
    return whole;
  }
  const characters = [...command];
  const clipped = (count: number) => shaped(`${characters.slice(0, count).join("")}${ellipsis}`);
  let low = 0;
  let high = characters.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fitsPush(clipped(middle))) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  const shortest = clipped(low);
  return fitsPush(shortest) ? shortest : { ...shortest, body: text("notice.waiting.holdPlain") };
}

export function payloadOf(card: WaitingCard): PushPayload {
  switch (card.kind) {
    case "hold":
      return holdPayload(card.key, card.command.target, card.command.command);
    case "approval":
      return {
        title: text("waiting.title"),
        body: text("flows.run.approvalPush", { node: card.ticket.approval?.title ?? text("adoption.title") }),
        url: cardAddress(card.key),
        tag: card.key,
      };
    case "start":
      return {
        title: text("waiting.title"),
        body: text("notice.waiting.start"),
        url: cardAddress(card.key),
        tag: "start",
      };
    case "stuck":
      return {
        title: text("waiting.title"),
        body: text("notice.waiting.stuck", { ticket: card.ticket.code, round: card.ticket.stuck?.round ?? card.ticket.round }),
        url: cardAddress(card.key),
        tag: card.key,
      };
  }
}

export function noticeKey(card: WaitingCard): string | undefined {
  if (card.kind === "approval") return undefined;
  if (card.kind === "start") {
    return card.before.length === 0 ? `${card.key}:ready` : undefined;
  }
  return card.key;
}

export function arrivals(known: ReadonlySet<string>, cards: readonly WaitingCard[]): WaitingCard[] {
  const arrived = cards.filter((card) => {
    const key = noticeKey(card);
    return key !== undefined && !known.has(key);
  });
  const holds = arrived.filter((card) => card.kind !== "start");
  const start = arrived.find((card) => card.kind === "start");
  return start === undefined ? holds : [...holds, start];
}

function noticeKeys(cards: readonly WaitingCard[]): string[] {
  return cards.flatMap((card) => {
    const key = noticeKey(card);
    return key === undefined ? [] : [key];
  });
}

export function createNotifier(options: NotifierOptions): Notifier {
  const pending = new Set<Promise<void>>();
  const open = options.waiting.cards();
  const known = new Set(noticeKeys(open));
  let closed = false;

  const deliver = async (card: WaitingCard): Promise<boolean> => {
    const payload = payloadOf(card);
    const targets = options.store.list(options.vapidKey);
    const outcomes = await Promise.all(
      targets.map(async (target) => {
        const outcome = await options.sender.send(target, payload).catch(() => "failed" as const);
        if (outcome === "gone") {
          options.store.remove(target.endpoint);
        }
        return outcome;
      }),
    );
    return outcomes.includes("sent") || !outcomes.includes("failed");
  };

  const forget = (present: ReadonlySet<string>) => {
    options.notified.remove([...options.notified.keys()].filter((key) => !present.has(key)));
  };

  const announce = (before: ReadonlySet<string>, cards: readonly WaitingCard[]) => {
    if (closed) return;
    const added = noticeKeys(cards).filter((key) => !before.has(key));
    if (options.allowed?.() === false) {
      options.notified.add(added);
      return;
    }
    const starts = new Set(noticeKeys(cards.filter((card) => card.kind === "start")));
    for (const card of arrivals(before, cards)) {
      const covered = card.kind === "start" ? added.filter((key) => starts.has(key)) : [card.key];
      const work = deliver(card)
        .then((delivered) => {
          if (delivered) options.notified.add(covered.filter((key) => known.has(key)));
        })
        .catch(() => undefined)
        .finally(() => pending.delete(work));
      pending.add(work);
    }
  };

  const unsubscribe = options.waiting.subscribe((cards) => {
    const present = new Set(noticeKeys(cards));
    const before = new Set(known);
    known.clear();
    for (const key of present) {
      known.add(key);
    }
    forget(present);
    announce(before, cards);
  });

  const stored = options.notified.keys();
  if (stored.has(adoptOpenCards)) {
    options.notified.add([...known]);
  }
  forget(known);
  if (!stored.has(adoptOpenCards)) {
    announce(stored, open);
  }

  const idle = async (): Promise<void> => {
    while (pending.size > 0) {
      await Promise.all([...pending]);
    }
  };

  return {
    idle,
    close: async () => {
      closed = true;
      unsubscribe();
      await idle();
    },
  };
}
