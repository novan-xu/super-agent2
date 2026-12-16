import { createHash, randomUUID } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ScheduleFields, type FlowNodeEvent, type FlowRunPlan, pagePath } from "@super-agent2/protocol";
import { peerHubUrl } from "./peer-link.js";

export function handOffLark(ticket: number, node: string, text: string, plan: FlowRunPlan | undefined, inbox?: string, publicUrl?: string): FlowNodeEvent {
  const result = (state: "failed" | "done", note: string): FlowNodeEvent => ({ kind: "flow.node", node, state, note });
  const output = plan?.definition.graph.nodes.find((item) => item.id === node);
  if (!plan || output?.kind !== "output" || output.destination.type !== "lark") return result("failed", "This run has no such Lark output.");
  if (plan.completed.includes(node)) return result("done", "Already handed to the Lark bot inbox.");
  const origin = peerHubUrl(publicUrl);
  const delivery = writeLark(inbox, [plan.flow, ticket, node], output.destination.title ?? plan.definition.title, text, output.destination.channel, origin && origin + pagePath({ view: "ticket", ticket }));
  return result(delivery.state, delivery.note);
}

export function writeLark(inbox: string | undefined, key: readonly (string | number)[], title: string, text: string, channel?: NonNullable<ScheduleFields["lark"]>["channel"], link?: string) {
  const result = (state: "failed" | "done", note: string) => ({ state, note });
  if (!inbox?.trim()) return result("failed", "The Lark bot inbox is not configured.");
  if (!text.trim()) return result("failed", "The Lark report is empty.");
  const id = createHash("sha256").update(JSON.stringify(key)).digest("hex");
  const message = JSON.stringify({ source: "super-agent2", id, title, text, channel, link: link && link.length <= 2048 ? link : undefined });
  if (Buffer.byteLength(message) > 4 * 1024 * 1024) return result("failed", "The Lark inbox message exceeds 4 MiB.");
  const temporary = join(inbox, `${id}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, message, { flag: "wx", mode: 0o600 });
    renameSync(temporary, join(inbox, `${id}.json`));
    return result("done", "Handed to the Lark bot inbox.");
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      return result("failed", "Cannot write to the Lark bot inbox or clean up its temporary file.");
    }
    return result("failed", `Cannot write to the Lark bot inbox: ${String(error)}`);
  }
}
