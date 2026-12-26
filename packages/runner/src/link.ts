import {
  accessClientIdHeader,
  accessClientSecretHeader,
  type CancelCheck,
  HubToRunner,
  type ReadAllowance,
  type ProgramAutoUpdate,
  type UpdatePrograms,
  type MachineReport, type MachineRequest,
  protocolVersion,
  runnerCloseCodes,
  runnerLinkPath,
  type RunnerToHub,
  runnerTokenHeader,
  type RunCheck,
  type RunnerLimits,
  type StorageSettings,
  type RetiredFolders,
  type LocalProjectTarget,
  type ChangeLocalProject,
  type ScaffoldLocalProject,
  type FlowArrivalAck,
  type SetFlowWatches,
} from "@super-agent2/protocol";
import WebSocket from "ws";
import type { RunnerConfig } from "./config.js";
import type { Works } from "./works.js";

export interface LinkSocket {
  send(text: string): void;
  close(): void;
  terminate(): void;
}

export interface LinkSocketEvents {
  open(): void;
  message(text: string): void;
  ping(): void;
  close(code: number, reason: string): void;
  refused(status: number): void;
}

export type Connect = (url: string, headers: Readonly<Record<string, string>>, events: LinkSocketEvents) => LinkSocket;

export type LinkEvent =
  | { readonly type: "connecting"; readonly url: string }
  | { readonly type: "connected"; readonly name: string; readonly version?: string }
  | { readonly type: "refused"; readonly status: number }
  | { readonly type: "closed"; readonly code: number; readonly reason: string }
  | { readonly type: "ignored"; readonly kind: string }
  | { readonly type: "retrying"; readonly delay: number };

export interface RunnerLinkOptions {
  readonly chat?: (message: MachineRequest) => void;
  readonly check?: (message: RunCheck | CancelCheck) => void;
  readonly config: RunnerConfig;
  readonly report: () => MachineReport;
  readonly connect?: Connect;
  readonly retryDelay?: (attempt: number) => number;
  readonly silenceMilliseconds?: number;
  readonly android?: boolean;
  readonly onEvent?: (event: LinkEvent) => void;
  readonly works?: () => Pick<Works, "held" | "receive" | "connected" | "disconnected"> | undefined;
  readonly readAllowance?: (request: ReadAllowance) => void;
  readonly refreshPrograms?: (id: string) => void;
  readonly updatePrograms?: (request: UpdatePrograms) => void;
  readonly setAutoUpdate?: (settings: ProgramAutoUpdate) => void;
  readonly retiredFolders?: (message: RetiredFolders) => void;
  readonly setStorage?: (settings: StorageSettings) => void;
  readonly setLimits?: (limits: RunnerLimits) => void;
  readonly setLocalProjects?: (projects: readonly LocalProjectTarget[]) => void;
  readonly scaffold?: (request: ScaffoldLocalProject) => void;
  readonly changeProject?: (request: ChangeLocalProject) => void;
  readonly setFlowWatches?: (message: SetFlowWatches) => void;
  readonly flowArrived?: (ack: FlowArrivalAck) => void;
}

export interface RunnerLink {
  start(): void;
  pause(): void;
  update(): void;
  connected(): boolean;
  send(message: RunnerToHub): void;
  close(): Promise<void>;
}

export function linkUrl(hub: string): string {
  const url = new URL(runnerLinkPath, hub);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export function defaultRetryDelay(attempt: number): number {
  return Math.min(30000, 1000 * 2 ** Math.min(attempt, 5));
}

export const connectWithWs: Connect = (url, headers, events) => {
  const socket = new WebSocket(url, { headers: { ...headers }, handshakeTimeout: 30000 });
  let refused = false;
  socket.on("open", () => events.open());
  socket.on("message", (data, binary) => {
    if (!binary) {
      events.message(String(data));
    }
  });
  socket.on("ping", () => events.ping());
  socket.on("unexpected-response", (_request, response) => {
    refused = true;
    events.refused(response.statusCode ?? 0);
    response.resume();
    socket.terminate();
  });
  socket.on("error", () => undefined);
  socket.on("close", (code, reason) => {
    events.close(refused ? 1006 : code, String(reason));
  });
  return {
    send: (text) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(text);
      }
    },
    close: () => socket.close(1000, "runner closing"),
    terminate: () => socket.terminate(),
  };
};

