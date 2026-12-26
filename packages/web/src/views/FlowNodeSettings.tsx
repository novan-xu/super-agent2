import { text } from "@super-agent2/catalog";
import {
  defaultFlowTimeoutMinutes,
  FlowTimeoutMinutes,
  type FlowDefinition,
  FlowJsonSchema,
  type FlowInputSource,
  type FlowNode,
  type FlowOutputDestination,
  type FlowTrigger,
  isPromotable,
  type ModuleDiff,
  moduleDiff,
  moduleDiffEmpty,
  moduleNode,
  type ModulePromotion,
  type ModuleSummary,
  compareModuleVersions,
  upgradeModuleNode,
} from "@super-agent2/protocol";
import { createContext, type ReactNode, useContext, useState } from "react";
import { defaultTrigger, defaultSource, defaultDestination, triggerTypes, sourceTypes, destinationTypes, type FlowChoice } from "../live/flow-palette.js";
import { describeCron } from "../live/flow-trigger.js";
import { type FlowEditAction } from "../live/flow-editor.js";

export interface FlowModuleTools {
  readonly modules: readonly ModuleSummary[];
  readonly promotions: readonly ModulePromotion[];
  readonly saved: (node: string) => boolean;
  readonly promote: (node: string) => void;
  readonly busy: boolean;
}

function changeLine(changes: ModuleDiff["inputs"]): string {
  return [...changes.added.map((name) => `+${name}`), ...changes.removed.map((name) => `−${name}`), ...changes.changed.map((name) => `~${name}`)].join(" ");
}

function DiffLines({ diff }: { readonly diff: ModuleDiff }) {
  if (moduleDiffEmpty(diff)) return <p className="muted">{text("flows.modules.diffNone")}</p>;
  return <ul className="flows-module-diff">
    {diff.kind ? <li>{text("flows.modules.diffKind")}</li> : null}
    {changeLine(diff.inputs) === "" ? null : <li>{text("flows.modules.diffInputs", { changes: changeLine(diff.inputs) })}</li>}
    {changeLine(diff.outputs) === "" ? null : <li>{text("flows.modules.diffOutputs", { changes: changeLine(diff.outputs) })}</li>}
    {changeLine(diff.parameters) === "" ? null : <li>{text("flows.modules.diffParameters", { changes: changeLine(diff.parameters) })}</li>}
  </ul>;
}

function ModuleFields({ node, update, tools }: { readonly node: Extract<FlowNode, { kind: "module" }>; readonly update: (node: FlowNode) => void; readonly tools: FlowModuleTools | undefined }) {
  const mode = useContext(NodeMode);
  const pin = node.module;
  const summary = tools?.modules.find((item) => item.library.toLowerCase() === pin.library.toLowerCase() && item.id === pin.id);
  const current = summary?.versions.find((item) => item.version === pin.version && item.commit === pin.commit);
  const latest = summary?.versions[0];
  const newer = latest !== undefined && compareModuleVersions(latest.version, pin.version) > 0 ? latest : undefined;
  const { parameters: _parameters, ...rest } = node;
  return <>
    <span className="flow-chip flows-module-pin">{text("flows.modules.pinned", { id: pin.id, version: pin.version, library: pin.library })}</span>
    <TextField label={text("flows.modules.parameters")} name="module-parameters" multiline display={Object.keys(node.parameters ?? {}).join(", ")} value={JSON.stringify(node.parameters ?? {}, null, 2)} commit={(value) => {
      const parameters = parseJson(value);
      if (parameters === undefined) return;
      update(Object.keys(parameters).length === 0 ? rest : { ...rest, parameters });
    }} />

    {tools && latest && !newer && mode === "selected" ? <span className="flow-chip">{text("flows.modules.latest")}</span> : null}
    {newer === undefined || !tools ? null : <section className="flows-module-upgrade">
      {current === undefined ? null : <DiffLines diff={moduleDiff(current.manifest, newer.manifest)} />}
      <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-module-upgrade-button" disabled={tools?.busy === true}
        onClick={() => update(upgradeModuleNode(node, { library: summary!.library, id: pin.id, version: newer.version, commit: newer.commit }, newer.manifest))}>
        {text("flows.modules.upgrade", { version: newer.version })}
      </button>
    </section>}
  </>;
}

