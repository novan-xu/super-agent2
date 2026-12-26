import { text } from "@super-agent2/catalog";
import { isDoneTicket, isOpenTicket, batchArrangement, type BoardBatch, type BoardUpdate, chineseOf, type Conversation, type StartCard as StartData, type Ticket, ticketProject } from "@super-agent2/protocol";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { canvasOf } from "../live/canvas.js";
import { BatchDetail, BatchRow, PastBatch, batchName, laneName, undelivered } from "./BatchBoard.js";
import { BoardWork, Files } from "./BoardWork.js";
import { Menu, MenuItem } from "../ui/Menu.js";
import { canStartCard } from "../live/choice.js";
import { ticketPhase, ticketProblem } from "../live/phase.js";
import { isWorkbenchHistoryTicket } from "../live/tickets.js";
import { type WaitingState, useOf } from "../live/waiting.js";
import { rowMark, type WaitingRow, type useWaitingList } from "../live/waiting-rows.js";
import { openTickets } from "../live/repository-summary.js";
import { pagePath } from "../parts/app-path.js";
import { Icon } from "../parts/icons.js";
import { followLink } from "../parts/Shell.js";
import { centerIn } from "../parts/scroll.js";
import { ApprovalCard } from "./ApprovalCard.js";
import { HoldCard } from "./HoldCard.js";
import { QuestionCard } from "./QuestionCard.js";
import { StartCard } from "./StartCard.js";
import { StuckCard } from "./StuckCard.js";
import { problemLines, TicketCodeLabel } from "./TicketParts.js";
import type { CardActions } from "./WorkbenchView.js";
import type { ProjectItem } from "./ProjectTabs.js";
import { ProjectSelect, projectLabel } from "./ProjectSelect.js";
import "../styles/views/workbench.css";

export interface CanvasWorkbenchProps {
  readonly waitingList: ReturnType<typeof useWaitingList>;
  readonly now: number;
  readonly board?: BoardUpdate | undefined;
  readonly streamName?: (project: string, stream: string) => string;
  readonly history?: () => void;
  readonly tickets: readonly Ticket[];
  readonly recent?: readonly Ticket[] | undefined;
  readonly waiting: WaitingState;
  readonly topics?: readonly Conversation[];
  readonly topicHref?: (id: string) => string;
  readonly openTopic?: (id: string) => void;
  readonly actions: CardActions;
  readonly repository: string | null | undefined;
  readonly projects?: readonly ProjectItem[];
  readonly selectRepository?: (repository: string | null | undefined) => void;
  readonly openTicket: (ticket: Pick<Ticket, "id">, detail: boolean) => void;
  readonly openFlow?: (flow: string) => void;
  readonly selected?: number | undefined;
  readonly openLinked?: (ticket: number) => void;
  readonly ticketHref: (ticket: number) => string;
  readonly focus: string | null;
  readonly focused: (repository: string | null | undefined, ticket?: number) => void;
  readonly rearrange: () => Promise<boolean>;
  readonly rearranging: boolean;
}

interface Need {
  readonly title: string;
  readonly note: string;
  readonly action: string;
  readonly form?: ReactNode;
  readonly execute?: (source: HTMLElement) => void;
}

function belongs(repository: string | null | undefined, value: string | null): boolean {
  return repository === undefined || (repository?.toLowerCase() ?? null) === (value?.toLowerCase() ?? null);
}

