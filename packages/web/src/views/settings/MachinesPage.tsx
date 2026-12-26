import { text } from "@super-agent2/catalog";
import {
  attachedPhone,
  CleanupGiB,
  type CleanupStatus,
  defaultCleanupGiB,
  defaultMachineLoadSettings,
  defaultProgramAutoUpdate,
  type MachineAdded,
  MachineLoadSettings,
  machineAccessWarning,
  machineSystems,
  type MachineStatus,
  type MachineSystem,
  onBattery,
  type ProgramAutoUpdate,
  type ProgramAutoUpdateChange,
  programCheckHours,
  programIsConfigured,
  type ProgramId,
  type ProgramUpdateEntry,
  type ProgramUpdateReply,
  type ProgramUpdateRequest,
  type RepositoryLocation,
  repositoryLocation,
  type SettingsSnapshot,
  storageFolders,
  type StorageSettings,
  type Ticket,
} from "@super-agent2/protocol";
import { type FormEvent, Fragment, type ReactNode, useEffect, useId, useState } from "react";
import { nameProblem, slotsOf, ticketsRunningOn } from "../../live/settings.js";
import { sizeOf } from "../../live/size.js";
import { Icon } from "../../parts/icons.js";
import { IconButton } from "../../ui/Button.js";
import { ItemGroup, SettingsLinkRow, SettingsRow, SettingsSection, SwitchField } from "../../ui/Settings.js";
import { SlidingTabs } from "../../ui/SlidingTabs.js";
import { momentOf } from "../TicketParts.js";
import { Caption, Dot, FieldError, type PageContext, PendingChanges, type SettingsActions, useDetailTitle } from "./common.js";

export const newMachine = "+new";

function systemOf(machine: MachineStatus): MachineSystem | null {
  if (machine.report === null) return machine.system ?? null;
  if (machine.report.platform === "android") return "android";
  return machine.report.platform === "darwin" ? "macos" : machine.report.platform === "win32" ? "windows" : null;
}

function seenOf(machine: MachineStatus, now: number): string {
  if (onBattery(machine.report)) return text(machine.online ? "machine.finishingOnBattery" : "machine.offlineOnBattery");
  if (machine.online) return text(attachedPhone(machine.report) ? "machine.onlineWithPhone" : "machine.online");
  return machine.lastSeenAt === null ? text("machine.never") : text("machine.seen", { time: momentOf(machine.lastSeenAt, now) });
}

const loadColumns = ["machine.loadCpu", "machine.loadGpu", "machine.loadMinutes"] as const;
const loadRows = [
  ["machine.loadPause", "machine.loadPauseHelp", ["cpuHigh", "gpuHigh", "highMinutes"]],
  ["machine.loadResume", "machine.loadResumeHelp", ["cpuLow", "gpuLow", "lowMinutes"]],
] as const;

const limitRows = [
  ["machine.testWorkers", "machine.testWorkersHelp", "testWorkerPercent", 1, 100],
  ["machine.heavyJobs", "machine.heavyJobsHelp", "heavyJobs", 1, 8],
] as const;

function MachineLoadFields({ limits, actions }: { readonly limits: MachineLoadSettings; readonly actions: SettingsActions }) {
  const [draft, setDraft] = useState<Partial<Record<Exclude<keyof MachineLoadSettings, "lowPriority">, string>>>({});
  const [saving, setSaving] = useState(false);
  const edits = Object.entries(draft);
  const edited = edits.some(([key, value]) => value !== String(limits[key as keyof MachineLoadSettings]));
  const parsed = MachineLoadSettings.safeParse({ ...limits, ...Object.fromEntries(edits.map(([key, value]) => [key, value === "" ? NaN : Number(value)])) });
  const save = async () => {
    if (!parsed.success || !edited || saving) return;
    setSaving(true);
    try {
      if (await actions.setMachineLoad(parsed.data)) {
        setDraft({});
        actions.notify(text("settings.saved"), "success");
      }
    } finally {
      setSaving(false);
    }
  };
  const invalid = edited && !parsed.success;
  const togglePriority = async (lowPriority: boolean) => {
    if (saving) return;
    setSaving(true);
    try {
      if (await actions.setMachineLoad({ ...limits, lowPriority })) actions.notify(text("settings.saved"), "success");
    } finally {
      setSaving(false);
    }
  };
  return <>
  <SettingsSection title={text("machine.limits")} className="machine-limits">
    <form onSubmit={(event: FormEvent) => { event.preventDefault(); void save(); }}>
      <ItemGroup>
        <SwitchField label={text("machine.lowPriority")} description={text("machine.lowPriorityHelp")} checked={limits.lowPriority} disabled={saving}
          onChange={(checked) => void togglePriority(checked)} />
        {limitRows.map(([label, help, key, min, max]) => (
          <SettingsRow key={key} title={text(label)} description={text(help)}>
            <div className="machine-load-inputs">
              <label className="machine-load-input">
                <input className="ui-input" data-size="sm" type="number" inputMode="numeric" min={min} max={max}
                  aria-label={text(label)} aria-invalid={invalid || undefined}
                  value={draft[key] ?? String(limits[key])} disabled={saving} required
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
              </label>
            </div>
          </SettingsRow>
        ))}
      </ItemGroup>
    </form>
  </SettingsSection>
  <SettingsSection title={text("machine.loadThresholds")} className="machine-load">
    <form onSubmit={(event: FormEvent) => { event.preventDefault(); void save(); }}>
      <ItemGroup>
        {loadRows.map(([label, help, keys]) => (
          <SettingsRow key={label} title={text(label)} description={text(help)}>
            <div className="machine-load-inputs">
              {keys.map((key, index) => (
                <label className="machine-load-input" key={key}>
                  <span>{text(loadColumns[index]!)}</span>
                  <input className="ui-input" data-size="sm" type="number" inputMode="numeric"
                    min={index === 2 ? 1 : 0} max={index === 2 ? 60 : 100}
                    aria-label={`${text(label)} · ${text(loadColumns[index]!)}`} aria-invalid={invalid || undefined}
                    value={draft[key] ?? String(limits[key])} disabled={saving} required
                    onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
                </label>
              ))}
            </div>
          </SettingsRow>
        ))}
      </ItemGroup>
    </form>
    {invalid ? <FieldError>{text("machine.loadInvalid")}</FieldError> : null}
    <PendingChanges dirty={edited} busy={saving} disabled={!parsed.success} reset={() => setDraft({})} save={() => void save()} />
  </SettingsSection>
  </>;
}