function Promotion({ node, update, tools }: { readonly node: FlowNode; readonly update: (node: FlowNode) => void; readonly tools: FlowModuleTools }) {
  const promotion = tools.promotions.filter((item) => item.node === node.id).at(-1);
  if (promotion === undefined) {
    const saved = tools.saved(node.id);
    return <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-module-promote" disabled={tools.busy || !saved} title={saved ? undefined : text("flows.modules.promoteUnsaved")}
      onClick={() => tools.promote(node.id)}>{text("flows.modules.promote")}</button>;
  }
  const published = tools.modules.find((item) => item.library.toLowerCase() === promotion.library.toLowerCase() && item.id === promotion.id)?.versions[0];
  return <section className="flows-module-promotion">
    <a className="link" href={promotion.url} target="_blank" rel="noreferrer">{text("flows.modules.promoted", { library: promotion.library, issue: promotion.issue, id: promotion.id, version: promotion.version })}</a>
    {published === undefined ? null : <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-module-replace"
      onClick={() => update(moduleNode({ library: promotion.library, id: promotion.id, version: published.version, commit: published.commit }, published.manifest, node.id, node.position))}>
      {text("flows.modules.replace", { id: promotion.id, version: published.version })}
    </button>}
  </section>;
}

const NodeMode = createContext<"read" | "edit" | "selected">("edit");

function Chip({ label, value, name, hiddenValue = false, children }: {
  readonly label: string;
  readonly value: string;
  readonly name?: string | undefined;
  readonly hiddenValue?: boolean;
  readonly children: (close: () => void) => ReactNode;
}) {
  const mode = useContext(NodeMode);
  const [editing, setEditing] = useState(false);
  if ((!value || hiddenValue) && mode !== "selected") return null;
  const caption = hiddenValue || !value ? label : `${label} · ${value}`;
  if (mode === "read") return <span className="flow-chip" title={caption}>{caption}</span>;
  if (editing) return <label className="flow-chip-editor"><span>{label}</span>{children(() => setEditing(false))}</label>;
  return <button type="button" className="flow-chip" data-field={name} title={caption} onClick={() => setEditing(true)}>{caption}</button>;
}

function TextField({ label, value, commit, multiline = false, name, hiddenValue = false, display }: {
  readonly label: string; readonly value: string; readonly commit: (value: string) => void; readonly multiline?: boolean;
  readonly name?: string; readonly hiddenValue?: boolean; readonly display?: string;
}) {
  return <Chip label={label} value={display ?? value} name={name} hiddenValue={hiddenValue}>{(close) => {
    const props = { className: "ui-input", name, defaultValue: value, autoFocus: true,
      onBlur: (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        if (event.target.value !== value) commit(event.target.value);
        close();
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        if (event.key === "Escape" || (event.key === "Enter" && !multiline && !event.nativeEvent.isComposing)) {
          event.stopPropagation();
          event.currentTarget.blur();
        }
      },
    };
    return multiline ? <textarea {...props} rows={3} /> : <input {...props} />;
  }}</Chip>;
}

function Choice<T extends string>({ label, value, options, labelOf, change, name }: {
  readonly label: string; readonly value: T; readonly options: readonly T[]; readonly labelOf: (value: T) => string; readonly change: (value: T) => void; readonly name?: string;
}) {
  return <Chip label={label} value={value ? labelOf(value) : ""} name={name}>{(close) =>
    <select autoFocus name={name} defaultValue={value} onChange={(event) => { change(event.target.value as T); close(); }} onBlur={close}>
      {options.map((option) => <option key={option} value={option}>{labelOf(option)}</option>)}
    </select>}</Chip>;
}

function Toggle({ label, value, change }: { readonly label: string; readonly value: boolean; readonly change: (value: boolean) => void }) {
  const mode = useContext(NodeMode);
  if (!value && mode !== "selected") return null;
  if (mode === "read") return <span className="flow-chip">{label}</span>;
  return <label className="flow-chip"><input type="checkbox" checked={value} onChange={(event) => change(event.target.checked)} />{label}</label>;
}

function parseJson(value: string): FlowJsonSchema | undefined {
  try {
    return FlowJsonSchema.safeParse(JSON.parse(value)).data;
  } catch {
    return undefined;
  }
}

function localTime(at: number): string {
  const date = new Date(at - new Date(at).getTimezoneOffset() * 60_000);
  return date.toISOString().slice(0, 16);
}