export function createRunnerLink(options: RunnerLinkOptions): RunnerLink {
  const { config } = options;
  const connect = options.connect ?? connectWithWs;
  const retryDelay = options.retryDelay ?? defaultRetryDelay;
  const silence = options.silenceMilliseconds ?? 60000;
  const emit = (event: LinkEvent) => options.onEvent?.(event);
  const ignored = new Set<string>();
  let socket: LinkSocket | undefined;
  let welcomed = false;
  let attempt = 0;
  let closing = false;
  let paused = false;
  let connecting: LinkSocket | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let watchdog: NodeJS.Timeout | undefined;
  let heard = Date.now();

  const cancelTimers = () => {
    clearTimeout(retryTimer);
    clearTimeout(watchdog);
    retryTimer = undefined;
    watchdog = undefined;
  };

  const heardFromHub = () => {
    if (paused) return;
    if (options.android) watchdog?.refresh();
    else heard = Date.now();
  };

  const send = (message: RunnerToHub) => {
    socket?.send(JSON.stringify(message));
  };

  const unknownKind = (value: unknown): string | undefined => {
    if (typeof value !== "object" || value === null) {
      return undefined;
    }
    const type: unknown = Reflect.get(value, "type");
    return typeof type === "string" && !HubToRunner.options.some((option) => option.shape.type.value === type) ? type : undefined;
  };

  const schedule = () => {
    if (closing || paused) {
      return;
    }
    const delay = retryDelay(attempt);
    attempt += 1;
    emit({ type: "retrying", delay });
    retryTimer = setTimeout(open, delay);
  };

  const open = () => {
    retryTimer = undefined;
    if (closing || paused) {
      return;
    }
    const url = linkUrl(config.hub);
    emit({ type: "connecting", url });
    welcomed = false;
    let current: LinkSocket | undefined;
    let finished = false;
    const events: LinkSocketEvents = {
      open: () => {
        if (current !== connecting) return;
        connecting = undefined;
        if (closing || paused) {
          current?.terminate();
          return;
        }
        socket = current;
        if (options.android) {
          watchdog = setTimeout(() => current?.terminate(), silence);
          watchdog.unref();
        }
        heardFromHub();
        send({ type: "hello", protocol: protocolVersion, machine: options.report(), works: options.works?.()?.held() ?? [] });
      },
      message: (text) => {
        if (current === undefined || socket !== current) {
          return;
        }
        heardFromHub();
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          current.terminate();
          return;
        }
        const parsed = HubToRunner.safeParse(raw);
        if (!parsed.success) {
          const kind = unknownKind(raw);
          if (kind === undefined) {
            current.terminate();
            return;
          }
          if (!ignored.has(kind)) {
            ignored.add(kind);
            emit({ type: "ignored", kind });
          }
          return;
        }
        const message = parsed.data;
        if (paused) {
          if (message.type === "work.file") {
            watchdog?.refresh();
            options.works?.()?.receive(message);
          }
          return;
        }
        if (message.type === "welcome") {
          welcomed = true;
          attempt = 0;
          options.works?.()?.connected();
          emit({ type: "connected", name: message.name, ...(message.version === undefined ? {} : { version: message.version }) });
          return;
        }
        if (message.type === "machine.input" || message.type === "machine.part" || message.type === "machine.interrupt") { options.chat?.(message); return; }
        if (message.type === "programs.refresh") { options.refreshPrograms?.(message.id); return; }
        if (message.type === "programs.update") { options.updatePrograms?.(message); return; }
        if (message.type === "programs.auto") { options.setAutoUpdate?.(message.settings); return; }
        if (message.type === "allowance.read") { options.readAllowance?.(message); return; }
        if (message.type === "allowance.mode") return;
        if (message.type === "limits.set") { options.setLimits?.(message); return; }
        if (message.type === "storage.retired") { options.retiredFolders?.(message); return; }
        if (message.type === "storage.set") { options.setStorage?.(message.settings); return; }
        if (message.type === "projects.set") { options.setLocalProjects?.(message.projects); return; }
        if (message.type === "projects.scaffold") { options.scaffold?.(message); return; }
        if (message.type === "projects.change") { options.changeProject?.(message); return; }
        if (message.type === "flow.watches") { options.setFlowWatches?.(message); return; }
        if (message.type === "flow.arrival.ack") { options.flowArrived?.(message); return; }
        if (message.type === "check.run" || message.type === "check.cancel") { options.check?.(message); return; }
        options.works?.()?.receive(message);
      },
      ping: () => {
        if (socket === current) heardFromHub();
      },
      refused: (status) => emit({ type: "refused", status }),
      close: (code, reason) => {
        if (finished) {
          return;
        }
        finished = true;
        if (socket !== current && connecting !== current) return;
        if (options.android || paused) cancelTimers();
        if (connecting === current) connecting = undefined;
        if (socket === current) {
          socket = undefined;
        }
        welcomed = false;
        options.works?.()?.disconnected();
        if (paused) return;
        emit({ type: "closed", code, reason });
        if (code === runnerCloseCodes.revoked) {
          attempt = Math.max(attempt, 5);
        }
        schedule();
      },
    };
    current = connect(
      url,
      {
        ...(config.accessClientId === "" ? {} : { [accessClientIdHeader]: config.accessClientId }),
        ...(config.accessClientSecret === "" ? {} : { [accessClientSecretHeader]: config.accessClientSecret }),
        [runnerTokenHeader]: config.runnerToken,
      },
      events,
    );
    if (!finished && socket !== current) connecting = current;
  };

  const disconnect = () => {
    cancelTimers();
    welcomed = false;
    const previous = socket;
    const pending = connecting;
    socket = undefined;
    connecting = undefined;
    pending?.terminate();
    previous?.close();
    if (previous) options.works?.()?.disconnected();
  };

  return {
    start: () => {
      if (closing) return;
      if (paused) {
        disconnect();
        paused = false;
        attempt = 0;
      }
      if (socket || connecting || retryTimer) return;
      if (!options.android && watchdog === undefined) {
        watchdog = setInterval(() => {
          if (socket !== undefined && Date.now() - heard > silence) {
            socket.terminate();
          }
        }, Math.max(1000, Math.floor(silence / 4)));
        watchdog.unref();
      }
      open();
    },
    pause: () => {
      if (paused || closing) return;
      paused = true;
      cancelTimers();
      welcomed = false;
      if (!socket) {
        disconnect();
        return;
      }
      watchdog = setTimeout(disconnect, silence);
      watchdog.unref();
      send({ type: "report", machine: options.report() });
      send({ type: "phone.disconnect" });
    },
    update: () => {
      if (welcomed) {
        send({ type: "report", machine: options.report() });
      }
    },
    connected: () => welcomed,
    send,
    close: async () => {
      closing = true;
      disconnect();
    },
  };
}