function updateNotice(reply: ProgramUpdateReply, actions: SettingsActions) {
  const names = (status: ProgramUpdateReply["machines"][number]["status"]) => reply.machines.filter((machine) => machine.status === status).map((machine) => machine.name).join("、");
  const sent = names("sent");
  const parts = [
    ...(sent === "" ? [] : [text("machine.update.sent", { names: sent })]),
    ...(names("offline") === "" ? [] : [text("machine.update.offline", { names: names("offline") })]),
    ...(names("outdated") === "" ? [] : [text("machine.update.outdated", { names: names("outdated") })]),
  ];
  if (parts.length > 0) actions.notify(parts.join("；"), sent === "" ? "error" : "success");
}

function UpdateButton({ label, request, actions, disabled = false }: { readonly label: string; readonly request: ProgramUpdateRequest; readonly actions: SettingsActions; readonly disabled?: boolean }) {
  const [sending, setSending] = useState(false);
  return <button className={`ui-button ui-button-variant-outline ui-button-size-sm${sending ? " is-busy" : ""}`} type="button"
    disabled={disabled || sending} aria-busy={sending}
    onClick={() => {
      setSending(true);
      void actions.updatePrograms(request).then((reply) => { if (reply !== undefined) updateNotice(reply, actions); }).finally(() => setSending(false));
    }}>
    <Icon name="download" size={14} />{label}
  </button>;
}

function updateBadge(machine: MachineStatus): ReactNode {
  const updates = machine.report?.programUpdates;
  if (updates === undefined) return null;
  if (updates.state === "running") return <span className="z-badge z-badge-variant-info-light">{text("machine.update.badge.running")}</span>;
  if (updates.state === "queued") return <span className="z-badge z-badge-variant-warning-light">{text("machine.update.badge.queued")}</span>;
  if (updates.entries.some((entry) => entry.state === "failed")) return <span className="z-badge z-badge-variant-destructive-light">{text("machine.update.badge.failed")}</span>;
  return null;
}

const stateTone: Record<ProgramUpdateEntry["state"], string> = {
  unchecked: "secondary", current: "success-light", queued: "warning-light", updating: "info-light", updated: "success-light",
  failed: "destructive-light", unsupported: "secondary", waiting: "warning-light",
};

function QuitAndUpdate({ machine, entry, actions }: { readonly machine: string; readonly entry: ProgramUpdateEntry; readonly actions: SettingsActions }) {
  const [step, setStep] = useState<"idle" | "armed" | "sending">("idle");
  if (step === "idle") {
    return <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" onClick={() => setStep("armed")}>{text("machine.update.quit")}</button>;
  }
  const quit: ProgramId[] = [entry.program];
  return <>
    <button className="ui-button ui-button-variant-ghost ui-button-size-sm" type="button" autoFocus disabled={step === "sending"} onClick={() => setStep("idle")}>{text("machine.cancel")}</button>
    <button className={`ui-button ui-button-variant-default ui-button-size-sm${step === "sending" ? " is-busy" : ""}`} type="button" disabled={step === "sending"} aria-busy={step === "sending"}
      onClick={() => {
        setStep("sending");
        void actions.updatePrograms({ machine, quit }).then((reply) => { if (reply !== undefined) updateNotice(reply, actions); }).finally(() => setStep("idle"));
      }}>{text("machine.update.quitConfirm")}</button>
  </>;
}

