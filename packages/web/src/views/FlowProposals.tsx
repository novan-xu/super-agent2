import { text } from "@super-agent2/catalog";
import { type DistilProposal, editLabel, type FlowProposalCard } from "@super-agent2/protocol";

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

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
      return `${proposal.rule}\ndeliver:${proposal.name} · ${proposal.command}\n${proposal.failure}`;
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
    case "deletion":
      return [
        text("flows.proposals.deletion", { files: proposal.files.length, size: size(proposal.files.reduce((sum, file) => sum + file.size, 0)), days: proposal.olderThanDays }),
        ...proposal.groups.map((group) => text("flows.proposals.deletionGroup", { folder: group.folder, files: group.files, size: size(group.bytes) })),
      ].join("\n");
  }
}

function Result({ card }: { readonly card: FlowProposalCard }) {
  if (card.state === "declined") return <span className="z-badge z-badge-variant-secondary">{text("flows.proposals.declined")}</span>;
  if (card.state !== "accepted") return null;
  return <>
    <span className="z-badge z-badge-variant-primary-light">{text("flows.proposals.accepted")}</span>
    {card.result?.reference === null || card.result?.reference === undefined ? null : <span className="muted">{text("flows.proposals.resultRun", { reference: card.result.reference })}</span>}
    {card.result?.revision === null || card.result?.revision === undefined ? null : <span className="muted">{text("flows.proposals.resultRevision", { revision: card.result.revision })}</span>}
  </>;
}

export function FlowProposals({ proposals, decide, busy }: FlowProposalsProps) {
  return <section className="flows-proposals" aria-label={text("flows.proposals.title")}>
    <h3>{text("flows.proposals.title")}</h3>
    {proposals.length === 0 ? <p className="muted">{text("flows.proposals.none")}</p> : <ol>
      {proposals.map((card) => <li key={`${card.ticket}-${card.index}`} className={`flows-proposal flows-proposal--${card.state}`}>
        <header className="flows-proposal-head">
          <span className="z-badge z-badge-variant-secondary">{text(`flows.proposals.kind.${card.proposal.kind}`)}</span>
          <strong>{card.proposal.title}</strong>
        </header>
        <pre className="flows-proposal-body">{body(card.proposal)}</pre>
        {card.proposal.kind === "deletion" ? <details className="flows-proposal-files">
          <summary>{text("flows.proposals.edits", { edits: card.edits.length })}</summary>
          <ul>{card.proposal.files.map((file) => <li key={file.path} className="muted">{file.path} · {size(file.size)} · {file.reason}</li>)}</ul>
        </details> : <>
          <p className="muted">{text("flows.proposals.evidence", { runs: card.proposal.evidence.runs.join("，") })}</p>
          {card.proposal.evidence.excerpts.length === 0 ? null : <ul className="flows-proposal-excerpts">
            {card.proposal.evidence.excerpts.map((excerpt, index) => <li key={index} className="muted">{excerpt}</li>)}
          </ul>}
          {card.edits.length === 0 ? null : <p className="muted">{text("flows.proposals.edits", { edits: card.edits.map(editLabel).join("；") })}</p>}
        </>}
        <div className="card-actions">
          {card.state === "pending" ? <>
            <button type="button" className="ui-button ui-button-variant-default ui-button-size-sm flows-proposal-accept" disabled={busy} onClick={() => decide(card, true)}>{text("flows.proposals.accept")}</button>
            <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm flows-proposal-decline" disabled={busy} onClick={() => decide(card, false)}>{text("flows.proposals.decline")}</button>
          </> : <Result card={card} />}
          <span className="muted">{text("flows.proposals.from", { reference: card.reference })}</span>
        </div>
      </li>)}
    </ol>}
  </section>;
}
