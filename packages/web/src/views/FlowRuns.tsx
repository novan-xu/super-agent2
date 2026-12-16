import { text } from "@super-agent2/catalog";
import { type FlowApprovalDecision, type FlowNode, type FlowRun, type TicketState, ticketStates } from "@super-agent2/protocol";
import { useState } from "react";

export interface FlowRunsProps {
  readonly runs: readonly FlowRun[];
  readonly active: FlowRun | undefined;
  readonly selected: number | null;
  readonly selectedNodes: readonly FlowNode[] | undefined;
  readonly select: (ticket: number) => void;
  readonly decide: (run: FlowRun, decision: FlowApprovalDecision) => void;
  readonly resume: (run: FlowRun) => void;
  readonly busy: boolean;
}

function stateChip(state: string): string {
  return state === "stopped" ? "z-badge z-badge-variant-destructive-light" : state === "delivered" ? "z-badge z-badge-variant-primary-light" : "z-badge z-badge-variant-warning-light";
}

export function waitingApproval(run: FlowRun | undefined): boolean {
  return run?.approval !== null && run?.approval !== undefined && run.approval.decision === null && run.nodes[run.approval.node] === "waiting" && run.state === "working";
}

function Approval({ run, decide, busy }: { readonly run: FlowRun; readonly decide: FlowRunsProps["decide"]; readonly busy: boolean }) {
  const [comment, setComment] = useState("");
  const approval = run.approval!;
  return <section className="flows-approval" aria-label={text("flows.run.approvalTitle", { node: approval.title })}>
    <h3>{text("flows.run.approvalTitle", { node: approval.title })}</h3>
    <p className="flows-approval-summary">{approval.summary}</p>
    {approval.writeBacks === undefined ? null : approval.writeBacks.length === 0 ? <p>{text("flows.run.noWriteBack")}</p> : <div>
      <strong>{text("flows.run.writeBack")}</strong>
      <ul className="flows-approval-summary">{approval.writeBacks.map(({ target, size }) => <li key={target}>{text("flows.run.writeBackFile", { target, size: size.toLocaleString() })}</li>)}</ul>
    </div>}
    {approval.images.length === 0 ? null : <div className="flows-approval-images">
      {approval.images.map((image) => <img key={image.name} src={image.data} alt={image.name} />)}
    </div>}
    <label className="flows-field"><span className="muted">{text("flows.run.comment")}</span>
      <textarea className="ui-textarea" data-size="md" rows={2} name="approval-comment" value={comment} onChange={(event) => setComment(event.target.value)} />
    </label>
    <div className="card-actions">
      <button type="button" className="ui-button ui-button-variant-default ui-button-size-sm flows-approve" disabled={busy} onClick={() => decide(run, { approved: true })}>{text("flows.run.approve")}</button>
      <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-reject" disabled={busy}
        onClick={() => decide(run, { approved: false, ...(comment.trim() === "" ? {} : { comment: comment.trim() }) })}>{text("flows.run.reject")}</button>
    </div>
  </section>;
}

export function FlowRuns({ runs, active, selected, selectedNodes, select, decide, resume, busy }: FlowRunsProps) {
  return <section className="flows-runs" aria-label={text("flows.run.runs")}>
    <h3>{text("flows.run.runs")}</h3>
    {active !== undefined && waitingApproval(active) ? <Approval key={active.approval!.id} run={active} decide={decide} busy={busy} /> : null}
    {runs.length === 0 ? <p className="muted">{text("flows.run.none")}</p> : <ol>
      {runs.map((run) => <li key={run.ticket}>
        <button type="button" className="flows-run" data-state={run.state} aria-current={run.ticket === selected ? "true" : undefined} onClick={() => select(run.ticket)}>
          <span className="flows-revision-head">
            <strong>{run.reference}</strong>
            <span className={stateChip(run.state)}>{(ticketStates as readonly string[]).includes(run.state) ? text(`ticket.state.${run.state as TicketState}`) : run.state}</span>
            <span className="z-badge z-badge-variant-secondary">{text("flows.run.line", { revision: run.revision })}</span>
          </span>
          {run.approval?.decision === "approved" ? <span className="muted">{text("flows.run.decided.approved")}</span> : null}
          {run.approval?.decision === "rejected" ? <span className="muted">{text("flows.run.decided.rejected", { comment: run.approval.comment ?? "" })}</span> : null}
        </button>
        {run.ticket === selected && selectedNodes?.map((node) =>
          node.kind === "output" && node.destination.type === "lark" && run.notes[node.id]
            ? <p key={node.id}>{node.title} · {run.notes[node.id]}</p> : null)}
        {active && run.ticket === selected && run.ticket !== active.ticket && Object.keys(run.nodes).length > 0 ? <ul>
          {Object.entries(run.nodes).map(([id, state]) => <li key={id}>{selectedNodes?.find((node) => node.id === id)?.title ?? id} · {text(`flows.run.node.${state}`)}</li>)}
        </ul> : null}
        {run.resumable ? <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-resume" disabled={busy || active !== undefined} onClick={() => resume(run)}>{text("flows.run.resume")}</button> : null}
      </li>)}
    </ol>}
  </section>;
}
