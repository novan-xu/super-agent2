import { text } from "@super-agent2/catalog";
import { chineseOf, type StartCard as StartData, type Ticket, ticketProject } from "@super-agent2/protocol";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { canvasOf, type CanvasChain } from "../live/canvas.js";
import { graphOf, type GraphRow } from "../live/canvas-graph.js";
import { canStartCard } from "../live/choice.js";
import { offersSwitch, type PushPhase } from "../live/push.js";
import { kindKey, phaseLooks, ticketPhase, whereOf } from "../live/phase.js";
import { type WaitingState, useOf } from "../live/waiting.js";
import { Icon } from "../parts/icons.js";
import { followLink } from "../parts/Shell.js";
import { centerIn } from "../parts/scroll.js";
import { HoldCard } from "./HoldCard.js";
import { StartCard } from "./StartCard.js";
import { StuckCard } from "./StuckCard.js";
import { engineName, TicketCodeLabel } from "./TicketParts.js";
import type { CardActions } from "./WorkbenchView.js";

export interface CanvasWorkbenchProps {
  readonly tickets: readonly Ticket[];
  readonly waiting: WaitingState;
  readonly actions: CardActions;
  readonly repository: string | null | undefined;
  readonly openTicket: (ticket: Ticket, detail: boolean) => void;
  readonly selected?: number | undefined;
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
    if (card?.kind === "hold") {
      setHighlighted(card.key);
      focused(undefined);
    } else if (card?.kind === "start") {
      setPopup(card.ticket.id);
      focused(ticketProject(card.ticket));
    } else if (card?.kind === "stuck") {
      focused(ticketProject(card.ticket), card.ticket.id);
    } else if (/^start:[1-9][0-9]*$/.test(focus)) {
      const id = Number(focus.slice(6));
      const ticket = tickets.find((entry) => entry.id === id);
      focused(ticket === undefined ? repository : ticketProject(ticket), id);
    } else {
      focused(repository);
    }
  }, [focus, focused, repository, tickets, waiting]);
  useEffect(() => {
    if (highlighted === null) return;
    const element = canvasElement.current?.querySelector(`[data-card="${CSS.escape(highlighted)}"]`);
    if (element instanceof HTMLElement) centerIn(element, canvasElement.current);
    const timer = window.setTimeout(() => setHighlighted(null), 1000);
    return () => window.clearTimeout(timer);
  }, [highlighted, repository]);
  const startable = waiting.cards.filter((card): card is StartData => card.kind === "start" && belongs(repository, ticketProject(card.ticket)) && canStartCard(card));
  const holds = waiting.cards.filter((card) => card.kind === "hold");
  const activeStart = popup === null ? undefined : starts.get(popup);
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
  return <section className="wb-canvas" ref={canvasElement}>
      <div className="wb-toolbar">{startable.length === 0 ? null : <button type="button" className="btn btn-primary" disabled={startable.some((card) => useOf(waiting, card.key).step !== "idle")} onClick={() => actions.start(startable.map((card) => card.key))}><Icon name="check" />{text("chains.startAll")} {startable.length}</button>}<button type="button" className="btn" title={text("workbench.rearrangeTip")} disabled={props.rearranging} onClick={() => void props.rearrange()}>{text("workbench.rearrange")}</button>
      {offersSwitch(props.push) ? <label className="switch-label wb-push"><button className="switch" type="button" role="switch" aria-label={text("push.label")} aria-checked={props.push === "on" || props.push === "working"} disabled={props.push === "blocked" || props.push === "working"} onClick={props.togglePush} />{text("push.label")}</label> : props.push === "install" ? <p className="push-note">{text("push.install")}</p> : null}</div>
      {props.push === "blocked" ? <p className="push-note">{text("push.blocked")}</p> : null}
      {holds.length > 0 && (repository === undefined || repository === null) ? <section className="wb-section"><h2>{text("waiting.title")}</h2><div className="wb-holds">{holds.map((card) => <HoldCard key={card.key} card={card} use={useOf(waiting, card.key)} focused={highlighted === card.key} answer={(verdict) => actions.answer(card.key, verdict)} />)}</div></section> : null}
      {light.length === 0 ? null : <LightTasks tickets={light} ticketHref={props.ticketHref} selected={selected} open={(ticket) => openTicket(ticket, true)} />}
      {(["waits", "running", "ready", "later"] as const).map((section) => canvas[section].length === 0 ? null : <section key={section} className="wb-section">
        <h2>{text(`workbench.section.${section}`)}</h2>
        <CanvasGrid chains={repository === null ? canvas[section].flatMap((chain) => chain.map((node) => [node])) : canvas[section]} starts={starts} stuck={stuck} waiting={waiting} actions={actions} selected={selected} select={(ticket) => openTicket(ticket, true)} openStart={openStart} ticketHref={props.ticketHref} />
      </section>)}
    <dialog ref={dialog} className="dlg wb-dialog" aria-label={text("chains.start")} onCancel={(event) => { event.preventDefault(); close(); }} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className="dlg-in"><button className="icon-btn wb-close" type="button" aria-label={text("conversation.close")} onClick={close}><Icon name="x" /></button>
        {activeStart === undefined ? null : <><h2>{chineseOf(activeStart.ticket.title)}</h2><p>{chineseOf(activeStart.ticket.summary)}</p><StartCard card={activeStart} use={useOf(waiting, activeStart.key)} focused={false} start={() => actions.start([activeStart.key])} choose={(change) => actions.choose(activeStart.key, change)} stop={actions.stop} /></>}
      </div>
    </dialog>
  </section>;
}

