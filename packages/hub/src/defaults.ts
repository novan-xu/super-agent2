import type { AllowanceMonitor } from "./allowance.js";
import {
  activeMarks,
  allowanceMaxAge,
  allowancePrograms,
  currentBalance,
  defaultMachine,
  ticketMachines,
  type Balance,
  EngineTable,
  engineOrder,
  isLocalProjectId,
  type LocalProject,
  reachesLocalProject,
  requiredMachineFor,
  isComplete,
  type EngineContext,
  type MachineChoice,
  type MachineReading,
  machineChoices,
  machinesFor,
  type MachineStatus,
  markActive,
  markUntil,
  type OwnerChoice,
  type Provider,
  ProgramId,
  type ProviderMark,
  type ProviderOut,
  type ProviderUnavailable,
  providersOut,
  resolveStart,
  type StartChoice,
  type StartInput,
  startingEngineTable,
  type Subscriptions,
  subscriptionsOf,
  type Ticket,
} from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import { createFollowUpRecords } from "./follow-ups.js";

export type DefaultsListener = () => void;

export type SubscriptionAdjustment = (subscriptions: Subscriptions) => Subscriptions;

export interface StartDefaults {
  readonly allowances?: AllowanceMonitor;
  table(): EngineTable;
  setTable(table: EngineTable): EngineTable;
  subscriptions(): Subscriptions;
  balance(): Balance;
  unavailable(): ProviderUnavailable[];
  out(): Map<ProgramId, ProviderOut>;
  antigravityOut(): Map<string, ProviderOut>;
  order(prose: boolean): ProgramId[];
  markUnavailable(program: ProgramId, reason: string, until: number | null, category?: "limit" | "problem" | "overload", model?: string): void;
  healthMarks(): { program: ProgramId; reason: string; since: number; category: "limit" | "problem" | "overload" | null }[];
  recovered(program: ProgramId, at: number, model?: string): boolean;
  machines(): MachineChoice[];
  machinesFor(ticket: Ticket): MachineChoice[];
  eligible(ticket: Ticket): MachineChoice[];
  resolve(ticket: Ticket, owner?: OwnerChoice): StartChoice;
  suggest(ticket: Ticket, machines: readonly MachineChoice[]): StartChoice;
  subscribe(listener: DefaultsListener): () => void;
  changed(): void;
}

export interface StartDefaultsOptions {
  readonly allowances?: AllowanceMonitor;
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly statuses: () => readonly MachineStatus[];
  readonly adjust?: SubscriptionAdjustment;
  readonly lowBalance?: number;
  readonly providerOrder?: () => readonly Provider[] | undefined;
  readonly localProject?: (id: string) => LocalProject | undefined;
  readonly recheck?: (machine: string | undefined) => void;
}

const tableKey = "engine_table";

const ValueRow = z.object({ value: z.string() });

const MarkRow = z.object({ program: z.string(), model: z.string(), reason: z.string(), since: z.number().int(), until: z.number().int().nullable(), category: z.enum(["limit", "problem", "overload"]).nullable() });

export function readingsOf(statuses: readonly MachineStatus[]): MachineReading[] {
  return statuses.flatMap((status) => (status.report?.allowances ?? []).map((reading) => ({ machine: status.name, reading, ...(status.report?.platform === "android" ? { android: true } : {}) })));
}