export function CanvasWorkbench(props: CanvasWorkbenchProps) {
  const { tickets, waiting, repository, actions, openTicket, selected, focus, focused } = props;
  const [popup, setPopup] = useState<number | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const canvasElement = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const source = useRef<HTMLElement | null>(null);
  const starts = useMemo(() => new Map(waiting.cards.flatMap((card) => card.kind === "start" ? [[card.ticket.id, card] as const] : [])), [waiting.cards]);
  const stuck = useMemo(() => new Map(waiting.cards.flatMap((card) => card.kind === "stuck" ? [[card.ticket.id, card] as const] : [])), [waiting.cards]);
  const all = useMemo(() => openTickets(tickets, waiting), [tickets, waiting]);
  const queueNotes = new Map<number, string>();
  const known = new Map(all.map((ticket) => [ticket.id, ticket]));
  for (const ticket of all) {
    if (ticket.work?.state !== "queued") continue;
    const problem = ticketProblem(ticket, known);
    if (problem?.kind === "queued" && (problem.offlineSince !== undefined || (ticket.phone && problem.reason))) {
      queueNotes.set(ticket.id, problemLines(problem, props.now).join(""));
    }
  }
  const [wide, setWide] = useState(false);
  const [chosen, choose] = useState<string>();
  const [expanded, expand] = useState(false);
  const [answering, answer] = useState<string | null>(null);
  const history = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWide(entry!.contentRect.width >= 620));
    observer.observe(canvasElement.current!);
    return () => observer.disconnect();
  }, []);
  const projects = props.projects ?? [];
  const label = (value: string | null) => projectLabel(value, projects).split("/").at(-1)!;
  const batches = props.board?.batches ?? [];
  const current = batches.filter((batch) => !batch.finished && belongs(repository, batch.repository));
  const past = batches.filter((batch) => batch.finished && belongs(repository, batch.repository));
  const active = current.find((batch) => batch.code === chosen) ?? (wide ? current[0] : undefined);
  const members = new Set(batches.flatMap((batch) => [batch.closer, batch.deployment, ...batch.lanes.map((lane) => lane.id)]));
  const standalone = all.filter((ticket) => !members.has(ticket.id) && !ticket.workstream && !isDoneTicket(ticket.state));
  const canvas = canvasOf(standalone, repository, new Set(stuck.keys()), new Map([...starts].map(([id, card]) => [id, card.before.map((before) => before.id)])));
  const chains = [...canvas.running, ...canvas.waits, ...canvas.ready, ...canvas.later];
  const groups = Map.groupBy(chains, (items) => ticketProject(items.find((item) => !item.reference)!.ticket));
  const scoped = [...new Map([...(props.board?.deliveries ?? []), ...(props.recent ?? []), ...all].map((ticket) => [ticket.id, ticket])).values()].filter((ticket) => belongs(repository, ticketProject(ticket)));
  const done = scoped.filter((ticket) => !ticket.lane && !ticket.closingBatch && !members.has(ticket.id) && isWorkbenchHistoryTicket(ticket));
  const locals = Map.groupBy(scoped.filter((ticket) => ticket.workstream && isOpenTicket(ticket.state)), (ticket) => ticket.project!);
  useEffect(() => {
    if (focus === null || !waiting.known) return;
    const card = waiting.cards.find((entry) => entry.key === focus);
    if (focus.startsWith("question:")) {
      const topic = props.topics?.find((item) => item.pendingQuestions?.some((entry) => `question:${entry.id}` === focus));
      if (topic !== undefined) {
        setHighlighted(focus);
        focused(undefined);
      }
      return;
    }
    if (card?.kind === "hold" || card?.kind === "approval") {
      setHighlighted(card.key);
      focused(undefined);
    } else if (card?.kind === "start") {
      setPopup(card.ticket.id);
      focused(ticketProject(card.ticket));
    } else if (card?.kind === "stuck") {
      setHighlighted(card.key);
      focused(ticketProject(card.ticket));
    } else if (/^start:[1-9][0-9]*$/.test(focus)) {
      const id = Number(focus.slice(6));
      const ticket = tickets.find((entry) => entry.id === id);
      focused(ticket === undefined ? repository : ticketProject(ticket), id);
    } else {
      focused(repository);
    }
  }, [focus, focused, props.topics, repository, tickets, waiting]);
  useEffect(() => {
    if (highlighted === null) return;
    expand(true);
    answer(highlighted);
    const timer = window.setTimeout(() => setHighlighted(null), 1000);
    return () => window.clearTimeout(timer);
  }, [highlighted, repository]);
  useEffect(() => {
    if (!answering) return;
    const element = canvasElement.current?.querySelector(".wb-holds > div:not([hidden])");
    if (element instanceof HTMLElement) centerIn(element, canvasElement.current);
  }, [answering]);
  const startable = waiting.cards.filter((card): card is StartData => card.kind === "start" && belongs(repository, ticketProject(card.ticket)) && canStartCard(card));
  const start = (cards: readonly StartData[]) => actions.start(cards.map((card) => card.key), Object.fromEntries(cards.map((card) => [card.key, card.fingerprint])));
  const activeStart = popup === null ? undefined : starts.get(popup);
  const later = activeStart === undefined ? [] : batchArrangement(activeStart.ticket.id, [...starts.values()].map((card) => card.ticket))
    .filter((id) => id !== activeStart.ticket.id)
    .map((id) => starts.get(id)!.ticket);
  const close = () => { dialog.current?.close(); setPopup(null); source.current?.focus(); };
  useEffect(() => {
    if (popup !== null && !dialog.current?.open) dialog.current?.showModal();
    if (popup !== null && activeStart === undefined) close();
  }, [popup, activeStart]);
  const openStart = (card: StartData, element: HTMLElement) => {
    source.current = element;
    openTicket(card.ticket, false);
    setPopup(card.ticket.id);
  };
  const open = (id: number, source: HTMLElement) => {
    const card = starts.get(id);
    if (card) openStart(card, source);
    else openTicket({ id }, true);
  };
  const work = (items: typeof chains) => <BoardWork queueNotes={queueNotes} work={props.board?.work} chains={items} starts={starts} selected={selected}
    select={(ticket) => openTicket(ticket, true)} openStart={openStart} ticketHref={props.ticketHref} openLinked={props.openLinked} />;
  const { rows, onSubmitted } = props.waitingList;
  const batchTitle = (batch: BoardBatch) => `${label(batch.repository)} · ${batchName(batch)}`;
  const needOf = (row: WaitingRow): Need => {
    switch (row.kind) {
      case "hold":
        return { title: row.card.hold.description, note: row.card.command.target, action: text("hold.confirm"),
          form: <HoldCard card={row.card} use={useOf(waiting, row.key)} focused={highlighted === row.key} answer={(verdict) => actions.answer(row.key, verdict)} /> };
      case "approval": {
        const { ticket, request } = row.card;
        const flow = request.type === "flow" ? request.flow : undefined;
        return { title: ticket.title.zh, note: request.type === "flow" ? request.title : request.summary.zh, action: text("board.review"),
          form: <ApprovalCard card={row.card} use={useOf(waiting, row.key)} focused={highlighted === row.key}
            href={flow === undefined ? props.ticketHref(ticket.id) : pagePath({ view: "flows", flow })}
            open={() => flow === undefined ? openTicket(ticket, true) : props.openFlow?.(flow)}
            answer={(approved, comment) => actions.answerApproval(row.key, approved, comment)} /> };
      }
      case "question": {
        const { entry, topic } = row;
        return { title: topic.title, note: entry.questions[0]!.prompt, action: text("board.answer"),
          form: <QuestionCard entry={entry} board focused={highlighted === row.key}
            topic={<a className="wb-question-topic" href={props.topicHref?.(topic.id)} onClick={(event) => followLink(event, () => props.openTopic?.(topic.id))}>
              <Icon name="chat" />{topic.title}
            </a>} onSubmitted={onSubmitted} /> };
      }
      case "stuck": {
        const { card, batch } = row;
        const reason = card.ticket.stuck?.where?.zh ?? card.ticket.title.zh;
        return { action: text("board.resolve"), title: batch ? batchTitle(batch) : card.ticket.title.zh,
          note: batch && card.ticket.lane ? `${laneName(batch, card.ticket.id)} · ${reason}` : reason,
          form: <StuckCard card={card} use={useOf(waiting, card.key)} focused={highlighted === card.key}
            href={props.ticketHref(card.ticket.id)} open={() => openTicket(card.ticket, true)} answer={(answer, words) => actions.answerStuck(card.key, answer, words)} /> };
      }
      case "check":
        return { title: row.ticket.title.zh, note: row.ticket.stuck?.where?.zh ?? text(`ticket.phase.${ticketPhase(row.ticket)}`),
          action: text("board.resolve"), execute: () => openTicket(row.ticket, true) };
      case "batch":
        return { title: batchTitle(row.batch), note: undelivered(row.batch) ?? text("board.blocked"), action: text("board.resolve"),
          execute: () => openTicket({ id: row.batch.deployment ?? row.batch.closer ?? row.batch.lanes[0]!.id }, true) };
      case "start":
        return { title: row.batch ? batchTitle(row.batch) : row.card.ticket.title.zh, note: row.batch?.title ?? label(ticketProject(row.card.ticket)),
          action: text("chains.start"), execute: (source) => openStart(row.card, source) };
    }
  };
  const needs = rows.map((row) => ({ key: row.key, kind: rowMark(row), ...needOf(row) }));
  const toggleHistory = () => {
    if (!history.current) return;
    history.current.open = !history.current.open;
    if (history.current.open) history.current.scrollIntoView({ block: "start" });
  };
  return <section className="wb-canvas" ref={canvasElement} data-daily={repository === null}>
    <div className="wb-toolbar" role="toolbar" aria-label={text("workbench.toolbar")}>
      {props.selectRepository && <div className="wb-toolbar-bar wb-toolbar-project canvas-hud">
        <ProjectSelect className="wb-project" allLabel={text("board.all")} projects={projects} selected={repository} select={props.selectRepository} />
      </div>}
      <div className="wb-toolbar-bar wb-toolbar-actions canvas-hud">
        <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-sm" onClick={toggleHistory}><Icon name="history" />{text("navigation.history")}</button>
        <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-sm wb-rearrange" title={text("workbench.rearrangeTip")} disabled={props.rearranging} onClick={() => void props.rearrange()}>{text("workbench.rearrange")}</button>
        {startable.length > 0 && <button type="button" className="ui-button ui-button-variant-default ui-button-size-sm wb-start-all" disabled={startable.some((card) => useOf(waiting, card.key).step !== "idle")} onClick={() => start(startable)}><Icon name="check" />{text("chains.startAll")} {startable.length}</button>}
        <Menu label={text("history.more")} placement="bottom-end" trigger={(trigger) => <button {...trigger} type="button" className="ui-button ui-button-variant-ghost ui-icon-button" aria-label={text("history.more")}><Icon name="more" /></button>}>
          <MenuItem onSelect={() => props.history?.()}>{text("history.search")}</MenuItem>
        </Menu>
      </div>
    </div>
    {needs.length > 0 && <section className="wb-owner board-panel">
      <div className="batch-line"><Icon name="bell" /><h2>{text("waiting.title")}</h2><b className="board-tag">{needs.length}</b>
        {needs.length > 3 && <button className="board-toggle" aria-expanded={expanded} type="button" onClick={() => { expand(!expanded); if (expanded) answer(null); }}>{text(expanded ? "board.collapse" : "board.expand")}<Icon name="down" /></button>}
      </div>
      <div className="board-needs">
        {needs.slice(0, expanded ? undefined : 3).map((need) => <button key={need.key} type="button" className="board-need" data-kind={need.kind} data-key={need.key}
          aria-expanded={need.form ? answering === need.key : undefined}
          onClick={(event) => need.execute ? need.execute(event.currentTarget) : answer(answering === need.key ? null : need.key)}>
          <strong className="board-cut" title={need.title}>{need.title}</strong>
          <span className="board-cut" title={need.note}>{need.note}</span><b>{need.action}</b>
        </button>)}
      </div>
      <div className="wb-holds">{needs.map((need) => need.form && <div key={need.key} hidden={answering !== need.key}>{need.form}</div>)}</div>
    </section>}
    <div className="board-body" data-wide={wide && !!active}>
      <div className="board-list">
        {current.length > 0 && <section className="board-panel batch-list">
          <h2>{text("board.batches")}</h2>
          {current.map((batch) => <div key={batch.code}>
            <BatchRow batch={batch} label={label(batch.repository)} active={active === batch} select={() => choose(!wide && active === batch ? undefined : batch.code)} />
            {!wide && active === batch && <BatchDetail queueNotes={queueNotes} batch={batch} selected={selected} open={open} />}
          </div>)}
        </section>}
        {[...locals].map(([project, tickets]) => <section className="board-panel local-work" key={project}>
          <h2 className="batch-line"><Icon name="folder" />{label(project)}<small>{text("board.local")}</small><span className="board-tag">{text("board.noncode")}</span></h2>
          {[...Map.groupBy(tickets, (ticket) => ticket.workstream!)].map(([name, tasks]) => {
            const ordered = tasks.toSorted((a, b) => a.id - b.id);
            const now = ordered[0]!;
            return <div className="wb-stream" key={name}>
              <strong>{props.streamName?.(project, name) ?? name}</strong>
              <div>{ordered.map((ticket, i) => <button type="button" key={ticket.id} onClick={(event) => open(ticket.id, event.currentTarget)}>
                {i > 0 && <Icon name="chev" />}{ticket.title.zh}
              </button>)}
                {ordered.map((ticket) => <Files key={ticket.id} ticket={ticket} work={props.board?.work.find((item) => item.id === ticket.id)} />)}
              </div>
              <b data-state={now.state}>{now.state === "working" && now.approval === undefined ? text("board.stage.running") : text(`ticket.phase.${ticketPhase(now)}`)}</b>
            </div>;
          })}
        </section>)}
      </div>
      {wide && active && <BatchDetail queueNotes={queueNotes} key={active.code} batch={active} selected={selected} open={open} />}
    </div>
    {[...groups].map(([project, group]) => <section className="wb-section" key={project ?? ""}>
      <h2>{label(project)}</h2>{work(group)}
    </section>)}
    <details ref={history} className="board-panel board-history">
      <summary>{text("navigation.history")}</summary>
      {past.map((batch) => <PastBatch key={batch.code} batch={batch} label={label(batch.repository)} open={open} />)}
      {done.length > 0 && work(done.map((ticket) => [{ ticket, reference: false, after: [], missing: [] }]))}
      {!past.length && !done.length && <p>{text("history.empty")}</p>}
      <button className="board-file" type="button" onClick={props.history}>{text("history.search")}</button>
    </details>
    <dialog ref={dialog} className="ui-dialog-content ui-confirm-dialog wb-dialog" aria-label={text("chains.start")} onCancel={(event) => { event.preventDefault(); close(); }} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      {activeStart === undefined ? null : <>
        <header className="dlg-head wb-dialog-head">
          <div><TicketCodeLabel code={activeStart.ticket.code} /><h2>{chineseOf(activeStart.ticket.title)}</h2></div>
          <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button wb-close" type="button" aria-label={text("conversation.close")} onClick={close}><Icon name="x" /></button>
        </header>
        <div className="dlg-in">
          <p className="dlg-text">{chineseOf(activeStart.ticket.summary)}</p>
          <StartCard card={activeStart} use={useOf(waiting, activeStart.key)} focused={false} inDialog
            start={() => start([activeStart])} choose={(change) => actions.choose(activeStart.key, change)} stop={actions.stop} />
          {activeStart.before.length === 0 ? null : <div className="wb-start-plan">
            {activeStart.before.map((ticket) => <p key={ticket.id}>{ticket.waitingBatch ? text("board.waitBatch", { batch: ticket.waitingBatch }) : text("conversation.chains.waits", { title: chineseOf(ticket.title) })}</p>)}
          </div>}
          {later.length === 0 ? null : <div className="wb-start-plan">
            <h3>{text("chains.later")}</h3>
            <ol>{later.map((ticket) => <li key={ticket.id}><TicketCodeLabel code={ticket.code} /> {chineseOf(ticket.title)}</li>)}</ol>
          </div>}
        </div>
      </>}
    </dialog>
  </section>;
}
