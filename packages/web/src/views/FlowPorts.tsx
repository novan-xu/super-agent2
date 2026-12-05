import { text } from "@super-agent2/catalog";
import { compatiblePortKinds, FlowPortName, type FlowGraph, type FlowInputPort, type FlowNode, type FlowPortKind, flowInputs, flowOutputs, flowPortKinds } from "@super-agent2/protocol";
import { useState } from "react";
import { compatibleOutputs, type FlowEditAction } from "../live/flow-editor.js";
import { Icon, type IconName } from "../parts/icons.js";

const portIcon: Record<FlowPortKind, IconName> = { untyped: "question", file: "doc", folder: "folder", json: "braces", text: "text", images: "picture" };

export function FlowPorts({ node, side, graph, readOnly, pending, connected, dispatch }: {
  readonly node: FlowNode; readonly side: "input" | "output"; readonly graph: FlowGraph; readonly readOnly: boolean;
  readonly pending: { readonly from: { node: string; port: string }; readonly portKind: FlowPortKind } | null;
  readonly connected: ReadonlySet<string>; readonly dispatch: (action: FlowEditAction) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState(false);
  const input = side === "input";
  const ports: readonly FlowInputPort[] = input ? flowInputs(node) : flowOutputs(node);
  const mutable = !readOnly && node.kind !== "module" && (input ? "inputs" in node : node.kind !== "output");
  const active = ports.find((port) => port.name === editing);
  const setPorts = (next: FlowInputPort[], rename?: { from: string; to: string }) => {
    const value = input ? { ...node, inputs: next } : { ...node, outputs: next };
    dispatch({ type: "update", node: node.id, value, ...(rename ? { renamedPort: { side, ...rename } } : {}) });
  };
  const add = () => {
    let n = 1;
    while (ports.some((port) => port.name === `${side}_${n}`)) n++;
    const name = `${side}_${n}`;
    setPorts([...ports, { name, kind: "untyped" }]);
    setEditing(name);
    setDuplicate(false);
  };
  const update = (value: FlowInputPort) => {
    if (!active) return;
    const renamed = active.name !== value.name;
    setPorts(ports.map((port) => port === active ? value : port), renamed ? { from: active.name, to: value.name } : undefined);
    setEditing(value.name);
  };
  const incoming = graph.edges.findIndex((edge) => edge.to.node === node.id && edge.to.port === editing);
  const from = graph.edges[incoming]?.from;
  return <div className={`flow-ports flow-ports--${side}`}>
    {ports.map((port) => {
      const key = `${node.id}:${port.name}`;
      const target = pending !== null && input && pending.from.node !== node.id && compatiblePortKinds(pending.portKind, port.kind);
      const origin = pending !== null && !input && pending.from.node === node.id && pending.from.port === port.name;
      const label = `${port.name} · ${text(`flows.port.${port.kind}`)}`;
      return <div key={port.name} className="flow-port" title={label}>
        <span className={`flow-handle flow-handle--${port.kind}`} data-node={node.id} data-port={port.name} data-side={side} data-kind={port.kind}
          data-target={target || undefined} data-origin={origin || undefined} data-connected={connected.has(key) || undefined} data-dim={pending !== null && !target && !origin || undefined}>
          <Icon name={portIcon[port.kind]} />
        </span>
        {mutable || (!readOnly && input) ? <button type="button" className="flow-port-name" aria-expanded={editing === port.name}
          onClick={() => { setEditing(editing === port.name ? null : port.name); setDuplicate(false); }}>{port.description || port.name}</button>
          : <span className="flow-port-name">{port.description || port.name}</span>}
      </div>;
    })}
    {mutable ? <button type="button" className="flow-add-port" aria-label={text(input ? "flows.addInputPort" : "flows.addOutputPort")} disabled={ports.length >= 16} onClick={add}>＋</button> : null}
    {active && !readOnly ? <div className="flow-port-fields" key={active.name}>
      {mutable ? <>
        <input aria-label={text("flows.portName")} autoFocus defaultValue={active.description || active.name} aria-invalid={duplicate}
          onFocus={(event) => event.target.select()} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur(); }}
          onBlur={(event) => {
            const name = event.target.value.trim();
            if (!name || name === (active.description || active.name)) return;
            if (!FlowPortName.safeParse(name).success) { update({ ...active, description: name }); return; }
            if (ports.some((port) => port !== active && port.name === name)) { setDuplicate(true); return; }
            const { description: _label, ...rest } = active;
            setDuplicate(false);
            update({ ...rest, name });
          }} />
        {duplicate ? <small role="alert">{text("flows.port.duplicate")}</small> : null}
        <select aria-label={text("flows.portKind")} value={active.kind} onChange={(event) => {
          const kind = event.target.value as FlowPortKind;
          const { schema: _schema, ...rest } = active;
          update(kind === "json" ? { ...active, kind } : { ...rest, kind });
        }}>{flowPortKinds.map((kind) => <option key={kind} value={kind}>{text(`flows.port.${kind}`)}</option>)}</select>
        {input ? <label><input type="checkbox" checked={active.required !== false} onChange={(event) => update({ ...active, required: event.target.checked })} />{text("flows.required")}</label> : null}
        <button className="flow-remove-port" type="button" aria-label={text("flows.removePort", { port: active.name })} onClick={() => { setPorts(ports.filter((port) => port !== active)); setEditing(null); }}>×</button>
      </> : null}
      {input ? <select aria-label={text("flows.connectFrom")} name={`connect-${active.name}`} value={from ? `${from.node}.${from.port}` : ""} onChange={(event) => {
        const [source, port] = event.target.value.split(".");
        if (source && port) dispatch({ type: "connect", from: { node: source, port }, to: { node: node.id, port: active.name } });
        else if (incoming >= 0) dispatch({ type: "disconnect", edge: incoming });
      }}>
        <option value="">{text("flows.unconnected")}</option>
        {compatibleOutputs(graph, node.id, active).map((end) => <option key={`${end.node}.${end.port}`}>{`${end.node}.${end.port}`}</option>)}
      </select> : null}
    </div> : null}
  </div>;
}
