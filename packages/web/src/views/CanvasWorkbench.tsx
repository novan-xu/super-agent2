import { text } from "@super-agent2/catalog";
import { arrangedAfter, chineseOf, type Conversation, type QuestionEntry, type StartCard as StartData, type Ticket, ticketProject } from "@super-agent2/protocol";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { canvasOf, type CanvasChain, type CanvasSection } from "../live/canvas.js";
import { graphOf, type GraphRow } from "../live/canvas-graph.js";
import { canStartCard } from "../live/choice.js";
import { offersSwitch, type PushPhase } from "../live/push.js";
import { kindKey, phaseLooks, ticketPhase, whereOf } from "../live/phase.js";
import { type WaitingState, useOf } from "../live/waiting.js";
import { Icon } from "../parts/icons.js";
import { followLink } from "../parts/Shell.js";
import { centerIn } from "../parts/scroll.js";
import { SwitchLabel } from "../ui/Switch.js";
import { HoldCard } from "./HoldCard.js";
import { QuestionCard } from "./QuestionCard.js";
import { StartCard } from "./StartCard.js";
import { StuckCard } from "./StuckCard.js";
import { engineName, TicketCodeLabel } from "./TicketParts.js";
import type { CardActions } from "./WorkbenchView.js";
import { PaneLink } from "../parts/Workspace.js";
import type { ProjectItem } from "./ProjectTabs.js";
import { ProjectSelect } from "./ProjectSelect.js";

export interface CanvasWorkbenchProps {
  readonly tickets: readonly Ticket[];
  readonly waiting: WaitingState;
  readonly topics?: readonly Conversation[];
  readonly topicHref?: (id: string) => string;
  readonly openTopic?: (id: string) => void;
  readonly actions: CardActions;
  readonly repository: string | null | undefined;
  readonly projects?: readonly ProjectItem[];
  readonly selectRepository?: (repository: string | null | undefined) => void;
  readonly openTicket: (ticket: Ticket, detail: boolean) => void;
  readonly selected?: number | undefined;
  readonly openLinked?: (ticket: number) => void;
  readonly ticketHref: (ticket: number) => string;
  readonly focus: string | null;
  readonly focused: (repository: string | null | undefined, ticket?: number) => void;
  readonly push: PushPhase;
  readonly togglePush: () => void;
  readonly rearrange: () => Promise<boolean>;
  readonly rearranging: boolean;
}

function belongs(repository: string | null | undefined, value: string | null): boolean {
  return repository === undefined || (repository?.toLowerCase() ?? null) === (value?.toLowerCase() ?? null);
}