function versionsOf(change: { readonly from: string | null; readonly to: string | null }): string {
  return [change.from, change.to].map((version) => version ?? text("machine.auto.unknownVersion")).join(" → ");
}

function automaticNote(machine: MachineStatus, now: number): string {
  const updates = machine.report?.programUpdates;
  if (updates?.automatic === undefined) return text(machine.report === null ? "machine.auto.never" : "machine.auto.outdated");
  const { disabled, battery, at, changes } = updates.automatic;
  if (disabled) return text("machine.auto.disabled", { variable: "SUPERAGENT2_PROGRAM_AUTO_UPDATE=0" });
  const last = at === null ? text("machine.auto.never")
    : changes.length === 0 ? text("machine.auto.lastNone", { time: momentOf(at, now) })
    : text("machine.auto.lastChanged", { time: momentOf(at, now), changes: changes.map((change) => `${change.name} ${versionsOf(change)}`).join("、") });
  return battery ? `${last} · ${text("machine.auto.battery")}` : last;
}

const idleChoices = [15, 30, 60, 120] as const;

function AutomaticUpdates({ settings, actions, now }: { readonly settings: SettingsSnapshot; readonly actions: SettingsActions; readonly now: number }) {
  const current: ProgramAutoUpdate = settings.programAutoUpdate ?? defaultProgramAutoUpdate;
  const [saving, setSaving] = useState(false);
  const id = useId();
  const save = (change: ProgramAutoUpdateChange) => {
    if (saving) return;
    setSaving(true);
    void actions.setProgramAutoUpdate(change).then((saved) => { if (saved) actions.notify(text("settings.saved"), "success"); }).finally(() => setSaving(false));
  };
  const minutes = [...new Set([...idleChoices, current.idleMinutes])].sort((a, b) => a - b);
  const machines = settings.machines.filter((machine) => systemOf(machine) !== "android");
  return <SettingsSection title={text("machine.auto")} description={text("machine.autoHelp", { hours: programCheckHours })} className="machine-auto">
    <ItemGroup>
      <SwitchField label={text("machine.auto.cli")} description={text("machine.auto.cliHelp")} checked={current.cli} disabled={saving} onChange={(cli) => save({ cli })} />
      <SwitchField label={text("machine.auto.apps")} description={text("machine.auto.appsHelp")} checked={current.apps} disabled={saving} onChange={(apps) => save({ apps })} />
      <SettingsRow title={text("machine.auto.openApps")} labelFor={id} description={text("machine.auto.openAppsHelp")}>
        <select id={id} className="ui-native-select settings-modal-select" data-size="sm" disabled={saving || !current.apps}
          value={current.openApps === "wait" ? "wait" : String(current.idleMinutes)}
          onChange={(event) => save(event.target.value === "wait" ? { openApps: "wait" } : { openApps: "idle", idleMinutes: Number(event.target.value) })}>
          {minutes.map((value) => <option key={value} value={value}>{text("machine.auto.openApps.idle", { minutes: value })}</option>)}
          <option value="wait">{text("machine.auto.openApps.wait")}</option>
        </select>
      </SettingsRow>
      {machines.map((machine) => <SettingsRow key={machine.name} size="compact" className="machine-auto-last" title={<span className="mono">{machine.name}</span>} description={automaticNote(machine, now)} />)}
    </ItemGroup>
  </SettingsSection>;
}

function reasonOf({ reason, reasonParts }: ProgramUpdateEntry): string | null {
  if (reasonParts === undefined) return reason;
  return reasonParts.reduceRight((detail, part) => "raw" in part ? part.raw : text(`machine.update.reason.${part.code}`, { ...part.values, detail } as never), "");
}

function routeOf(route: string): string {
  if (route === "in-app updater") return text("machine.update.route.inApp");
  const allUsers = " (all users)";
  return route.endsWith(allUsers) ? text("machine.update.route.allUsers", { route: route.slice(0, -allUsers.length) }) : route;
}

