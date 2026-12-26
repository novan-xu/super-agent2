import { z } from "zod";
import { FlowId, FlowNodeId, FlowPortName, FlowRootPath } from "./flows.js";
import { LocalProjectPath } from "./local-projects.js";
import { LocalProjectId } from "./repositories.js";

export const FlowTriggerPortValue = z.union([
  z.strictObject({ path: FlowRootPath }),
  z.strictObject({ text: z.string().max(8000) }),
  z.strictObject({ json: z.json() }),
]);
export type FlowTriggerPortValue = z.infer<typeof FlowTriggerPortValue>;

export const FlowTriggerValue = z.record(FlowPortName, FlowTriggerPortValue);
export type FlowTriggerValue = z.infer<typeof FlowTriggerValue>;

export function readTriggerValue(text: string): { readonly ok: true; readonly value: FlowTriggerValue } | { readonly ok: false; readonly problem: string } {
  try {
    const parsed = FlowTriggerValue.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, problem: z.prettifyError(parsed.error) };
  } catch (error) {
    return { ok: false, problem: error instanceof Error ? error.message : String(error) };
  }
}

export function parseTriggerValue(text: string | undefined): FlowTriggerValue | undefined {
  const read = text === undefined ? undefined : readTriggerValue(text);
  return read?.ok === true ? read.value : undefined;
}

export const flowWatchItems = ["folders", "files", "both"] as const;

export const FlowWatch = z.object({
  key: z.string().min(1).max(1200),
  flow: FlowId,
  node: FlowNodeId,
  project: LocalProjectId,
  root: LocalProjectPath,
  path: FlowRootPath,
  pattern: z.string().min(1).max(100),
  items: z.enum(flowWatchItems),
});
export type FlowWatch = z.infer<typeof FlowWatch>;

export function flowWatchKey(watch: Omit<FlowWatch, "key">): string {
  return [watch.flow, watch.node, watch.project, watch.root, watch.path, watch.pattern, watch.items].join("|");
}

export const FlowWatchHold = z.object({ flow: FlowId, node: FlowNodeId });
export type FlowWatchHold = z.infer<typeof FlowWatchHold>;

export const SetFlowWatches = z.object({ type: z.literal("flow.watches"), watches: z.array(FlowWatch).max(200), unresolved: z.array(FlowWatchHold).max(200).optional() });
export type SetFlowWatches = z.infer<typeof SetFlowWatches>;

export const FlowArrival = z.object({ type: z.literal("flow.arrival"), key: z.string().min(1).max(1200), flow: FlowId, node: FlowNodeId, item: FlowRootPath });
export type FlowArrival = z.infer<typeof FlowArrival>;

export const FlowArrivalAck = FlowArrival.pick({ key: true, item: true }).extend({ type: z.literal("flow.arrival.ack") });
export type FlowArrivalAck = z.infer<typeof FlowArrivalAck>;

export function nameMatcher(pattern: string, caseless: boolean): (name: string) => boolean {
  const source = [...pattern].map((character) => character === "*" ? ".*" : character === "?" ? "." : character.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("");
  const expression = new RegExp(`^${source}$`, caseless ? "iu" : "u");
  return (name) => expression.test(name);
}
