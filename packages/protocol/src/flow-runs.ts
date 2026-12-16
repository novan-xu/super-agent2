import { z } from "zod";
import { FlowDefinition, FlowId, FlowNodeId, FlowPortName } from "./flows.js";
import { ModuleBundle } from "./modules.js";
import { ProjectName } from "./repositories.js";

export const flowStepOutputLanguage = "Write all step outputs in English unless the step's own instructions explicitly specify another language for an output.";

export const flowNodeStates = ["running", "done", "failed", "waiting", "approved", "rejected"] as const;
export const FlowNodeState = z.enum(flowNodeStates);
export type FlowNodeState = z.infer<typeof FlowNodeState>;

export const FlowRunInputs = z.record(FlowNodeId, z.string().max(20_000));
export type FlowRunInputs = z.infer<typeof FlowRunInputs>;

export const FlowRunPlan = z.object({
  flow: FlowId,
  revision: z.number().int().positive(),
  project: ProjectName.nullable(),
  definition: FlowDefinition,
  inputs: FlowRunInputs.default({}),
  completed: z.array(FlowNodeId).default([]),
  artifactsFrom: z.string().min(1).max(1000).optional(),
  modules: z.array(ModuleBundle).max(50).default([]),
});
export type FlowRunPlan = z.infer<typeof FlowRunPlan>;

export const FlowPreviewImage = z.object({ name: z.string().min(1).max(200), data: z.string().regex(/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/) });
export type FlowPreviewImage = z.infer<typeof FlowPreviewImage>;

export const flowPreviewImageLimit = 4;
export const flowPreviewImageBytes = 512 * 1024;

export const flowOutputPreviewLimit = 240;
const OutputPreviews = z.record(FlowPortName, z.string().max(flowOutputPreviewLimit));

export const FlowNodeEvent = z.object({
  kind: z.literal("flow.node"),
  node: FlowNodeId,
  state: FlowNodeState,
  note: z.string().max(4000).optional(),
  outputs: OutputPreviews.optional(),
  larkText: z.string().max(4 * 1024 * 1024).optional(),
});
export type FlowNodeEvent = z.infer<typeof FlowNodeEvent>;

export const FlowArtifactsEvent = z.object({ kind: z.literal("flow.artifacts"), folder: z.string().min(1).max(1000) });
export type FlowArtifactsEvent = z.infer<typeof FlowArtifactsEvent>;

const WriteBackPreview = z.array(z.object({ target: z.string().min(1), size: z.number().int().nonnegative() }));

export const FlowApprovalEvent = z.object({
  kind: z.literal("flow.approval"),
  id: z.uuid(),
  node: FlowNodeId,
  title: z.string().max(200),
  summary: z.string().max(8000),
  writeBacks: WriteBackPreview.optional(),
  images: z.array(FlowPreviewImage).max(flowPreviewImageLimit),
});
export type FlowApprovalEvent = z.infer<typeof FlowApprovalEvent>;

export const FlowApprovalDecision = z.strictObject({
  approved: z.boolean(),
  comment: z.string().trim().max(4000).optional(),
});
export type FlowApprovalDecision = z.infer<typeof FlowApprovalDecision>;

const approvalPattern = /^\[flow-approval ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\] (approved|rejected)(?:: ([\s\S]*))?$/;

export function flowApprovalText(id: string, decision: FlowApprovalDecision): string {
  const comment = decision.comment?.trim() ?? "";
  return `[flow-approval ${id}] ${decision.approved ? "approved" : "rejected"}${comment === "" ? "" : `: ${comment}`}`;
}

export function parseFlowApproval(text: string): { readonly id: string; readonly approved: boolean; readonly comment: string } | undefined {
  const match = approvalPattern.exec(text.trim());
  if (match === null) return undefined;
  return { id: match[1]!, approved: match[2] === "approved", comment: match[3]?.trim() ?? "" };
}

export const FlowRunApproval = z.object({
  id: z.uuid(),
  node: FlowNodeId,
  title: z.string(),
  summary: z.string(),
  writeBacks: WriteBackPreview.optional(),
  images: z.array(FlowPreviewImage),
  decision: z.enum(["approved", "rejected"]).nullable(),
  comment: z.string().nullable(),
});
export type FlowRunApproval = z.infer<typeof FlowRunApproval>;

export const FlowRun = z.object({
  ticket: z.number().int().positive(),
  reference: z.string(),
  flow: FlowId,
  revision: z.number().int().positive(),
  state: z.string(),
  createdAt: z.number().int(),
  resumeOf: z.number().int().positive().nullable(),
  nodes: z.record(z.string(), FlowNodeState),
  outputs: z.record(FlowNodeId, OutputPreviews).optional(),
  notes: z.record(z.string(), z.string()),
  approval: FlowRunApproval.nullable(),
  resumable: z.boolean(),
});
export type FlowRun = z.infer<typeof FlowRun>;

export const FlowRunList = z.object({ runs: z.array(FlowRun) });
export type FlowRunList = z.infer<typeof FlowRunList>;

export const FlowRunStart = z.strictObject({ inputs: FlowRunInputs.optional() });
export type FlowRunStart = z.infer<typeof FlowRunStart>;
