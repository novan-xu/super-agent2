import { type ClientMessage, ServerMessage, type ToolEntry, type TopicResume, type TopicScope } from "@super-agent2/protocol";
import { reconnectDelay } from "../live/reconnect.js";
import { topicScopeKey } from "../live/topic-scope.js";

export type SocketStatus = "connecting" | "open" | "closed";

export interface SocketEvents {
  open(): void;
  close(): void;
  message(data: unknown): void;
}

export interface SocketLike {
  isOpen(): boolean;
  send(data: string): void;
  close(): void;
}

let lastInteraction = Date.now();

export function trackActivity(send: (message: ClientMessage) => void): () => void {
  let lastSent = 0;
  const report = (visible: boolean) => {
    lastSent = Date.now();
    send({ type: "page.activity", visible, idleMilliseconds: Math.max(0, lastSent - lastInteraction) });
  };
  const hide = () => report(false);
  const visible = () => {
    if (document.hidden) return hide();
    lastInteraction = Date.now();
    report(true);
  };
  const interact = () => {
    if (document.hidden) return;
    lastInteraction = Date.now();
    if (lastInteraction - lastSent >= 1000) report(true);
  };
  const events = ["pointerdown", "keydown", "input", "click", "wheel", "touchmove"];
  for (const event of events) document.addEventListener(event, interact, { capture: true, passive: true });
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("focus", visible);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", visible);
  report(!document.hidden);
  return () => {
    for (const event of events) document.removeEventListener(event, interact, true);
    document.removeEventListener("visibilitychange", visible);
    window.removeEventListener("focus", visible);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", visible);
  };
}

export function browserSocket(url: string, events: SocketEvents): SocketLike {
  const socket = new WebSocket(url);
  let stop = () => {};
  socket.onopen = () => {
    stop = trackActivity((message) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    });
    events.open();
  };
  socket.onclose = () => { stop(); events.close(); };
  socket.onmessage = (event) => events.message(event.data);
  return {
    isOpen: () => socket.readyState === WebSocket.OPEN,
    send: (data) => socket.send(data),
    close: () => { stop(); socket.close(); },
  };
}

export type Schedule = (run: () => void, delay: number) => () => void;

const connectLimit = 15_000;

const probeInterval = 25_000;

const answerLimit = 4_000;

export interface HubSocketOptions {
  readonly url: string;
  readonly create: (url: string, events: SocketEvents) => SocketLike;
  readonly schedule: Schedule;
  readonly topicFrom?: (conversation: string) => string | undefined;
  readonly resumeTopic?: (conversation: string) => TopicResume | undefined;
  readonly streamBounded?: () => boolean;
  readonly openedTool?: () => ToolEntry | null;
  readonly streamRevision?: () => number | undefined;
  readonly resumeStream?: () => number | undefined;
  readonly resumeTicket?: (ticket: number) => number;
  readonly onMessage: (message: ServerMessage) => void;
  readonly onStatus: (status: SocketStatus) => void;
  readonly onOpen: () => void;
}

export class HubSocket {
  private socket: SocketLike | undefined;
  private attempt = 0;
  private cancelRetry: (() => void) | undefined;
  private watching: string | null = null;
  private watchingStream = false;
  private streamScope: TopicScope | undefined;
  private streamSubscription = 0;
  private watchingTicket: number | null = null;
  private watchedTool: string | undefined;
  private running = false;
  private answersPing = false;
  private disarmGuard: (() => void) | undefined;
  private probing = false;