function MachineUpdates({ machine, actions, now }: { readonly machine: MachineStatus; readonly actions: SettingsActions; readonly now: number }) {
  const updates = machine.report?.programUpdates;
  const outdated = machine.online && machine.report != null && updates === undefined;
  const reachable = machine.online && !onBattery(machine.report);
  const waiting = (updates?.entries ?? []).filter((entry) => entry.kind === "app" && entry.state === "waiting" && entry.open === true);
  const notes = [
    text("machine.updatesHelp"),
    ...(!reachable ? [text("machine.update.offlineHelp")] : outdated ? [text("machine.update.outdatedHelp")] : []),
    ...(updates?.state === "queued" ? [text("machine.update.queuedHelp")] : []),
    ...(updates?.automatic === undefined ? [] : [`${automaticNote(machine, now)}。`]),
    ...(updates?.at == null || updates.finished === null ? [] : [text("machine.update.finished", { time: momentOf(updates.at, now) })]),
  ];
  return <SettingsSection title={text("machine.updates")} description={notes.join(" ")} className="machine-updates"
    actions={<UpdateButton label={text("machine.update")} request={{ machine: machine.name }} actions={actions} disabled={!reachable || outdated} />}>
    {updates === undefined || updates.entries.length === 0 ? <Caption>{text("machine.update.none")}</Caption> : (
      <ItemGroup>
        {updates.entries.map((entry) => {
          const last = entry.updated !== undefined && entry.updated.to === entry.version ? entry.updated : undefined;
          const details = [
            last === undefined ? null : [versionsOf(last), text(last.automatic ? "machine.update.by.automatic" : "machine.update.by.request"), momentOf(last.at, now)].join(" · "),
            last !== undefined && (entry.available === null || entry.available === entry.version || entry.state === "updated") ? null : entry.version === null ? null : entry.available !== null && entry.available !== entry.version && entry.state !== "updated"
              ? `${entry.version} · ${text("machine.update.available", { version: entry.available })}` : entry.version,
            entry.route === null ? null : text("machine.update.route", { route: routeOf(entry.route) }),
            reasonOf(entry),
          ].filter((part) => part !== null && part !== "");
          const confirm = entry.kind === "app" && entry.state === "waiting" && entry.open === true && reachable;
          return <SettingsRow key={`${entry.kind}:${entry.program}`} size="compact"
            title={<><span>{entry.name}</span>
              <span className="z-badge z-badge-variant-secondary">{text(`machine.update.kind.${entry.kind}`)}</span>
              {entry.open ? <span className="z-badge z-badge-variant-outline">{text("machine.update.open")}</span> : null}</>}
            description={details.join(" · ")}>
            <span className="machine-update-actions">
              <span className={`z-badge z-badge-variant-${stateTone[entry.state]}`}>{text(`machine.update.state.${entry.state}`)}</span>
              {confirm ? <QuitAndUpdate machine={machine.name} entry={entry} actions={actions} /> : null}
            </span>
          </SettingsRow>;
        })}
      </ItemGroup>
    )}
    {waiting.length > 0 && reachable ? <Caption>{text("machine.update.quitHelp", { name: waiting.map((entry) => entry.name).join("、") })}</Caption> : null}
  </SettingsSection>;
}

function MachineList({ settings, page, actions, now }: { readonly settings: SettingsSnapshot; readonly page: PageContext; readonly actions: SettingsActions; readonly now: number }) {
  const canAdd = settings.features === undefined || (settings.canAdd.cloudflare && settings.canAdd.release);
  const add = page.at(newMachine);
  return <SettingsSection title={text("machine.list")} actions={<>
    {settings.machines.length === 0 ? null : <UpdateButton label={text("machine.updateAll")} request={{}} actions={actions} />}
    {canAdd ? <a className="ui-button ui-button-variant-outline ui-button-size-sm" href={add.href} onClick={add.open}><Icon name="plus" size={14} />{text("machine.add")}</a> : null}
  </>}>
    {settings.machines.length === 0 ? <Caption>{text("machine.empty")}</Caption> : (
      <ItemGroup className="machine-list">
        {settings.machines.map((machine) => {
          const slots = slotsOf(machine);
          const system = systemOf(machine);
          const load = machine.online ? machine.report?.load : undefined;
          return <SettingsLinkRow key={machine.name} link={page.at(machine.name)} label={text("settings.open", { name: machine.name })}
            media={<Dot tone={machine.online ? "ok" : "mute"} />}
            title={<><span className="mono ui-text-truncate">{machine.name}</span>
              {load?.high ? <span className="z-badge z-badge-variant-warning-light">{text("machine.busy")}</span> : null}
              {updateBadge(machine)}
              {system === null ? null : <span className="z-badge z-badge-variant-secondary">{text(`machine.system.${system}`)}</span>}</>}
            description={seenOf(machine, now)}
            value={slots.total === 0 ? null : <span className="settings-link-value">{text("machine.slotSummary", { running: slots.running, total: slots.total })}</span>} />;
        })}
      </ItemGroup>
    )}
  </SettingsSection>;
}