export function createStartDefaults(options: StartDefaultsOptions): StartDefaults {
  const { connection } = options.database;
  const { clock } = options;
  const followUps = createFollowUpRecords(options.database);
  const listeners = new Set<DefaultsListener>();
  const selectSetting = connection.prepare("SELECT value FROM hub_settings WHERE key = ?");
  const upsertSetting = connection.prepare(
    "INSERT INTO hub_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  );

  const table = (): EngineTable => {
    const row = selectSetting.get(tableKey);
    if (row === undefined) {
      return startingEngineTable;
    }
    try {
      const parsed = EngineTable.safeParse(JSON.parse(ValueRow.parse(row).value));
      return parsed.success ? parsed.data : startingEngineTable;
    } catch {
      return startingEngineTable;
    }
  };

  const selectMarks = connection.prepare("SELECT * FROM provider_marks WHERE model = '' ORDER BY program");
  const selectAntigravityMarks = connection.prepare("SELECT * FROM provider_marks WHERE program = 'antigravity' AND model <> '' ORDER BY model");
  const upsertMark = connection.prepare(
    "INSERT INTO provider_marks (program, model, reason, since, until, category) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (program, model) DO UPDATE SET reason = excluded.reason, since = excluded.since, until = excluded.until, category = excluded.category",
  );
  const deleteMark = connection.prepare("DELETE FROM provider_marks WHERE program = ? AND (model = '' OR model = ?) AND since < ?");

  const changed = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        continue;
      }
    }
  };

  const { allowances } = options;
  const readings = () => allowances?.readings() ?? readingsOf(options.statuses());
  const subscriptions = (): Subscriptions => {
    const entries = readings();
    const read = subscriptionsOf(entries, clock.now(), allowances ? allowanceMaxAge - 1 : allowanceMaxAge);
    if (allowances) {
      for (const program of allowancePrograms) {
        const current = read[program];
        const last = entries.find((entry) => entry.reading.program === program);
        const reading = last?.reading;
        if (current.state === "unknown" && reading && reading.program !== "dsh") {
          Object.assign(current, { readAt: reading.readAt, machine: last?.machine, windows: reading.windows, remainingPercent: reading.remainingPercent, resetsAt: reading.resetsAt });
        }
        current.update = allowances.update(program);
      }
    }
    return options.adjust === undefined ? read : options.adjust(read);
  };

  const balance = (): Balance => {
    const value = currentBalance(readings(), clock.now(), options.lowBalance);
    if (allowances) value.update = allowances.update("dsh");
    return value;
  };
  const balanceHold = (): boolean => {
    const row = selectSetting.get("deepseek_balance_hold");
    let saved: { readAt: number; empty: boolean } = { readAt: -1, empty: false };
    try {
      if (row !== undefined) saved = z.object({ readAt: z.number(), empty: z.boolean() }).parse(JSON.parse(ValueRow.parse(row).value));
    } catch { saved = { readAt: -1, empty: false }; }
    const known = readings().filter((item) => item.reading.program === "dsh" && item.reading.available !== null);
    const latest = currentBalance(known, clock.now(), options.lowBalance, Number.MAX_SAFE_INTEGER);
    if (latest.machine !== null && latest.readAt > saved.readAt) {
      saved = { readAt: latest.readAt, empty: latest.state === "empty" };
      upsertSetting.run("deepseek_balance_hold", JSON.stringify(saved), clock.now());
    }
    return saved.empty;
  };

  const machines = (): MachineChoice[] => machineChoices(options.statuses());
  const eligible = (ticket: Ticket): MachineChoice[] => {
    const offered = ticketMachines({ ...ticket, phone: undefined }, machines());
    const project = ticket.repository === null && ticket.project !== undefined && isLocalProjectId(ticket.project) ? ticket.project : undefined;
    if (project === undefined) return offered;
    const registered = options.localProject?.(project);
    if (registered === undefined) return [];
    const statuses = options.statuses();
    return offered.filter((machine) => statuses.some((status) => status.name === machine.name && reachesLocalProject(registered, status)));
  };

  const marks = (): ProviderMark[] =>
    selectMarks.all().flatMap((row) => {
      const parsed = MarkRow.parse(row);
      const program = ProgramId.safeParse(parsed.program);
      return program.success ? [{ program: program.data, reason: parsed.reason, since: parsed.since, until: parsed.until }] : [];
    });

  const unavailable = (): ProviderUnavailable[] => {
    const read = subscriptions();
    return activeMarks(marks(), { codex: read.codex, claude: read.claude }, clock.now());
  };

  const out = (): Map<ProgramId, ProviderOut> => {
    const read = subscriptions();
    const result = providersOut(unavailable(), { codex: read.codex, claude: read.claude }, clock.now());
    if (balanceHold()) result.set("dsh", { reason: "The DeepSeek balance is empty", until: null, given: false });
    return result;
  };

  const antigravityOut = (): Map<string, ProviderOut> => {
    const now = clock.now();
    const result = new Map<string, ProviderOut>();
    for (const row of selectAntigravityMarks.all()) {
      const { model, reason, since, until } = MarkRow.parse(row);
      const mark = { program: "antigravity" as const, reason, since, until };
      if (markActive(mark, undefined, now)) result.set(model, { reason, until: markUntil(mark), given: until !== null });
    }
    return result;
  };

  const order = (prose: boolean): ProgramId[] => engineOrder(options.providerOrder?.(), prose);

  const contextOf = (first?: ProgramId): EngineContext => {
    const current = out();
    const configured = order(false);
    return {
      out: new Set(current.keys()),
      order: first === undefined ? configured : [first, ...configured.filter((engine) => engine !== first)],
      antigravityOut: new Set(antigravityOut().keys()),
      reasons: new Map([...current].map(([engine, { reason }]) => [engine, reason])),
    };
  };

  const startInput = (ticket: Ticket, owner: OwnerChoice): StartInput => ({
    kind: ticket.kind,
    difficulty: ticket.difficulty,
    platform: ticket.platform,
    requiredMachine: requiredMachineFor(ticket, owner),
    machineRequired: ticket.requiredMachine !== null,
    brainMachine: ticket.brainMachine,
    machinePinned: ticket.machinePinned,
    waitForSlot: ticket.directDelivery !== undefined && ticket.requiredMachine !== null,
    enginePin: ticket.enginePin,
    stated: ticket.difficultyReason !== null && ticket.platform !== null && ticket.difficulty !== null,
    owner,
  });

  const earlierWork = (ticket: Ticket) => {
    const link = followUps.get(ticket.id);
    const source = link === undefined ? undefined : followUps.source(link.previous) ?? followUps.source(link.original);
    return source?.engine === "antigravity" ? undefined : source;
  };

  const defaults: StartDefaults = {
    ...(allowances ? { allowances } : {}),
    table,
    setTable: (next) => {
      const parsed = EngineTable.parse(next);
      upsertSetting.run(tableKey, JSON.stringify(parsed), clock.now());
      changed();
      return parsed;
    },
    subscriptions,
    balance,
    unavailable,
    out,
    antigravityOut,
    order,
    healthMarks: () => {
      const active = new Set(unavailable().map((mark) => mark.program));
      return selectMarks.all().flatMap((row) => {
        const mark = MarkRow.parse(row);
        const program = ProgramId.safeParse(mark.program);
        return program.success && active.has(program.data) ? [{ program: program.data, reason: mark.reason, since: mark.since, category: mark.category }] : [];
      });
    },
    markUnavailable: (program, reason, until, category, model) => {
      const now = clock.now();
      const scope = program === "antigravity" && category === "limit" ? model ?? "" : "";
      upsertMark.run(program, scope, reason, now, until !== null && until > now ? until : null, category ?? null);
      changed();
    },
    recovered: (program, at, model) => {
      if (Number(deleteMark.run(program, program === "antigravity" ? model ?? "" : "", at).changes) === 0) {
        return false;
      }
      changed();
      return true;
    },
    machines,
    eligible,
    machinesFor: (ticket) => machinesFor(ticket.platform, eligible(ticket), ticket.machinePinned === true ? null : ticket.requiredMachine),
    resolve: (ticket, owner = ticket.ownerChoice) => {
      const input = startInput(ticket, owner);
      const choices = table();
      const candidates = eligible(ticket);
      const offered = owner.machine === null && (input.requiredMachine === null || ticket.brainMachine !== undefined) ? ticketMachines(ticket, candidates) : candidates;
      const online = ticket.machinePinned === true || ticket.brainMachine !== undefined ? machinesFor(ticket.platform, offered) : offered;
      const source = earlierWork(ticket);
      const context = contextOf(source?.engine);
      const ordinary = resolveStart(input, choices, online, context);
      if (source === undefined) return ordinary;
      if (ordinary.by.machine === "brain" && ordinary.missing.includes("slot")) return ordinary;
      if (ticket.enginePin !== undefined && ordinary.missing.includes("provider")) return ordinary;
      const engine = owner.engine ?? ticket.enginePin ?? source.engine;
      const sameEngine = engine === source.engine;
      const sourceLoaded = online.some((machine) => machine.name === source.machine && machine.loaded);
      if (owner.engine === null && context.out.has(engine)) return ordinary;
      const { machine, engine: byEngine, model, effort, movedFrom } = ordinary.by;
      const plain = { machine: movedFrom === undefined ? machine : "brain" as const, engine: byEngine, model, effort };
      const places = [{ input, by: plain }];
      if (movedFrom !== undefined && ordinary.engine === engine) {
        places.push({ input: { ...input, requiredMachine: null, brainMachine: undefined }, by: ordinary.by });
      }
      for (const place of places) {
        const flexible = owner.machine === null && place.input.requiredMachine == null;
        const alternate = flexible && sourceLoaded && input.platform !== null
          ? defaultMachine(input.platform, engine, online, owner.model ?? (sameEngine ? source.model : null), owner.effort ?? (sameEngine ? source.effort : null))
          : null;
        if (flexible && sourceLoaded && alternate === null && isComplete(ordinary)
          && online.some((machine) => machine.name === ordinary.machine && !machine.loaded)) return ordinary;
        const pinned = { ...owner, machine: owner.machine ?? place.input.requiredMachine ?? alternate ?? source.machine, engine };
        const preferred = resolveStart({
          ...place.input, owner: { ...pinned, model: owner.model ?? (sameEngine ? source.model : null), effort: owner.effort ?? (sameEngine ? source.effort : null) },
        }, choices, online, context);
        if (isComplete(preferred)) return { ...preferred, by: place.by };
        const updatedModel = resolveStart({ ...place.input, owner: pinned }, choices, online, context);
        if (isComplete(updatedModel)) return { ...updatedModel, by: place.by };
      }
      return ordinary;
    },
    suggest: (ticket, offered) => resolveStart(
      { ...startInput(ticket, ticket.ownerChoice), requiredMachine: ticket.requiredMachine, brainMachine: undefined },
      table(), offered, contextOf(earlierWork(ticket)?.engine),
    ),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    changed: () => { balanceHold(); changed(); },
  };
  const resolve = defaults.resolve;
  return {
    ...defaults,
    resolve: (ticket, owner) => {
      const choice = resolve(ticket, owner);
      if (options.recheck !== undefined) {
        const stale = new Set((choice.by.skipped ?? []).filter((gap) => gap.missing !== "out" && gap.missing !== "reserved").map((gap) => gap.machine ?? undefined));
        if (choice.missing.some((part) => part === "engine" || part === "model")) stale.add(choice.machine ?? undefined);
        for (const machine of stale) options.recheck(machine);
      }
      return choice;
    },
  };
}
