import {
  applyFlowPatch,
  boundHistory,
  type DistilHistory,
  type DistilHistoryApproval,
  type DistilHistoryFailure,
  type DistilProposal,
  editLabel,
  failureKey,
  firstFailureLine,
  type FlowDefinition,
  type FlowProposalCard,
  FlowProposalsEvent,
  FlowNodeEvent,
  isLocalProjectId,
  ProjectEdit,
  projectEditsOf,
  type Ticket,
  ticketReference,
} from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import type { FlowRuns } from "./flow-runs.js";
import { FlowRefused, type Flows } from "./flows.js";
import type { TicketService } from "./tickets.js";

const EventRow = z.object({ event: z.string() });
const DecisionRow = z.object({
  position: z.number().int(), accepted: z.number().int(), decided_at: z.number().int(),
  result_ticket: z.number().int().nullable(), result_flow: z.string().nullable(), result_revision: z.number().int().nullable(),
});
const EditsRow = z.object({ edits: z.string() });

interface FlowProposalOptions {
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly flows: Flows;
  readonly runs: FlowRuns;
  readonly tickets: TicketService;
}

export interface FlowProposals {
  list(flow: string): FlowProposalCard[];
  decide(ticket: number, index: number, accept: boolean): FlowProposalCard;
  edits(ticket: number): ProjectEdit[] | undefined;
  history(flow: string): string;
}

export function isDistilFlow(definition: FlowDefinition): boolean {
  return definition.graph.nodes.some((node) => node.kind === "output" && node.destination.type === "proposals");
}

function applyTask(proposal: DistilProposal, edits: readonly ProjectEdit[], flow: string, reference: string): string {
  return [
    `The owner accepted the proposal ${JSON.stringify(proposal.title)} of the consolidation flow ${JSON.stringify(flow)}, from its run ${reference}.`,
    "Before you started, the runner applied its edits to the project; edits of paths a run may not change were committed as the owner's changes before the run:",
    ...edits.map((edit) => `- ${editLabel(edit)}`),
    "Read the edited files and run the project's check command from .superagent2/check.json.",
    ...(edits.some((edit) => edit.mode !== "verify" && /(^|\/)docs\/status\.md$/.test(edit.path)) ? [] : ["Add one line to the status document of the work, docs/status.md, that records the accepted proposal."]),
    "Leave the applied edits as they are; if they make a check fail, explain why in your report instead of changing them.",
  ].join("\n");
}

