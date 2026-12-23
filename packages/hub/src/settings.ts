import { createHash } from "node:crypto";
import {
  type AppGatewayStatus,
  BrainChoice,
  brainOffers,
  type BrainSettings,
  type Device,
  defaultMachineLoadSettings,
  defaultProgramAutoUpdate,
  defaultPushCategorySettings,
  defaultTodoReminderSettings,
  type EngineTable,
  HiddenLevels,
  type HiddenLevelsChange,
  hiddenLevelsWith,
  type HubFeatures,
  type MachineStatus,
  fullOrder,
  gitHubAccounts,
  MachineLoadSettings,
  ProgramAutoUpdate,
  type ProgramAutoUpdateChange,
  Provider,
  ProviderOrderChange,
  type PushCategoryChange,
  PushCategorySettings,
  pushServiceOf,
  type SettingsSnapshot,
  startingBrainOrder,
  startingWorkerOrder,
  type TodoReminderChange,
  TodoReminderSettings,
  type TableCell,
  type TickTickSyncStatus,
  unofferedChanges,
  type LocalProject,
} from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { ConversationService } from "./conversations.js";
import type { CredentialSource } from "./credentials.js";
import type { HubDatabase } from "./database.js";
import type { StartDefaults } from "./defaults.js";
import type { MachineAdmin } from "./machine-admin.js";
import type { RepositoryAccounts } from "./repositories.js";
import type { Runners } from "./runners.js";

export type TableOutcome = { readonly ok: true; readonly table: EngineTable } | { readonly ok: false; readonly unoffered: readonly TableCell[] };

export interface Settings {
  snapshot(): SettingsSnapshot;
  brainDefaults(): BrainChoice[];
  setBrainDefault(selection: BrainChoice): boolean;
  brainOrder(): Provider[] | undefined;
  workerOrder(): Provider[];
  setOrder(role: "brain" | "worker", order: readonly Provider[]): void;
  setTable(table: EngineTable): TableOutcome;
  setLoadSettings(settings: MachineLoadSettings): void;
  setProgramAutoUpdate(change: ProgramAutoUpdateChange): void;
  todoReminders(): TodoReminderSettings;
  setTodoReminders(change: TodoReminderChange): void;
  pushCategories(): PushCategorySettings;
  setPushCategories(change: PushCategoryChange): void;
  hiddenLevels(): HiddenLevels;
  setHiddenLevels(change: HiddenLevelsChange): void;
  changed(): void;
  subscribe(listener: (snapshot: SettingsSnapshot) => void): () => void;
  close(): void;
}

export interface SettingsOptions {
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly runners: Runners;
  readonly admin: MachineAdmin;
  readonly repositories: RepositoryAccounts;
  readonly localProjects?: () => LocalProject[];
  readonly flowProjects?: () => string[];
  readonly conversations: () => ConversationService | undefined;
  readonly defaults: StartDefaults;
  readonly credentials: CredentialSource;
  readonly pushKey: string | undefined;
  readonly appGateway?: () => AppGatewayStatus;
  readonly tickTickSync?: () => TickTickSyncStatus | undefined;
  readonly features?: (machines: readonly MachineStatus[], brain: BrainSettings, apps?: AppGatewayStatus) => HubFeatures;
}

const orderKeys = { brain: "brain_order", worker: "worker_order" };
const loadKey = "machine_load";
const reminderKey = "todo_reminders";
const categoryKey = "push_categories";
const levelsKey = "hidden_levels";
const autoUpdateKey = "program_auto_update";

const ValueRow = z.object({ value: z.string() });
const HiddenLevelsStored = HiddenLevels.partial();
const DeviceRow = z.object({ endpoint: z.string(), created_at: z.number().int() });

export function brainSettings(linked: boolean, stored: readonly Provider[] | undefined, reported: { readonly order: readonly Provider[]; readonly providers: BrainSettings["providers"] } | undefined): BrainSettings {
  const order = [...(stored ?? reported?.order ?? startingBrainOrder)];
  return { linked, order, providers: reported === undefined ? [] : reported.providers.map((state) => ({ ...state })) };
}

