import { text } from "@super-agent2/catalog";
import { chineseOf, type BoardUpdate, type Ticket, type StartCard as StartData, unmetWaits, waitingBatch } from "@super-agent2/protocol";
import { ticketFilePath } from "../hub/api.js";
import type { CanvasChain } from "../live/canvas.js";
import { kindKey, phaseLooks, ticketPhase, whereOf } from "../live/phase.js";
import { followLink } from "../parts/Shell.js";
import { engineName, TicketCodeLabel } from "./TicketParts.js";

export function Files({ ticket, work }: { ticket: Ticket; work: BoardUpdate["work"][number] | undefined }) {
  return work?.files.map((name) => <a key={name} className="board-file" href={ticketFilePath(ticket.id, name)} download={name}>{name}</a>);
}

export function BoardWork({ queueNotes, work, chains, starts, selected, select, openStart, ticketHref, openLinked }: {
  readonly queueNotes: ReadonlyMap<number, string>;
  readonly work: BoardUpdate["work"] | undefined;
  readonly chains: readonly CanvasChain[]; readonly starts: ReadonlyMap<number, StartData>;
  readonly selected: number | undefined; readonly select: (ticket: Ticket) => void;
  readonly openStart: (card: StartData, element: HTMLElement) => void; readonly ticketHref: (id: number) => string; readonly openLinked?: ((id: number) => void) | undefined;
}) {
  const related = new Map(chains.flat().map((node) => [node.ticket.id, node.ticket]));
  return <div className="wb-grid">
    {chains.map((rows) => <div className={`wb-chain${rows.length > 1 ? " wb-chain--linked" : ""}`} key={rows[0]!.ticket.id}>
    {rows.map((node) => {
      const info = work?.find((item) => item.id === node.ticket.id);
      const ticket = node.ticket, start = starts.get(ticket.id), phase = ticketPhase(ticket);
      const where = whereOf(ticket);
      const queueNote = queueNotes.get(ticket.id);
      const state = ticket.stuck?.from ?? ticket.state;
      const phaseIndex = state === "pending" || state === "waiting" ? 0
        : state === "merged" || state === "delivered" || ticket.verification?.waiting === "finishing" || ticket.verification?.waiting === "mergeable" ? 3
          : state === "verifying" ? 2 : 1;
      const waits = unmetWaits(ticket, related).filter((wait) => node.after.includes(wait.ticket) || node.missing.includes(wait.ticket));
      const codeOf = (id: number) => (related.get(id)?.code ?? (id === ticket.repairs ? ticket.repairsReference?.split("-")[0] : id === ticket.repairedBy ? ticket.repairedByReference?.split("-")[0] : undefined) ?? waits.find((wait) => wait.ticket === id)?.reference?.split("-")[0] ?? "?").toUpperCase();
      return <div className="wb-slot" key={ticket.id} data-ticket={ticket.id}>
        <button type="button" className={`wb-card${start === undefined ? "" : " wb-card--pending"}${node.reference ? " wb-card--reference" : ""}`} aria-label={`${chineseOf(ticket.title)} ${ticket.code.toUpperCase()}`} data-selected={selected === ticket.id} aria-pressed={selected === ticket.id} onClick={(event) => start !== undefined && !node.reference ? openStart(start, event.currentTarget) : select(ticket)}>
          <span className="wb-card-id"><TicketCodeLabel code={ticket.code} />{text(kindKey(ticket))}{ticket.form === "task" && <span className="board-tag">{text("board.noncode")}</span>}{ticket.scheduleRun === undefined ? null : <span className="z-badge z-badge-variant-secondary schedule-chip">{text("schedule.ticket")}</span>}</span>
          <span className="wb-card-title">{chineseOf(ticket.title)}</span>
          {info?.update && <span className="board-cut" title={info.update}>{info.update}</span>}
          <span className="wb-card-meta"><span className={`dot dot--${phaseLooks[phase].tone}`} />{[
            phase === "waiting" ? text("workbench.queued") : text(`ticket.phase.${phase}`), where?.machine ?? ticket.machine ?? ticket.ownerChoice.machine ?? ticket.requiredMachine ?? ticket.brainMachine?.name ?? null, engineName(where?.engine ?? ticket.engine ?? ticket.enginePin ?? null),
          ].filter(Boolean).join(" · ")}</span>
          <span className="wb-phases" data-tone={phaseLooks[phase].tone} role="img" aria-label={text(`workbench.phase.${start === undefined ? phaseIndex : 0}`)}>
            {[0, 1, 2, 3].map((step) => <i key={step} className={start === undefined && step <= phaseIndex ? "is-active" : ""} />)}
          </span>
        </button>
        <Files ticket={ticket} work={info} />
        {([["ticket.repairs", ticket.repairs], ["ticket.repairedBy", ticket.repairedBy]] as const).map(([label, id]) =>
          id == null ? null : <a className="wb-after wb-repair" key={label} href={ticketHref(id)}
            onClick={(event) => { if (openLinked !== undefined) followLink(event, () => openLinked(id)); }}>{text(label, { ticket: codeOf(id) === "?" ? `#${id}` : codeOf(id) })}</a>)}
        {node.after.length === 0 ? null : <span className="sr-only">{text("workbench.follows", { tickets: node.after.map((id) => `${codeOf(id)} ${(related.get(id)?.title.zh ?? "")}`.trim()).join("、") })}</span>}
        {ticket.state !== "waiting" || waits.length === 0 ? null : <p className="wb-after">{waits.map((wait) => {
          const before = related.get(wait.ticket);
          const batch = waitingBatch(wait, before, ticket);
          return batch ? text("board.waitBatch", { batch }) : text(wait.deployment ? "workbench.waitDeployment" : before?.form === "task" ? "workbench.waitTicket" : "workbench.waitMerge", { ticket: codeOf(wait.ticket) });
        }).join("、")}</p>}
        {queueNote ? <p className="wb-after">{queueNote}</p> : null}
        {ticket.startBlock ? <p className="wb-after">{ticket.startBlock.zh}</p> : null}
        {node.missing.length === 0 ? null : <p className="wb-after">{text("workbench.follows", { tickets: node.missing.map(codeOf).join("、") })}</p>}
      </div>;
    })}</div>)}
  </div>;
}
