import { text } from "@super-agent2/catalog";
import { type AdoptionCounts as Counts, type AdoptionDecision, chineseOf } from "@super-agent2/protocol";
import { useState } from "react";
import type { LogItem } from "../live/work.js";
import "../styles/views/adoption.css";

type AdoptionItem = Extract<LogItem, { readonly kind: "adoption" }>;

const units = ["B", "KB", "MB", "GB", "TB"] as const;

export function byteSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

export function AdoptionCounts({ counts, workstreams, sources = [] }: { readonly counts: Counts; readonly workstreams: readonly string[]; readonly sources?: readonly string[] }) {
  return <ul className="adoption-counts">
    <li>{text("adoption.counts.files", { files: counts.files, size: byteSize(counts.bytes) })}</li>
    <li>{text("adoption.counts.moves", { moved: counts.moved, unchanged: counts.unchanged })}</li>
    <li>{text("adoption.counts.rewrites", { replaced: counts.replaced, documents: counts.documents })}</li>
    <li>{text("adoption.counts.deletions", { deleted: counts.deleted, size: byteSize(counts.deletedBytes) })}</li>
    <li>{text("adoption.counts.workstreams", { names: workstreams.join("、") })}</li>
    {sources.length === 0 ? null : <li>{text("adoption.counts.sources", { names: sources.join("、") })}</li>}
  </ul>;
}

export function AdoptionCard({ item, live, decide }: {
  readonly item: AdoptionItem;
  readonly live: boolean;
  readonly decide: (plan: string, decision: AdoptionDecision) => Promise<boolean>;
}) {
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const { counts, plan } = item;
  const send = async (approved: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await decide(item.id, { approved, ...(approved || comment.trim() === "" ? {} : { comment: comment.trim() }) });
    } finally {
      setBusy(false);
    }
  };
  const rows = [
    ...plan.moves.map((move) => ({ key: `m:${move.from}`, from: move.from, to: move.to, action: text(move.from === move.to ? "adoption.keep" : "adoption.move") })),
    ...plan.replaced.map((entry) => ({ key: `r:${entry.from}`, from: entry.from, to: entry.into.join("、"), action: text("adoption.rewrite", { reason: entry.reason }) })),
    ...plan.deletions.map((entry) => ({ key: `d:${entry.path}`, from: entry.path, to: "", action: text("adoption.delete", { reason: entry.reason }) })),
  ];
  const state = item.decision === null ? (live ? "pending" : "closed") : item.decision;
  return <section className="adoption-card" data-state={state} aria-label={text("adoption.title")}>
    <header className="adoption-head">
      <h3>{text("adoption.title")}</h3>
      <span className={state === "approved" ? "z-badge z-badge-variant-primary-light" : state === "rejected" || state === "closed" ? "z-badge z-badge-variant-secondary" : "z-badge z-badge-variant-warning-light"}>{text(`adoption.state.${state}`)}</span>
    </header>
    <p className="adoption-summary">{chineseOf(plan.summary)}</p>
    <AdoptionCounts counts={counts} workstreams={plan.workstreams.map((workstream) => workstream.path)} sources={plan.sources.map((source) => source.name)} />
    {plan.deletions.length === 0 ? null : <div className="adoption-deletions">
      <strong>{text("adoption.deletions")}</strong>
      <ul>{plan.deletions.map((entry) => <li key={entry.path}><span className="mono">{entry.path}</span><span className="muted">{entry.reason}</span></li>)}</ul>
    </div>}
    <details className="adoption-table">
      <summary>{text("adoption.table", { count: rows.length })}</summary>
      <div className="adoption-table-scroll">
        <table>
          <thead><tr><th>{text("adoption.column.from")}</th><th>{text("adoption.column.to")}</th><th>{text("adoption.column.action")}</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.key}><td className="mono">{row.from}</td><td className="mono">{row.to}</td><td>{row.action}</td></tr>)}</tbody>
        </table>
      </div>
    </details>
    {plan.absolutePaths.length === 0 ? null : <p className="muted">{text("adoption.absolutePaths", { count: plan.absolutePaths.length })}</p>}
    {state !== "pending" ? item.comment === "" ? null : <p className="muted">{text("adoption.comment", { comment: item.comment })}</p> : <>
      <label className="flows-field"><span className="muted">{text("flows.run.comment")}</span>
        <textarea className="ui-textarea" data-size="md" rows={2} name="adoption-comment" value={comment} onChange={(event) => setComment(event.target.value)} />
      </label>
      <div className="card-actions">
        <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" disabled={busy} onClick={() => void send(false)}>{text("flows.run.reject")}</button>
        <button type="button" className="ui-button ui-button-variant-default ui-button-size-sm" disabled={busy} onClick={() => void send(true)}>{text("adoption.approve")}</button>
      </div>
    </>}
  </section>;
}