function TriggerFields({ trigger, change, flows }: { readonly trigger: FlowTrigger; readonly change: (trigger: FlowTrigger) => void; readonly flows: readonly FlowChoice[] }) {
  return <>
    <Choice label={text("flows.field.triggerType")} name="trigger" value={trigger.type} options={triggerTypes}
      labelOf={(type) => text(`flows.trigger.${type}`)}
      change={(type) => change(defaultTrigger(type, flows))} />
    {trigger.type === "folder" ? <>
      <TextField label={text("flows.field.folderPath")} name="trigger-path" value={trigger.path} commit={(path) => change({ ...trigger, path: path.trim() })} />
      <TextField label={text("flows.field.triggerSource")} name="trigger-source" value={trigger.source ?? ""} commit={(value) => {
        const { source: _source, ...rest } = trigger;
        change(value.trim() === "" ? rest : { ...rest, source: value.trim() });
      }} />
      <TextField label={text("flows.field.pattern")} name="trigger-pattern" value={trigger.pattern} commit={(pattern) => change({ ...trigger, pattern: pattern.trim() })} />
      <Choice label={text("flows.field.items")} name="trigger-items" value={trigger.items} options={["folders", "files", "both"] as const}
        labelOf={(items) => text(`flows.items.${items}`)} change={(items) => change({ ...trigger, items })} />
    </> : null}
    {trigger.type === "flow" ? <>
      <Choice label={text("flows.field.sourceFlow")} name="trigger-flow" value={trigger.flow} options={[...new Set([trigger.flow, ...flows.map((flow) => flow.id)])]}
        labelOf={(id) => flows.find((flow) => flow.id === id)?.title ?? text("flows.field.none")} change={(flow) => change({ ...trigger, flow })} />
      <Choice label={text("flows.field.on")} name="trigger-on" value={trigger.on} options={["success", "end"] as const}
        labelOf={(on) => text(`flows.on.${on}`)} change={(on) => change({ ...trigger, on })} />
    </> : null}
    {trigger.type === "cron" ? <><TextField label={text("flows.field.cron")} name="trigger-cron" value={trigger.cron} display={describeCron(trigger.cron)} commit={(cron) => change({ type: "cron", cron })} /></> : null}
    {trigger.type === "once" ? <Chip label={text("flows.field.at")} value={localTime(trigger.at)}>{(close) =>
      <input className="ui-input" data-size="md" autoFocus onBlur={close} type="datetime-local" value={localTime(trigger.at)} onChange={(event) => {
        const at = new Date(event.target.value).getTime();
        if (Number.isFinite(at)) change({ type: "once", at });
      }} />
    }</Chip> : null}
    {trigger.type === "service" ? <TextField label={text("flows.field.service")} value={trigger.source} commit={(source) => change({ type: "service", source })} /> : null}
  </>;
}

function SourceFields({ source, change }: { readonly source: FlowInputSource; readonly change: (source: FlowInputSource) => void }) {
  return <>
    <Choice label={text("flows.field.sourceType")} value={source.type} options={sourceTypes}
      labelOf={(type) => text(`flows.source.${type}`)}
      change={(type) => change(defaultSource(type))} />
    {source.type === "project-source" ? <TextField label={text("flows.field.sourceName")} value={source.name} commit={(name) => change({ type: "project-source", name: name.trim() })} /> : null}
    {source.type === "project-path" ? <TextField label={text("flows.field.path")} value={source.path} commit={(path) => change({ type: "project-path", path })} /> : null}
    {source.type === "owner" ? <>
      <Toggle label={text("flows.field.attachment")} value={source.attachment === true} change={(attachment) => change({ type: "owner", ask: source.ask, ...(attachment ? { attachment } : {}) })} />
    </> : null}
    {source.type === "live-document" ? <TextField label={text("flows.field.application")} value={source.application} commit={(application) => change({ type: "live-document", application })} /> : null}
  </>;
}

