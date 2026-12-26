import {
  failureKey,
  firstFailureLine,
  FlowNodeEvent,
  flowUsesPen,
  flowUsesPhone,
  type FlowApprovalDecision,
  type FlowDefinition,
  type FlowNode,
  type ModuleBundle,
  flowApprovalText,
  flowWorkerMachines,
  openTicketStates,
  isOpenTicket,
  type FlowRun,
  type FlowRunApproval,
  FlowRunInputs,
  type FlowRunPlan,
  type FlowNodeState,
  type MachineStatus,
  ticketReference,
  type Ticket,
  WorkEvent,
  isBrainFlow,
  isLocalProjectId,
} from "@super-agent2/protocol";
import { text } from "@super-agent2/catalog";
import { z } from "zod";
import { createApprovals } from "./approvals.js";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import { FlowRefused, type Flows } from "./flows.js";
import { clip } from "./reports.js";
import type { TicketTurn } from "./ticket-versions.js";
import type { TicketService } from "./tickets.js";

const RunRow = z.object({ ticket: z.number().int(), flow: z.string(), revision: z.number().int(), inputs: z.string(), resume_of: z.number().int().nullable(), created_at: z.number().int() });
type RunRow = z.infer<typeof RunRow>;
const EventRow = z.object({ attempt: z.number().int(), event: z.string() });
const DecisionRow = z.object({ id: z.string(), approved: z.number().int(), comment: z.string().nullable() });

export const flowWorkEvents = `FROM ticket_work_events INDEXED BY ticket_work_events_for_flows
  WHERE ticket_id = ? AND json_extract(event, '$.kind') IN ('delivered', 'flow.approval', 'flow.artifacts', 'flow.node', 'flow.proposals')`;
export const listedRuns = 50;

export type FlowMessage = (ticket: number, text: string, turn?: TicketTurn) => { readonly ok: true } | { readonly ok: false; readonly reason: string };

interface FlowRunOptions {
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly flows: Flows;
  readonly tickets: TicketService;
  readonly machines: () => readonly MachineStatus[];
  readonly message: FlowMessage;
  readonly history?: ((flow: string) => string) | undefined;
  readonly modules?: ((definition: FlowDefinition) => ModuleBundle[]) | undefined;
  readonly outputPath?: ((project: string, workstream: string | undefined, path: string) => string | undefined) | undefined;
}

interface RunView {
  readonly nodes: Record<string, FlowNodeState>;
  readonly outputs: Record<string, Record<string, string>>;
  readonly notes: Record<string, string>;
  readonly artifacts: string | undefined;
  readonly approval: Omit<FlowRunApproval, "decision" | "comment"> | undefined;
}

export interface FlowRuns {
  start(flow: string, inputs: unknown, resumeOf?: number): Ticket;
  plan(ticket: number): FlowRunPlan | undefined;
  flowOf(ticket: number): string | undefined;
  list(flow: string): FlowRun[];
  run(ticket: number): FlowRun | undefined;
  decide(ticket: number, approval: string, decision: FlowApprovalDecision, turn?: TicketTurn): FlowRun;
  active(flow: string): boolean;
  outcome(ticket: number): FlowRunOutcome | undefined;
  failureNotice(ticket: number): string | null;
  endedDetail(ticket: Ticket): string | null;
}

export interface FlowRunOutcome {
  readonly reference: string;
  readonly state: string;
  readonly endedAt: number | null;
  readonly text: string | null;
  readonly outputs: Readonly<Record<string, string>>;
}

const DeliveredText = z.object({ text: z.string().nullable() });

const stepKinds: readonly FlowNode["kind"][] = ["agent", "script", "check", "approval", "module"];
const endedReasonCharacters = 2000;
const endedStepCharacters = 500;