function CleanupDetails({ status, now }: { readonly status?: CleanupStatus; readonly now: number }) {
  const last = status?.last;
  if (status?.running) return <SettingsRow title={text("machine.cleanup.running")} />;
  if (!last) return null;
  const free = (bytes: number | null) => bytes === null ? text("machine.loadUnknown") : `${(bytes / 2 ** 30).toFixed(1)} GiB`;
  return <details className="cleanup-details">
    <summary>
      {text("machine.cleanup.details")}
      <span>{text("machine.cleanup.summary", {
        time: momentOf(last.at, now), trigger: text(`machine.cleanup.${last.trigger}`), before: free(last.before), after: free(last.after),
      })}</span>
    </summary>
    {last.targets.map(({ name, freed, skipped, error }) => <SettingsRow key={name} title={name} size="compact"
      description={[...skipped.map((reason) => text(`machine.cleanup.${reason}`)), error].filter(Boolean).join(" · ") || undefined}>
      <span className="settings-row-value">{freed === 0 && skipped.length ? text("machine.cleanup.skipped") : sizeOf(freed)}</span>
    </SettingsRow>)}
  </details>;
}

type Repositories = SettingsSnapshot["repositories"];

function RepositoryLocations({ machine, repositories, locations, change, saving }: {
  readonly machine: MachineStatus;
  readonly repositories: Repositories;
  readonly locations: RepositoryLocation[];
  readonly change: (next: RepositoryLocation[]) => void;
  readonly saving: boolean;
}) {
  const id = useId();
  const available = repositories.filter(({ repository }) => !repositoryLocation({ repositoryLocations: locations }, repository));
  const reports = machine.report?.storage?.repositoryLocations;
  return <>
    <SettingsRow title={text("settings.section.repositories") + text("flows.folder")} labelFor={id} className="settings-field-row">
      <select id={id} className="ui-native-select settings-modal-select settings-wide-input" data-size="sm" value=""
        disabled={saving || !available.length || locations.length >= 100}
        onChange={(event) => change([...locations, { repository: event.currentTarget.value, path: "" }])}>
        <option disabled value="">{text("projects.select")}</option>
        {available.map(({ repository }) => <option key={repository} value={repository}>{repository}</option>)}
      </select>
    </SettingsRow>
    {locations.map(({ repository, path }, index) => {
      const field = `${id}-${index}`;
      const report = reports?.find((item) => item.repository === repository && item.path === path.trim());
      const problem = report?.problem;
      const unsupported = machine.online && reports === undefined;
      const status = unsupported ? text("flows.sync.unsupported", { peer: machine.name })
        : problem === "wrong-origin" ? report?.origin ? `${report.origin} ≠ ${repository}` : text("projects.none")
        : problem === "not-checkout" ? text("loop.failure.check")
        : problem ? text(`flows.problem.${problem}`)
        : report ? text("flows.valid") : text("verification.wait.check");
      return <SettingsRow key={repository} title={<span className="settings-row-id">{repository}</span>} labelFor={field} className="settings-field-row"
        description={path && <span id={`${field}-status`} className={problem || unsupported ? "ui-field-error" : undefined}>{status}</span>}>
        <input id={field} className="ui-input mono settings-wide-input" data-size="sm" value={path} required
          onChange={(event) => change(locations.map((item, position) => position === index ? { repository, path: event.currentTarget.value } : item))}
          maxLength={4096} spellCheck={false} autoComplete="off" disabled={saving}
          aria-describedby={path ? `${field}-status` : undefined} aria-invalid={problem ? true : undefined} />
        <IconButton label={text("flows.setting.remove", { label: repository })} disabled={saving}
          onClick={() => change(locations.filter((item) => item.repository !== repository))}><Icon name="x" /></IconButton>
      </SettingsRow>;
    })}
  </>;
}

