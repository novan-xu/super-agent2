import {
  FlowConversationAnswer,
  FlowDetail,
  FlowList,
  FlowPeers,
  FlowRevision,
  FlowRun,
  FlowRunList,
  FlowProposalCard,
  FlowProposalList,
  ModuleLibraryState,
  ModulePromotion,
  type FlowApprovalDecision,
  type FlowRunInputs,
  type FlowTriggerAction,
} from "@super-agent2/protocol";
import { z } from "zod";
import { appPath } from "../parts/app-path.js";
import { call } from "./api.js";

const flowPath = (id: string) => `/api/flows/${encodeURIComponent(id)}`;
const FlowAnswer = z.object({ flow: FlowDetail });
const ModuleLibraryAnswer = z.object({ library: ModuleLibraryState });
const FlowProposed = z.object({ flow: FlowDetail, revision: z.number().int().positive() });

export const flowApi = {
  flows: (project: string) => call(`/api/flows?project=${encodeURIComponent(project)}`, FlowList),
  all: () => call("/api/flows", FlowList),
  peers: () => call("/api/flows/sync", z.object({ peers: FlowPeers })),
  sync: (peer: string) => call("/api/flows/sync", z.object({ peers: FlowPeers, blocked: z.number().int() }), { peer }),
  setSync: (id: string, enabled: boolean, peer: string) => call(`${flowPath(id)}/sync`, FlowAnswer, { enabled, peer }),
  act: (id: string, action: FlowTriggerAction) => call(`${flowPath(id)}/${action}`, z.object({ flow: FlowDetail.optional(), deleted: z.literal(true).optional() }), {}),
  legacyProposal: (proposal: string) => call(`/api/flows/schedule-proposals/${encodeURIComponent(proposal)}`, z.object({ flow: z.string() })),
  conversation: (project: string | null) => call("/api/flows/conversation", FlowConversationAnswer, { project }),
  flow: (id: string, open = false) => open ? call(`${flowPath(id)}/open`, FlowAnswer, {}) : call(flowPath(id), FlowAnswer),
  revision: (id: string, revision: number) => call(`${flowPath(id)}/revisions/${revision}`, z.object({ revision: FlowRevision })),
  create: (project: string | null, definition: unknown, origin?: "import") => call("/api/flows", FlowAnswer, { project, definition, origin }),
  layout: (id: string, node: string, position: { x: number; y: number }) => call(`${flowPath(id)}/layout`, z.object({}), { node, position }),
  propose: (id: string, definition: unknown, basedOn: number) => call(`${flowPath(id)}/revisions`, FlowProposed, { definition, basedOn }),
  confirm: (id: string, revision: number) => call(`${flowPath(id)}/revisions/${revision}/confirm`, FlowAnswer, {}),
  discard: (id: string, revision: number) => call(`${flowPath(id)}/revisions/${revision}/discard`, FlowAnswer, {}),
  importFile: (id: string, file: unknown) => call(`${flowPath(id)}/import`, FlowProposed, file),
  exportHref: (id: string, revision: number) => appPath(`${flowPath(id)}/revisions/${revision}/export`),
  runs: (id: string) => call(`${flowPath(id)}/runs`, FlowRunList),
  startRun: (id: string, inputs: FlowRunInputs) => call(`${flowPath(id)}/runs`, z.object({ run: FlowRun.nullable() }), { inputs }),
  decide: (ticket: number, approval: string, decision: FlowApprovalDecision) => call(`/api/flows/runs/${ticket}/approvals/${encodeURIComponent(approval)}`, z.object({ run: FlowRun }), decision),
  resume: (ticket: number) => call(`/api/flows/runs/${ticket}/resume`, z.object({ run: FlowRun.nullable() }), {}),
  proposals: (id: string) => call(`${flowPath(id)}/proposals`, FlowProposalList),
  modules: () => call("/api/modules", ModuleLibraryAnswer),
  enableModules: (library: string) => call("/api/modules/library", ModuleLibraryAnswer, { library }),
  refreshModules: () => call("/api/modules/refresh", ModuleLibraryAnswer, {}),
  promote: (flow: string, node: string) => call("/api/modules/promote", z.object({ promotion: ModulePromotion }), { flow, node }),
  promotions: (flow: string) => call(`/api/modules/promotions?flow=${encodeURIComponent(flow)}`, z.object({ promotions: z.array(ModulePromotion) })),
  decideProposal: (ticket: number, index: number, accept: boolean) => call(`/api/flows/runs/${ticket}/proposals/${index}`, z.object({ proposal: FlowProposalCard }), { accept }),
};
export type FlowApi = typeof flowApi;
