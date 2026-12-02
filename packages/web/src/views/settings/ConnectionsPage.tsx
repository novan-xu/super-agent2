import { text } from "@super-agent2/catalog";
import type { Device, Provider, SettingsSnapshot, TickTickSyncStatus } from "@super-agent2/protocol";
import { type FormEvent, useCallback, useEffect, useId, useState } from "react";
import { featureEnabled } from "../../live/features.js";
import { type InboxCredentials, inboxTestCommand } from "../../live/inbox.js";
import { availableNow, type ProviderRow, providerRows, subscriptionOf, workersOut } from "../../live/settings.js";
import { appPath } from "../../parts/app-path.js";
import { Icon } from "../../parts/icons.js";
import { IconButton } from "../../ui/Button.js";
import { ItemGroup, SettingsLinkRow, SettingsRow, SettingsSection, SwitchField } from "../../ui/Settings.js";
import { momentOf } from "../TicketParts.js";
import { Caption, Dot, FieldError, type PageContext, type SettingsActions, useDetailTitle } from "./common.js";

interface InboxSource {
  readonly id: string;
  readonly name: string;
}

interface InboxSources {
  readonly sources: readonly InboxSource[] | null;
  readonly available: boolean;
  readonly failed: boolean;
  readonly refresh: () => Promise<void>;
}

const tickTickLog = "ticktick";
const newInboxSource = "inbox:+new";
const inboxDetail = (id: string) => `inbox:${id}`;
const accountDetail = (account: string) => `github:${account}`;
const brainDetail = (provider: Provider) => `brain:${provider}`;
const deviceDetail = (id: string) => `device:${id}`;