function MachineStorage({ machine, repositories, actions, now }: { readonly machine: MachineStatus; readonly repositories: Repositories; readonly now: number; readonly actions: SettingsActions }) {
  const id = useId();
  const [draft, setDraft] = useState<StorageSettings>({});
  const [saving, setSaving] = useState(false);
  const configured = machine.storage ?? {};
  const desktop = systemOf(machine) === "macos" || systemOf(machine) === "windows";
  const [threshold, setThreshold] = useState<string>();
  const saved = configured.cleanupGiB ?? defaultCleanupGiB;
  const parsed = CleanupGiB.safeParse(Number(threshold ?? saved));
  const locations = draft.repositoryLocations ?? configured.repositoryLocations ?? [];
  const normalized = locations.map(({ repository, path }) => ({ repository, path: path.trim() }));
  const valid = parsed.success && normalized.every(({ path }) => path.length > 0);
  const changed = JSON.stringify(normalized) !== JSON.stringify(configured.repositoryLocations ?? []) ||
    (threshold !== undefined && Number(threshold) !== saved) || storageFolders.some((folder) => draft[folder] !== undefined && draft[folder]?.trim() !== (configured[folder] ?? ""));
  const save = async () => {
    if (!changed || saving || !valid) return;
    const storage = { ...configured };
    if (draft.repositoryLocations) storage.repositoryLocations = normalized;
    if (threshold !== undefined) storage.cleanupGiB = parsed.data;
    for (const folder of storageFolders) {
      const value = (draft[folder] ?? configured[folder] ?? "").trim();
      if (value !== "") storage[folder] = value;
      else delete storage[folder];
    }
    setSaving(true);
    try {
      if (await actions.setMachineStorage(machine.name, storage)) {
        setDraft({});
        setThreshold(undefined);
        actions.notify(text("settings.saved"), "success");
      }
    } finally {
      setSaving(false);
    }
  };
  const toggle = async (cleanupEnabled: boolean) => {
    setSaving(true);
    try {
      if (await actions.setMachineStorage(machine.name, { ...configured, cleanupEnabled })) actions.notify(text("settings.saved"), "success");
    } finally {
      setSaving(false);
    }
  };
  return <SettingsSection title={text("machine.storage")}>
    <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <ItemGroup>
        {desktop ? <>
          <SwitchField label={text("machine.cleanup")} description={text("machine.cleanup.help")}
            checked={configured.cleanupEnabled ?? true} disabled={saving} onChange={(checked) => void toggle(checked)} />
          <SettingsRow title={text("machine.cleanup.threshold", { unit: "GiB" })} labelFor={id}
            description={parsed.success ? undefined : <span className="ui-field-error" role="alert">{text("machine.cleanup.invalid")}</span>}>
            <input className="ui-input cleanup-threshold" id={id} data-size="sm" type="number" inputMode="numeric" min={1} max={65536}
              value={threshold ?? String(saved)} disabled={saving} required aria-invalid={!parsed.success || undefined}
              onChange={(event) => setThreshold(event.currentTarget.value)} />
          </SettingsRow>
          <CleanupDetails status={machine.report?.storage?.cleanup} now={now} />
        </> : null}
        {storageFolders.map((folder) => {
          const reported = machine.report?.storage?.[folder];
          const field = `${id}-${folder}`;
          return <Fragment key={folder}><SettingsRow title={text(`machine.storage.${folder}`)} labelFor={field} className="settings-field-row"
            description={reported?.problem === undefined ? undefined : <span className="ui-field-error" id={`${field}-problem`}>{text(`machine.storage.${reported.problem}`)}</span>}>
            <input className="ui-input mono settings-wide-input" data-size="sm" id={field}
              value={draft[folder] ?? configured[folder] ?? ""} placeholder={reported?.path}
              onChange={(event) => setDraft({ ...draft, [folder]: event.currentTarget.value })}
              maxLength={4096} spellCheck={false} autoComplete="off" disabled={saving}
              aria-describedby={reported?.problem === undefined ? undefined : `${field}-problem`}
              aria-invalid={reported?.problem === undefined ? undefined : true} />
          </SettingsRow>
          {folder === "projectsDir" && <RepositoryLocations machine={machine} repositories={repositories} locations={locations}
            saving={saving} change={(repositoryLocations) => setDraft({ ...draft, repositoryLocations })} />}
          </Fragment>;
        })}
      </ItemGroup>
    </form>
    <PendingChanges dirty={changed} busy={saving} disabled={!valid} reset={() => { setDraft({}); setThreshold(undefined); }} save={() => void save()} />
  </SettingsSection>;
}