export function createFlowProposals({ database, clock, flows, runs, tickets }: FlowProposalOptions): FlowProposals {
  const { connection } = database;
  const selectProposals = connection.prepare("SELECT event FROM ticket_work_events WHERE ticket_id = ? AND json_extract(event, '$.kind') = 'flow.proposals' ORDER BY attempt DESC, seq DESC LIMIT 1");
  const selectFailures = connection.prepare("SELECT event FROM ticket_work_events WHERE ticket_id = ? AND json_extract(event, '$.kind') = 'flow.node' AND json_extract(event, '$.state') = 'failed' ORDER BY attempt, seq");
  const selectDecisions = connection.prepare("SELECT * FROM flow_proposal_decisions WHERE ticket = ? ORDER BY position");
  const insertDecision = connection.prepare("INSERT INTO flow_proposal_decisions (ticket, position, accepted, decided_at, result_ticket, result_flow, result_revision) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const insertEdits = connection.prepare("INSERT INTO ticket_project_edits (ticket_id, edits) VALUES (?, ?)");
  const selectEdits = connection.prepare("SELECT edits FROM ticket_project_edits WHERE ticket_id = ?");

  const proposalsOf = (ticket: number): { readonly proposals: DistilProposal[]; readonly workstream: string | null } => {
    const row = EventRow.optional().parse(selectProposals.get(ticket));
    if (row === undefined) return { proposals: [], workstream: null };
    const parsed = FlowProposalsEvent.safeParse(JSON.parse(row.event));
    return parsed.success ? { proposals: parsed.data.proposals, workstream: parsed.data.workstream ?? null } : { proposals: [], workstream: null };
  };
  const referenceOf = (ticket: number | null) => {
    const found = ticket === null ? undefined : tickets.get(ticket);
    return found === undefined ? null : ticketReference(found);
  };
  const cardsOf = (ticket: number, reference: string): FlowProposalCard[] => {
    const decisions = new Map(selectDecisions.all(ticket).map((raw) => {
      const row = DecisionRow.parse(raw);
      return [row.position, row];
    }));
    const { proposals, workstream } = proposalsOf(ticket);
    return proposals.map((proposal, index) => {
      const decision = decisions.get(index);
      return {
        ticket, reference, index, proposal, edits: projectEditsOf(proposal, workstream) ?? [],
        state: decision === undefined ? "pending" : decision.accepted === 1 ? "accepted" : "declined",
        decidedAt: decision?.decided_at ?? null,
        result: decision === undefined || decision.accepted === 0 ? null : {
          ticket: decision.result_ticket, reference: referenceOf(decision.result_ticket), flow: decision.result_flow, revision: decision.result_revision,
        },
      };
    });
  };
  const deliveredRuns = (flow: string) => runs.list(flow).filter((run) => run.state === "delivered");

  const history = (flow: string): DistilHistory => {
    const detail = flows.get(flow);
    if (detail === undefined) throw new FlowRefused("This flow does not exist.", "not_found");
    const earlier = deliveredRuns(flow);
    const since = earlier.length === 0 ? null : Math.max(...earlier.map((run) => run.createdAt));
    const approvals: DistilHistoryApproval[] = [];
    const failures: DistilHistoryFailure[] = [];
    const listed = flows.list(detail.project);
    const summaries = listed.map((item) => {
      const definition = flows.revision(item.id, item.confirmedRevision ?? item.latestRevision)?.definition;
      return { item, definition };
    });
    for (const { item, definition } of summaries) {
      if (definition === undefined || isDistilFlow(definition)) continue;
      for (const run of [...runs.list(item.id)].reverse()) {
        if (since !== null && run.createdAt <= since) continue;
        if (run.approval !== null && run.approval.decision !== null) {
          approvals.push({ flow: item.id, run: run.reference, node: run.approval.node, title: run.approval.title, decision: run.approval.decision, comment: run.approval.comment ?? "" });
        }
        const checks = new Set((flows.revision(item.id, run.revision)?.definition ?? definition).graph.nodes.filter((node) => node.kind === "check").map((node) => node.id));
        const seen = new Set<string>();
        for (const raw of selectFailures.all(run.ticket)) {
          const event = FlowNodeEvent.safeParse(JSON.parse(EventRow.parse(raw).event));
          if (!event.success || !checks.has(event.data.node)) continue;
          const check = `${item.title}/${event.data.node}`.slice(0, 120);
          const line = firstFailureLine([event.data.note ?? ""]);
          const key = failureKey(check, line);
          if (seen.has(key)) continue;
          seen.add(key);
          failures.push({ flow: item.id, run: run.reference, failure: { check, key, line } });
        }
      }
    }
    return boundHistory({
      project: detail.project ?? "",
      since,
      flows: summaries.flatMap(({ item, definition }) => definition === undefined ? [] : [{
        id: item.id, title: item.title, confirmedRevision: item.confirmedRevision, latestRevision: item.latestRevision,
        nodes: definition.graph.nodes.map((node) => ({ id: node.id, kind: node.kind, title: node.title })),
      }]),
      approvals,
      failures,
    });
  };

  return {
    list: (flow) => deliveredRuns(flow).flatMap((run) => cardsOf(run.ticket, run.reference)),
    edits: (ticket) => {
      const row = EditsRow.optional().parse(selectEdits.get(ticket));
      return row === undefined ? undefined : z.array(ProjectEdit).parse(JSON.parse(row.edits));
    },
    history: (flow) => JSON.stringify(history(flow)),
    decide: (ticket, index, accept) => {
      const run = runs.run(ticket);
      if (run === undefined || run.state !== "delivered") throw new FlowRefused("There is no finished run with proposals.", "not_found");
      const detail = flows.get(run.flow);
      if (detail === undefined) throw new FlowRefused("This flow does not exist.", "not_found");
      const card = cardsOf(ticket, run.reference)[index];
      if (card === undefined) throw new FlowRefused("This proposal does not exist.", "not_found");
      if (card.state !== "pending") throw new FlowRefused(`This proposal was ${card.state} already.`, "conflict");
      const proposal = card.proposal;
      const now = clock.now();
      if (!accept) {
        insertDecision.run(ticket, index, 0, now, null, null, null);
      } else if (proposal.kind === "flow-edit") {
        const target = flows.get(proposal.flow);
        if (target === undefined || (target.project ?? "").toLowerCase() !== (detail.project ?? "").toLowerCase()) throw new FlowRefused("The flow this proposal edits is not in this project any more.", "not_found");
        const definition = flows.revision(target.id, target.latestRevision)?.definition;
        if (definition === undefined) throw new FlowRefused("The flow's latest revision is missing.", "not_found");
        const patched = applyFlowPatch(definition, proposal.patch);
        if (!patched.ok) throw new FlowRefused(`The edit no longer applies to the flow: ${patched.problems.map((problem) => problem.message).join(" ")}`, "invalid", patched.problems);
        const result = flows.propose(target.id, patched.definition, "distillation", target.latestRevision);
        insertDecision.run(ticket, index, 1, now, null, target.id, result.revision);
      } else {
        const project = detail.project;
        if (project === null || !isLocalProjectId(project)) throw new FlowRefused("Document proposals apply only to a local project.", "conflict");
        if (detail.topic === null) throw new FlowRefused("The flow has no topic.", "conflict");
        const topic = detail.topic;
        const edits = card.edits;
        tickets.change((writes) => {
          const workstream = tickets.get(ticket)?.workstream;
          const id = writes.open({
            form: "task", light: "transfer", repository: null, project, ...(workstream === undefined ? {} : { workstream }), issues: [],
            title: { en: `Apply the consolidation proposal: ${proposal.title}`.slice(0, 200), zh: `应用整理提案：${proposal.title}`.slice(0, 200) },
            summary: { en: `A proposal of ${run.reference} that the owner accepted`, zh: `主人接受的 ${run.reference} 的提案` },
            kind: "operation", conversation: topic,
            task: { task: applyTask(proposal, edits, detail.title, run.reference), materials: [] },
          });
          writes.state(id, { kind: "operation", difficulty: "standard", difficultyReason: { en: "A consolidation proposal the owner accepted.", zh: "主人接受的整理提案。" }, platform: "any" });
          insertEdits.run(id, JSON.stringify(edits));
          insertDecision.run(ticket, index, 1, now, id, null, null);
          writes.move(id, "waiting");
          const stored: Ticket | undefined = writes.get(id);
          if (stored === undefined) throw new FlowRefused("The run could not be read after starting.", "conflict");
          return stored;
        });
      }
      flows.announce(run.flow);
      return cardsOf(ticket, run.reference)[index]!;
    },
  };
}
