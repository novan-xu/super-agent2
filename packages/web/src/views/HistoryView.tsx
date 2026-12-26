import { text } from "@super-agent2/catalog";
import { chineseOf, type Ticket, ticketProject } from "@super-agent2/protocol";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { type HistoryState, historyLine, matchNote } from "../live/history.js";
import { kindKey } from "../live/phase.js";
import { toReview } from "../live/tickets.js";
import { Icon } from "../parts/icons.js";
import { followLink } from "../parts/Shell.js";
import { ChainNumbers, momentOf, PhaseStatus, PullRequestNumbers, RepairChip, TicketCodeLabel } from "./TicketParts.js";

export interface HistoryViewProps {
  readonly history: HistoryState;
  readonly ticketHref: (ticket: number) => string;
  readonly openTicket: (ticket: number) => void;
  readonly search: (query: string) => void;
  readonly more: () => void;
  readonly retry: () => void;
  readonly scroll: number;
  readonly scrolled: (top: number) => void;
  readonly now: number;
}

interface RowProps {
  readonly ticket: Ticket;
  readonly query: string;
  readonly href: string;
  readonly open: (ticket: number) => void;
  readonly now: number;
}

const HistoryRow = memo(function HistoryRow({ ticket, query, href, open, now }: RowProps) {
  const repository = ticketProject(ticket);
  const line = historyLine(ticket);
  const note = matchNote(ticket, query);
  const review = toReview(ticket);
  return (
    <a className="lrow" id={`ticket-${ticket.id}`} href={href} onClick={(event) => followLink(event, () => open(ticket.id))}>
      <span className="lrow-main">
        <span className="lrow-title"><TicketCodeLabel code={ticket.code} /> {chineseOf(ticket.title)}</span>
        <span className="lrow-meta">
          <PhaseStatus phase={line.how} />
          <span className="z-badge z-badge-variant-secondary">{text(kindKey(ticket))}</span>
          <RepairChip ticket={ticket} />
          {repository === null ? null : (
            <span className="z-badge z-badge-variant-secondary badge-mono lrow-repository" title={repository}>
              <Icon name="repo" />
              <span>{repository}</span>
            </span>
          )}
          {ticket.issues.length === 0 ? null : <ChainNumbers ticket={ticket} />}
        </span>
        {line.reason === null ? null : <span className="lrow-note">{line.reason}</span>}
        {note === null ? null : <span className="lrow-note lrow-note--match">{note}</span>}
      </span>
      <span className="lrow-side">
        {review === 0 ? null : (
          <span className="count count--hot" role="img" aria-label={text("decision.toReview", { count: review })} title={text("decision.toReview", { count: review })}>
            {review}
          </span>
        )}
        <span className="num">{momentOf(ticket.endedAt ?? ticket.updatedAt, now)}</span>
        {ticket.pullRequests.length === 0 ? null : <PullRequestNumbers ticket={ticket} />}
      </span>
    </a>
  );
});

function useScroll(scroll: number, scrolled: (top: number) => void, applied: string) {
  const page = useRef<HTMLDivElement>(null);
  const before = useRef(applied);
  const initial = useRef(scroll);
  const report = useRef(scrolled);
  report.current = scrolled;
  useLayoutEffect(() => {
    const main = page.current?.closest<HTMLElement>(".settings-modal-content, .main") ?? null;
    if (main === null) {
      return;
    }
    main.scrollTop = initial.current;
    const moved = () => report.current(main.scrollTop);
    main.addEventListener("scroll", moved, { passive: true });
    return () => main.removeEventListener("scroll", moved);
  }, []);
  useLayoutEffect(() => {
    if (before.current === applied) {
      return;
    }
    before.current = applied;
    const main = page.current?.closest<HTMLElement>(".settings-modal-content, .main") ?? null;
    if (main !== null) {
      main.scrollTop = 0;
    }
  }, [applied]);
  return page;
}

export function HistoryView({ history, ticketHref, openTicket, search, more, retry, scroll, scrolled, now }: HistoryViewProps) {
  const [draft, setDraft] = useState(history.query);
  const composing = useRef(false);
  const container = useScroll(scroll, scrolled, history.applied);
  const ready = history.status === "ready" && !history.stale;
  const empty = ready && history.tickets.length === 0;
  const commit = (query: string) => {
    setDraft(query);
    search(query);
  };
  return (
    <div className="page history-page" ref={container}>
      <div className="toolbar">
        <div className="search">
          <Icon name="search" />
          <input
            className="ui-input" data-size="md"
            type="search"
            value={draft}
            aria-label={text("history.search")}
            placeholder={text("history.search")}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setDraft(event.target.value);
              if (!composing.current) {
                search(event.target.value);
              }
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={(event) => {
              composing.current = false;
              search(event.currentTarget.value);
            }}
          />
        </div>
      </div>
      {history.status === "failed" ? (
        <div className="empty">
          <Icon name="alert" />
          <strong>{text("history.failed")}</strong>
          <button className="ui-button ui-button-variant-outline ui-button-size-default" type="button" onClick={retry}>
            {text("history.retry")}
          </button>
        </div>
      ) : null}
      {empty && history.applied === "" ? (
        <div className="empty">
          <Icon name="check" />
          <strong>{text("history.empty")}</strong>
        </div>
      ) : null}
      {empty && history.applied !== "" ? (
        <div className="empty">
          <Icon name="search" />
          <strong>{text("history.noMatch", { query: history.applied })}</strong>
          <button className="ui-button ui-button-variant-outline ui-button-size-default" type="button" onClick={() => commit("")}>
            {text("history.clear")}
          </button>
        </div>
      ) : null}
      {history.tickets.length === 0 || history.status === "failed" ? null : (
        <div className="list history-list" aria-label={text("history.list")} aria-busy={!ready}>
          {history.tickets.map((ticket) => (
            <HistoryRow key={ticket.id} ticket={ticket} query={history.applied} href={ticketHref(ticket.id)} open={openTicket} now={now} />
          ))}
        </div>
      )}
      {ready && history.next !== null ? (
        <div className="more">
          {history.more === "failed" ? <span role="alert">{text("read.failed")}</span> : null}
          <button className={history.more === "loading" ? "ui-button ui-button-variant-outline ui-button-size-default is-busy" : "ui-button ui-button-variant-outline ui-button-size-default"} type="button" disabled={history.more === "loading"} aria-busy={history.more === "loading"} onClick={more}>
            {text(history.more === "failed" ? "read.retry" : "history.more")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