function LightTasks({ tickets, ticketHref, selected, open }: { readonly tickets: readonly Ticket[]; readonly ticketHref: (id: number) => string; readonly selected: number | undefined; readonly open: (ticket: Ticket) => void }) {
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

function CanvasGrid({ chains, starts, stuck, waiting, actions, selected, select, openStart, ticketHref }: {
  readonly chains: readonly CanvasChain[]; readonly starts: ReadonlyMap<number, StartData>; readonly stuck: ReadonlyMap<number, Extract<WaitingState["cards"][number], { kind: "stuck" }>>;
  readonly waiting: WaitingState; readonly actions: CardActions; readonly selected: number | undefined; readonly select: (ticket: Ticket) => void;
  readonly openStart: (card: StartData, element: HTMLElement) => void; readonly ticketHref: (id: number) => string;
}) {
  const related = new Map(chains.flat().map((node) => [node.ticket.id, node.ticket]));
  return <div className="wb-grid">
    {chains.map(graphOf).map(({ lanes, rows }) => <div className={`wb-chain${rows.length > 1 ? " wb-chain--linked" : ""}`} key={rows[0]!.node.ticket.id} style={rows.length > 1 ? { "--wb-gutter-ideal": `${gutterWidth(lanes)}px` } as CSSProperties : undefined}>
    {rows.map((row) => {
      const { node } = row;
      const ticket = node.ticket, start = starts.get(ticket.id), stopped = stuck.get(ticket.id), phase = ticketPhase(ticket);
      const where = whereOf(ticket);
      const phaseIndex = ticket.state === "waiting" ? 0 : ticket.state === "verifying" ? (ticket.verification?.waiting === "finishing" || ticket.verification?.waiting === "mergeable" ? 3 : 2) : 1;
      const waits = ticket.waits.filter((wait) => !wait.waived && (node.after.includes(wait.ticket) || node.missing.includes(wait.ticket)));
      const codeOf = (id: number) => (related.get(id)?.code ?? waits.find((wait) => wait.ticket === id)?.reference?.split("-")[0] ?? "?").toUpperCase();
      return <div className="wb-slot" key={ticket.id} data-ticket={ticket.id}>
        {rows.length > 1 ? <GraphGutter row={row} lanes={lanes} tone={phaseLooks[phase].tone} /> : null}
        {stopped === undefined || node.reference ? <button type="button" className={`wb-card${start === undefined ? "" : " wb-card--pending"}${node.reference ? " wb-card--reference" : ""}`} aria-label={`${chineseOf(ticket.title)} ${ticket.code.toUpperCase()}`} data-selected={selected === ticket.id} aria-pressed={selected === ticket.id} onClick={(event) => start !== undefined && !node.reference ? openStart(start, event.currentTarget) : select(ticket)}>
          <span className="wb-card-title"><span className={`dot dot--${phaseLooks[phase].tone}`} /><TicketCodeLabel code={ticket.code} /><span>{chineseOf(ticket.title)}</span></span>
          {start === undefined ? <span className="wb-phases" aria-hidden="true">{[0, 1, 2, 3].map((step) => <i key={step} className={step <= phaseIndex ? "is-active" : ""} />)}</span> : null}
          <span className="wb-card-meta">{[text(kindKey(ticket)), start === undefined ? text(`workbench.phase.${phaseIndex}`) : null, phase === "waiting" ? text("workbench.queued") : text(`ticket.phase.${phase}`), where?.machine ?? ticket.machine, engineName(where?.engine ?? ticket.engine)].filter(Boolean).join(" · ")}{ticket.scheduleRun === undefined ? null : <span className="chip schedule-chip">{text("schedule.ticket")}</span>}</span>
        </button> : <div className="wb-card" data-selected={selected === ticket.id}><StuckCard card={stopped} use={useOf(waiting, stopped.key)} focused={false} href={ticketHref(ticket.id)} open={() => select(ticket)} answer={(answer, words) => actions.answerStuck(stopped.key, answer, words)} /></div>}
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
