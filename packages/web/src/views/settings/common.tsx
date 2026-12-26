import { text } from "@super-agent2/catalog";
import type {
  GitHubAccount,
  HiddenLevelsChange,
  MachineAdded,
  MachineAllowance,
  MachineLoadSettings,
  MachineRevoked,
  ProgramAutoUpdateChange,
  ProgramUpdateReply,
  ProgramUpdateRequest,
  MachineSystem,
  Provider,
  PushCategoryChange,
  SettingsSnapshot,
  StorageSettings,
  TodoReminderChange,
} from "@super-agent2/protocol";
import { createContext, type MouseEvent, useContext, useLayoutEffect } from "react";
import type { Appearance } from "../../live/appearance.js";
import { SaveBar, SaveBarDock } from "../../ui/Settings.js";

export type ToastTone = "success" | "error";

export interface SettingsActions {
  readonly addMachine: (name: string, system: MachineSystem) => Promise<MachineAdded | { readonly refused: string } | undefined>;
  readonly revokeMachine: (name: string) => Promise<MachineRevoked | undefined>;
  readonly updatePrograms: (request: ProgramUpdateRequest) => Promise<ProgramUpdateReply | undefined>;
  readonly setProgramAutoUpdate: (change: ProgramAutoUpdateChange) => Promise<boolean>;
  readonly setMachineStorage: (name: string, storage: StorageSettings) => Promise<boolean>;
  readonly setMachineAllowance: (name: string, change: MachineAllowance) => Promise<boolean>;
  readonly setMachineLoad: (limits: MachineLoadSettings) => Promise<boolean>;
  readonly setTodoReminders: (change: TodoReminderChange) => Promise<boolean>;
  readonly setPushCategories: (change: PushCategoryChange) => Promise<boolean>;
  readonly setHiddenLevels: (change: HiddenLevelsChange) => Promise<boolean>;
  readonly setTickTickSync: (enabled: boolean) => Promise<boolean>;
  readonly setBrainDefault: (choice: import("@super-agent2/protocol").BrainChoice) => Promise<boolean>;
  readonly setOrder: (role: "brain" | "worker", order: readonly Provider[]) => Promise<boolean>;
  readonly setAccount: (repository: string, account: GitHubAccount) => Promise<boolean>;
  readonly setPinned: (repository: string, pinned: boolean) => Promise<boolean>;
  readonly setAlias: (repository: string, alias: string | null) => Promise<boolean>;
  readonly setContributor: (repository: string, contributor: boolean) => Promise<"saved" | "busy" | "failed">;
  readonly setTable: (table: SettingsSnapshot["table"]) => Promise<"saved" | "unsupported" | "failed">;
  readonly setAppearance: (change: Partial<Appearance>) => void;
  readonly clearCache: () => Promise<boolean>;
  readonly notify: (message: string, tone: ToastTone) => void;
}

export interface PageLink {
  readonly href: string;
  readonly open: (event: MouseEvent<HTMLAnchorElement>) => void;
}

export interface PageContext {
  readonly at: (detail?: string) => PageLink;
  readonly go: (detail?: string) => void;
}

const DetailTitle = createContext<(title: string | null) => void>(() => undefined);

export const DetailTitleProvider = DetailTitle.Provider;

export function useDetailTitle(title: string): void {
  const set = useContext(DetailTitle);
  useLayoutEffect(() => {
    set(title);
    return () => set(null);
  }, [set, title]);
}

export function Dot({ tone }: { readonly tone: "ok" | "bad" | "warn" | "mute" | "none" }) {
  return <span className={tone === "none" ? "dot" : `dot dot--${tone}`} aria-hidden="true" />;
}

export function Caption({ children, role }: { readonly children: string; readonly role?: "status" | "alert" }) {
  return <p className="ui-text settings-caption" data-variant="caption" data-tone="muted" role={role}>{children}</p>;
}

export function FieldError({ id, children }: { readonly id?: string; readonly children: string }) {
  return <p className="ui-field-error" id={id} role="alert">{children}</p>;
}

export function PendingChanges({ dirty, busy, disabled, reset, save }: {
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly disabled?: boolean;
  readonly reset: () => void;
  readonly save: () => void;
}) {
  return <SaveBarDock value={dirty ? true : null}>
    {() => <SaveBar label={text("settings.unsaved")} note={text("settings.unsavedNote")} resetLabel={text("settings.reset")} saveLabel={text("settings.save")}
      busy={busy} disabled={disabled} reset={reset} save={save} />}
  </SaveBarDock>;
}