function DestinationFields({ destination, change }: { readonly destination: FlowOutputDestination; readonly change: (destination: FlowOutputDestination) => void }) {
  const optional = <K extends string>(key: K, value: string) => value.trim() === "" ? {} : { [key]: value.trim() } as Record<K, string>;
  return <>
    <Choice label={text("flows.field.destination")} value={destination.type} options={destinationTypes}
      labelOf={(type) => text(`flows.destination.${type}`)}
      change={(type) => change(defaultDestination(type))} />
    {destination.type === "source-write-back" ? <TextField label={text("flows.field.sourceName")} value={destination.name} commit={(name) => change({ type: "source-write-back", name: name.trim() })} /> : null}
    {destination.type === "project-path" ? <TextField label={text("flows.field.path")} value={destination.path} commit={(path) => change({ type: "project-path", path })} /> : null}
    {destination.type === "lark" ? <>
      <Choice label={text("flows.field.larkChannel")} value={destination.channel ?? "private"} options={["private", "mail", "briefing", "articles", "automation"] as const}
        labelOf={(channel) => text(`flows.channel.${channel}`)}
        change={(channel) => change({ type: "lark", ...optional("title", destination.title ?? ""), ...(channel === "private" ? {} : { channel }) })} />
      <TextField label={text("flows.field.larkTitle")} value={destination.title ?? ""} commit={(title) => change({ type: "lark", channel: destination.channel, ...optional("title", title) })} />
    </> : null}
    {destination.type === "mail-draft" ? <>
      <TextField label={text("flows.field.to")} value={destination.to ?? ""} commit={(to) => change({ type: "mail-draft", ...optional("subject", destination.subject ?? ""), ...optional("to", to) })} />
      <TextField label={text("flows.field.subject")} value={destination.subject ?? ""} commit={(subject) => change({ type: "mail-draft", ...optional("to", destination.to ?? ""), ...optional("subject", subject) })} />
    </> : null}
    {destination.type === "issue" ? <>
      <TextField label={text("flows.field.repository")} value={destination.repository ?? ""} commit={(repository) => change({ type: "issue", ...optional("title", destination.title ?? ""), ...optional("repository", repository) })} />
      <TextField label={text("flows.field.issueTitle")} value={destination.title ?? ""} commit={(title) => change({ type: "issue", ...optional("repository", destination.repository ?? ""), ...optional("title", title) })} />
    </> : null}
  </>;
}

function parametersText(parameters: Readonly<Record<string, string>> | undefined): string {
  return Object.entries(parameters ?? {}).map(([key, value]) => `${key}=${value}`).join("\n");
}

