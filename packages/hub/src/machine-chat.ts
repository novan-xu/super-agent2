import { randomUUID } from "node:crypto";
import {
  type Attachment, type BrainMessage, type MachineChat, MachineEngine, type MachineReply,
  type MachineStatus, type MachineTurnReason, machineTurnReasons, programIsConfigured, type Turn,
} from "@super-agent2/protocol";
import type { AttachmentStore } from "./attachments.js";
import type { HubDatabase } from "./database.js";
import type { StartDefaults } from "./defaults.js";
import type { Runners } from "./runners.js";

export interface ChatOptions {
  readonly builtInRunner: string | undefined;
  readonly runners: Runners;
  readonly defaults: StartDefaults;
  readonly attachments: AttachmentStore;
  readonly memory: () => string;
  readonly repositories: () => string[];
}

interface Hooks {
  create(name: string): string;
  announce(id: string): void;
  running(id: string): Turn | undefined;
  summary(id: string): string;
  start(id: string, turn: string, engine: MachineEngine, model: string, input: string): void;
  receive(event: BrainMessage): void;
  next(id: string, turn: string, available: boolean): void;
  cancel(id: string, turn: string): void;
  handoff(id: string, turn: string, text: string, repository: string | null, attachments: Attachment[]): void;
}

function choices(machine: MachineStatus, defaults: StartDefaults) {
  const table = defaults.table();
  const unavailable = defaults.out();
  const models = defaults.antigravityOut();
  const order: MachineEngine[] = [...defaults.order(false), "antigravity"];
  return order.flatMap((engine) => {
    const program = machine.report?.programs.find((item) => item.id === engine && programIsConfigured(item));
    if (!program || unavailable.has(engine) || program.problem !== null) return [];
    const preferred = engine === "antigravity" ? table.antigravity : [table[engine].standard];
    const available = program.models.filter((item) => engine !== "antigravity" || !models.has(item.id));
    const configured = preferred.find(({ model, effort }) => available.some((item) => item.id === model && item.efforts.includes(effort)));
    const fallback = available.find((item) => item.efforts.length > 0);
    const choice = configured ?? (fallback && { model: fallback.id, effort: fallback.efforts[0]! });
    return choice ? [{ engine, ...choice }] : [];
  });
}