function MachineDetail({ machine, repositories, tickets, actions, page, now }: { readonly machine: MachineStatus; readonly repositories: Repositories; readonly tickets: readonly Ticket[]; readonly actions: SettingsActions; readonly page: PageContext; readonly now: number }) {
  useDetailTitle(machine.name);
  const [step, setStep] = useState<"idle" | "armed" | "sending">("idle");
  const slots = slotsOf(machine);
  const system = systemOf(machine);
  const allowanceId = useId();
  const [savingMode, setSavingMode] = useState(false);
  const expiry = machine.accessExpiresAt;
  const load = machine.online ? machine.report?.load : undefined;
  const percentage = (value: number | null) => value === null ? text("machine.loadUnknown") : `${value}%`;
  const programs = (machine.report?.programs ?? []).filter(programIsConfigured);
  const notes = programs.filter((program) => program.update?.note != null);
  const probe = machine.report?.programsProbe;
  const signedOut = (machine.report?.programs ?? []).filter((program) => program.installed && !programIsConfigured(program));
  const programNotes = [
    ...(probe === undefined ? [] : [text("machine.programsChecked", { time: momentOf(probe.at, now) })]),
    ...(signedOut.length === 0 ? [] : [text("machine.programsSignedOut", { names: signedOut.map((program) => text(`engine.${program.id}`)).join("、") })]),
    ...(probe?.problems ?? []),
    ...(probe?.retryAt == null ? [] : [text("machine.programsRetry", { time: momentOf(probe.retryAt, now) })]),
    ...notes.map((program) => `${text(`engine.${program.id}`)}: ${program.update?.note}`),
  ];
  const running = ticketsRunningOn(tickets, machine.name);
  const revoke = async () => {
    setStep("sending");
    const answer = await actions.revokeMachine(machine.name).finally(() => setStep("idle"));
    if (answer === undefined) return;
    if (answer.accessToken === "kept") actions.notify(text("machine.revokedKept", { name: machine.name }), "error");
    else if (answer.accessToken === "none") actions.notify(text("machine.revokedNone", { name: machine.name }), "error");
    else actions.notify(text("machine.revoked", { name: machine.name }), "success");
    page.go();
  };
  return <>
    <SettingsSection title={text("machine.status")}>
      <ItemGroup>
        <SettingsRow title={text("machine.state")}>
          <span className="settings-row-value"><Dot tone={machine.online ? "ok" : "mute"} />{seenOf(machine, now)}</span>
        </SettingsRow>
        {system === null ? null : <SettingsRow title={text("machine.system")}><span className="z-badge z-badge-variant-secondary">{text(`machine.system.${system}`)}</span></SettingsRow>}
        {load === undefined ? null : (
          <SettingsRow title={text("machine.load")} description={`${text("machine.cpuLoad", { value: percentage(load.cpuPercent), own: percentage(load.ownCpuPercent) })} · ${text("machine.gpuLoad", { value: percentage(load.gpuPercent) })}`}>
            {load.high ? <span className="z-badge z-badge-variant-warning-light">{text("machine.busy")}</span> : null}
          </SettingsRow>
        )}
        {slots.total === 0 ? null : (
          <SettingsRow title={text("machine.slots")} description={`${text("machine.running", { count: slots.running })} · ${text("machine.free", { count: load?.high ? 0 : slots.free })}`}>
            <div className="slot-bar" aria-hidden="true">
              {Array.from({ length: slots.total }, (_, index) => <i key={index} className={index < slots.running ? "run" : undefined} />)}
            </div>
          </SettingsRow>
        )}
        {expiry === undefined ? null : (
          <SettingsRow title={text("machine.token")}>
            <span className={expiry - now <= machineAccessWarning ? "settings-row-value ui-field-error" : "settings-row-value"}>
              {expiry <= now ? text("machine.tokenExpired") : text("machine.tokenUntil", { time: momentOf(expiry, now) })}
            </span>
          </SettingsRow>
        )}
        <SettingsRow title={<span id={allowanceId}>{text("machine.allowance")}</span>}
          description={system === "android" ? undefined : text(system === "windows" ? "machine.allowance.windows" : "machine.allowance.help")}>
          {system === "android" ? <span className="settings-row-value">{text("machine.allowance.off")}</span> : (
            <SlidingTabs.Root value={machine.allowanceMode ?? "auto"} onChange={(mode) => {
              if (savingMode || (mode !== "auto" && mode !== "off")) return;
              setSavingMode(true);
              void actions.setMachineAllowance(machine.name, { mode }).finally(() => setSavingMode(false));
            }}>
              <SlidingTabs.List aria-labelledby={allowanceId}>
                <SlidingTabs.Trigger value="auto" disabled={savingMode}>{text("machine.allowance.auto")}</SlidingTabs.Trigger>
                <SlidingTabs.Trigger value="off" disabled={savingMode}>{text("machine.allowance.off")}</SlidingTabs.Trigger>
              </SlidingTabs.List>
            </SlidingTabs.Root>
          )}
        </SettingsRow>
        {machine.report == null ? null : (
          <SettingsRow title={text("machine.programs")} description={programNotes.length === 0 ? undefined : programNotes.join(" · ")}>
            {programs.length === 0 ? <span className="settings-row-value">{text(machine.report.programs.length === 0 ? "machine.programsUnchecked" : "machine.noPrograms")}</span> : (
              <span className="settings-badges">
                {programs.map((program) => <span key={program.id} className="z-badge z-badge-variant-secondary">{text(`engine.${program.id}`)}</span>)}
              </span>
            )}
          </SettingsRow>
        )}
      </ItemGroup>
    </SettingsSection>
    {system === null ? null : <MachineUpdates machine={machine} actions={actions} now={now} />}
    <MachineStorage key={machine.name} machine={machine} repositories={repositories} actions={actions} now={now} />
    <SettingsSection>
      <ItemGroup>
        <SettingsRow title={text("machine.revokeTitle")} description={step !== "idle" && running > 0 ? <span className="ui-field-error" role="alert">{text("machine.runningTickets", { count: running, name: machine.name })}</span> : text("machine.revokeHelp")}>
          {step === "idle" ? (
            <button className="ui-button ui-button-variant-destructive-ghost ui-button-size-sm" type="button" onClick={() => setStep("armed")}>{text("machine.revoke")}</button>
          ) : <>
            <button className="ui-button ui-button-variant-ghost ui-button-size-sm" type="button" autoFocus disabled={step === "sending"} onClick={() => setStep("idle")}>{text("machine.cancel")}</button>
            <button className={`ui-button ui-button-variant-destructive ui-button-size-sm${step === "sending" ? " is-busy" : ""}`} type="button" disabled={step === "sending"} aria-busy={step === "sending"} onClick={() => void revoke()}>
              {text("machine.revokeConfirm")}
            </button>
          </>}
        </SettingsRow>
      </ItemGroup>
    </SettingsSection>
  </>;
}