export function createFlowRuns({ database, clock, flows, tickets, machines, message, history, modules, outputPath = (_project, _workstream, path) => path }: FlowRunOptions): FlowRuns {
  const { connection } = database;
  const approvals = createApprovals(database);
  const insert = connection.prepare("INSERT INTO flow_runs (ticket, flow, revision, inputs, resume_of, created_at) VALUES (?, ?, ?, ?, ?, ?)");
  const selectRun = connection.prepare("SELECT * FROM flow_runs WHERE ticket = ?");
  const activeRows = `FROM flow_runs r JOIN tickets t ON t.id = r.ticket
    WHERE r.flow = ? AND t.state IN (${openTicketStates.map(() => "?").join(", ")})`;
  const selectActive = connection.prepare(`SELECT t.code, t.code_date AS codeDate ${activeRows} ORDER BY r.created_at DESC, r.ticket DESC LIMIT 1`);
  const selectRuns = connection.prepare(`SELECT * FROM (SELECT * FROM flow_runs WHERE flow = ? ORDER BY created_at DESC, ticket DESC LIMIT ${listedRuns})
    UNION SELECT r.* ${activeRows} ORDER BY created_at DESC, ticket DESC`);
  const activeTicket = (flow: string) => selectActive.get(flow, ...openTicketStates);
  const resumedBy = connection.prepare("SELECT ticket FROM flow_runs WHERE resume_of = ? LIMIT 1");
  const selectEvents = connection.prepare(`SELECT attempt, event ${flowWorkEvents} AND json_extract(event, '$.kind') <> 'delivered' ORDER BY attempt, seq`);
  const selectDelivered = connection.prepare(`SELECT event ${flowWorkEvents} AND json_extract(event, '$.kind') = 'delivered' ORDER BY attempt DESC, seq DESC LIMIT 1`);
  const lastFailure = connection.prepare(`SELECT event ${flowWorkEvents} AND attempt = ?
    AND json_extract(event, '$.kind') = 'flow.node' AND json_extract(event, '$.state') = 'failed' ORDER BY seq DESC LIMIT 1`);
  const previousRun = connection.prepare("SELECT failure_key, failure_count FROM flow_runs WHERE flow = ? AND ticket < ? ORDER BY ticket DESC LIMIT 1");
  const recordFailure = connection.prepare("UPDATE flow_runs SET failure_key = ?, failure_count = ? WHERE ticket = ?");
  const failureNotice = (ticket: number) => {
    const count = selectRun.get(ticket)?.["failure_count"];
    if (typeof count !== "number" || count < 1) return null;
    return text("flows.run.failureCount", { count }) + (count >= 3 ? text("flows.run.repairSuggestion") : "");
  };
  const selectDecision = connection.prepare("SELECT id, approved, comment FROM flow_approvals WHERE id = ?");
  const insertDecision = connection.prepare("INSERT INTO flow_approvals (id, ticket, approved, comment, decided_at) VALUES (?, ?, ?, ?, ?)");

  const rowOf = (ticket: number): RunRow | undefined => RunRow.optional().parse(selectRun.get(ticket));
  const knownStates = new Map<number, Ticket["state"]>();
  tickets.subscribe((ticket) => {
    if (ticket.directDelivery !== "transfer" || knownStates.get(ticket.id) === ticket.state) return;
    const row = rowOf(ticket.id);
    if (row === undefined) return;
    if (isOpenTicket(ticket.state)) knownStates.set(ticket.id, ticket.state);
    else knownStates.delete(ticket.id);
    flows.announce(row.flow);
  });
  const eventsOf = (ticket: number) => selectEvents.all(ticket).flatMap((raw) => {
    const row = EventRow.parse(raw);
    const parsed = WorkEvent.safeParse(JSON.parse(row.event));
    return parsed.success ? [parsed.data] : [];
  });

  const viewOf = (ticket: number): RunView => {
    const nodes: Record<string, FlowNodeState> = {};
    const outputs: RunView["outputs"] = Object.create(null);
    const notes: Record<string, string> = {};
    let artifacts: string | undefined;
    let approval: RunView["approval"];
    for (const event of eventsOf(ticket)) {
      if (event.kind === "flow.node") {
        nodes[event.node] = event.state;
        if (event.outputs === undefined) delete outputs[event.node];
        else outputs[event.node] = event.outputs;
        if (event.note === undefined) delete notes[event.node];
        else notes[event.node] = event.note;
      } else if (event.kind === "flow.artifacts") {
        artifacts = event.folder;
      } else if (event.kind === "flow.approval") {
        approval = { id: event.id, node: event.node, title: event.title, summary: event.summary, images: event.images, ...(event.writeBacks === undefined ? {} : { writeBacks: event.writeBacks }) };
      }
    }
    return { nodes, notes, outputs, artifacts, approval };
  };

  const chain = (row: RunRow): RunRow[] => {
    const rows: RunRow[] = [];
    const seen = new Set<number>();
    for (let current: RunRow | undefined = row; current !== undefined && !seen.has(current.ticket); current = current.resume_of === null ? undefined : rowOf(current.resume_of)) {
      seen.add(current.ticket);
      rows.unshift(current);
    }
    return rows;
  };

  const runOf = (row: RunRow): FlowRun | undefined => {
    const ticket = tickets.get(row.ticket);
    if (ticket === undefined) return undefined;
    const view = viewOf(row.ticket);
    let approval: FlowRunApproval | null = null;
    if (view.approval !== undefined) {
      const decision = DecisionRow.optional().parse(selectDecision.get(view.approval.id));
      if (decision !== undefined || approvals.latest(row.ticket) !== undefined) {
        approval = { ...view.approval, decision: decision === undefined ? null : decision.approved === 1 ? "approved" : "rejected", comment: decision?.comment ?? null };
      }
    }
    return {
      ticket: row.ticket,
      reference: ticketReference(ticket),
      flow: row.flow,
      revision: row.revision,
      state: ticket.state,
      createdAt: row.created_at,
      resumeOf: row.resume_of,
      nodes: view.nodes,
      notes: view.notes,
      ...(Object.keys(view.outputs).length ? { outputs: view.outputs } : {}),
      approval,
      resumable: ticket.state === "stopped" && resumedBy.get(row.ticket) === undefined,
    };
  };

  return {
    start: (flow, given, resumeOf) => tickets.change((writes) => {
      const active = activeTicket(flow);
      if (active !== undefined) {
        const reference = ticketReference(z.object({ code: z.string(), codeDate: z.string() }).parse(active));
        throw new FlowRefused(`Run ${reference} is already active for this flow.`, "conflict");
      }
      const detail = flows.get(flow);
      if (detail === undefined) throw new FlowRefused("This flow does not exist.", "not_found");
      if (detail.sync?.unknownProject) throw new FlowRefused(`Project ${detail.project} is not registered on this installation.`, "conflict");
      const previous = resumeOf === undefined ? undefined : rowOf(resumeOf);
      if (resumeOf !== undefined) {
        const run = previous === undefined ? undefined : runOf(previous);
        if (previous === undefined || previous.flow !== flow || run === undefined) throw new FlowRefused("There is no run to resume.", "not_found");
        if (!run.resumable) throw new FlowRefused("Only a stopped run that was not resumed yet can be resumed.", "conflict");
      }
      const revision = previous?.revision ?? detail.confirmedRevision;
      if (revision === null) throw new FlowRefused("Confirm a revision of the flow before running it.", "conflict");
      const selected = flows.revision(flow, revision);
      if (selected === undefined) throw new FlowRefused("The revision to run is missing.", "not_found");
      const problems = selected.origin === "peer" ? selected.problems : selected.problems.filter((item) => item.rule === "worker-machines");
      if (problems.length > 0) throw new FlowRefused(problems.map((item) => item.message).join(" "), "invalid", problems);
      const definition = selected.definition;
      if (isBrainFlow(definition.graph)) throw new FlowRefused("A flow whose step the brain runs starts only from its trigger.", "conflict");
      const [requiredMachine] = flowWorkerMachines(definition.graph);
      const machine = requiredMachine === undefined ? undefined : machines().find((entry) => entry.name === requiredMachine);
      const system = machine?.report?.platform ?? machine?.system;
      const platform = system === "darwin" || system === "macos" ? "macos" : system === "win32" || system === "windows" ? "windows" : "any";
      const parsed = FlowRunInputs.safeParse(previous === undefined ? given ?? {} : JSON.parse(previous.inputs));
      if (!parsed.success) throw new FlowRefused("The run's inputs are not valid.", "invalid");
      const missing = definition.graph.nodes.filter((node) => node.kind === "input" && node.source.type === "owner" && (parsed.data[node.id] ?? "").trim() === "");
      if (missing.length > 0) {
        throw new FlowRefused(`Give the text for ${missing.map((node) => node.id).join(", ")} to start the run.`, "invalid", missing.map((node) => ({ rule: "missing-input", node: node.id, message: `Input ${node.id} needs the owner's text.` })));
      }
      const inputs = { ...parsed.data };
      for (const node of definition.graph.nodes) {
        if (previous === undefined && node.kind === "input" && node.source.type === "flow-history") inputs[node.id] = history?.(flow) ?? "{}";
      }
      const topic = flows.topicOf(flow, (candidate) => writes.activateFlowTopic(candidate, detail.project ?? undefined));
      const bundles = modules?.(definition) ?? [];
      const id = writes.open({
        form: "task", directDelivery: "transfer", repository: null, ...(detail.project === null ? {} : { project: detail.project }),
        ...(detail.project !== null && isLocalProjectId(detail.project) && definition.workstream !== undefined ? { workstream: definition.workstream } : {}), issues: [],
        title: { en: `Run of the flow ${definition.title}`, zh: `运行流程：${definition.title}` },
        summary: { en: `Revision ${revision} of the flow ${definition.title}`, zh: `流程 ${definition.title} 的修订 ${revision}` },
        kind: "operation", conversation: topic, requiredMachine,
        task: { phone: flowUsesPhone(definition, inputs, bundles), pen: flowUsesPen(definition, inputs, bundles), task: `Run revision ${revision} of the flow ${JSON.stringify(definition.title)} as the runner directs, one step at a time.`, materials: [] },
      });
      writes.state(id, { kind: "operation", difficulty: "standard", difficultyReason: { en: "A flow run the owner started.", zh: "主人启动的流程运行。" }, platform });
      insert.run(id, flow, revision, JSON.stringify(inputs), resumeOf ?? null, clock.now());
      writes.move(id, "waiting");
      const stored = writes.get(id);
      if (stored === undefined) throw new FlowRefused("The run could not be read after starting.", "conflict");
      return stored;
    }),
    plan: (ticket) => {
      const row = rowOf(ticket);
      const detail = row === undefined ? undefined : flows.get(row.flow);
      const definition = row === undefined ? undefined : flows.revision(row.flow, row.revision)?.definition;
      if (row === undefined || detail === undefined || definition === undefined) return undefined;
      const states: Record<string, FlowNodeState> = {};
      let artifactsFrom: string | undefined;
      for (const earlier of chain(row)) {
        const view = viewOf(earlier.ticket);
        Object.assign(states, view.nodes);
        if (earlier.ticket !== ticket && view.artifacts !== undefined) artifactsFrom = view.artifacts;
      }
      return {
        flow: row.flow, revision: row.revision, project: detail.project, definition,
        inputs: FlowRunInputs.parse(JSON.parse(row.inputs)),
        completed: Object.entries(states).filter(([, state]) => state === "done").map(([node]) => node),
        ...(artifactsFrom === undefined ? {} : { artifactsFrom }),
        modules: modules?.(definition) ?? [],
      };
    },
    flowOf: (ticket) => rowOf(ticket)?.flow,
    failureNotice,
    endedDetail: (ticket) => {
      const row = rowOf(ticket.id);
      const definition = row === undefined ? undefined : flows.revision(row.flow, row.revision)?.definition;
      if (row === undefined || definition === undefined) return null;
      const states: Record<string, FlowNodeState> = {};
      const notes: Record<string, string> = {};
      for (const earlier of chain(row)) {
        const view = viewOf(earlier.ticket);
        Object.assign(states, view.nodes);
        Object.assign(notes, view.notes);
      }
      const done = definition.graph.nodes.filter((node) => stepKinds.includes(node.kind) && states[node.id] === "done")
        .map((node) => notes[node.id] === undefined ? node.id : `${node.id}: ${notes[node.id]!.slice(0, endedStepCharacters)}`);
      const reason = ticket.work?.state === "failed" ? ticket.work.reason : null;
      const failed = ticket.work?.state === "failed" ? lastFailure.get(ticket.id, ticket.work.attempt) : undefined;
      if (failed !== undefined) {
        const event = FlowNodeEvent.parse(JSON.parse(z.string().parse(failed["event"])));
        const key = failureKey(event.node, firstFailureLine([event.note ?? "", reason ?? ""]));
        const previous = previousRun.get(row.flow, ticket.id);
        const count = previous?.["failure_key"] === key ? Number(previous["failure_count"]) + 1 : 1;
        recordFailure.run(key, count, ticket.id);
      }
      const notice = failureNotice(ticket.id);
      const lines = [
        ...(notice === null ? [] : [notice]),
        ...(reason === null ? [] : [text("flows.run.endedReason", { reason: clip(reason, endedReasonCharacters) })]),
        ...(done.length === 0 ? [] : [text("flows.run.endedSteps"), ...done]),
      ];
      return lines.length === 0 ? null : lines.join("\n");
    },
    outcome: (ticket) => {
      const row = rowOf(ticket);
      const found = row === undefined ? undefined : tickets.get(ticket);
      const definition = row === undefined ? undefined : flows.revision(row.flow, row.revision)?.definition;
      if (row === undefined || found === undefined || definition === undefined) return undefined;
      const delivered = EventRow.pick({ event: true }).optional().parse(selectDelivered.get(ticket));
      const text = delivered === undefined ? null : DeliveredText.safeParse(JSON.parse(delivered.event)).data?.text ?? null;
      const project = found.project;
      const outputs = Object.fromEntries(definition.graph.nodes.flatMap((node) => {
        if (node.kind !== "output" || node.destination.type !== "project-path") return [];
        const { path } = node.destination;
        const placed = project !== undefined && isLocalProjectId(project) ? outputPath(project, definition.workstream, path) : path;
        return placed === undefined ? [] : [[node.id, placed]];
      }));
      return { reference: ticketReference(found), state: found.state, endedAt: found.endedAt, text, outputs };
    },
    list: (flow) => selectRuns.all(flow, flow, ...openTicketStates).flatMap((raw) => {
      const run = runOf(RunRow.parse(raw));
      return run === undefined ? [] : [run];
    }),
    run: (ticket) => {
      const row = rowOf(ticket);
      return row === undefined ? undefined : runOf(row);
    },
    active: (flow) => activeTicket(flow) !== undefined,
    decide: (ticket, approval, decision, turn) => {
      const row = rowOf(ticket);
      const run = row === undefined ? undefined : runOf(row);
      if (run === undefined) throw new FlowRefused("There is no such run.", "not_found");
      if (run.state !== "working" || approvals.pending(ticket)?.id !== approval) throw new FlowRefused("This approval is no longer waiting.", "conflict");
      const sent = message(ticket, flowApprovalText(approval, decision), turn);
      if (!sent.ok) throw new FlowRefused(sent.reason, "conflict");
      insertDecision.run(approval, ticket, decision.approved ? 1 : 0, decision.comment ?? null, clock.now());
      flows.announce(run.flow);
      tickets.announce([ticket]);
      return runOf(row!)!;
    },
  };
}
