import type { FlowDefinition } from "./flows.js";
import type { ModuleBundle } from "./modules.js";

export function mentionsPen(...texts: (string | null | undefined)[]): boolean {
  return texts.some((text) => text != null && /\bpen\.(?:dev|app)\b|\.pen\b|\bpencil MCP\b|mcp__pencil\b/i.test(text));
}

export function flowUsesPen(definition: FlowDefinition, inputs: Record<string, string>, modules: readonly ModuleBundle[]): boolean {
  const marked = (items?: string[]) => items?.some((item) => /^pen$/i.test(item) || mentionsPen(item));
  return definition.graph.nodes.some((node) => {
    if (node.kind === "agent") return marked(node.tools) || marked(node.requirements) || mentionsPen(node.prompt, node.title, node.description);
    if (node.kind === "module") return mentionsPen(JSON.stringify(node.parameters));
    return false;
  }) || mentionsPen(...Object.values(inputs)) || modules.some(({ manifest, files }) =>
    manifest.node.kind === "agent" && (marked(manifest.tools) || mentionsPen(files[manifest.node.prompt])));
}
