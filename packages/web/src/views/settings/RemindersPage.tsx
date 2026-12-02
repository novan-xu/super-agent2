import { text } from "@super-agent2/catalog";
import type { TodoReminderChange, TodoReminderStatus } from "@super-agent2/protocol";
import { useId, useState } from "react";
import { ItemGroup, SettingsRow, SettingsSection, SwitchField } from "../../ui/Settings.js";
import { PendingChanges, type SettingsActions } from "./common.js";

export function RemindersPage({ settings, actions }: { readonly settings: TodoReminderStatus; readonly actions: SettingsActions }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const summaryTime = draft ?? settings.summaryTime;
  const dirty = summaryTime !== settings.summaryTime;
  const apply = async (change: TodoReminderChange): Promise<boolean> => {
    setBusy(true);
    try { return await actions.setTodoReminders(change); } finally { setBusy(false); }
  };
  const save = async () => {
    if (summaryTime === "" || busy || !dirty) return;
    if (await apply({ summaryTime })) {
      setDraft(null);
      actions.notify(text("settings.saved"), "success");
    }
  };
  return <SettingsSection className="todo-reminder-settings">
    <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <ItemGroup>
        <SwitchField label={text("todo.reminders.enabled")} description={text("todo.reminders.device")} checked={settings.enabled} disabled={busy}
          onChange={(enabled) => void apply({ enabled })} />
        <SettingsRow title={text("todo.reminders.summaryTime")} labelFor={`${id}-time`} description={text("todo.reminders.timeZone", { timeZone: settings.timeZone })}>
          <input className="ui-input" data-size="sm" id={`${id}-time`} type="time" value={summaryTime} disabled={busy} required onChange={(event) => setDraft(event.target.value)} />
        </SettingsRow>
      </ItemGroup>
    </form>
    <PendingChanges dirty={dirty} busy={busy} disabled={summaryTime === ""} reset={() => setDraft(null)} save={() => void save()} />
  </SettingsSection>;
}
