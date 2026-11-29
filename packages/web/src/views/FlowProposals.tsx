import { text } from "@super-agent2/catalog";
import { type DistilProposal, editLabel, type FlowProposalCard } from "@super-agent2/protocol";

export interface FlowProposalsProps {
  readonly proposals: readonly FlowProposalCard[];
  readonly decide: (card: FlowProposalCard, accept: boolean) => void;
  readonly busy: boolean;
}

function body(proposal: DistilProposal): string {
  switch (proposal.kind) {
    case "status":
      return proposal.content;
    case "decision":
      return proposal.record;
    case "check":
      return `${proposal.rule}\nverify:${proposal.name} · ${proposal.command}\n${proposal.failure}`;
    case "script":
      return `${proposal.description}\n${proposal.path}`;
    case "flow-edit": {
      const patch = proposal.patch;
      const parts = [
        ...(patch.addNodes ?? []).map((node) => `+ ${node.id} ${node.title}`),
        ...(patch.replaceNodes ?? []).map((node) => `~ ${node.id} ${node.title}`),
        ...(patch.removeNodes ?? []).map((id) => `− ${id}`),
        ...(patch.addEdges ?? []).map((edge) => `+ ${edge.from.node}.${edge.from.port} → ${edge.to.node}.${edge.to.port}`),
        ...(patch.removeEdges ?? []).map((edge) => `− ${edge.from.node}.${edge.from.port} → ${edge.to.node}.${edge.to.port}`),
      ];
      return parts.join("\n");
    }
  }
}

function Result({ card }: { readonly card: FlowProposalCard }) {
  if (card.state === "declined") return <span className="chip">{text("flows.proposals.declined")}</span>;
  if (card.state !== "accepted") return null;
  return <>
    <span className="chip chip--accent">{text("flows.proposals.accepted")}</span>
    {card.result?.reference === null || card.result?.reference === undefined ? null : <span className="muted">{text("flows.proposals.resultRun", { reference: card.result.reference })}</span>}
    {card.result?.revision === null || card.result?.revision === undefined ? null : <span className="muted">{text("flows.proposals.resultRevision", { revision: card.result.revision })}</span>}
  </>;
}

export function FlowProposals({ proposals, decide, busy }: FlowProposalsProps) {
  return <section className="flows-proposals" aria-label={text("flows.proposals.title")}>
    <h3>{text("flows.proposals.title")}</h3>
    {proposals.length === 0 ? <p className="muted">{text("flows.proposals.none")}</p> : <ol>
      {proposals.map((card) => <li key={`${card.ticket}-${card.index}`} className={`flows-proposal flows-proposal--${card.state}`}>
        <div className="flows-revision-head">
          <span className="chip">{text(`flows.proposals.kind.${card.proposal.kind}`)}</span>
          <strong className="od-truncate">{card.proposal.title}</strong>
        </div>
        <pre className="flows-proposal-body">{body(card.proposal)}</pre>
        <p className="muted">{text("flows.proposals.evidence", { runs: card.proposal.evidence.runs.join("，") })}</p>
        {card.proposal.evidence.excerpts.length === 0 ? null : <ul className="flows-proposal-excerpts">
          {card.proposal.evidence.excerpts.map((excerpt, index) => <li key={index} className="muted">{excerpt}</li>)}
        </ul>}
        {card.edits.length === 0 ? null : <p className="muted">{text("flows.proposals.edits", { edits: card.edits.map(editLabel).join("；") })}</p>}
        <div className="card-actions">
          {card.state === "pending" ? <>
            <button type="button" className="btn btn-sm btn-primary flows-proposal-accept" disabled={busy} onClick={() => decide(card, true)}>{text("flows.proposals.accept")}</button>
            <button type="button" className="btn btn-sm flows-proposal-decline" disabled={busy} onClick={() => decide(card, false)}>{text("flows.proposals.decline")}</button>
          </> : <Result card={card} />}
          <span className="muted">{text("flows.proposals.from", { reference: card.reference })}</span>
        </div>
      </li>)}
    </ol>}
  </section>;
}