export function createSettings(options: SettingsOptions): Settings {
  const { connection } = options.database;
  const selectSetting = connection.prepare("SELECT value FROM hub_settings WHERE key = ?");
  const upsertSetting = connection.prepare(
    "INSERT INTO hub_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  );
  const selectDevices = connection.prepare("SELECT endpoint, created_at FROM push_subscriptions WHERE vapid_key = ? ORDER BY created_at, endpoint");
  const listeners = new Set<(snapshot: SettingsSnapshot) => void>();
  let scheduled = false;
  let closed = false;

  const readOrder = (role: keyof typeof orderKeys): Provider[] | undefined => {
    const row = selectSetting.get(orderKeys[role]);
    if (row === undefined) {
      return undefined;
    }
    try {
      const value: unknown = JSON.parse(ValueRow.parse(row).value);
      if (role === "worker") {
        const parsed = ProviderOrderChange.safeParse({ order: value });
        return parsed.success ? parsed.data.order : undefined;
      }
      const parsed = z.array(Provider).min(1).safeParse(value);
      return parsed.success ? fullOrder(parsed.data) : undefined;
    } catch {
      return undefined;
    }
  };

  const brainDefaults = () => {
    const row = selectSetting.get("brain_defaults");
    return row === undefined ? [] : z.array(BrainChoice).parse(JSON.parse(ValueRow.parse(row).value));
  };
  const brainOrder = () => readOrder("brain");
  const workerOrder = () => readOrder("worker") ?? [...startingWorkerOrder];
  const loadSettings = (): MachineLoadSettings => {
    const row = selectSetting.get(loadKey);
    if (row === undefined) return defaultMachineLoadSettings;
    try {
      return MachineLoadSettings.parse(JSON.parse(ValueRow.parse(row).value));
    } catch {
      return defaultMachineLoadSettings;
    }
  };
  options.runners.setLoadSettings(loadSettings());
  const programAutoUpdate = (): ProgramAutoUpdate => {
    const row = selectSetting.get(autoUpdateKey);
    if (row === undefined) return defaultProgramAutoUpdate;
    try {
      const stored = ProgramAutoUpdate.partial().safeParse(JSON.parse(ValueRow.parse(row).value));
      return stored.success ? { ...defaultProgramAutoUpdate, ...stored.data } : defaultProgramAutoUpdate;
    } catch {
      return defaultProgramAutoUpdate;
    }
  };
  options.runners.setProgramAutoUpdate(programAutoUpdate());

  const devices = (): Device[] =>
    options.pushKey === undefined
      ? []
      : selectDevices.all(options.pushKey).map((row) => {
          const value = DeviceRow.parse(row);
          return { id: createHash("sha256").update(value.endpoint).digest("hex").slice(0, 16), service: pushServiceOf(value.endpoint), createdAt: value.created_at };
        });

  const todoReminders = (): TodoReminderSettings => {
    const row = selectSetting.get(reminderKey);
    if (row === undefined) return defaultTodoReminderSettings;
    try {
      return TodoReminderSettings.parse(JSON.parse(ValueRow.parse(row).value));
    } catch {
      return defaultTodoReminderSettings;
    }
  };

  const pushCategories = (): PushCategorySettings => {
    const row = selectSetting.get(categoryKey);
    if (row === undefined) return defaultPushCategorySettings;
    try {
      const stored = PushCategorySettings.partial().safeParse(JSON.parse(ValueRow.parse(row).value));
      return stored.success ? { ...defaultPushCategorySettings, ...stored.data } : defaultPushCategorySettings;
    } catch {
      return defaultPushCategorySettings;
    }
  };

  const hiddenLevels = (): HiddenLevels => {
    const row = selectSetting.get(levelsKey);
    if (row === undefined) return hiddenLevelsWith(undefined);
    try {
      const stored = HiddenLevelsStored.safeParse(JSON.parse(ValueRow.parse(row).value));
      return hiddenLevelsWith(stored.success ? stored.data : undefined);
    } catch {
      return hiddenLevelsWith(undefined);
    }
  };

  const snapshot = (): SettingsSnapshot => {
    const conversations = options.conversations();
    const subscriptions = options.defaults.subscriptions();
    const machines = options.runners.statuses();
    const brain = brainSettings(conversations?.linked() ?? false, brainOrder(), conversations?.providers());
    const appGateway = options.appGateway?.();
    const tickTickSync = options.tickTickSync?.();
    for (const selection of brainDefaults()) {
      const state = brain.providers.find(({ provider }) => provider === selection.provider);
      if (state) Object.assign(state, selection);
    }
    const features = options.features?.(machines, brain, appGateway);
    return {
      machines,
      machineLoad: loadSettings(),
      programAutoUpdate: programAutoUpdate(),
      canAdd: { ...options.admin.canAdd },
      repositories: options.repositories.list(),
      sidebarOrder: options.repositories.sidebarOrder(),
      ...(options.localProjects === undefined ? {} : { localProjects: options.localProjects() }),
      ...(options.flowProjects === undefined ? {} : { flowProjects: options.flowProjects() }),
      accounts: gitHubAccounts.map((account) => ({ account, configured: options.credentials(account).ok })),
      brain,
      hiddenLevels: hiddenLevels(),
      workerOrder: workerOrder(),
      table: options.defaults.table(),
      subscriptions: [subscriptions.codex, subscriptions.claude],
      unavailable: options.defaults.unavailable(),
      devices: devices(),
      ...(options.pushKey === undefined ? {} : { todoReminders: { ...todoReminders(), timeZone: options.database.ticketTimeZone }, pushCategories: pushCategories() }),
      ...(appGateway === undefined ? {} : { appGateway }),
      ...(tickTickSync === undefined ? {} : { tickTickSync }),
      ...(features === undefined ? {} : { features }),
    };
  };

  const changed = () => {
    if (scheduled || closed || listeners.size === 0) {
      return;
    }
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (closed) {
        return;
      }
      const current = snapshot();
      for (const listener of listeners) {
        try {
          listener(current);
        } catch {
          continue;
        }
      }
    });
  };

  const unsubscribeRunners = options.runners.subscribe(changed);
  const unsubscribeDefaults = options.defaults.subscribe(changed);
  let unsubscribeBrain: (() => void) | undefined;
  const watchBrain = () => {
    if (unsubscribeBrain === undefined) {
      unsubscribeBrain = options.conversations()?.watchBrain(changed);
    }
  };

  return {
    snapshot: () => {
      watchBrain();
      return snapshot();
    },
    brainOrder,
    brainDefaults,
    setBrainDefault: (selection) => {
      const conversations = options.conversations();
      if (!brainOffers(conversations?.providers()?.providers ?? [], selection)) return false;
      const defaults = [...brainDefaults().filter(({ provider }) => provider !== selection.provider), selection];
      upsertSetting.run("brain_defaults", JSON.stringify(defaults), options.clock.now());
      conversations?.sendDefaults(defaults);
      changed();
      return true;
    },
    workerOrder,
    setOrder: (role, order) => {
      upsertSetting.run(orderKeys[role], JSON.stringify(order), options.clock.now());
      if (role === "brain") {
        options.conversations()?.sendOrder(order);
        changed();
      } else {
        options.defaults.changed();
      }
    },
    setTable: (table) => {
      const unoffered = unofferedChanges(table, options.defaults.table(), options.defaults.machines());
      if (unoffered.length > 0) {
        return { ok: false, unoffered };
      }
      return { ok: true, table: options.defaults.setTable(table) };
    },
    setLoadSettings: (settings) => {
      upsertSetting.run(loadKey, JSON.stringify(settings), options.clock.now());
      options.runners.setLoadSettings(settings);
      changed();
    },
    setProgramAutoUpdate: (change) => {
      const next = { ...programAutoUpdate(), ...change };
      upsertSetting.run(autoUpdateKey, JSON.stringify(next), options.clock.now());
      options.runners.setProgramAutoUpdate(next);
      changed();
    },
    todoReminders,
    setTodoReminders: (change) => {
      upsertSetting.run(reminderKey, JSON.stringify({ ...todoReminders(), ...change }), options.clock.now());
      changed();
    },
    pushCategories,
    setPushCategories: (change) => {
      upsertSetting.run(categoryKey, JSON.stringify({ ...pushCategories(), ...change }), options.clock.now());
      changed();
    },
    hiddenLevels,
    setHiddenLevels: (change) => {
      upsertSetting.run(levelsKey, JSON.stringify({ ...hiddenLevels(), [change.provider]: change.hidden }), options.clock.now());
      changed();
    },
    changed,
    subscribe: (listener) => {
      watchBrain();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      closed = true;
      listeners.clear();
      unsubscribeRunners();
      unsubscribeDefaults();
      unsubscribeBrain?.();
    },
  };
}