function AddMachine({ machines, actions }: { readonly machines: readonly MachineStatus[]; readonly actions: SettingsActions }) {
  useDetailTitle(text("machine.add"));
  const id = useId();
  const [name, setName] = useState("");
  const [system, setSystem] = useState<MachineSystem>("windows");
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [added, setAdded] = useState<MachineAdded | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const trimmed = name.trim();
  const problem = nameProblem(trimmed, machines);
  const shown = tried && trimmed !== "" ? problem : null;
  const arrived = added !== null && machines.some((machine) => machine.name === added.name && machine.lastSeenAt !== null);
  useEffect(() => {
    if (arrived) setAdded(null);
  }, [arrived]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (problem !== null || sending) return;
    setSending(true);
    setAdded(null);
    setRefused(null);
    void actions.addMachine(trimmed, system).then((answer) => {
      setSending(false);
      if (answer !== undefined && "refused" in answer) {
        setRefused(answer.refused);
        return;
      }
      if (answer !== undefined) {
        setAdded(answer);
        setCopied(false);
        setName("");
        setTried(false);
      }
    });
  };
  const copy = () => {
    if (added === null) return;
    void navigator.clipboard?.writeText(added.command).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }, () => undefined);
  };
  return <>
    <form className="ui-settings-section add-machine" onSubmit={submit}>
      <ItemGroup>
        <SettingsRow title={text("machine.name")} labelFor={`${id}-name`} className="settings-field-row"
          description={shown === null ? undefined : <span className="ui-field-error" id={`${id}-problem`} role="alert">{text(`machine.problem.${shown}`)}</span>}>
          <input className="ui-input mono settings-wide-input" data-size="sm" id={`${id}-name`} type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={63}
            value={name} aria-invalid={shown === null ? undefined : true} aria-describedby={shown === null ? undefined : `${id}-problem`}
            onChange={(event) => setName(event.target.value)} />
        </SettingsRow>
        <SettingsRow title={<span id={`${id}-system`}>{text("machine.system")}</span>}>
          <SlidingTabs.Root value={system} onChange={(next) => { const choice = machineSystems.find((item) => item === next); if (choice !== undefined) setSystem(choice); }}>
            <SlidingTabs.List aria-labelledby={`${id}-system`}>
              {machineSystems.map((choice) => <SlidingTabs.Trigger key={choice} value={choice}>{text(`machine.system.${choice}`)}</SlidingTabs.Trigger>)}
            </SlidingTabs.List>
          </SlidingTabs.Root>
        </SettingsRow>
      </ItemGroup>
      {refused === null ? null : <FieldError>{text("machine.cloudflareRefused", { reason: refused })}</FieldError>}
      <div className="settings-form-actions">
        <button className={`ui-button ui-button-variant-default ui-button-size-sm${sending ? " is-busy" : ""}`} type="submit" disabled={sending || trimmed === ""} aria-busy={sending}>
          {text("machine.make")}
        </button>
      </div>
    </form>
    {added === null ? null : (
      <SettingsSection title={text("machine.command")} description={text("machine.runOnce")}>
        <div className="cmd" data-unsaved="">
          <code>{added.command}</code>
          <IconButton label={copied ? text("machine.copied") : text("machine.copy")} onClick={copy}><Icon name={copied ? "check" : "copy"} /></IconButton>
        </div>
      </SettingsSection>
    )}
  </>;
}

export function MachinesPage({ settings, tickets, actions, page, detail, now }: {
  readonly settings: SettingsSnapshot;
  readonly tickets: readonly Ticket[];
  readonly actions: SettingsActions;
  readonly page: PageContext;
  readonly detail: string | undefined;
  readonly now: number;
}) {
  if (detail === newMachine) return <AddMachine machines={settings.machines} actions={actions} />;
  const machine = detail === undefined ? undefined : settings.machines.find((item) => item.name === detail);
  if (machine !== undefined) return <MachineDetail key={machine.name} machine={machine} repositories={settings.repositories} tickets={tickets} actions={actions} page={page} now={now} />;
  return <>
    <MachineList settings={settings} page={page} actions={actions} now={now} />
    {settings.machines.length === 0 ? null : <AutomaticUpdates settings={settings} actions={actions} now={now} />}
    <MachineLoadFields limits={settings.machineLoad ?? defaultMachineLoadSettings} actions={actions} />
  </>;
}