export function CanvasWorkbench(props: CanvasWorkbenchProps) {
  const { tickets, waiting, repository, actions, openTicket, selected, focus, focused } = props;
  const [popup, setPopup] = useState<number | null>(null);
  const [replied, setReplied] = useState<Record<string, { entry: QuestionEntry; topic: Conversation }>>({});
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const canvasElement = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const source = useRef<HTMLElement | null>(null);
  const starts = useMemo(() => new Map(waiting.cards.flatMap((card) => card.kind === "start" ? [[card.ticket.id, card] as const] : [])), [waiting.cards]);
  const stuck = useMemo(() => new Map(waiting.cards.flatMap((card) => card.kind === "stuck" ? [[card.ticket.id, card] as const] : [])), [waiting.cards]);
  const all = useMemo(() => {
    const map = new Map(tickets.map((ticket) => [ticket.id, ticket]));
    for (const card of waiting.cards) if (card.kind !== "hold") map.set(card.ticket.id, card.ticket);
    return [...map.values()];
  }, [tickets, waiting.cards]);
  const light = all.filter((ticket) => ticket.light !== undefined && ["pending", "waiting", "working"].includes(ticket.state) && belongs(repository, ticketProject(ticket)));
  const canvas = useMemo(() => canvasOf(all.filter((ticket) => ticket.light === undefined), repository, new Set(stuck.keys()), new Map([...starts].map(([id, card]) => [id, card.before.map((before) => before.id)]))), [all, repository, stuck, starts]);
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
    if (card?.kind === "hold") {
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
    const element = canvasElement.current?.querySelector(`[data-card="${CSS.escape(highlighted)}"]`);
    if (element instanceof HTMLElement) centerIn(element, canvasElement.current);
    const timer = window.setTimeout(() => setHighlighted(null), 1000);
    return () => window.clearTimeout(timer);
  }, [highlighted, repository]);
  const startable = waiting.cards.filter((card): card is StartData => card.kind === "start" && belongs(repository, ticketProject(card.ticket)) && canStartCard(card));
  const ownerCards = waiting.cards.filter((card) => card.kind === "hold"
    ? repository == null
    : card.kind === "stuck" && belongs(repository, ticketProject(card.ticket)));
  const questions = (props.topics ?? []).flatMap((topic) => (topic.pendingQuestions ?? []).map((entry) => ({ entry, topic })))
    .filter(({ entry }) => replied[entry.id] === undefined);
  const questionCards = [...questions, ...Object.values(replied)].filter(({ topic }) =>
    belongs(repository, topic.repository) && (repository !== null || topic.needsRepository !== true));
  const start = (cards: readonly StartData[]) => actions.start(cards.map((card) => card.key), Object.fromEntries(cards.map((card) => [card.key, card.fingerprint])));
  const activeStart = popup === null ? undefined : starts.get(popup);
  const later = activeStart === undefined ? [] : arrangedAfter([activeStart.ticket.id], [...starts.values()].map((card) => card.ticket))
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
  const section = (name: CanvasSection) => canvas[name].length === 0 ? null : <section className="wb-section">
    {name === "waits" ? null : <h2>{text(`workbench.section.${name}`)}</h2>}
    <CanvasGrid chains={repository === null ? canvas[name].flatMap((chain) => chain.map((node) => [node])) : canvas[name]}
      starts={starts} selected={selected} select={(ticket) => openTicket(ticket, true)} openStart={openStart} ticketHref={props.ticketHref} openLinked={props.openLinked} />
  </section>;
  return <section className="wb-canvas" ref={canvasElement} data-daily={repository === null}>
      <div className="wb-toolbar">
        <div className="wb-toolbar-bar canvas-hud" role="toolbar" aria-label={text("workbench.toolbar")}>
          {props.selectRepository === undefined ? null : <ProjectSelect className="wb-project" projects={props.projects ?? []} selected={repository} select={props.selectRepository} />}
          {canvas.running.length + canvas.waits.length + canvas.ready.length + canvas.later.length === 0 ? null : <div className="wb-phase-key">
            {([0, 1, 2, 3] as const).map((step) => <span key={step}>{text(`workbench.phase.${step}`)}</span>)}
          </div>}
          <div className="wb-toolbar-actions">
            {offersSwitch(props.push) ? <SwitchLabel className="wb-push" label={text("push.label")} checked={props.push === "on" || props.push === "working"} disabled={props.push === "blocked" || props.push === "working"} toggle={props.togglePush} /> : props.push === "install" ? <p className="push-note">{text("push.install")}</p> : null}
            <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-sm wb-rearrange" title={text("workbench.rearrangeTip")} disabled={props.rearranging} onClick={() => void props.rearrange()}>{text("workbench.rearrange")}</button>
            {startable.length === 0 ? null : <button type="button" className="ui-button ui-button-variant-default ui-button-size-sm wb-start-all" disabled={startable.some((card) => useOf(waiting, card.key).step !== "idle")} onClick={() => start(startable)}><Icon name="check" />{text("chains.startAll")} {startable.length}</button>}
          </div>
          <PaneLink className="wb-link" />
        </div>
      </div>
      {props.push === "blocked" ? <p className="push-note">{text("push.blocked")}</p> : null}
      {section("running")}
      {ownerCards.length + questionCards.length + canvas.waits.length === 0 ? null : <section className="wb-owner wb-section">
        <h2>{text("waiting.title")}</h2>
        <div className="wb-holds">
          {ownerCards.map((card) => card.kind === "hold"
            ? <HoldCard key={card.key} card={card} use={useOf(waiting, card.key)} focused={highlighted === card.key} answer={(verdict) => actions.answer(card.key, verdict)} />
            : card.kind === "stuck" ? <StuckCard key={card.key} card={card} use={useOf(waiting, card.key)} focused={highlighted === card.key}
              href={props.ticketHref(card.ticket.id)} open={() => openTicket(card.ticket, true)} answer={(answer, words) => actions.answerStuck(card.key, answer, words)} /> : null)}
          {questionCards.map(({ entry, topic }) => <QuestionCard key={entry.id} entry={entry} board focused={highlighted === `question:${entry.id}`}
            topic={<a className="wb-question-topic" href={props.topicHref?.(topic.id)} onClick={(event) => followLink(event, () => props.openTopic?.(topic.id))}>
              <Icon name="chat" />{topic.title}
            </a>}
            onReplied={(answer) => setReplied((previous) => ({ ...previous, [entry.id]: { entry: { ...entry, answer }, topic } }))} />)}
        </div>
        {section("waits")}
      </section>}
      {light.length === 0 ? null : <LightTasks tickets={light} ticketHref={props.ticketHref} selected={selected} open={(ticket) => openTicket(ticket, true)} />}
      {section("ready")}
      {section("later")}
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
            {activeStart.before.map((ticket) => <p key={ticket.id}>{text("conversation.chains.waits", { title: chineseOf(ticket.title) })}</p>)}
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

