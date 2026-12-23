import { z } from "zod";
import { HubFeatures } from "./features.js";
import { Subscription } from "./allowance.js";
import { ProviderState } from "./brain.js";
import { HiddenLevels } from "./levels.js";
import { GitHubAccount } from "./commands.js";
import { Provider, providers, startingBrainOrder } from "./conversations.js";
import { EngineTable, type MachineChoice, offers } from "./defaults.js";
import { ProviderUnavailable } from "./providers.js";
import { MachineLoadSettings, MachineName, MachineStatus, MachineSystem, ProgramAutoUpdate, type ProgramId } from "./runner.js";
import { ProjectName } from "./repositories.js";
import { type Difficulty, difficulties, RepositoryName } from "./tickets.js";
import { TodoReminderStatus } from "./todos.js";
import { TickTickSyncStatus } from "./ticktick-sync.js";
import { LocalProject } from "./local-projects.js";

export const tableEngines = ["codex", "claude", "dsh", "antigravity"] as const;
export type TableEngine = (typeof tableEngines)[number];

export interface TableCell {
  readonly engine: TableEngine;
  readonly difficulty: Difficulty | null;
  readonly model: string;
  readonly effort: string;
}

export function tableCells(table: EngineTable): TableCell[] {
  return tableEngines.flatMap((engine): TableCell[] => {
    if (engine === "antigravity") {
      return table.antigravity.map((choice) => ({ engine, difficulty: null, ...choice }));
    }
    return difficulties.map((difficulty) => ({ engine, difficulty, ...table[engine][difficulty] }));
  });
}

export function withCell(table: EngineTable, cell: TableCell): EngineTable {
  const choice = { model: cell.model, effort: cell.effort };
  if (cell.engine === "antigravity" || cell.difficulty === null) return table;
  return { ...table, [cell.engine]: { ...table[cell.engine], [cell.difficulty]: choice } };
}

export function offeredAnywhere(machines: readonly MachineChoice[], engine: ProgramId, model: string, effort: string): boolean {
  return machines.some((machine) => offers(machine, engine, model, effort));
}

export function unofferedChanges(next: EngineTable, current: EngineTable, machines: readonly MachineChoice[]): TableCell[] {
  const before = tableCells(current);
  return tableCells(next).filter((cell) =>
    !before.some((old) => old.engine === cell.engine && old.difficulty === cell.difficulty && old.model === cell.model && old.effort === cell.effort)
    && !offeredAnywhere(machines, cell.engine, cell.model, cell.effort),
  );
}

export const settingsSections = ["machines", "repositories", "models", "appearance", "connections", "usage", "history", "memory", "notifications"] as const;
export const SettingsSection = z.enum(settingsSections);
export type SettingsSection = z.infer<typeof SettingsSection>;

export const SettingsDetail = z.string().min(1).max(200);

export const MachineAddRequest = z.object({ name: MachineName, system: MachineSystem });
export type MachineAddRequest = z.infer<typeof MachineAddRequest>;

export const MachineAdded = z.object({
  name: MachineName,
  system: MachineSystem,
  command: z.string().min(1),
});
export type MachineAdded = z.infer<typeof MachineAdded>;

export const AccessTokenOutcome = z.enum(["removed", "kept", "none"]);
export type AccessTokenOutcome = z.infer<typeof AccessTokenOutcome>;

export const MachineRevoked = z.object({ name: MachineName, accessToken: AccessTokenOutcome });
export type MachineRevoked = z.infer<typeof MachineRevoked>;

export const RepositoryAccount = z.object({ repository: RepositoryName, account: GitHubAccount, chosen: z.boolean(), pinned: z.boolean().default(false), pinnedOrder: z.number().int().positive().optional(), alias: z.string().nullable().optional(), contributor: z.boolean().optional() });
export type RepositoryAccount = z.infer<typeof RepositoryAccount>;

export const RepositoryAccountChange = z.object({ repository: RepositoryName, account: GitHubAccount });
export type RepositoryAccountChange = z.infer<typeof RepositoryAccountChange>;

export const RepositoryPinChange = z.object({ repository: RepositoryName, pinned: z.boolean() });
export type RepositoryPinChange = z.infer<typeof RepositoryPinChange>;

export const FlowPinChange = z.object({ project: ProjectName, pinned: z.boolean() });
export type FlowPinChange = z.infer<typeof FlowPinChange>;

export const FlowOrderChange = z.object({ projects: z.array(ProjectName).max(500) });
export type FlowOrderChange = z.infer<typeof FlowOrderChange>;

export const RepositoryShortName = z.string().regex(/^[A-Za-z0-9._-]{1,100}$/).refine((name) => name !== "." && name !== "..", { message: "is not a repository name" });

export const RepositoryProject = z.union([
  z.strictObject({ repository: RepositoryName }),
  z.strictObject({ account: GitHubAccount, name: RepositoryShortName }),
]);
export type RepositoryProject = z.infer<typeof RepositoryProject>;

export const RepositoryProjectAdded = z.object({
  repository: RepositoryName,
  account: GitHubAccount,
  created: z.boolean(),
  settings: z.lazy(() => SettingsSnapshot),
});
export type RepositoryProjectAdded = z.infer<typeof RepositoryProjectAdded>;