function parametersOf(value: string): Record<string, string> | undefined {
  const entries = value.split("\n").map((line) => line.trim()).filter((line) => line !== "").map((line) => {
    const at = line.indexOf("=");
    return at < 0 ? [line, ""] as const : [line.slice(0, at).trim(), line.slice(at + 1)] as const;
  });
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

function KindFields({ node, update, flows }: { readonly node: FlowNode; readonly update: (node: FlowNode) => void; readonly flows: readonly FlowChoice[] }) {
  switch (node.kind) {
    case "trigger":
      return <TriggerFields trigger={node.trigger} flows={flows} change={(trigger) => {
        const outputs = (node.outputs ?? []).length > 0 ? node.outputs : trigger.type === "folder" ? [{ name: "item", kind: "folder" as const }] : trigger.type === "flow" ? [{ name: "run", kind: "json" as const }] : node.outputs;
        update({ ...node, trigger, ...(outputs === undefined ? {} : { outputs }) });
      }} />;
    case "input":
      return <SourceFields source={node.source} change={(source) => update({ ...node, source })} />;
    case "agent": {
      const { machine: _machine, tools: _tools, separateSession: _separate, ...rest } = node;
      return <>
        <TextField label={text("flows.field.tools")} value={(node.tools ?? []).join(", ")} commit={(value) => {
          const tools = value.split(",").map((item) => item.trim()).filter((item) => item !== "");
          update({ ...rest, ...(node.machine === undefined ? {} : { machine: node.machine }), ...(node.separateSession === true ? { separateSession: true } : {}), ...(tools.length === 0 ? {} : { tools }) });
        }} />
        <TextField label={text("flows.field.machine")} value={node.machine ?? ""} commit={(value) => update({ ...rest, ...(node.tools === undefined ? {} : { tools: node.tools }), ...(node.separateSession === true ? { separateSession: true } : {}), ...(value.trim() === "" ? {} : { machine: value.trim() }) })} />
        <Choice label={text("flows.field.executor")} name="executor" value={node.executor ?? "worker"} options={["worker", "brain"] as const}
          labelOf={(executor) => text(`flows.executor.${executor}`)}
          change={(executor) => { const { executor: _executor, ...plain } = node; update(executor === "brain" ? { ...plain, executor } : plain); }} />
        <Toggle label={text("flows.field.separate")} value={node.separateSession === true} change={(separate) => update({ ...rest, ...(node.tools === undefined ? {} : { tools: node.tools }), ...(node.machine === undefined ? {} : { machine: node.machine }), ...(separate ? { separateSession: true } : {}) })} />
      </>;
    }
    case "script": {
      const { parameters: _parameters, ...rest } = node;
      return <>
        <TextField label={text("flows.field.parameters")} multiline value={parametersText(node.parameters)} commit={(value) => {
          const parameters = parametersOf(value);
          update(parameters === undefined ? rest : { ...rest, parameters });
        }} />
      </>;
    }
    case "check":
      return <>
        <TextField label={text("flows.field.exitCode")} value={String(node.pass.exitCode)} commit={(value) => {
          const exitCode = Number(value);
          if (Number.isInteger(exitCode)) update({ ...node, pass: { exitCode } });
        }} />
      </>;
    case "approval": {
      const { images: _images, ...rest } = node;
      const choices = ["", ...node.inputs.filter((port) => port.kind === "images").map((port) => port.name)];
      return <>
        <Choice label={text("flows.field.images")} value={node.images ?? ""} options={choices} labelOf={(value) => value === "" ? text("flows.field.none") : value}
          change={(images) => update(images === "" ? rest : { ...rest, images })} />
      </>;
    }
    case "output":
      return <DestinationFields destination={node.destination} change={(destination) => update({ ...node, destination })} />;
  }
}

export function NodeSettings({ node, update, selected, readOnly, modules, flows }: {
  readonly node: FlowNode;
  readonly update: (value: FlowNode) => void;
  readonly selected: boolean;
  readonly readOnly: boolean;
  readonly modules?: FlowModuleTools | undefined;
  readonly flows: readonly FlowChoice[];
}) {
  return <NodeMode.Provider value={readOnly ? "read" : selected ? "selected" : "edit"}>
    <div className="flow-node-chips">
      {node.kind === "module" ? <ModuleFields node={node} update={update} tools={readOnly ? undefined : modules} /> : <KindFields node={node} update={update} flows={flows} />}
      {node.kind === "script" || node.kind === "check" ? <TextField label={text("machine.loadMinutes")} name="timeoutMinutes" value={String(node.timeoutMinutes ?? defaultFlowTimeoutMinutes)}
        display={`≤ ${node.timeoutMinutes ?? defaultFlowTimeoutMinutes}`} commit={(value) => {
          const { timeoutMinutes: _previous, ...rest } = node;
          if (!value.trim()) return update(rest);
          const minutes = FlowTimeoutMinutes.safeParse(Number(value));
          if (minutes.success) update({ ...rest, timeoutMinutes: minutes.data });
        }} /> : null}
      {node.kind === "module" || node.kind === "script" ? <TextField label={text("flows.field.machine")} value={node.machine ?? ""} commit={(value) => {
        const { machine: _machine, ...rest } = node;
        update(value.trim() ? { ...rest, machine: value.trim() } : rest);
      }} /> : null}
      {node.kind === "agent" ? <TextField label={text("flows.field.requirements")} value={(node.requirements ?? []).join("\n")} multiline commit={(value) => {
        const { requirements: _previous, ...rest } = node;
        const requirements = value.split("\n").map((line) => line.trim()).filter(Boolean);
        update(requirements.length ? { ...rest, requirements } : rest);
      }} /> : null}
      <TextField label={text("flows.field.id")} name="node-id" hiddenValue value={node.id} commit={(id) => update({ ...node, id: id.trim() })} />
      <TextField label={text("flows.field.title")} name="node-title" hiddenValue value={node.title} commit={(title) => update({ ...node, title })} />
      {selected && !readOnly && modules && isPromotable(node) ? <Promotion node={node} update={update} tools={modules} /> : null}
    </div>
  </NodeMode.Provider>;
}

export function FlowSettings({ draft, local, dispatch }: {
  readonly draft: FlowDefinition; readonly local: boolean; readonly dispatch: (action: FlowEditAction) => void;
}) {
  return <div className="flow-settings">
    <h3>{text("flows.flowSettings")}</h3>
    <label className="flows-field">{text("flows.field.title")}<input className="ui-input" name="flow-title" value={draft.title} onChange={(event) => dispatch({ type: "describe", title: event.target.value, description: draft.description ?? "" })} /></label>
    <label className="flows-field">{text("flows.field.description")}<textarea className="ui-textarea" value={draft.description ?? ""} onChange={(event) => dispatch({ type: "describe", title: draft.title, description: event.target.value })} /></label>
    {local ? <label className="flows-field">{text("flows.field.workstream")}<input key={draft.workstream} name="flow-workstream" className="ui-input" defaultValue={draft.workstream ?? ""} onBlur={(event) => {
      const workstream = event.target.value.trim() || undefined;
      if (workstream !== draft.workstream) dispatch({ type: "workstream", workstream });
    }} /><small>{text("flows.field.workstreamHint")}</small></label> : null}
  </div>;
}
