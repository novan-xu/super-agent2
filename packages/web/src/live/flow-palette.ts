import { text } from "@super-agent2/catalog";
import { type FlowInputSource, type FlowNode, type FlowOutputDestination, type FlowTrigger, type ModuleSummary, moduleNode } from "@super-agent2/protocol";
import { newNode } from "./flow-editor.js";

export interface FlowChoice {
  readonly id: string;
  readonly title: string;
}

export function defaultTrigger(type: FlowTrigger["type"], flows: readonly FlowChoice[]): FlowTrigger {
  switch (type) {
    case "manual": return { type };
    case "cron": return { type, cron: "0 9 * * *" };
    case "once": return { type, at: Date.now() + 86_400_000 };
    case "service": return { type, source: "service" };
    case "folder": return { type, path: "inputs", pattern: "????-??-??_*", items: "folders" };
    case "flow": return { type, flow: flows[0]?.id ?? "00000000-0000-4000-8000-000000000000", on: "success" };
  }
}

export const triggerTypes = ["manual", "cron", "once", "service", "folder", "flow"] as const;
export const sourceTypes = ["project-path", "project-source", "parameters", "owner", "live-document", "flow-history"] as const;
export const destinationTypes = ["project-path", "source-write-back", "transfer", "topic", "lark", "mail-draft", "issue", "proposals"] as const;

export function defaultSource(type: FlowInputSource["type"]): FlowInputSource {
  switch (type) {
    case "project-path": return { type, path: "01_inputs/file" };
    case "project-source": return { type, name: "wireframe" };
    case "parameters": return { type, schema: { type: "object" } };
    case "owner": return { type, ask: "Provide the material." };
    case "live-document": return { type, application: "rhino" };
    case "flow-history": return { type };
  }
}

export function defaultDestination(type: FlowOutputDestination["type"]): FlowOutputDestination {
  if (type === "source-write-back") return { type, name: "wireframe" };
  return type === "project-path" ? { type, path: "02_outputs/result" } : { type };
}

export interface NodeChoice {
  readonly key: string;
  readonly label: string;
  readonly create: () => FlowNode;
}

export function nodeChoices(flows: readonly FlowChoice[], modules: readonly ModuleSummary[]): NodeChoice[] {
  const choices: NodeChoice[] = [];
  const add = (key: string, label: string, create: () => FlowNode) => choices.push({ key, label, create });
  const base = (title: string) => ({ title, id: "new" });
  for (const type of triggerTypes) {
    const title = text(`flows.trigger.type.${type}`);
    add(`trigger ${type}`, title, () => ({ ...base(title), kind: "trigger", trigger: defaultTrigger(type, flows),
      ...(type === "folder" ? { outputs: [{ name: "item", kind: "folder" }] } : type === "flow" ? { outputs: [{ name: "run", kind: "json" }] } : {}) }));
  }
  for (const type of sourceTypes) {
    const title = text(`flows.source.${type}`);
    const kind = type === "parameters" || type === "flow-history" ? "json" : type === "owner" ? "text" : "file";
    add(`input ${type}`, `${text("flows.node.input")} · ${title}`, () => ({ ...base(title), kind: "input", source: defaultSource(type), outputs: [{ name: type === "parameters" ? "settings" : kind, kind }] }));
  }
  for (const kind of ["agent", "script", "check", "approval"] as const) {
    const title = text(`flows.node.${kind}`);
    add(kind, title, () => newNode(kind, "new", { x: 0, y: 0 }, title));
  }
  for (const type of destinationTypes) {
    const title = text(`flows.destination.${type}`);
    add(`output ${type}`, `${text("flows.node.output")} · ${title}`, () => ({ ...base(title), kind: "output", destination: defaultDestination(type), inputs: [{ name: "result", kind: type === "source-write-back" ? "folder" : type === "proposals" ? "json" : "text" }] }));
  }
  for (const item of modules) {
    const latest = item.versions[0];
    if (latest === undefined) continue;
    add(`module ${item.id}`, `${text("flows.node.module")} · ${latest.manifest.title}`, () =>
      moduleNode({ library: item.library, id: item.id, version: latest.version, commit: latest.commit }, latest.manifest, "new"));
  }
  return choices;
}
