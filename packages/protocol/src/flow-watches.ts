import { z } from "zod";
import { FlowId, FlowNodeId, FlowPortName, FlowProjectPath } from "./flows.js";
import { LocalProjectPath } from "./local-projects.js";
import { LocalProjectId } from "./repositories.js";

export const FlowTriggerPortValue = z.union([
  z.strictObject({ path: FlowProjectPath }),
  z.strictObject({ text: z.string().max(8000) }),
  z.strictObject({ json: z.json() }),
]);
export type FlowTriggerPortValue = z.infer<typeof FlowTriggerPortValue>;

export const FlowTriggerValue = z.record(FlowPortName, FlowTriggerPortValue);
export type FlowTriggerValue = z.infer<typeof FlowTriggerValue>;

export function parseTriggerValue(text: string | undefined): FlowTriggerValue | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed = FlowTriggerValue.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export const flowWatchItems = ["folders", "files", "both"] as const;

export const FlowWatch = z.object({
  key: z.string().min(1).max(1200),
  flow: FlowId,
  node: FlowNodeId,
  project: LocalProjectId,
  root: LocalProjectPath,
  path: FlowProjectPath,
  pattern: z.string().min(1).max(100),
  items: z.enum(flowWatchItems),
});
export type FlowWatch = z.infer<typeof FlowWatch>;

export function flowWatchKey(watch: Omit<FlowWatch, "key">): string {
  return [watch.flow, watch.node, watch.project, watch.root, watch.path, watch.pattern, watch.items].join("|");
}

export const SetFlowWatches = z.object({ type: z.literal("flow.watches"), watches: z.array(FlowWatch).max(200) });
export type SetFlowWatches = z.infer<typeof SetFlowWatches>;

export const FlowArrival = z.object({ type: z.literal("flow.arrival"), key: z.string().min(1).max(1200), flow: FlowId, node: FlowNodeId, item: FlowProjectPath });
export type FlowArrival = z.infer<typeof FlowArrival>;

export function nameMatcher(pattern: string, caseless: boolean): (name: string) => boolean {
  const source = [...pattern].map((character) => character === "*" ? ".*" : character === "?" ? "." : character.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("");
  const expression = new RegExp(`^${source}$`, caseless ? "iu" : "u");
  return (name) => expression.test(name);
}
