import { AdoptionPlanEvent, adoptionDecisionPrefix, type ApprovalRequest, FlowApprovalEvent, type TicketApproval } from "@super-agent2/protocol";
import { z } from "zod";
import type { HubDatabase } from "./database.js";

const Latest = z.object({
  row: z.number().int(),
  attempt: z.number().int(),
  at: z.number().int(),
  kind: z.enum(["flow.approval", "adoption.plan"]),
  id: z.string(),
  node: z.string().nullable(),
  title: z.string().nullable(),
});

export interface StoredApproval {
  readonly row: number;
  readonly at: number;
  readonly approval: TicketApproval;
  readonly decided: boolean;
}

export interface ApprovalImage {
  readonly name: string;
  readonly mediaType: string;
  readonly data: Buffer;
}

export interface Approvals {
  latest(ticket: number): StoredApproval | undefined;
  pending(ticket: number): TicketApproval | undefined;
  request(ticket: number): { readonly at: number; readonly request: ApprovalRequest } | undefined;
  image(ticket: number, approval: string, index: number): ApprovalImage | undefined;
}

function imageOf({ name, data }: FlowApprovalEvent["images"][number]): ApprovalImage {
  const comma = data.indexOf(",");
  return { name, mediaType: data.slice("data:".length, data.indexOf(";")), data: Buffer.from(data.slice(comma + 1), "base64") };
}

export function createApprovals({ connection }: HubDatabase): Approvals {
  const asked = "json_extract(event, '$.kind') IN ('flow.approval', 'adoption.plan')";
  const selectLatest = connection.prepare(`SELECT id AS row, attempt, at, json_extract(event, '$.kind') AS kind, json_extract(event, '$.id') AS id,
    json_extract(event, '$.node') AS node, json_extract(event, '$.title') AS title
    FROM ticket_work_events WHERE ticket_id = ? AND ${asked} ORDER BY ticket_work_events.id DESC LIMIT 1`);
  const selectAttempt = connection.prepare("SELECT MAX(attempt) AS attempt FROM ticket_attempts WHERE ticket_id = ?");
  const selectNode = connection.prepare(`SELECT json_extract(event, '$.state') AS state FROM ticket_work_events
    WHERE ticket_id = ? AND id > ? AND json_extract(event, '$.kind') = 'flow.node' AND json_extract(event, '$.node') = ? ORDER BY id DESC LIMIT 1`);
  const selectFlowDecision = connection.prepare("SELECT 1 FROM flow_approvals WHERE id = ?");
  const selectAdoptionDecision = connection.prepare("SELECT 1 FROM worker_messages WHERE ticket_id = ?1 AND sender = 'owner' AND substr(text, 1, length(?2)) = ?2");
  const selectEvent = connection.prepare("SELECT event FROM ticket_work_events WHERE id = ?");
  const selectFlow = connection.prepare("SELECT flow FROM flow_runs WHERE ticket = ?");
  const selectAsked = connection.prepare(`SELECT event FROM ticket_work_events WHERE ticket_id = ? AND ${asked} AND json_extract(event, '$.id') = ? LIMIT 1`);
  const requests = new Map<number, { readonly row: number; readonly request: ApprovalRequest }>();

  const latest = (ticket: number): StoredApproval | undefined => {
    const found = Latest.optional().parse(selectLatest.get(ticket));
    if (found === undefined) return undefined;
    const attempt = selectAttempt.get(ticket)?.["attempt"];
    if (typeof attempt === "number" && attempt !== found.attempt) return undefined;
    const flow = found.kind === "flow.approval";
    const state = flow ? selectNode.get(ticket, found.row, found.node)?.["state"] : undefined;
    const decided = flow
      ? selectFlowDecision.get(found.id) !== undefined || (state !== undefined && state !== "waiting")
      : selectAdoptionDecision.get(ticket, adoptionDecisionPrefix(found.id)) !== undefined;
    return {
      row: found.row, at: found.at, decided,
      approval: { kind: flow ? "flow" : "adoption", id: found.id, ...(found.title === null ? {} : { title: found.title }) },
    };
  };

  const read = (ticket: number, row: number): ApprovalRequest | undefined => {
    const event: unknown = JSON.parse(String(selectEvent.get(row)?.["event"] ?? "null"));
    const plan = AdoptionPlanEvent.safeParse(event);
    if (plan.success) {
      const { id, project, counts, plan: { summary, workstreams } } = plan.data;
      return { type: "adoption", id, project, counts, summary, workstreams: workstreams.map(({ path }) => path) };
    }
    const flow = selectFlow.get(ticket)?.["flow"];
    const approval = FlowApprovalEvent.safeParse(event);
    if (!approval.success || typeof flow !== "string") return undefined;
    const { id, title, summary, writeBacks, images } = approval.data;
    return {
      type: "flow", id, flow, title, summary, ...(writeBacks === undefined ? {} : { writeBacks }),
      images: images.map(imageOf).map(({ name, mediaType, data }) => ({ name, mediaType, size: data.length })),
    };
  };

  return {
    latest,
    pending: (ticket) => {
      const found = latest(ticket);
      return found === undefined || found.decided ? undefined : found.approval;
    },
    request: (ticket) => {
      const found = latest(ticket);
      if (found === undefined || found.decided) {
        requests.delete(ticket);
        return undefined;
      }
      const known = requests.get(ticket);
      const request = known?.row === found.row ? known.request : read(ticket, found.row);
      if (request === undefined) return undefined;
      requests.set(ticket, { row: found.row, request });
      return { at: found.at, request };
    },
    image: (ticket, approval, index) => {
      const row = selectAsked.get(ticket, approval);
      const event = row === undefined ? undefined : FlowApprovalEvent.safeParse(JSON.parse(String(row["event"]))).data;
      const image = event?.images[index];
      return image === undefined ? undefined : imageOf(image);
    },
  };
}
