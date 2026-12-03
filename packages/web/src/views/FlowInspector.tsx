import { text } from "@super-agent2/catalog";
import {
  type FlowDefinition,
  type FlowInputPort,
  type FlowInputSource,
  type FlowNode,
  type FlowOutputDestination,
  type FlowOutputPort,
  type FlowPortKind,
  type FlowProblem,
  type FlowRun,
  type FlowTrigger,
  flowInputs,
  flowOutputs,
  flowPortKinds,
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
import { type ReactNode, useEffect, useState } from "react";
import { describeCron } from "../live/flow-trigger.js";
import { compatibleOutputs, type FlowEditAction, type FlowSelection } from "../live/flow-editor.js";

export interface FlowModuleTools {
  readonly modules: readonly ModuleSummary[];
  readonly promotions: readonly ModulePromotion[];
  readonly saved: (node: string) => boolean;
  readonly promote: (node: string) => void;
  readonly busy: boolean;
}

export interface FlowInspectorProps {
  readonly draft: FlowDefinition;
  readonly selected: FlowSelection;
  readonly problems: readonly FlowProblem[];
  readonly dispatch: (action: FlowEditAction) => void;
  readonly run?: FlowRun | undefined;
  readonly modules?: FlowModuleTools | undefined;
  readonly flows?: readonly FlowChoice[] | undefined;
  readonly local?: boolean | undefined;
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
  const pin = node.module;
  const summary = tools?.modules.find((item) => item.library.toLowerCase() === pin.library.toLowerCase() && item.id === pin.id);
  const current = summary?.versions.find((item) => item.version === pin.version && item.commit === pin.commit);
  const latest = summary?.versions[0];
  const newer = latest !== undefined && compareModuleVersions(latest.version, pin.version) > 0 ? latest : undefined;
  const { parameters: _parameters, ...rest } = node;
  return <>
    <p className="muted flows-module-pin">{text("flows.modules.pinned", { id: pin.id, version: pin.version, library: pin.library })}</p>
    <TextField label={text("flows.modules.parameters")} name="module-parameters" multiline value={JSON.stringify(node.parameters ?? {}, null, 2)} commit={(value) => {
      const parameters = parseJson(value);
      if (parameters === undefined) return;
      update(Object.keys(parameters).length === 0 ? rest : { ...rest, parameters: parameters as never });
    }} />
    <p className="muted">{text("flows.modules.ports")}</p>
    {newer === undefined ? <p className="muted">{text("flows.modules.latest")}</p> : <section className="flows-module-upgrade">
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

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <label className="flows-field"><span className="muted">{label}</span>{children}</label>;
}

function TextField({ label, value, commit, multiline = false, name }: { readonly label: string; readonly value: string; readonly commit: (value: string) => void; readonly multiline?: boolean; readonly name?: string }) {
  const [current, setCurrent] = useState(value);
  useEffect(() => setCurrent(value), [value]);
  const done = () => { if (current !== value) commit(current); };
  return <Field label={label}>
    {multiline
      ? <textarea className="ui-textarea" data-size="md" name={name} rows={4} value={current} onChange={(event) => setCurrent(event.target.value)} onBlur={done} />
      : <input className="ui-input" data-size="md" name={name} value={current} onChange={(event) => setCurrent(event.target.value)} onBlur={done}
        onKeyDown={(event) => { if (event.key === "Enter") done(); }} />}
  </Field>;
}

function Choice<T extends string>({ label, value, options, labelOf, change, name }: {
  readonly label: string; readonly value: T; readonly options: readonly T[]; readonly labelOf: (value: T) => string; readonly change: (value: T) => void; readonly name?: string;
}) {
  return <Field label={label}>
    <select className="ui-native-select" data-size="md" name={name} value={value} onChange={(event) => change(event.target.value as T)}>
      {options.map((option) => <option key={option} value={option}>{labelOf(option)}</option>)}
    </select>
  </Field>;
}

function Toggle({ label, value, change }: { readonly label: string; readonly value: boolean; readonly change: (value: boolean) => void }) {
  return <label className="flows-check"><input type="checkbox" checked={value} onChange={(event) => change(event.target.checked)} />{label}</label>;
}

const portKind = (kind: FlowPortKind) => text(`flows.port.${kind}`);

function parseJson(value: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

function localTime(at: number): string {
  const date = new Date(at - new Date(at).getTimezoneOffset() * 60_000);
  return date.toISOString().slice(0, 16);
}

function PortList<P extends FlowOutputPort | FlowInputPort>({ title, ports, side, change }: {
  readonly title: string; readonly ports: readonly P[]; readonly side: "input" | "output"; readonly change: (ports: P[]) => void;
}) {
  const update = (index: number, port: P) => change(ports.map((item, at) => at === index ? port : item));
  const add = () => {
    let index = ports.length + 1;
    while (ports.some((port) => port.name === `${side}_${index}`)) index++;
    change([...ports, { name: `${side}_${index}`, kind: "file" } as P]);
  };
  return <fieldset className="flows-ports-edit">
    <legend>{title}</legend>
    {ports.length === 0 ? <p className="muted">{text("flows.noPorts")}</p> : null}
    {ports.map((port, index) => <div className="flows-port-row" key={`${index}-${port.name}`}>
      <input className="ui-input" data-size="md" aria-label={text("flows.portName")} defaultValue={port.name}
        onBlur={(event) => { if (event.target.value !== port.name) update(index, { ...port, name: event.target.value.trim() }); }} />
      <select className="ui-native-select" data-size="md" aria-label={text("flows.portKind")} value={port.kind}
        onChange={(event) => {
          const kind = event.target.value as FlowPortKind;
          const { schema: _schema, ...rest } = port;
          update(index, (kind === "json" ? { ...port, kind } : { ...rest, kind }) as P);
        }}>
        {flowPortKinds.map((kind) => <option key={kind} value={kind}>{portKind(kind)}</option>)}
      </select>
      {side === "input" ? <label className="flows-check" title={text("flows.required")}>
        <input type="checkbox" checked={(port as FlowInputPort).required !== false}
          onChange={(event) => {
            const { required: _required, ...rest } = port as FlowInputPort;
            update(index, (event.target.checked ? rest : { ...rest, required: false }) as P);
          }} />{text("flows.required")}
      </label> : null}
      <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" aria-label={text("flows.removePort", { port: port.name })}
        onClick={() => change(ports.filter((_, at) => at !== index))}>×</button>
    </div>)}
    <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" onClick={add}>{text("flows.addPort")}</button>
  </fieldset>;
}

export interface FlowChoice {
  readonly id: string;
  readonly title: string;
}

function defaultTrigger(type: FlowTrigger["type"], flows: readonly FlowChoice[]): FlowTrigger {
  switch (type) {
    case "manual": return { type };
    case "cron": return { type, cron: "0 9 * * *" };
    case "once": return { type, at: Date.now() + 86_400_000 };
    case "service": return { type, source: "service" };
    case "folder": return { type, path: "inputs", pattern: "????-??-??_*", items: "folders" };
    case "flow": return { type, flow: flows[0]?.id ?? "00000000-0000-4000-8000-000000000000", on: "success" };
  }
}

function TriggerFields({ trigger, change, flows }: { readonly trigger: FlowTrigger; readonly change: (trigger: FlowTrigger) => void; readonly flows: readonly FlowChoice[] }) {
  return <>
    <Choice label={text("flows.field.triggerType")} name="trigger" value={trigger.type} options={["manual", "cron", "once", "service", "folder", "flow"] as const}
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
    {trigger.type === "cron" ? <><TextField label={text("flows.field.cron")} name="trigger-cron" value={trigger.cron} commit={(cron) => change({ type: "cron", cron })} /><p className="muted flows-cron-preview">{describeCron(trigger.cron)}</p></> : null}
    {trigger.type === "once" ? <Field label={text("flows.field.at")}>
      <input className="ui-input" data-size="md" type="datetime-local" value={localTime(trigger.at)} onChange={(event) => {
        const at = new Date(event.target.value).getTime();
        if (Number.isFinite(at)) change({ type: "once", at });
      }} />
    </Field> : null}
    {trigger.type === "service" ? <TextField label={text("flows.field.service")} value={trigger.source} commit={(source) => change({ type: "service", source })} /> : null}
  </>;
}

function SourceFields({ source, change }: { readonly source: FlowInputSource; readonly change: (source: FlowInputSource) => void }) {
  return <>
    <Choice label={text("flows.field.sourceType")} value={source.type} options={["project-path", "project-source", "parameters", "owner", "live-document", "flow-history"] as const}
      labelOf={(type) => text(`flows.source.${type}`)}
      change={(type) => change(type === "project-path" ? { type, path: "inputs/file" } : type === "project-source" ? { type, name: "wireframe" } : type === "parameters" ? { type, schema: { type: "object" } }
        : type === "owner" ? { type, ask: "Provide the material." } : type === "flow-history" ? { type } : { type: "live-document", application: "rhino" })} />
    {source.type === "project-source" ? <TextField label={text("flows.field.sourceName")} value={source.name} commit={(name) => change({ type: "project-source", name: name.trim() })} /> : null}
    {source.type === "project-path" ? <TextField label={text("flows.field.path")} value={source.path} commit={(path) => change({ type: "project-path", path })} /> : null}
    {source.type === "parameters" ? <TextField label={text("flows.field.schema")} multiline value={JSON.stringify(source.schema, null, 2)}
      commit={(value) => { const schema = parseJson(value); if (schema !== undefined) change({ ...source, schema: schema as never }); }} /> : null}
    {source.type === "owner" ? <>
      <TextField label={text("flows.field.ask")} value={source.ask} commit={(ask) => change({ ...source, ask })} />
      <Toggle label={text("flows.field.attachment")} value={source.attachment === true} change={(attachment) => change({ type: "owner", ask: source.ask, ...(attachment ? { attachment } : {}) })} />
    </> : null}
    {source.type === "live-document" ? <TextField label={text("flows.field.application")} value={source.application} commit={(application) => change({ type: "live-document", application })} /> : null}
  </>;
}

function DestinationFields({ destination, change }: { readonly destination: FlowOutputDestination; readonly change: (destination: FlowOutputDestination) => void }) {
  const optional = <K extends string>(key: K, value: string) => value.trim() === "" ? {} : { [key]: value.trim() } as Record<K, string>;
  return <>
    <Choice label={text("flows.field.destination")} value={destination.type} options={["project-path", "transfer", "topic", "mail-draft", "issue", "proposals"] as const}
      labelOf={(type) => text(`flows.destination.${type}`)}
      change={(type) => change(type === "project-path" ? { type, path: "deliverables/result" } : { type })} />
    {destination.type === "project-path" ? <TextField label={text("flows.field.path")} value={destination.path} commit={(path) => change({ type: "project-path", path })} /> : null}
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
        <TextField label={text("flows.field.prompt")} name="prompt" multiline value={node.prompt} commit={(prompt) => update({ ...node, prompt })} />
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
        <TextField label={text("flows.field.command")} name="command" value={node.command} commit={(command) => update({ ...node, command })} />
        <TextField label={text("flows.field.parameters")} multiline value={parametersText(node.parameters)} commit={(value) => {
          const parameters = parametersOf(value);
          update(parameters === undefined ? rest : { ...rest, parameters });
        }} />
      </>;
    }
    case "check":
      return <>
        <TextField label={text("flows.field.command")} name="command" value={node.command} commit={(command) => update({ ...node, command })} />
        <TextField label={text("flows.field.exitCode")} value={String(node.pass.exitCode)} commit={(value) => {
          const exitCode = Number(value);
          if (Number.isInteger(exitCode)) update({ ...node, pass: { exitCode } });
        }} />
      </>;
    case "approval": {
      const { images: _images, ...rest } = node;
      const choices = ["", ...node.inputs.filter((port) => port.kind === "images").map((port) => port.name)];
      return <>
        <TextField label={text("flows.field.summary")} name="summary" multiline value={node.summary} commit={(summary) => update({ ...node, summary })} />
        <Choice label={text("flows.field.images")} value={node.images ?? ""} options={choices} labelOf={(value) => value === "" ? text("flows.field.none") : value}
          change={(images) => update(images === "" ? rest : { ...rest, images })} />
      </>;
    }
    case "output":
      return <DestinationFields destination={node.destination} change={(destination) => update({ ...node, destination })} />;
  }
}

function withPorts(node: FlowNode, side: "input" | "output", ports: FlowInputPort[] | FlowOutputPort[]): FlowNode {
  if (side === "input" && "inputs" in node) return { ...node, inputs: ports as FlowInputPort[] } as FlowNode;
  if (side === "output" && node.kind !== "output") return { ...node, outputs: ports as FlowOutputPort[] } as FlowNode;
  return node;
}

function Connections({ draft, node, dispatch }: { readonly draft: FlowDefinition; readonly node: FlowNode; readonly dispatch: (action: FlowEditAction) => void }) {
  const inputs = flowInputs(node);
  if (inputs.length === 0) return null;
  return <fieldset className="flows-ports-edit">
    <legend>{text("flows.connectFrom")}</legend>
    {inputs.map((port) => {
      const index = draft.graph.edges.findIndex((edge) => edge.to.node === node.id && edge.to.port === port.name);
      const current = index < 0 ? "" : `${draft.graph.edges[index]!.from.node}.${draft.graph.edges[index]!.from.port}`;
      const options = compatibleOutputs(draft.graph, node.id, port).map((endpoint) => `${endpoint.node}.${endpoint.port}`);
      return <Field key={port.name} label={port.name}>
        <select className="ui-native-select" data-size="md" name={`connect-${port.name}`} value={current} onChange={(event) => {
          const value = event.target.value;
          if (value === "") {
            if (index >= 0) dispatch({ type: "disconnect", edge: index });
            return;
          }
          const [from, output] = value.split(".") as [string, string];
          dispatch({ type: "connect", from: { node: from, port: output }, to: { node: node.id, port: port.name } });
        }}>
          <option value="">{text("flows.unconnected")}</option>
          {options.includes(current) || current === "" ? null : <option value={current}>{current}</option>}
          {options.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      </Field>;
    })}
  </fieldset>;
}

export function FlowInspector({ draft, selected, problems, dispatch, modules, run, flows = [], local = false }: FlowInspectorProps) {
  if (selected !== null && "edge" in selected) {
    const edge = draft.graph.edges[selected.edge];
    if (edge === undefined) return null;
    return <div className="flows-inspector">
      <h3>{text("flows.edge", { from: `${edge.from.node}.${edge.from.port}`, to: `${edge.to.node}.${edge.to.port}` })}</h3>
      <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" onClick={() => dispatch({ type: "disconnect", edge: selected.edge })}>{text("flows.deleteEdge")}</button>
    </div>;
  }
  const node = selected === null ? undefined : draft.graph.nodes.find((item) => item.id === selected.node);
  if (node === undefined) {
    return <div className="flows-inspector">
      <h3>{text("flows.flowSettings")}</h3>
      <TextField label={text("flows.field.title")} name="flow-title" value={draft.title} commit={(title) => dispatch({ type: "describe", title, description: draft.description ?? "" })} />
      <TextField label={text("flows.field.description")} multiline value={draft.description ?? ""} commit={(description) => dispatch({ type: "describe", title: draft.title, description })} />
      {local ? <>
        <TextField label={text("flows.field.workstream")} name="flow-workstream" value={draft.workstream ?? ""} commit={(value) => dispatch({ type: "workstream", workstream: value.trim() === "" ? undefined : value.trim() })} />
        <p className="muted">{text("flows.field.workstreamHint", { project: "project" })}</p>
      </> : null}
      <p className="muted">{text("flows.select")}</p>
    </div>;
  }
  const update = (value: FlowNode) => dispatch({ type: "update", node: node.id, value });
  const own = problems.filter((problem) => problem.node === node.id);
  const status = run?.nodes[node.id];
  const note = run?.notes[node.id];
  return <div className="flows-inspector" data-node={node.id}>
    <header className="flows-inspector-head">
      <h3>{node.title}</h3>
      <span className="muted">{text(`flows.node.${node.kind}`)}</span>
    </header>
    {status === undefined ? null : <section className="flows-node-result" aria-label={text("flows.run.note")}>
      <strong>{text(`flows.run.node.${status}`)}</strong>
      {note ? <p>{note}</p> : null}
    </section>}
    {own.length === 0 ? null : <ul className="flows-problems">{own.map((problem, index) => <li key={index}><strong>{text(`flows.rule.${problem.rule}`)}</strong> {problem.message}</li>)}</ul>}
    {node.kind === "trigger" ? null : <><TextField label={text("flows.field.id")} name="node-id" value={node.id} commit={(id) => update({ ...node, id: id.trim() })} />
    <TextField label={text("flows.field.title")} name="node-title" value={node.title} commit={(title) => update({ ...node, title })} /></>}
    {node.kind === "module" ? <ModuleFields node={node} update={update} tools={modules} /> : <KindFields node={node} update={update} flows={flows} />}
    {modules !== undefined && isPromotable(node) ? <Promotion node={node} update={update} tools={modules} /> : null}
    {"inputs" in node && node.kind !== "module" ? <PortList title={text("flows.inputs")} side="input" ports={node.inputs} change={(ports) => update(withPorts(node, "input", ports))} /> : null}
    {node.kind === "output" || node.kind === "module" || node.kind === "trigger" ? null : <PortList title={text("flows.outputs")} side="output" ports={[...flowOutputs(node)]} change={(ports) => update(withPorts(node, "output", ports))} />}
    <Connections draft={draft} node={node} dispatch={dispatch} />
    <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-delete" onClick={() => dispatch({ type: "remove", node: node.id })}>{text("flows.deleteNode")}</button>
  </div>;
}