  constructor(private readonly options: HubSocketOptions) {}

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.connect();
  }

  stop(): void {
    this.running = false;
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    this.drop();
  }

  watch(conversation: string | null): void {
    if (conversation === this.watching) {
      return;
    }
    const previous = this.watching;
    this.watching = conversation;
    if (previous !== null) {
      this.send({ type: "unwatch", conversation: previous });
    }
    if (conversation !== null) {
      this.followTopic(conversation);
    }
  }

  watchTicket(ticket: number | null): void {
    if (ticket === this.watchingTicket) {
      return;
    }
    const previous = this.watchingTicket;
    this.watchingTicket = ticket;
    if (previous !== null) {
      this.send({ type: "unwatch.ticket", ticket: previous });
    }
    if (ticket !== null) {
      this.send({ type: "watch.ticket", ticket, after: this.ticketAfter(ticket) });
    }
  }

  watchStream(watching: boolean, scope?: TopicScope, restart = false): void {
    if (!restart && watching === this.watchingStream && (!watching || topicScopeKey(scope) === topicScopeKey(this.streamScope))) {
      return;
    }
    this.watchingStream = watching;
    this.streamScope = scope;
    this.streamSubscription += 1;
    if (watching) {
      this.followStream();
    } else {
      this.send({ type: "unwatch.stream" });
    }
  }

  markRead(conversation: string, through: number): void {
    this.send({ type: "topic.read", conversation, through });
  }

  readStream(before: number): void {
    this.send({ type: "read.stream", before });
  }

  private followTopic(conversation: string): void {
    const from = this.options.topicFrom?.(conversation);
    const resume = this.options.resumeTopic?.(conversation);
    this.send({ type: "watch", conversation, snapshot: true, ...(from === undefined ? {} : { from }), ...(resume === undefined ? {} : { resume }) });
  }

  readTopic(conversation: string, before: number, from?: string): void {
    this.send({ type: "read.topic", conversation, before, ...(from === undefined ? {} : { from }) });
  }

  watchTool(tool: ToolEntry): void {
    this.watchedTool = tool.summary === true ? tool.id : undefined;
    this.followTool(tool);
  }

  unwatchTool({ id }: ToolEntry): void {
    if (this.watchedTool !== id) return;
    this.watchedTool = undefined;
    this.send({ type: "unwatch.tool", entry: id });
  }

  private followTool({ conversation, id }: ToolEntry): void {
    if (this.watchedTool === id) this.send({ type: "watch.tool", conversation, entry: id });
  }

  private followStream(): void {
    const after = this.options.resumeStream?.();
    const revision = this.options.streamRevision?.();
    this.send({
      type: "watch.stream",
      ...(after === undefined ? {} : { after }),
      ...(after !== undefined && this.options.streamBounded?.() === true ? { bounded: true as const } : {}),
      ...(this.streamScope === undefined ? {} : { scope: this.streamScope, subscription: this.streamSubscription, revision }),
    });
  }

  private ticketAfter(ticket: number): number {
    return this.options.resumeTicket?.(ticket) ?? 0;
  }

  wake(): void {
    if (!this.running) return;
    if (this.socket === undefined) this.reconnect();
    else if (this.socket.isOpen()) this.probe();
    else this.awaitAnswer();
  }

  reconnect(): void {
    if (!this.running) {
      return;
    }
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    this.attempt = 0;
    this.drop();
    this.connect();
  }

  private send(message: ClientMessage): void {
    if (this.socket?.isOpen() === true) {
      this.socket.send(JSON.stringify(message));
    }
  }

  private arm(run: () => void, delay: number): void {
    this.disarmGuard?.();
    this.disarmGuard = this.options.schedule(run, delay);
  }

  private probe(): void {
    if (!this.answersPing || this.probing) return;
    this.probing = true;
    this.send({ type: "ping" });
    this.awaitAnswer();
  }

  private awaitAnswer(): void {
    this.arm(() => this.reconnect(), answerLimit);
  }

  private heard(): void {
    if (this.probing) this.awaitAnswer();
    else if (this.answersPing) this.arm(() => this.probe(), probeInterval);
    else this.disarm();
  }

  private disarm(): void {
    this.disarmGuard?.();
    this.disarmGuard = undefined;
    this.probing = false;
  }

  private drop(): void {
    this.disarm();
    this.answersPing = false;
    const socket = this.socket;
    this.socket = undefined;
    if (socket !== undefined) {
      try {
        socket.close();
      } catch {
        return;
      }
    }
  }

  private connect(): void {
    this.options.onStatus("connecting");
    let socket: SocketLike | undefined;
    const events: SocketEvents = {
      open: () => {
        if (this.socket !== socket) {
          return;
        }
        this.attempt = 0;
        this.options.onStatus("open");
        if (this.watchingStream) {
          this.followStream();
        }
        if (this.watching !== null) {
          this.followTopic(this.watching);
        }
        const tool = this.options.openedTool?.();
        if (tool != null) {
          this.followTool(tool);
        }
        if (this.watchingTicket !== null) {
          this.send({ type: "watch.ticket", ticket: this.watchingTicket, after: this.ticketAfter(this.watchingTicket) });
        }
        this.options.onOpen();
      },
      message: (data) => {
        if (this.socket !== socket || typeof data !== "string") {
          return;
        }
        this.heard();
        let value: unknown;
        try {
          value = JSON.parse(data);
        } catch {
          return;
        }
        const parsed = ServerMessage.safeParse(value);
        if (parsed.success) {
          const message = parsed.data;
          if (message.type === "pong") {
            this.probing = false;
            this.heard();
            return;
          }
          if (message.type === "hello" && message.answersPing === true) {
            this.answersPing = true;
            this.heard();
          }
          if (message.type === "stream.page" || message.type === "stream.entry") {
            const expected = this.streamScope === undefined ? undefined : this.streamSubscription;
            if (!this.watchingStream || message.subscription !== expected) {
              return;
            }
          }
          this.options.onMessage(message);
        }
      },
      close: () => {
        if (this.socket === socket) {
          this.disarm();
          this.answersPing = false;
          this.socket = undefined;
          this.retry();
        }
      },
    };
    try {
      socket = this.options.create(this.options.url, events);
    } catch {
      this.retry();
      return;
    }
    this.socket = socket;
    this.arm(() => {
      this.drop();
      this.retry();
    }, connectLimit);
  }

  private retry(): void {
    this.options.onStatus("closed");
    if (!this.running) {
      return;
    }
    const delay = reconnectDelay(this.attempt);
    this.attempt += 1;
    this.cancelRetry = this.options.schedule(() => {
      this.cancelRetry = undefined;
      if (this.running && this.socket === undefined) {
        this.connect();
      }
    }, delay);
  }
}