function useInboxSources(enabled: boolean): InboxSources {
  const [sources, setSources] = useState<readonly InboxSource[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(async () => {
    const response = await fetch(appPath("/api/inbox/sources"));
    if (response.status === 503) { setAvailable(false); return; }
    if (!response.ok) throw new Error("Inbox sources request failed");
    const body = await response.json() as { sources: InboxSource[] };
    setSources(body.sources);
    setFailed(false);
  }, []);
  useEffect(() => { if (enabled) void refresh().catch(() => setFailed(true)); }, [enabled, refresh]);
  return { sources, available: enabled && available, failed, refresh };
}

async function postInbox(path: string, body: unknown): Promise<Response> {
  const response = await fetch(appPath(path), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error("Inbox request failed");
  return response;
}

function InboxSourceList({ inbox, page }: { readonly inbox: InboxSources; readonly page: PageContext }) {
  const add = page.at(newInboxSource);
  return <SettingsSection title={text("inbox.title")} actions={
    <a className="ui-button ui-button-variant-outline ui-button-size-sm" href={add.href} onClick={add.open}><Icon name="plus" size={14} />{text("inbox.add")}</a>
  }>
    {inbox.failed ? <FieldError>{text("inbox.failed")}</FieldError> : null}
    {inbox.sources === null ? null : inbox.sources.length === 0 ? <Caption>{text("inbox.empty")}</Caption> : <ItemGroup>
      {inbox.sources.map((source) => <SettingsLinkRow key={source.id} link={page.at(inboxDetail(source.id))} label={text("settings.open", { name: source.name })}
        title={<span className="mono">{source.name}</span>} />)}
    </ItemGroup>}
  </SettingsSection>;
}

function InboxSourceDetail({ source, inbox, actions, page }: { readonly source: InboxSource; readonly inbox: InboxSources; readonly actions: SettingsActions; readonly page: PageContext }) {
  useDetailTitle(source.name);
  const [step, setStep] = useState<"idle" | "armed" | "sending">("idle");
  const [failed, setFailed] = useState(false);
  const revoke = async () => {
    setStep("sending");
    setFailed(false);
    try {
      const response = await postInbox(`/api/inbox/sources/${encodeURIComponent(source.id)}/revoke`, {});
      const result = await response.json() as { removed: boolean };
      actions.notify(result.removed ? text("inbox.revoked", { name: source.name }) : text("inbox.kept"), result.removed ? "success" : "error");
      await inbox.refresh();
      page.go();
    } catch {
      setFailed(true);
      setStep("idle");
    }
  };
  return <SettingsSection>
    <ItemGroup>
      <SettingsRow title={text("inbox.revokeTitle")} description={failed ? <span className="ui-field-error" role="alert">{text("inbox.failed")}</span> : text("inbox.revokeHelp")}>
        {step === "idle" ? (
          <button className="ui-button ui-button-variant-destructive-ghost ui-button-size-sm" type="button" onClick={() => setStep("armed")}>{text("inbox.revoke")}</button>
        ) : <>
          <button className="ui-button ui-button-variant-ghost ui-button-size-sm" type="button" autoFocus disabled={step === "sending"} onClick={() => setStep("idle")}>{text("settings.cancel")}</button>
          <button className={`ui-button ui-button-variant-destructive ui-button-size-sm${step === "sending" ? " is-busy" : ""}`} type="button" disabled={step === "sending"} aria-busy={step === "sending"} onClick={() => void revoke()}>
            {text("inbox.revokeConfirm")}
          </button>
        </>}
      </SettingsRow>
    </ItemGroup>
  </SettingsSection>;
}

function AddInboxSource({ inbox, page }: { readonly inbox: InboxSources; readonly page: PageContext }) {
  useDetailTitle(text("inbox.add"));
  const id = useId();
  const [name, setName] = useState("");
  const [created, setCreated] = useState<InboxCredentials | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setFailed(false);
    try {
      const response = await postInbox("/api/inbox/sources", { name });
      setCreated(await response.json() as InboxCredentials);
      setName("");
      await inbox.refresh();
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  const command = created === null ? "" : inboxTestCommand(window.location.origin, created);
  const copy = () => void navigator.clipboard.writeText(command).then(() => setCopied(true));
  if (created !== null) return <SettingsSection title={text("inbox.command")} description={text("inbox.once")}>
    <div className="cmd">
      <code>{command}</code>
      <IconButton label={copied ? text("machine.copied") : text("inbox.copy")} onClick={copy}><Icon name={copied ? "check" : "copy"} /></IconButton>
    </div>
    <div className="settings-form-actions">
      <button className="ui-button ui-button-variant-default ui-button-size-sm" type="button" onClick={() => page.go()}>{text("inbox.close")}</button>
    </div>
  </SettingsSection>;
  return <form className="ui-settings-section" onSubmit={(event) => void add(event)}>
    <ItemGroup>
      <SettingsRow title={text("inbox.name")} labelFor={`${id}-name`}>
        <input className="ui-input mono" data-size="sm" id={`${id}-name`} value={name} disabled={busy} pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,63}" required
          onChange={(event) => setName(event.currentTarget.value)} />
      </SettingsRow>
    </ItemGroup>
    {failed ? <FieldError>{text("inbox.failed")}</FieldError> : null}
    <div className="settings-form-actions">
      <button className={`ui-button ui-button-variant-default ui-button-size-sm${busy ? " is-busy" : ""}`} type="submit" disabled={busy || name.trim() === ""} aria-busy={busy}>{text("inbox.add")}</button>
    </div>
  </form>;
}

function mailboxLabel(provider: string, label: string): string {
  return provider === "outlook" && label.includes("@") ? `Outlook · ${label}` : label;
}

function AppGateway({ settings }: { readonly settings: SettingsSnapshot }) {
  const gateway = settings.appGateway;
  if (gateway === undefined) return null;
  const connectedApps = [
    ...gateway.mailboxes.flatMap(({ provider, label, reading }) => reading === undefined ? [mailboxLabel(provider, label)] : []),
    ...(gateway.teams ? ["Microsoft Teams"] : []),
    ...(gateway.ticktick ? ["TickTick"] : []),
  ];
  return <SettingsSection title={text("connections.apps")}>
    <ItemGroup>
      <SettingsRow title={<span className="settings-row-value"><Dot tone={gateway.connected ? "ok" : "bad"} />{text(gateway.connected ? "connections.appGatewayConnected" : "connections.appGatewayDisconnected")}</span>}
        description={connectedApps.length === 0 ? undefined : connectedApps.join("、")} />
      {gateway.mailboxes.map(({ provider, label, reading }, index) => reading === undefined ? null : (
        <SettingsRow key={`${provider}-${index}`} title={<span className="settings-row-value"><Dot tone={reading === "reading" ? "ok" : reading === "stalled" ? "bad" : "none"} />{mailboxLabel(provider, label)}</span>}>
          <span className="settings-row-value">{text(`connections.mail.${reading}`)}</span>
        </SettingsRow>
      ))}
    </ItemGroup>
  </SettingsSection>;
}

function TickTickSync({ sync, now, actions, page }: { readonly sync: TickTickSyncStatus; readonly now: number; readonly actions: SettingsActions; readonly page: PageContext }) {
  const [saving, setSaving] = useState(false);
  const change = async () => {
    setSaving(true);
    try { await actions.setTickTickSync(!sync.enabled); } finally { setSaving(false); }
  };
  const state = text(`ticktick.sync.${sync.state}`);
  return <SettingsSection title={text("connections.todoSync")}>
    <ItemGroup>
      <SwitchField label={text("ticktick.sync.title", { app: "TickTick" })} checked={sync.enabled} disabled={saving || (!sync.enabled && sync.state === "unavailable")}
        description={<span aria-live="polite">{sync.lastSync === null ? state : `${state} · ${text("ticktick.sync.last", { time: momentOf(sync.lastSync, now) })}`}</span>}
        onChange={() => void change()} />
      {sync.log.length === 0 ? null : <SettingsLinkRow link={page.at(tickTickLog)} label={text("ticktick.sync.log")} title={text("ticktick.sync.log")}
        value={<span className="settings-link-value num">{sync.log.length}</span>} />}
    </ItemGroup>
  </SettingsSection>;
}

function TickTickLog({ sync, now }: { readonly sync: TickTickSyncStatus; readonly now: number }) {
  useDetailTitle(text("ticktick.sync.log"));
  return <SettingsSection>
    <ItemGroup>
      {sync.log.map((entry, index) => <SettingsRow key={index} title={text(`ticktick.sync.event.${entry.event}`, { count: entry.count })}>
        <span className="settings-row-value">{momentOf(entry.at, now)}</span>
      </SettingsRow>)}
    </ItemGroup>
  </SettingsSection>;
}

function accountsOf(settings: SettingsSnapshot): SettingsSnapshot["accounts"] {
  return settings.accounts.filter((account) => settings.features === undefined || account.configured);
}

function GitHubAccounts({ settings, page }: { readonly settings: SettingsSnapshot; readonly page: PageContext }) {
  const accounts = accountsOf(settings);
  if (accounts.length === 0) return null;
  return <SettingsSection title={text("connections.github")}>
    <ItemGroup>
      {accounts.map((account) => <SettingsLinkRow key={account.account} link={page.at(accountDetail(account.account))} label={text("settings.open", { name: account.account })}
        media={<Dot tone={account.configured ? "ok" : "bad"} />} title={<span className="mono">{account.account}</span>}
        description={account.configured ? text("connections.configured") : text("connections.missing")}
        value={<span className="settings-link-value">{text("connections.repoCount", { count: settings.repositories.filter((row) => row.account === account.account).length })}</span>} />)}
    </ItemGroup>
  </SettingsSection>;
}

function GitHubAccountDetail({ account, settings }: { readonly account: SettingsSnapshot["accounts"][number]; readonly settings: SettingsSnapshot }) {
  useDetailTitle(account.account);
  const repositories = settings.repositories.filter((row) => row.account === account.account);
  return <>
    <SettingsSection title={text("connections.status")}>
      <ItemGroup>
        <SettingsRow title={text("connections.token")}>
          <span className="settings-row-value"><Dot tone={account.configured ? "ok" : "bad"} />{account.configured ? text("connections.configured") : text("connections.missing")}</span>
        </SettingsRow>
      </ItemGroup>
    </SettingsSection>
    <SettingsSection title={text("connections.repositories")}>
      {repositories.length === 0 ? <Caption>{text("connections.noRepositories")}</Caption> : <ItemGroup>
        {repositories.map((row) => <SettingsRow key={row.repository} title={row.alias || (row.repository.split("/").at(-1) ?? row.repository)} description={<span className="mono">{row.repository}</span>} />)}
      </ItemGroup>}
    </SettingsSection>
  </>;
}

function brainRowsOf(settings: SettingsSnapshot): ProviderRow[] {
  const features = settings.features;
  return providerRows(settings.brain.order, settings.brain.providers).filter(({ provider }) => features === undefined || features.brainProviders.includes(provider));
}

interface BrainFacts {
  readonly tone: "ok" | "warn" | "mute";
  readonly state: string | null;
  readonly workers: string | null;
  readonly left: string | null;
  readonly exhausted: boolean;
}

function brainFacts(settings: SettingsSnapshot, row: ProviderRow, now: number): BrainFacts {
  const available = settings.brain.linked ? availableNow(row.state, now) : undefined;
  const subscription = subscriptionOf(settings.subscriptions, row.provider);
  const workers = workersOut(settings.unavailable, row.provider);
  const state = available === undefined ? null : available ? text("connections.available") : row.state?.until === null || row.state === undefined ? text("connections.unavailable") : `${text("connections.unavailable")} · ${text("connections.until", { time: momentOf(row.state.until, now) })}`;
  const left = subscription === undefined ? null
    : subscription.state === "exhausted" ? text("connections.exhausted")
      : subscription.remainingPercent === null ? text("connections.unknown")
        : text("connections.used", { percent: Math.round(Math.max(0, Math.min(100, 100 - subscription.remainingPercent))) });
  return {
    tone: available === undefined ? "mute" : available ? "ok" : "warn",
    state,
    workers: workers === undefined ? null : workers.until === null ? text("connections.workersUnavailable") : text("connections.workersUntil", { time: momentOf(workers.until, now) }),
    left,
    exhausted: subscription?.state === "exhausted",
  };
}

function BrainLinks({ settings, page, now }: { readonly settings: SettingsSnapshot; readonly page: PageContext; readonly now: number }) {
  const rows = brainRowsOf(settings);
  if (rows.length === 0) return null;
  return <SettingsSection title={text("connections.brain")}>
    <ItemGroup>
      {settings.brain.linked ? null : <SettingsRow title={<span className="settings-row-value"><Dot tone="bad" />{text("brain.offline")}</span>} />}
      {rows.map((row) => {
        const facts = brainFacts(settings, row, now);
        const name = text(`provider.${row.provider}`);
        return <SettingsLinkRow key={row.provider} link={page.at(brainDetail(row.provider))} label={text("settings.open", { name })} media={<Dot tone={facts.tone} />} title={name}
          description={row.state === undefined ? undefined : <span className="mono">{`${row.state.model} · ${row.state.effort}`}</span>}
          value={<span className="settings-badges">
            {facts.workers === null ? null : <span className="z-badge z-badge-variant-destructive-light">{text("connections.workersUnavailable")}</span>}
            {facts.exhausted ? <span className="z-badge z-badge-variant-destructive-light">{facts.left}</span> : null}
            {facts.state === null ? null : <span className="settings-link-value">{facts.state}</span>}
          </span>} />;
      })}
    </ItemGroup>
  </SettingsSection>;
}

function BrainDetail({ row, settings, now }: { readonly row: ProviderRow; readonly settings: SettingsSnapshot; readonly now: number }) {
  useDetailTitle(text(`provider.${row.provider}`));
  const facts = brainFacts(settings, row, now);
  return <SettingsSection title={text("connections.status")}>
    <ItemGroup>
      {row.state === undefined ? null : <SettingsRow title={text("connections.model")}><span className="settings-row-value mono">{`${row.state.model} · ${row.state.effort}`}</span></SettingsRow>}
      <SettingsRow title={text("connections.brainState")}>
        <span className="settings-row-value"><Dot tone={settings.brain.linked ? facts.tone : "bad"} />{settings.brain.linked ? facts.state ?? text("connections.unknown") : text("brain.offline")}</span>
      </SettingsRow>
      <SettingsRow title={text("connections.workers")}>
        {facts.workers === null ? <span className="settings-row-value">{text("connections.available")}</span> : <span className="z-badge z-badge-variant-destructive-light">{facts.workers}</span>}
      </SettingsRow>
      {facts.left === null ? null : <SettingsRow title={text("connections.subscription")}>
        <span className={facts.exhausted ? "z-badge z-badge-variant-destructive-light" : "z-badge z-badge-variant-secondary"}>{facts.left}</span>
      </SettingsRow>}
    </ItemGroup>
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

export function ConnectionsPage({ settings, actions, page, detail, now }: {
  readonly settings: SettingsSnapshot;
  readonly actions: SettingsActions;
  readonly page: PageContext;
  readonly detail: string | undefined;
  readonly now: number;
}) {
  const inbox = useInboxSources(featureEnabled(settings.features, "inboxSources"));
  if (inbox.available && detail === newInboxSource) return <AddInboxSource inbox={inbox} page={page} />;
  if (inbox.available && inbox.sources === null && !inbox.failed && detail?.startsWith("inbox:")) return <Caption role="status">{text("settings.loading")}</Caption>;
  const source = inbox.available ? inbox.sources?.find((item) => detail === inboxDetail(item.id)) : undefined;
  if (source !== undefined) return <InboxSourceDetail key={source.id} source={source} inbox={inbox} actions={actions} page={page} />;
  if (detail === tickTickLog && settings.tickTickSync !== undefined && settings.tickTickSync.log.length > 0) return <TickTickLog sync={settings.tickTickSync} now={now} />;
  const account = accountsOf(settings).find((item) => detail === accountDetail(item.account));
  if (account !== undefined) return <GitHubAccountDetail key={account.account} account={account} settings={settings} />;
  const brain = brainRowsOf(settings).find((row) => detail === brainDetail(row.provider));
  if (brain !== undefined) return <BrainDetail key={brain.provider} row={brain} settings={settings} now={now} />;
  const device = featureEnabled(settings.features, "push") ? settings.devices.find((item) => detail === deviceDetail(item.id)) : undefined;
  if (device !== undefined) return <DeviceDetail key={device.id} device={device} now={now} />;
  return <>
    {inbox.available ? <InboxSourceList inbox={inbox} page={page} /> : null}
    <AppGateway settings={settings} />
    {settings.tickTickSync === undefined ? null : <TickTickSync sync={settings.tickTickSync} now={now} actions={actions} page={page} />}
    <GitHubAccounts settings={settings} page={page} />
    <BrainLinks settings={settings} page={page} now={now} />
    {featureEnabled(settings.features, "push") ? <Devices devices={settings.devices} page={page} now={now} /> : null}
  </>;
}
