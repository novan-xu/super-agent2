import { text } from "@super-agent2/catalog";
import { type Device, type PushCategory, type PushCategoryChange, pushCategories, type SettingsSnapshot, type TodoReminderChange } from "@super-agent2/protocol";
import { useId, useState } from "react";
import { featureEnabled } from "../../live/features.js";
import { offersSwitch, type PushPhase } from "../../live/push.js";
import { ItemGroup, SettingsLinkRow, SettingsRow, SettingsSection, SwitchField } from "../../ui/Settings.js";
import { momentOf } from "../TicketParts.js";
import { Caption, Dot, type PageContext, PendingChanges, type SettingsActions, useDetailTitle } from "./common.js";

const deviceDetail = (id: string) => `device:${id}`;

function DeviceSwitch({ push, toggle }: { readonly push: PushPhase; readonly toggle: () => void }) {
  if (push === "install") return <Caption>{text("push.install")}</Caption>;
  if (!offersSwitch(push)) return null;
  return <SettingsSection className="push-device">
    <ItemGroup>
      <SwitchField label={text("push.device")} description={push === "blocked" ? text("push.blocked") : undefined}
        checked={push === "on" || push === "working"} disabled={push === "blocked" || push === "working"} onChange={toggle} />
    </ItemGroup>
  </SettingsSection>;
}

function Categories({ settings, actions }: { readonly settings: SettingsSnapshot; readonly actions: SettingsActions }) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const categories = settings.pushCategories;
  const reminders = settings.todoReminders;
  const summaryTime = draft ?? reminders?.summaryTime ?? "";
  const dirty = reminders !== undefined && summaryTime !== reminders.summaryTime;
  const run = async (work: () => Promise<boolean>): Promise<boolean> => {
    setBusy(true);
    try { return await work(); } finally { setBusy(false); }
  };
  const choose = (change: PushCategoryChange) => void run(() => actions.setPushCategories(change));
  const remind = (change: TodoReminderChange) => run(() => actions.setTodoReminders(change));
  const save = async () => {
    if (summaryTime === "" || busy || !dirty) return;
    if (await remind({ summaryTime })) {
      setDraft(null);
      actions.notify(text("settings.saved"), "success");
    }
  };
  const category = (name: PushCategory) => categories === undefined ? null
    : <SwitchField key={name} label={text(`push.category.${name}`)} checked={categories[name]} disabled={busy} onChange={(checked) => choose({ [name]: checked })} />;
  return <SettingsSection title={text("push.categories")} className="push-categories">
    <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <ItemGroup>
        {pushCategories.map(category)}
        {reminders === undefined ? null : <>
          <SwitchField label={text("push.category.todos")} checked={reminders.enabled} disabled={busy} onChange={(enabled) => void remind({ enabled })} />
          <SettingsRow title={text("todo.reminders.summaryTime")} labelFor={`${id}-time`} description={text("todo.reminders.timeZone", { timeZone: reminders.timeZone })}>
            <input className="ui-input" data-size="sm" id={`${id}-time`} type="time" value={summaryTime} disabled={busy} required onChange={(event) => setDraft(event.target.value)} />
          </SettingsRow>
        </>}
      </ItemGroup>
    </form>
    <PendingChanges dirty={dirty} busy={busy} disabled={summaryTime === ""} reset={() => setDraft(null)} save={() => void save()} />
  </SettingsSection>;
}

function Devices({ devices, page, now }: { readonly devices: readonly Device[]; readonly page: PageContext; readonly now: number }) {
  return <SettingsSection title={text("connections.devices")} actions={<span className="settings-link-value num">{devices.length}</span>}>
    {devices.length === 0 ? <Caption>{text("connections.noDevices")}</Caption> : <ItemGroup>
      {devices.map((device) => <SettingsLinkRow key={device.id} link={page.at(deviceDetail(device.id))} label={text("settings.open", { name: text(`device.${device.service}`) })}
        media={<Dot tone="ok" />} title={text(`device.${device.service}`)} description={text("connections.since", { time: momentOf(device.createdAt, now) })} />)}
    </ItemGroup>}
  </SettingsSection>;
}

function DeviceDetail({ device, now }: { readonly device: Device; readonly now: number }) {
  useDetailTitle(text(`device.${device.service}`));
  return <SettingsSection title={text("connections.status")}>
    <ItemGroup>
      <SettingsRow title={text("connections.subscribed")}><span className="settings-row-value">{momentOf(device.createdAt, now)}</span></SettingsRow>
      <SettingsRow title={text("connections.deviceId")}><span className="settings-row-value mono settings-row-id">{device.id}</span></SettingsRow>
    </ItemGroup>
  </SettingsSection>;
}

export function NotificationsPage({ settings, actions, page, detail, now, push, togglePush }: {
  readonly settings: SettingsSnapshot;
  readonly actions: SettingsActions;
  readonly page: PageContext;
  readonly detail: string | undefined;
  readonly now: number;
  readonly push: PushPhase;
  readonly togglePush: () => void;
}) {
  const devices = featureEnabled(settings.features, "push");
  const device = devices ? settings.devices.find((item) => detail === deviceDetail(item.id)) : undefined;
  if (device !== undefined) return <DeviceDetail key={device.id} device={device} now={now} />;
  return <>
    <DeviceSwitch push={push} toggle={togglePush} />
    <Categories settings={settings} actions={actions} />
    {devices ? <Devices devices={settings.devices} page={page} now={now} /> : null}
  </>;
}