function LightTasks({ tickets, ticketHref, selected, open }: { readonly tickets: readonly Ticket[]; readonly ticketHref: (id: number) => string; readonly openLinked?: ((id: number) => void) | undefined; readonly selected: number | undefined; readonly open: (ticket: Ticket) => void }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return <section className="wb-section"><h2>{text("workbench.lightTasks")}</h2><div className="wb-light-tasks">{tickets.map((ticket) => {
    const phase = ticketPhase(ticket);
    const where = whereOf(ticket);
    const minutes = Math.max(0, Math.floor((now - (ticket.work?.startedAt ?? ticket.createdAt)) / 60_000));
    const duration = minutes < 60 ? text("workbench.lightMinutes", { count: minutes }) : text("workbench.lightHours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
    return <a className="wb-card wb-light-task" data-selected={selected === ticket.id} key={ticket.id} href={ticketHref(ticket.id)} onClick={(event) => followLink(event, () => open(ticket))}>
      <span className="wb-card-title"><span className={`dot dot--${phaseLooks[phase].tone}`} />{chineseOf(ticket.title)}</span>
      <span className="wb-card-meta">{[ticketProject(ticket) ?? text("workbench.lightDaily"), where?.machine ?? ticket.requiredMachine, engineName(where?.engine ?? ticket.engine ?? ticket.enginePin ?? null), text(`ticket.phase.${phase === "pending" || phase === "waiting" ? "queued" : phase}`), ticket.startBlock?.zh ?? (phase === "providerWaiting" || phase === "queued" ? ticket.work?.reason : null), duration].filter(Boolean).join(" · ")}</span>
    </a>;
  })}</div></section>;
}

function CanvasGrid({ chains, starts, selected, select, openStart, ticketHref, openLinked }: {
  readonly chains: readonly CanvasChain[]; readonly starts: ReadonlyMap<number, StartData>;
  readonly selected: number | undefined; readonly select: (ticket: Ticket) => void;
  readonly openStart: (card: StartData, element: HTMLElement) => void; readonly ticketHref: (id: number) => string; readonly openLinked?: ((id: number) => void) | undefined;
}) {
  const related = new Map(chains.flat().map((node) => [node.ticket.id, node.ticket]));
  return <div className="wb-grid">
    {chains.map(graphOf).map(({ lanes, rows }) => <div className={`wb-chain${rows.length > 1 ? " wb-chain--linked" : ""}`} key={rows[0]!.node.ticket.id} style={rows.length > 1 ? { "--wb-gutter-ideal": `${gutterWidth(lanes)}px` } as CSSProperties : undefined}>
    {rows.map((row) => {
      const { node } = row;
      const ticket = node.ticket, start = starts.get(ticket.id), phase = ticketPhase(ticket);
      const where = whereOf(ticket);
      const state = ticket.stuck?.from ?? ticket.state;
      const phaseIndex = state === "pending" || state === "waiting" ? 0
        : state === "merged" || state === "delivered" || ticket.verification?.waiting === "finishing" || ticket.verification?.waiting === "mergeable" ? 3
          : state === "verifying" ? 2 : 1;
      const waits = ticket.waits.filter((wait) => !wait.waived && (node.after.includes(wait.ticket) || node.missing.includes(wait.ticket)));
      const codeOf = (id: number) => (related.get(id)?.code ?? (id === ticket.repairs ? ticket.repairsReference?.split("-")[0] : id === ticket.repairedBy ? ticket.repairedByReference?.split("-")[0] : undefined) ?? waits.find((wait) => wait.ticket === id)?.reference?.split("-")[0] ?? "?").toUpperCase();
      return <div className="wb-slot" key={ticket.id} data-ticket={ticket.id}>
        {rows.length > 1 ? <GraphGutter row={row} lanes={lanes} tone={phaseLooks[phase].tone} /> : null}
        <button type="button" className={`wb-card${start === undefined ? "" : " wb-card--pending"}${node.reference ? " wb-card--reference" : ""}`} aria-label={`${chineseOf(ticket.title)} ${ticket.code.toUpperCase()}`} data-selected={selected === ticket.id} aria-pressed={selected === ticket.id} onClick={(event) => start !== undefined && !node.reference ? openStart(start, event.currentTarget) : select(ticket)}>
          <span className="wb-card-id"><TicketCodeLabel code={ticket.code} />{text(kindKey(ticket))}{ticket.scheduleRun === undefined ? null : <span className="z-badge z-badge-variant-secondary schedule-chip">{text("schedule.ticket")}</span>}</span>
          <span className="wb-card-title">{chineseOf(ticket.title)}</span>
          <span className="wb-card-meta"><span className={`dot dot--${phaseLooks[phase].tone}`} />{[
            phase === "waiting" ? text("workbench.queued") : text(`ticket.phase.${phase}`), where?.machine ?? ticket.machine, engineName(where?.engine ?? ticket.engine),
          ].filter(Boolean).join(" · ")}</span>
          <span className="wb-phases" data-tone={phaseLooks[phase].tone} role="img" aria-label={text(`workbench.phase.${start === undefined ? phaseIndex : 0}`)}>
            {[0, 1, 2, 3].map((step) => <i key={step} className={start === undefined && step <= phaseIndex ? "is-active" : ""} />)}
          </span>
        </button>
        {([["ticket.repairs", ticket.repairs], ["ticket.repairedBy", ticket.repairedBy]] as const).map(([label, id]) =>
          id == null ? null : <a className="wb-after wb-repair" key={label} href={ticketHref(id)}
            onClick={(event) => { if (openLinked !== undefined) followLink(event, () => openLinked(id)); }}>{text(label, { ticket: codeOf(id) === "?" ? `#${id}` : codeOf(id) })}</a>)}
        {node.after.length === 0 ? null : <span className="sr-only">{text("workbench.follows", { tickets: node.after.map((id) => `${codeOf(id)} ${(related.get(id)?.title.zh ?? "")}`.trim()).join("、") })}</span>}
        {ticket.state !== "waiting" || waits.length === 0 ? null : <p className="wb-after">{waits.map((wait) => text(wait.deployment ? "workbench.waitDeployment" : related.get(wait.ticket)?.form === "task" ? "workbench.waitTicket" : "workbench.waitMerge", { ticket: codeOf(wait.ticket) })).join("、")}</p>}
        {ticket.startBlock?.pinned ? <p className="wb-after">{ticket.startBlock.zh}</p> : null}
        {node.missing.length === 0 ? null : <p className="wb-after">{text("workbench.follows", { tickets: node.missing.map(codeOf).join("、") })}</p>}
      </div>;
    })}</div>)}
  </div>;
}

const laneX = (lane: number) => 7 + 14 * lane;
const gutterWidth = (lanes: number) => 10 + 14 * lanes;

function GraphGutter({ row, lanes, tone }: { readonly row: GraphRow; readonly lanes: number; readonly tone: string }) {
  const width = gutterWidth(lanes);
  const dot = laneX(row.lane);
  const percent = (lane: number) => `${laneX(lane) / width * 100}%`;
  const straight: string[] = [];
  const turns: string[] = [];
  for (const edge of row.passing) straight.push(`M ${laneX(edge.lane)} 0 V 36`);
  for (const edge of row.incoming) {
    const x = laneX(edge.lane);
    if (x === dot) straight.push(`M ${x} 0 V 18`);
    else turns.push(`M ${x} 0 V 4 Q ${x} 18 ${dot} 18`);
  }
  for (const edge of row.outgoing) {
    const x = laneX(edge.lane);
    if (x === dot) straight.push(`M ${x} 18 V 36`);
    else turns.push(`M ${dot} 18 Q ${x} 18 ${x} 32 V 36`);
  }
  return <div className="wb-gutter" aria-hidden="true">
    <svg className="wb-lanes">
      <svg width="100%" height="36" viewBox={`0 0 ${width} 36`} preserveAspectRatio="none">
        <path d={straight.join(" ")} vectorEffect="non-scaling-stroke" />
        {turns.length === 0 ? null : <>
          <path className="wb-lane-clearance" d={turns.join(" ")} vectorEffect="non-scaling-stroke" />
          <path d={turns.join(" ")} vectorEffect="non-scaling-stroke" />
        </>}
      </svg>
      {[...row.passing, ...row.outgoing].map(({ from, to, lane }) => <line key={`${from}-${to}`} x1={percent(lane)} x2={percent(lane)} y1="36" y2="100%" />)}
    </svg>
    <span className={`wb-rail-dot dot dot--${tone}`} style={{ left: percent(row.lane) }} />
  </div>;
}