export function machineChats({ connection }: HubDatabase, options: ChatOptions, hooks: Hooks) {
  const { runners, defaults } = options;
  const current = connection.prepare("SELECT chat_topic FROM machines WHERE name = ? AND revoked_at IS NULL");
  const assign = connection.prepare("UPDATE machines SET chat_topic = ? WHERE name = ?");
  const read = connection.prepare("SELECT machine_engine, machine_pin, machine_session FROM conversations WHERE id = ?");
  const active = new Map<string, MachineChat>();
  const files = new Map<string, Map<string, Attachment>>();
  const retired = (name: string): MachineChat => ({ name, online: false, retired: true, engines: [], engine: null, pinned: false });
  const describe = (id: string, machine: MachineStatus): MachineChat => {
    const row = read.get(id)!;
    const engines = choices(machine, defaults).map(({ engine }) => engine);
    const pin = MachineEngine.nullable().parse(row.machine_pin);
    const last = MachineEngine.nullable().parse(row.machine_engine);
    const online = machine.online && machine.report?.machineChat === true;
    const engine = hooks.running(id) ? last : pin ?? engines[0] ?? last;
    return { name: machine.name, online, engines, engine, pinned: pin !== null };
  };
  const stop = (id: string, turn: string, reason: MachineTurnReason) => {
    files.delete(turn);
    hooks.cancel(id, turn);
    hooks.receive({ type: "turn.finished", conversation: id, turn, outcome: "interrupted", reason });
  };
  const refresh = () => {
    const remaining = new Set(active.keys());
    for (const machine of runners.statuses()) {
      if (machine.name === options.builtInRunner) continue;
      if (machine.system === "android" || machine.report?.platform === "android") continue;
      const row = current.get(machine.name);
      if (!row) continue;
      let id = row.chat_topic;
      if (typeof id !== "string") {
        id = hooks.create(machine.name);
        assign.run(id, machine.name);
      }
      remaining.delete(id);
      const chat = describe(id, machine);
      const changed = JSON.stringify(active.get(id)) !== JSON.stringify(chat);
      active.set(id, chat);
      const turn = hooks.running(id);
      if (turn && !chat.online) stop(id, turn.id, machineTurnReasons.disconnected);
      if (changed) hooks.announce(id);
    }
    for (const id of remaining) {
      active.delete(id);
      const turn = hooks.running(id);
      if (turn) stop(id, turn.id, machineTurnReasons.revoked);
      hooks.announce(id);
    }
  };
  const setSession = connection.prepare("UPDATE conversations SET machine_session = ? WHERE id = ?");
  const receive = (name: string, { event }: MachineReply) => {
    const { conversation: id, turn } = event;
    if (active.get(id)?.name !== name || hooks.running(id)?.id !== turn) return;
    const granted = files.get(turn);
    if (event.type === "fetch") {
      const { offset, id: file } = event;
      const reply = (data: string | null) => {
        if (files.has(turn)) runners.sendChat?.(name, { type: "machine.part", conversation: id, turn, id: file, offset, data });
      };
      const attachment = granted?.get(file);
      if (!attachment || offset >= attachment.size) return reply(null);
      void options.attachments.read(file, offset, Math.min(256 * 1024, attachment.size - offset))
        .then((bytes) => reply(bytes.toString("base64")), () => reply(null));
      return;
    }
    if (event.type === "session") {
      setSession.run(event.session, id);
      return;
    }
    if (event.type === "handoff") {
      const repository = options.repositories().find((project) => project.toLowerCase() === event.repository?.toLowerCase());
      hooks.handoff(id, turn, event.text, repository ?? null, [...(granted?.values() ?? [])]);
      return;
    }
    if (event.type === "turn.finished") files.delete(turn);
    hooks.receive(event);
    if (event.type === "turn.finished") {
      refresh();
      const chat = active.get(id);
      hooks.next(id, turn, !!chat?.online && !!chat.engine && chat.engines.includes(chat.engine));
    }
  };
  runners.bindChat?.(receive);
  const unsubscribe = defaults.subscribe(refresh);
  for (const row of connection.prepare("SELECT id FROM conversations WHERE machine_name IS NOT NULL AND state = 'working'").all()) {
    const id = String(row.id);
    const turn = hooks.running(id);
    if (turn) stop(id, turn.id, machineTurnReasons.hubRestarted);
  }
  return {
    refresh, close: unsubscribe,
    list: () => [...active.keys()],
    get: (id: string, name: string) => active.get(id) ?? retired(name),
    switch(id: string, engine: MachineEngine | null) {
      const chat = active.get(id);
      if (!chat?.online || hooks.running(id) || (engine !== null && !chat.engines.includes(engine))) return false;
      connection.prepare("UPDATE conversations SET machine_pin = ?, machine_session = NULL WHERE id = ?").run(engine, id);
      refresh();
      return true;
    },
    interrupt(id: string, turn: string) {
      const name = active.get(id)?.name;
      if (name) runners.sendChat?.(name, { type: "machine.interrupt", conversation: id, turn });
      stop(id, turn, machineTurnReasons.interrupted);
    },
    deliver(id: string, input: string, text: string, attachments: Attachment[]) {
      const chat = active.get(id);
      const machines = runners.statuses();
      const machine = machines.find((item) => item.name === chat?.name);
      const choice = machine && choices(machine, defaults).find(({ engine }) => engine === chat?.engine);
      if (!machine || !chat?.online || !choice) return;
      const running = hooks.running(id);
      const turn = running?.id ?? randomUUID();
      const row = read.get(id)!;
      const session = row.machine_engine === choice.engine && typeof row.machine_session === "string" ? row.machine_session : null;
      if (!running) {
        connection.prepare("UPDATE conversations SET machine_engine = ?, machine_session = ? WHERE id = ?").run(choice.engine, session, id);
        files.set(turn, new Map());
        hooks.start(id, turn, choice.engine, choice.model, input);
      }
      for (const file of attachments) files.get(turn)?.set(file.id, file);
      const peers = machines.map((item) => [item.name, item.report?.platform ?? item.system, item.online ? "online" : "offline"].join(" ")).join(", ");
      const context = [
        `You are on ${machine.name} (${machine.report?.platform} ${machine.report?.release}).`,
        `Machines connect individually to the hub through runner links: ${peers}. Do not assume direct access to peers.`,
        `Known projects: ${options.repositories().join(", ")}`,
        `Confirmed owner memory:\n${options.memory()}`,
      ].join("\n");
      if (!runners.sendChat?.(machine.name, {
        type: "machine.input", conversation: id, turn, input, ...choice, text, attachments, session,
        context, summary: hooks.summary(id),
      })) stop(id, turn, machineTurnReasons.disconnected);
    },
  };
}
