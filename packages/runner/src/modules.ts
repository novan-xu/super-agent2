import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type FlowNode, type FlowRunPlan, type ModuleBundle } from "@super-agent2/protocol";
import type { FlowPlace } from "./flow-engine.js";

export function moduleFolderOf(place: FlowPlace, bundle: Pick<ModuleBundle, "id" | "version">): string {
  return join(place.artifacts, "_modules", `${bundle.id}@${bundle.version}`);
}

export function materializeModule(place: FlowPlace, bundle: ModuleBundle): string {
  const folder = moduleFolderOf(place, bundle);
  const marker = join(folder, ".complete");
  if (existsSync(marker)) return folder;
  for (const [path, text] of Object.entries(bundle.files)) {
    if (path.split(/[\\/]/).some((part) => part === ".." || part === "") || /^(?:[A-Za-z]:|[\\/])/.test(path)) throw new Error(`The module ${bundle.id} has a file outside its folder: ${path}`);
    const file = join(folder, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    if (existsSync(file)) chmodSync(file, 0o644);
    writeFileSync(file, text, "utf8");
    chmodSync(file, 0o444);
  }
  mkdirSync(folder, { recursive: true });
  writeFileSync(marker, `${bundle.library}@${bundle.commit}\n`, "utf8");
  return folder;
}

function parameterText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function expandNode(node: Extract<FlowNode, { kind: "module" }>, bundle: ModuleBundle, folder: string): FlowNode {
  const manifest = bundle.manifest;
  const values: Record<string, unknown> = {};
  for (const parameter of manifest.parameters) if (parameter.default !== undefined) values[parameter.name] = parameter.default;
  Object.assign(values, node.parameters ?? {});
  const base = { id: node.id, title: node.title, ...(node.description === undefined ? {} : { description: node.description }), ...(node.position === undefined ? {} : { position: node.position }) };
  const template = manifest.node;
  if (template.kind === "agent") {
    const prompt = [
      (bundle.files[template.prompt] ?? "").trim(),
      "",
      `This step is the module ${bundle.id} ${bundle.version} from ${bundle.library}; its files are read-only in ${folder}.`,
      Object.keys(values).length === 0 ? "It has no parameters." : `Its parameters: ${JSON.stringify(values)}`,
    ].join("\n");
    return {
      ...base, kind: "agent", prompt, inputs: node.inputs, outputs: node.outputs,
      ...(manifest.tools === undefined ? {} : { tools: manifest.tools }),
      ...(node.machine === undefined ? {} : { machine: node.machine }),
      ...(template.separateSession === true ? { separateSession: true } : {}),
    };
  }
  const command = `node "${join(folder, ...template.script.split("/"))}"`;
  if (template.kind === "check") return { ...base, kind: "check", command, pass: template.pass, inputs: node.inputs, outputs: node.outputs };
  return {
    ...base, kind: "script", command, inputs: node.inputs, outputs: node.outputs,
    parameters: Object.fromEntries(Object.entries(values).map(([name, value]) => [name, parameterText(value)])),
    ...(node.machine === undefined ? {} : { machine: node.machine }),
  };
}

export type ExpandedPlan = { readonly ok: true; readonly plan: FlowRunPlan } | { readonly ok: false; readonly reason: string };

export function expandModules(plan: FlowRunPlan, place: FlowPlace): ExpandedPlan {
  if (!plan.definition.graph.nodes.some((node) => node.kind === "module")) return { ok: true, plan };
  const nodes: FlowNode[] = [];
  for (const node of plan.definition.graph.nodes) {
    if (node.kind !== "module") {
      nodes.push(node);
      continue;
    }
    const pin = node.module;
    const bundle = plan.modules.find((item) => item.library === pin.library && item.id === pin.id && item.version === pin.version && item.commit === pin.commit);
    if (bundle === undefined) return { ok: false, reason: `The module ${pin.id} ${pin.version} of step ${node.id} did not come with the run.` };
    try {
      nodes.push(expandNode(node, bundle, materializeModule(place, bundle)));
    } catch (error) {
      return { ok: false, reason: `The module ${pin.id} ${pin.version} could not be prepared: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  return { ok: true, plan: { ...plan, definition: { ...plan.definition, graph: { ...plan.definition.graph, nodes } } } };
}