export const RepositoryAliasChange = z.object({ repository: RepositoryName, alias: z.string().max(40).regex(/^[^\r\n]*$/).nullable() });
export type RepositoryAliasChange = z.infer<typeof RepositoryAliasChange>;

export const RepositoryContributorChange = z.object({ repository: RepositoryName, contributor: z.boolean() });
export type RepositoryContributorChange = z.infer<typeof RepositoryContributorChange>;

export const AccountState = z.object({ account: GitHubAccount, configured: z.boolean() });
export type AccountState = z.infer<typeof AccountState>;

const ProviderOrder = z.array(Provider).length(providers.length)
  .refine((order) => new Set(order).size === order.length, { error: "names each provider once" });

export const ProviderOrderChange = z.object({ order: ProviderOrder });
export type ProviderOrderChange = z.infer<typeof ProviderOrderChange>;

export function fullOrder(chosen: readonly Provider[]): Provider[] {
  return [...new Set([...chosen, ...startingBrainOrder])];
}

export const BrainSettings = z.object({
  linked: z.boolean(),
  order: z.array(Provider),
  providers: z.array(ProviderState),
});
export type BrainSettings = z.infer<typeof BrainSettings>;

export const pushServices = ["apple", "google", "mozilla", "microsoft", "other"] as const;
export const PushServiceName = z.enum(pushServices);
export type PushServiceName = z.infer<typeof PushServiceName>;

export const Device = z.object({ id: z.string().min(1), service: PushServiceName, createdAt: z.number().int() });
export type Device = z.infer<typeof Device>;

export const pushCategories = ["waiting", "questions", "tickets", "schedules", "lightTasks", "system", "inbox"] as const;
export const PushCategory = z.enum(pushCategories);
export type PushCategory = z.infer<typeof PushCategory>;
export const PushCategorySettings = z.strictObject({
  waiting: z.boolean(),
  questions: z.boolean(),
  tickets: z.boolean(),
  schedules: z.boolean(),
  lightTasks: z.boolean(),
  system: z.boolean(),
  inbox: z.boolean(),
});
export type PushCategorySettings = z.infer<typeof PushCategorySettings>;
export const defaultPushCategorySettings: PushCategorySettings = {
  waiting: true, questions: true, tickets: true, schedules: true, lightTasks: true, system: true, inbox: true,
};
export const PushCategoryChange = PushCategorySettings.partial().refine((given) => Object.keys(given).length > 0);
export type PushCategoryChange = z.infer<typeof PushCategoryChange>;
export const pushCategorySettingsPath = "/api/settings/push-categories";

export function pushServiceOf(endpoint: string): PushServiceName {
  let host: string;
  try {
    host = new URL(endpoint).hostname.toLowerCase();
  } catch {
    return "other";
  }
  const within = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (within("push.apple.com")) {
    return "apple";
  }
  if (within("googleapis.com")) {
    return "google";
  }
  if (within("mozilla.com") || within("mozaws.net")) {
    return "mozilla";
  }
  if (within("notify.windows.com")) {
    return "microsoft";
  }
  return "other";
}

export const MailReading = z.enum(["waiting", "reading", "stalled"]);
export type MailReading = z.infer<typeof MailReading>;

export const AppGatewayStatus = z.object({
  connected: z.boolean(),
  mailboxes: z.array(z.object({ provider: z.enum(["outlook", "gmail"]), label: z.string(), reading: MailReading.optional() })),
  teams: z.boolean(),
  ticktick: z.boolean(),
});
export type AppGatewayStatus = z.infer<typeof AppGatewayStatus>;

export const SidebarOrder = z.array(z.union([ProjectName, z.string().regex(/^machine:[0-9A-Za-z-]{1,64}$/)]));

export const SettingsSnapshot = z.object({
  tickTickSync: TickTickSyncStatus.optional(),
  todoReminders: TodoReminderStatus.optional(),
  pushCategories: PushCategorySettings.optional(),
  hiddenLevels: HiddenLevels.optional(),
  features: HubFeatures.optional(),
  machines: z.array(MachineStatus),
  machineLoad: MachineLoadSettings.optional(),
  programAutoUpdate: ProgramAutoUpdate.optional(),
  canAdd: z.object({ cloudflare: z.boolean(), release: z.boolean() }),
  repositories: z.array(RepositoryAccount),
  localProjects: z.array(LocalProject).optional(),
  sidebarOrder: SidebarOrder.optional(),
  flowProjects: z.array(ProjectName).optional(),
  accounts: z.array(AccountState),
  brain: BrainSettings,
  workerOrder: ProviderOrder,
  table: EngineTable,
  subscriptions: z.array(Subscription),
  unavailable: z.array(ProviderUnavailable).default([]),
  devices: z.array(Device),
  appGateway: AppGatewayStatus.optional(),
});
export type SettingsSnapshot = z.infer<typeof SettingsSnapshot>;

export const SettingsUpdate = z.object({ type: z.literal("settings"), settings: SettingsSnapshot });
export type SettingsUpdate = z.infer<typeof SettingsUpdate>;
