import { sendAttempt } from "../live/drafts.js";
import { providerNoteText, text } from "@super-agent2/catalog";
import { type AdoptionDecision, cardKey, type ChoiceChange, chineseOf, type DecisionReview, type MachineChoice, mergedIssueNumbers, type ReassignOptions, type Ticket, ticketProject } from "@super-agent2/protocol";
import { Component, type KeyboardEvent, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type DetailState, hasOlderWork, isWorkLive, moveLabel, type TimelineEntry, timeline } from "../live/detail.js";
import { kindKey, panelOffers, ticketPhase, ticketProblem, type TicketProblem } from "../live/phase.js";
import { useHiddenLevels } from "../live/features.js";
import { useComposerDraft } from "../live/composer.js";
import { draftOptions, draftUnavailable, draftWithEffort, draftWithEngine, draftWithMachine, draftWithModel, initialDraft, type ReassignDraft, reassignChange, reassignMachines } from "../live/reassign.js";
import type { LogItem } from "../live/work.js";
import { AttachButton, PendingList, SentAttachments, useAttachments } from "../parts/Attachments.js";
import { Icon } from "../parts/icons.js";
import { sendsOnEnter } from "../parts/keys.js";
import { Markdown } from "../parts/Markdown.js";
import { followLink } from "../parts/Shell.js";
import type { TicketOrigin } from "../parts/route.js";
import { AdoptionCard } from "./AdoptionCard.js";
import { Decisions } from "./Decisions.js";
import { UiScreenshots } from "./UiScreenshots.js";
import { clockOf, DeliveryBody, LiveStatus, TextBody } from "./Entries.js";
import { engineName, momentOf, PhaseStatus, problemLines, problemTone, pullRequestTones, RepairChip } from "./TicketParts.js";
import "../styles/views/ticket.css";

export type { TicketOrigin } from "../parts/route.js";

const nearBottom = 48;
const automaticPages = 5;
const halfLayoutUnit = 1 / 128;

export interface TicketActions {
  stop(ticket: number): Promise<boolean>;
  reassign(ticket: number, change: ChoiceChange): Promise<boolean>;
  message(ticket: number, text: string, attachments?: readonly string[], id?: string): Promise<boolean>;
  review(ticket: number, decision: number, review: DecisionReview): Promise<boolean>;
  decideAdoption(ticket: number, plan: string, decision: AdoptionDecision): Promise<boolean>;
  reassignOptions(ticket: number): Promise<ReassignOptions | undefined>;
  retry(ticket: number): void;
  loadOlder(): void;
}

export interface TicketViewProps {
  readonly detail: DetailState | null;
  readonly known: ReadonlyMap<number, Ticket>;
  readonly actions: TicketActions;
  readonly origin: TicketOrigin;
  readonly popup?: boolean;
  readonly backHref: string;
  readonly backLabel?: string | undefined;
  readonly back: () => void;
  readonly ticketHref: (ticket: number) => string;
  readonly openTicket: (ticket: number) => void;
  readonly openApproval?: (card: string) => void;
  readonly now: number;
}

function githubRepository(repository: string): string {
  return `https://github.com/${repository}`;
}

const WorkItem = memo(function WorkItem({ item, live, last, ticket, actions }: { readonly item: Exclude<LogItem, { readonly kind: "tool" }>; readonly live: boolean; readonly last: boolean; readonly ticket: Ticket; readonly actions: TicketActions }) {
  switch (item.kind) {
    case "adoption":
      return <AdoptionCard item={item} live={ticket.approval?.id === item.id} decide={(plan, decision) => actions.decideAdoption(ticket.id, plan, decision)} />;
    case "text":
      return <TextBody text={item.text} live={live && last} />;
    case "message":
      return (
        <div className={item.from === "owner" ? "work-msg work-msg--me" : "work-msg"}>
          <span className="work-msg-who">
            <strong>{text(`timeline.from.${item.from}`)}</strong>
            <span className="num">{clockOf(item.at)}</span>
            {item.waiting ? <span>{text("timeline.messageWaiting")}</span> : null}
          </span>
          {item.text === "" ? null : <div className="msg-text work-msg-text"><Markdown text={item.text} preserveBreaks /></div>}
          <SentAttachments attachments={item.attachments} />
        </div>
      );
    case "finished":
      return (
        <div className="work-end work-end--ok">
          <a className="work-pr" href={item.url} target="_blank" rel="noreferrer">
            <Icon name="pr" />
            {text("timeline.pullRequest", { number: item.pullRequest })}
            <Icon name="ext" />
          </a>
          {item.report.zh === "" ? null : <div className="msg-text work-report"><Markdown text={chineseOf(item.report)} preserveBreaks /></div>}
        </div>
      );
    case "delivered":
      return item.failed ? (
        <div className="reason">
          <strong>{text("work.failure.task-failed")}</strong>
          {item.report.zh === "" ? null : <div className="msg-text"><Markdown text={chineseOf(item.report)} preserveBreaks /></div>}
        </div>
      ) : (
        <div className="work-end">
          <DeliveryBody ticket={ticket.id} title={chineseOf(ticket.title)} at={item.at} text={item.text} files={item.files} />
          {item.report.zh === "" ? null : <div className="msg-text work-report"><Markdown text={chineseOf(item.report)} preserveBreaks /></div>}
        </div>
      );
    case "failed":
      return (
        <div className="reason">
          <strong>{text(`work.failure.${item.failure}`)}</strong>
          {item.reason === "" ? null : <span className="reason-raw">{item.reason}</span>}
        </div>
      );
    case "cleanup":
      return item.state === "failed" ? (
        <div className="reason">
          <strong>{text("timeline.cleanup.failed", { path: item.path })}</strong>
          {item.reason === "" ? null : <span className="reason-raw">{item.reason}</span>}
        </div>
      ) : (
        <div className="sysline">
          <Icon name="check" />
          <span>{text(`timeline.cleanup.${item.state}`, { path: item.path })}</span>
        </div>
      );
    case "stopped":
      return (
        <div className="sysline sysline--warn">
          <Icon name="stop" />
          <span>{item.saved ? text("timeline.workSaved") : text("timeline.workStopped")}</span>
        </div>
      );
  }
});

class HoldPlace extends Component<{ readonly before: number | null; readonly measure: () => (() => void) | null }> {
  override getSnapshotBeforeUpdate(previous: { readonly before: number | null }): (() => void) | null {
    return previous.before === this.props.before ? null : this.props.measure();
  }

  override componentDidUpdate(_props: unknown, _state: unknown, restore: (() => void) | null): void {
    restore?.();
  }

  override render() {
    return null;
  }
}

function OlderWork({ detail, load }: { readonly detail: DetailState; readonly load: () => void }) {
  const label = detail.paging === "failed" ? "ticket.workFailed" : !detail.paged ? "ticket.workLoading" : detail.paging === "loading" ? "ticket.olderWorkLoading" : "ticket.olderWork";
  return (
    <button className="ui-button ui-button-variant-outline ui-button-size-sm work-older" type="button" aria-disabled={detail.paging === "loading"} aria-busy={detail.paging === "loading"} onClick={load}>
      {text(label)}
    </button>
  );
}

function AttemptEntry({ entry, detail, ticket, now, actions }: { readonly entry: Extract<TimelineEntry, { readonly kind: "attempt" }>; readonly detail: DetailState; readonly ticket: Ticket; readonly now: number; readonly actions: TicketActions }) {
  const live = isWorkLive(entry);
  const logItems = entry.log?.items ?? [];
  const items = logItems.filter((item) => item.kind !== "tool");
  const tool = logItems.findLast((item): item is Extract<LogItem, { readonly kind: "tool" }> => item.kind === "tool" && item.state === "running") ?? null;
  const status = entry.status;
  const failed = status?.state === "failed";
  return (
    <li className={`tl tl--worker${live ? " tl--live" : ""}${failed ? " tl--bad" : ""}`}>
      <span className="tl-rail">
        <span className="tl-dot" />
      </span>
      <div className="tl-body">
        <div className="tl-head">
          <strong>{status === null ? text("timeline.attempt", { attempt: entry.number }) : engineName(status.engine)}</strong>
          {status === null ? null : <span className="mono">{`${status.model} · ${status.effort}`}</span>}
          {status === null ? null : (
            <span className="mono tl-machine">
              <Icon name="machine" />
              {status.machine}
            </span>
          )}
          {entry.number > 1 && status !== null ? <span className="z-badge z-badge-variant-secondary">{text("timeline.attempt", { attempt: entry.number })}</span> : null}
          <span className="muted">{momentOf(entry.at, now)}</span>
        </div>
        {entry.round === null ? null : (
          <div className="work-msg">
            <span className="work-msg-who">
              <strong>{entry.round.round === null ? text("timeline.retry") : text("timeline.round", { round: entry.round.round })}</strong>
              <span className="muted">{text(`loop.failure.${entry.round.failure.kind}`)}</span>
            </span>
            <div className="msg-text work-msg-text"><Markdown text={chineseOf(entry.round.guidance)} preserveBreaks /></div>
          </div>
        )}
        <div className="work-log">
          {entry.older ? <OlderWork detail={detail} load={actions.loadOlder} /> : null}
          {items.map((item, index) => (
            <div key={item.key} className="work-item">
              <WorkItem item={item} live={live} last={index === items.length - 1} ticket={ticket} actions={actions} />
            </div>
          ))}
          {live ? <LiveStatus tool={tool} idle={text("ticket.working")} /> : null}
        </div>
      </div>
    </li>
  );
}

function MoveEntry({ entry, now }: { readonly entry: Extract<TimelineEntry, { readonly kind: "move" }>; readonly now: number }) {
  const label = moveLabel(entry.move);
  const tone = label === "merged" || label === "delivered" ? " tl--ok" : label === "stopped" || label === "stuck" ? " tl--bad" : "";
  return (
    <li className={`tl${tone}`}>
      <span className="tl-rail">
        <span className="tl-dot" />
      </span>
      <div className="tl-body">
        <div className="tl-head">
          <strong>{text(`timeline.${label}`)}</strong>
          <span className="muted">{momentOf(entry.at, now)}</span>
        </div>
        {entry.move.reason === null ? null : <div className="tl-text">{chineseOf(entry.move.reason)}</div>}
      </div>
    </li>
  );
}

function SwitchEntry({ entry, now }: { readonly entry: Extract<TimelineEntry, { readonly kind: "switch" }>; readonly now: number }) {
  const item = entry.entry;
  const from = item.fromModel === undefined ? engineName(item.from) : `${engineName(item.from)}（${item.fromModel}）`;
  const to = item.to === null ? "" : engineName(item.to);
  const model = item.model ?? "";
  const effort = item.effort ?? "";
  const head = item.kind === "switched"
    ? item.fromModel !== undefined && item.from === item.to && item.fromModel !== item.model ? "timeline.switchedModel" : "timeline.switched"
    : item.kind === "waiting" ? "timeline.waitingProvider" : "timeline.providerBack";
  const body =
    item.kind === "switched"
      ? text(item.owner ? "timeline.switchedOwner" : "timeline.switchedBody", { from, to, model, effort })
      : item.kind === "waiting"
        ? item.until === null
          ? text("timeline.waitingBody", { from })
          : text("timeline.waitingAt", { from, time: momentOf(item.until, now) })
        : text("timeline.providerBackBody", { from });
  return (
    <li className={`tl${item.kind === "waiting" ? " tl--bad" : ""}`}>
      <span className="tl-rail">
        <span className="tl-dot" />
      </span>
      <div className="tl-body">
        <div className="tl-head">
          <strong>{text(head)}</strong>
          <span className="muted">{momentOf(entry.at, now)}</span>
        </div>
        <div className="tl-text">{body}</div>
        {item.reason === "" ? null : <div className="reason-raw">{item.reason}</div>}
      </div>
    </li>
  );
}

function FiledEntry({ ticket, now }: { readonly ticket: Ticket; readonly now: number }) {
  return (
    <li className="tl">
      <span className="tl-rail">
        <span className="tl-dot" />
      </span>
      <div className="tl-body">
        <div className="tl-head">
          <strong>{text("timeline.filed")}</strong>
          <span className="muted">{momentOf(ticket.createdAt, now)}</span>
        </div>
        <div className="tl-text">{chineseOf(ticket.summary)}</div>
      </div>
    </li>
  );
}

function ProblemBox({ problem, now }: { readonly problem: TicketProblem; readonly now: number }) {
  const tone = problemTone(problem);
  const [first, ...rest] = problemLines(problem, now);
  if (problem.kind === "waits") {
    return (
      <div className="chain-before">
        {problem.before.map((entry) => (
          <span key={entry.id} className="chain-before-item">
            <span className={`dot dot--${entry.state === "working" || entry.state === "verifying" ? "ok" : "mute"}`} />
            <span>{entry.title ?? (entry.code?.toUpperCase() ?? text("ticket.missing"))}</span>
          </span>
        ))}
      </div>
    );
  }
  return (
    <div className={tone === "bad" ? "reason" : tone === "warn" ? "reason reason--warn" : "reason reason--mute"} role={tone === "mute" ? undefined : "alert"}>
      <strong>{first}</strong>
      {rest.map((line) => (
        <span key={line} className="reason-raw">
          {line}
        </span>
      ))}
    </div>
  );
}

function OwnerMark({ owner }: { readonly owner: boolean }) {
  return owner ? (
    <span className="owner-mark" role="img" aria-label={text("ticket.ownerChose")} title={text("ticket.ownerChose")}>
      <Icon name="user" />
    </span>
  ) : null;
}

const ReassignFields = memo(function ReassignFields({ id, draft, machines, busy, change }: { readonly id: string; readonly draft: ReassignDraft; readonly machines: readonly MachineChoice[]; readonly busy: boolean; readonly change: (draft: ReassignDraft) => void }) {
  const options = draftOptions(draft, machines, useHiddenLevels());
  const unavailable = draftUnavailable(draft, machines);
  const marked = (value: string, missing: boolean) => (missing ? text("ticket.unavailableHere", { value }) : value);
  return (
    <div className="wcard-where">
      <div className="form-row">
        <label htmlFor={`${id}-machine`}>{text("chains.machine")}</label>
        <select className="ui-native-select" data-size="sm" id={`${id}-machine`} value={draft.machine ?? ""} disabled={busy || machines.length === 0} onChange={(event) => change(draftWithMachine(draft, event.target.value, machines))}>
          {draft.machine === null ? <option value="" /> : null}
          {options.machines.map((name) => (
            <option key={name} value={name}>
              {unavailable.machine && name === draft.machine ? text("ticket.machineUnavailable", { value: name }) : name}
            </option>
          ))}
        </select>
        {machines.length === 0 ? <p className="field-err">{text("ticket.noMachines")}</p> : unavailable.machine ? <p className="field-err">{text("ticket.machineElsewhere")}</p> : null}
      </div>
      <div className="form-row">
        <label htmlFor={`${id}-engine`}>{text("chains.engine")}</label>
        <select
          className="ui-native-select" data-size="sm"
          id={`${id}-engine`}
          value={draft.engine ?? ""}
          disabled={busy || options.engines.length === 0}
          onChange={(event) => {
            const engine = options.engines.find((entry) => entry === event.target.value);
            if (engine !== undefined) {
              change(draftWithEngine(draft, engine));
            }
          }}
        >
          {draft.engine === null ? <option value="" /> : null}
          {options.engines.map((engine) => (
            <option key={engine} value={engine}>
              {marked(text(`engine.${engine}`), unavailable.engine && engine === draft.engine)}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label htmlFor={`${id}-model`}>{text("chains.model")}</label>
        <select className="ui-native-select" data-size="sm" id={`${id}-model`} value={draft.model ?? ""} disabled={busy} onChange={(event) => change(draftWithModel(draft, event.target.value, machines))}>
          <option value="">{text("ticket.defaultModel")}</option>
          {options.models.map((model) => (
            <option key={model} value={model}>
              {marked(model, unavailable.model && model === draft.model)}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label htmlFor={`${id}-effort`}>{text("chains.effort")}</label>
        <select className="ui-native-select" data-size="sm" id={`${id}-effort`} value={draft.effort ?? ""} disabled={busy || draft.model === null} onChange={(event) => change(draftWithEffort(draft, event.target.value))}>
          {draft.effort === null ? <option value="" /> : null}
          {options.efforts.map((effort) => (
            <option key={effort} value={effort}>
              {marked(effort, unavailable.effort && effort === draft.effort)}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
});

interface ReassignForm {
  readonly machines: readonly MachineChoice[];
  readonly draft: ReassignDraft;
}

function Reassign({ ticket, actions, done }: { readonly ticket: Ticket; readonly actions: TicketActions; readonly done: () => void }) {
  const [form, setForm] = useState<ReassignForm | "loading" | "failed">("loading");
  const [sending, setSending] = useState(false);
  const latest = useRef(ticket);
  latest.current = ticket;
  const opened = useRef(0);
  const load = useCallback(() => {
    const request = ++opened.current;
    setForm("loading");
    void actions.reassignOptions(latest.current.id).then((found) => {
      if (request !== opened.current) {
        return;
      }
      if (found === undefined) {
        setForm("failed");
        return;
      }
      const machines = reassignMachines(latest.current, found.machines);
      setForm({ machines, draft: initialDraft(latest.current, found.choice, machines) });
    });
  }, [actions]);
  useEffect(() => {
    load();
    return () => {
      opened.current += 1;
    };
  }, [load]);
  const change = useCallback((draft: ReassignDraft) => setForm((held) => (typeof held === "string" ? held : { ...held, draft })), []);
  const chosen = typeof form === "string" ? undefined : reassignChange(form.draft, form.machines);
  const submit = async () => {
    if (chosen === undefined || sending) {
      return;
    }
    setSending(true);
    const ok = await actions.reassign(ticket.id, chosen);
    setSending(false);
    if (ok) {
      done();
    }
  };
  return (
    <form
      className="reassign"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {form === "loading" ? (
        <p className="reassign-note" role="status">{text("ticket.reassignLoading")}</p>
      ) : form === "failed" ? (
        <div className="reassign-failed">
          <p className="field-err" role="alert">{text("ticket.reassignLoadFailed")}</p>
          <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" onClick={load}>
            {text("ticket.reassignRetry")}
          </button>
        </div>
      ) : (
        <ReassignFields id={`reassign-${ticket.id}`} draft={form.draft} machines={form.machines} busy={sending} change={change} />
      )}
      <div className="panel-actions">
        <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" onClick={done} disabled={sending}>
          {text("ticket.cancel")}
        </button>
        <button className={`ui-button ui-button-variant-default ui-button-size-sm${sending ? " is-busy" : ""}`} type="submit" disabled={sending || chosen === undefined} aria-busy={sending}>
          <Icon name="swap" />
          {text("ticket.reassign")}
        </button>
      </div>
    </form>
  );
}

type StopStep = "idle" | "armed" | "sending";

function Actions({ ticket, actions }: { readonly ticket: Ticket; readonly actions: TicketActions }) {
  const offers = panelOffers(ticket);
  const [stop, setStop] = useState<StopStep>("idle");
  const [reassigning, setReassigning] = useState(false);
  const closeReassign = useCallback(() => setReassigning(false), []);
  useEffect(() => {
    setStop("idle");
    setReassigning(false);
  }, [ticket.id]);
  if (!offers.stop && !offers.reassign) {
    return null;
  }
  if (reassigning) {
    return <Reassign key={ticket.id} ticket={ticket} actions={actions} done={closeReassign} />;
  }
  if (stop === "armed") {
    return (
      <div className="panel-actions" key="armed">
        <button
          key="confirm"
          className="ui-button ui-button-variant-destructive ui-button-size-sm"
          type="button"
          onClick={() => {
            setStop("sending");
            void actions.stop(ticket.id).then(() => setStop("idle"));
          }}
        >
          <Icon name="stop" />
          {text(ticket.state === "pending" ? "ticket.abandon" : "ticket.stop")}
        </button>
        <button key="cancel" className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" autoFocus onClick={() => setStop("idle")}>
          {text("ticket.cancel")}
        </button>
      </div>
    );
  }
  return (
    <div className="panel-actions" key="idle">
      {offers.reassign ? (
        <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" disabled={stop === "sending"} onClick={() => setReassigning(true)}>
          <Icon name="swap" />
          {text("ticket.reassign")}
        </button>
      ) : null}
      {offers.stop ? (
        <button className={`ui-button ui-button-variant-destructive ui-button-size-sm${stop === "sending" ? " is-busy" : ""}`} type="button" disabled={stop === "sending"} aria-busy={stop === "sending"} onClick={() => setStop("armed")}>
          <Icon name="stop" />
          {text(ticket.state === "pending" ? "ticket.abandon" : "ticket.stop")}
        </button>
      ) : null}
    </div>
  );
}

function Panel({ ticket, known, actions, openApproval, now }: { readonly openApproval: () => void; readonly ticket: Ticket; readonly known: ReadonlyMap<number, Ticket>; readonly actions: TicketActions; readonly now: number }) {
  const repository = ticketProject(ticket);
  const [open, setOpen] = useState(false);
  const phase = ticketPhase(ticket);
  const problem = ticketProblem(ticket, known);
  const by = ticket.chosenBy;
  const ownerMachine = ticket.ownerChoice.machine ?? (ticket.machinePinned ? ticket.requiredMachine : null);
  const brain = (by?.machine === "brain" || (!by && ownerMachine === null)) ? ticket.brainMachine : undefined;
  const work = ticket.work;
  const machine = work?.machine ?? ticket.machine;
  const engine = work?.engine ?? ticket.engine;
  const verification = ticket.verification;
  const providerNote = ticket.engine === null ? null : providerNoteText(by?.skipped, { engine: ticket.engine, machine: ticket.machine, movedFrom: by?.movedFrom });
  const rest = `ticket-panel-${ticket.id}`;
  const merged = new Set(mergedIssueNumbers(ticket));
  return (
    <aside className={open ? "panel" : "panel is-collapsed"} aria-label={text("ticket.panel")}>
      <div className="panel-sec panel-sec--summary">
        <div className="panel-summary">
          <PhaseStatus phase={phase} />
          <span className="spacer" />
          <button className="ui-button ui-button-variant-ghost ui-button-size-sm panel-toggle" type="button" aria-expanded={open} aria-controls={rest} onClick={() => setOpen(!open)}>
            {open ? text("ticket.less") : text("ticket.more")}
          </button>
        </div>
        {problem === null ? null : <ProblemBox problem={problem} now={now} />}
        {ticket.approval === undefined ? null : <button className="ui-button ui-button-variant-default ui-button-size-sm panel-approval" type="button" onClick={openApproval}><Icon name="check" />{text("ticket.openApproval")}</button>}
        <dl className="kv">
          {machine === null || engine === null ? null : (
            <>
              <dt>{text("ticket.where")}</dt>
              <dd className="mono">{`${machine} · ${engineName(engine)}`}</dd>
            </>
          )}
          {providerNote === null ? null : (
            <>
              <dt>{text("ticket.providerNote")}</dt>
              <dd>{providerNote}</dd>
            </>
          )}
          {ticket.pullRequest === null || ticket.repository === null ? null : (
            <>
              <dt>{text("ticket.pullRequest")}</dt>
              <dd>
                <a className="mono" href={`${githubRepository(ticket.repository)}/pull/${ticket.pullRequest}`} target="_blank" rel="noreferrer">
                  {`#${ticket.pullRequest}`}
                </a>
              </dd>
            </>
          )}
          {verification === null || verification.rule === null ? null : (
            <>
              <dt>{text("ticket.rule")}</dt>
              <dd>{text(`verification.rule.${verification.rule}`)}</dd>
            </>
          )}
          {verification === null || verification.pipeline === null ? null : (
            <>
              <dt>{text("ticket.pipeline")}</dt>
              <dd>
                <a className="mono" href={verification.pipeline.url} target="_blank" rel="noreferrer">
                  {`#${verification.pipeline.number}`}
                </a>
              </dd>
            </>
          )}
          {verification?.rerun === undefined ? null : (
            <>
              <dt>{text("ticket.rerun")}</dt>
              <dd>
                {text(`verification.rerun.${verification.rerun.state}`)}
                <div>{chineseOf(verification.rerun.reason)}</div>
                {verification.rerun.checks.map((check) => (
                  <div key={check} className="mono">{check}</div>
                ))}
              </dd>
            </>
          )}
          {ticket.round > 0 ? (
            <>
              <dt>{text("ticket.round")}</dt>
              <dd>{text("ticket.roundValue", { round: ticket.round })}</dd>
            </>
          ) : null}
        </dl>
        <Actions ticket={ticket} actions={actions} />
      </div>
      <div className="panel-rest" id={rest}>
        {ticket.issues.length === 0 ? null : (
          <div className="panel-sec">
            <h3>{text("ticket.issues")}</h3>
            <ol className="chain-issues">
              {ticket.issues.map((issue) => (
                <li key={`${issue.repository}#${issue.number}`} className={merged.has(issue.number) ? "chain-issue is-merged" : "chain-issue"}>
                  <a className="check-title" href={issue.url} target="_blank" rel="noreferrer">
                    {chineseOf(issue.title)}
                  </a>
                  <span className="check-meta mono">{`#${issue.number}`}</span>
                  {merged.has(issue.number) ? <Icon name="check" /> : null}
                </li>
              ))}
            </ol>
          </div>
        )}
        {ticket.pullRequests.length === 0 ? null : (
          <div className="panel-sec">
            <h3>{text("ticket.pullRequest")}</h3>
            <ol className="chain-pulls">
              {ticket.pullRequests.map((pull) => (
                <li key={pull.number} className="chain-pull">
                  <span className="status">
                    <span className={`dot dot--${pullRequestTones[pull.state]}`} />
                    <span>{text(`ticket.pullState.${pull.state}`)}</span>
                  </span>
                  <a className="mono" href={pull.url} target="_blank" rel="noreferrer">
                    {`#${pull.number}`}
                  </a>
                  <span className="check-meta mono">{pull.closes.map((number) => `#${number}`).join(" ")}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
        {repository === null ? null : (
          <div className="panel-sec">
            <h3>{text("ticket.code")}</h3>
            <dl className="kv">
              <dt>{text("ticket.repository")}</dt>
              <dd>
                <a className="mono" href={githubRepository(repository)} target="_blank" rel="noreferrer">
                  {repository}
                </a>
              </dd>
              {ticket.repository === null ? null : ticket.form === "task" ? (
                <>
                  <dt>{text("ticket.commit")}</dt>
                  <dd className="mono">
                    {ticket.commit === null ? (
                      (ticket.commitRef ?? "—")
                    ) : (
                      <a href={`${githubRepository(ticket.repository)}/commit/${ticket.commit}`} target="_blank" rel="noreferrer">
                        {ticket.commit.slice(0, 7)}
                      </a>
                    )}
                  </dd>
                </>
              ) : (
                <>
                  <dt>{text("ticket.branch")}</dt>
                  <dd className="mono">
                    {ticket.branch === null ? (
                      "—"
                    ) : (
                      <a href={`${githubRepository(ticket.repository)}/tree/${ticket.branch}`} target="_blank" rel="noreferrer">
                        {ticket.branch}
                      </a>
                    )}
                  </dd>
                </>
              )}
            </dl>
          </div>
        )}
        <div className="panel-sec">
          <h3>{text("ticket.run")}</h3>
          <dl className="kv">
            <dt>{text("ticket.machine")}</dt>
            <dd className="mono">
              {ticket.machine ?? ownerMachine ?? brain?.name ?? "—"}
              <OwnerMark owner={by?.machine === "owner" || (!by && ownerMachine !== null)} />
              {brain ? <div>{text("chains.brainMachine", { reason: chineseOf(brain.reason) })}</div> : null}
            </dd>
            <dt>{text("ticket.engine")}</dt>
            <dd>
              {ticket.engine === null ? "—" : engineName(ticket.engine)}
              <OwnerMark owner={by?.engine === "owner"} />
            </dd>
            <dt>{text("ticket.model")}</dt>
            <dd className="mono">
              {ticket.model ?? "—"}
              <OwnerMark owner={by?.model === "owner"} />
            </dd>
            <dt>{text("ticket.effort")}</dt>
            <dd className="mono">
              {ticket.effort ?? "—"}
              <OwnerMark owner={by?.effort === "owner"} />
            </dd>
            {ticket.ran === null ? null : (
              <>
                <dt>{text("ticket.ran")}</dt>
                <dd className="mono">
                  {ticket.ran.machine === ticket.machine && ticket.ran.engine === ticket.engine
                    ? `${ticket.ran.model} · ${ticket.ran.effort}`
                    : `${ticket.ran.machine} · ${engineName(ticket.ran.engine)} · ${ticket.ran.model} · ${ticket.ran.effort}`}
                </dd>
              </>
            )}
          </dl>
        </div>
      </div>
    </aside>
  );
}

function Reply({ ticket, send }: { readonly ticket: number; readonly send: (text: string, attachments: readonly string[], id: string) => Promise<boolean> }) {
  const draftKey = `ticket:${ticket}`;
  const { draft: { text: draft, attempt }, sending, update, begin } = useComposerDraft(draftKey);
  const field = useRef<HTMLTextAreaElement>(null);
  const attaching = useAttachments(draftKey);
  const empty = draft.trim() === "" && attaching.items.length === 0;

  useLayoutEffect(() => {
    const element = field.current;
    if (element !== null) {
      element.style.height = "auto";
      element.style.height = `${Math.min(element.scrollHeight + 2, 200)}px`;
    }
  }, [draft]);

  const submit = async () => {
    const message = draft.trim();
    if (empty || sending) {
      return;
    }
    const finish = begin();
    const attachments = await attaching.settle();
    let sent = false;
    if (attachments !== undefined) {
      const current = sendAttempt(attempt, JSON.stringify([message, attachments]));
      update({ attempt: current });
      sent = await send(message, attachments, current.id);
    }
    finish(sent);
    if (sent) {
      attaching.clear();
    }
    field.current?.focus();
  };

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (sendsOnEnter(event)) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <form
      className="steer"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onDragOver={attaching.over}
      onDrop={attaching.drop}
    >
      <PendingList attaching={attaching} />
      <div className="reply">
        <AttachButton add={attaching.add} />
        <textarea
          ref={field}
          className="ui-textarea" data-size="md"
          rows={1}
          value={draft}
          aria-label={text("ticket.reply")}
          onChange={(event) => update({ text: event.target.value })}
          onKeyDown={keyDown}
          onPaste={attaching.paste}
        />
        <button className={`ui-button ui-button-variant-default ui-button-size-default${sending ? " is-busy" : ""}`} type="submit" aria-label={text("composer.send")} disabled={empty || sending}>
          <Icon name="send" />
        </button>
      </div>
    </form>
  );
}

export function TicketView({ detail, known, actions, origin, popup = false, backHref, backLabel, back, ticketHref, openTicket, openApproval, now }: TicketViewProps) {
  const entries = useMemo(() => (detail === null ? [] : timeline(detail)), [detail]);
  const following = useRef(false);
  const [ends, setEnds] = useState({ top: true, bottom: true });
  const list = useRef<HTMLOListElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);
  const filled = useRef(0);
  const sizedWidth = useRef(0);
  const scroller = () => page.current?.closest<HTMLElement>(".main, #main") ?? null;
  const ticket = detail?.ticket ?? null;
  const id = detail?.id ?? null;
  const canLoad = useRef(false);
  canLoad.current = detail !== null && detail.paged && detail.paging === "idle" && hasOlderWork(detail);

  const olderWithin = (main: HTMLElement, margin: number) => {
    const marker = list.current?.querySelector(".work-older");
    if (!canLoad.current || marker == null || main.clientHeight === 0) return false;
    const bounds = main.getBoundingClientRect();
    const place = marker.getBoundingClientRect();
    return place.bottom >= bounds.top - margin && place.top <= bounds.bottom;
  };

  const holdPlace = () => {
    const main = scroller();
    if (main === null || list.current === null || following.current || main.scrollTop <= 1) return null;
    const top = main.getBoundingClientRect().top;
    const item = [...list.current.querySelectorAll(".work-item")].find((element) => element.getBoundingClientRect().bottom > top);
    if (item === undefined) return null;
    const offset = item.getBoundingClientRect().top;
    return () => {
      main.scrollTop += item.getBoundingClientRect().top - offset;
      lastTop.current = main.scrollTop;
    };
  };

  const sizeItems = () => {
    const element = list.current;
    if (element === null || element.offsetHeight === 0) return;
    if (sizedWidth.current !== element.offsetWidth) {
      sizedWidth.current = element.offsetWidth;
      for (const item of element.querySelectorAll<HTMLElement>(".work-item[data-sized]")) delete item.dataset["sized"];
    }
    const items = [...element.querySelectorAll<HTMLElement>(".work-item:not([data-sized])")];
    const heights = items.map((item) => Number.parseFloat(getComputedStyle(item).height) + halfLayoutUnit);
    items.forEach((item, index) => {
      item.style.setProperty("contain-intrinsic-block-size", `auto ${heights[index]}px`);
      item.dataset["sized"] = "";
    });
  };

  useLayoutEffect(() => {
    following.current = true;
    filled.current = 0;
    const main = scroller();
    if (main === null) {
      return;
    }
    main.scrollTop = main.scrollHeight;
    lastTop.current = main.scrollTop;
    const scrolled = () => {
      const distance = main.scrollHeight - main.scrollTop - main.clientHeight;
      following.current = distance < nearBottom;
      setEnds({ top: main.scrollTop <= 1, bottom: distance <= 1 });
      const up = main.scrollTop < lastTop.current;
      lastTop.current = main.scrollTop;
      if (up && olderWithin(main, main.clientHeight / 2)) actions.loadOlder();
    };
    scrolled();
    main.addEventListener("scroll", scrolled, { passive: true });
    return () => main.removeEventListener("scroll", scrolled);
  }, [id, origin, actions]);

  useLayoutEffect(() => {
    sizeItems();
    const main = scroller();
    if (main !== null && following.current) {
      main.scrollTop = main.scrollHeight;
      setEnds({ top: main.scrollTop <= 1, bottom: main.scrollHeight - main.scrollTop - main.clientHeight <= 1 });
      if (filled.current < automaticPages && olderWithin(main, 0)) {
        filled.current += 1;
        actions.loadOlder();
      }
    }
  }, [entries, origin, actions]);

  useEffect(() => {
    const element = list.current;
    const main = scroller();
    if (element === null || main === null || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => {
      sizeItems();
      if (following.current) {
        main.scrollTop = main.scrollHeight;
      }
      setEnds({ top: main.scrollTop <= 1, bottom: main.scrollHeight - main.scrollTop - main.clientHeight <= 1 });
    });
    observer.observe(element);
    observer.observe(main);
    return () => observer.disconnect();
  }, [ticket !== null, origin]);

  const jump = (end: "top" | "bottom") => {
    const main = scroller();
    if (main === null || ends[end]) return;
    following.current = end === "bottom";
    main.scrollTop = end === "top" ? 0 : main.scrollHeight;
    lastTop.current = main.scrollTop;
    setEnds({ top: main.scrollTop <= 1, bottom: main.scrollHeight - main.scrollTop - main.clientHeight <= 1 });
  };

  const showApproval = () => {
    const approval = ticket?.approval;
    if (approval === undefined) return;
    const plan = approval.kind === "adoption" && list.current?.querySelector('.adoption-card[data-state="pending"]');
    if (plan) {
      following.current = false;
      plan.scrollIntoView({ block: "start" });
    } else {
      openApproval?.(cardKey("approval", approval.id));
    }
  };

  const send = useCallback(
    async (message: string, attachments: readonly string[], sendId: string) => {
      if (ticket === null) {
        return false;
      }
      following.current = true;
      return actions.message(ticket.id, message, attachments, sendId);
    },
    [actions, ticket],
  );

  const retry = detail?.failed !== true ? null : (
    <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" onClick={() => actions.retry(detail.id)}>
      {text("read.retry")}
    </button>
  );

  const backLink = popup ? null : (
    <a className="back" href={backHref} onClick={(event) => followLink(event, back)}>
      <Icon name="back" />
      {backLabel ?? text(`navigation.${origin}`)}
    </a>
  );

  if (detail === null || ticket === null) {
    return (
      <div className="page ticket-page" ref={page}>
        <div className="dhead">{backLink}</div>
        {detail?.missing === true ? (
          <div className="empty">
            <strong>{text("ticket.missing")}</strong>
          </div>
        ) : retry === null ? (
          <div className="empty" role="status">
            <strong>{text("read.loading")}</strong>
          </div>
        ) : (
          <div className="empty" role="alert">
            <Icon name="alert" />
            <strong>{text("read.failed")}</strong>
            {retry}
          </div>
        )}
      </div>
    );
  }

  const offers = panelOffers(ticket);
  const repository = ticketProject(ticket);

  return (
    <div className="page ticket-page" ref={page}>
      <div className="dhead">
        {backLink}
        <div className="meta-row">
          <PhaseStatus phase={ticketPhase(ticket)} />
          <span className="z-badge z-badge-variant-secondary badge-mono">{ticket.code.toUpperCase()}</span>
          {repository === null ? null : (
            <span className="z-badge z-badge-variant-secondary badge-mono">
              <Icon name="repo" />
              {repository}
            </span>
          )}
          <span className="z-badge z-badge-variant-secondary">{text(kindKey(ticket))}</span>
          {ticket.scheduleRun === undefined ? null : <span className="z-badge z-badge-variant-secondary">{text("schedule.ticket")}</span>}
          <RepairChip ticket={ticket} />
          {ticket.repairs === null ? null : (
            <a className="z-badge z-badge-variant-secondary badge-mono" href={ticketHref(ticket.repairs)} onClick={(event) => followLink(event, () => openTicket(ticket.repairs ?? 0))}>
              {text("ticket.repairs", { ticket: ticket.repairsReference?.split("-")[0] ?? known.get(ticket.repairs)?.code ?? "?" })}
            </a>
          )}
          {ticket.repairedBy === null ? null : (
            <a className="z-badge z-badge-variant-secondary badge-mono" href={ticketHref(ticket.repairedBy)} onClick={(event) => followLink(event, () => openTicket(ticket.repairedBy ?? 0))}>
              {text("ticket.repairedBy", { ticket: ticket.repairedByReference?.split("-")[0] ?? known.get(ticket.repairedBy)?.code ?? "?" })}
            </a>
          )}
        </div>
        <h2>{chineseOf(ticket.title)}</h2>
      </div>
      <div className="detail">
        <div className="detail-main">
          <HoldPlace before={detail.before} measure={holdPlace} />
          {retry === null ? null : (
            <div className="reason ticket-unread" role="alert">
              <strong>{text("read.failed")}</strong>
              {retry}
            </div>
          )}
          <Decisions ticket={ticket} review={actions.review} />
          <UiScreenshots reports={ticket.pullRequests.flatMap((pull) => pull.screenshots === undefined || pull.state === "closed" ? [] :
            [{ ticket: ticket.id, pullRequest: pull.number, images: pull.screenshots.images }])} />
          <ol className="timeline" ref={list} aria-label={text("ticket.timeline")}>
            {entries.map((entry) => {
              switch (entry.kind) {
                case "filed":
                  return <FiledEntry key={entry.key} ticket={ticket} now={now} />;
                case "move":
                  return <MoveEntry key={entry.key} entry={entry} now={now} />;
                case "switch":
                  return <SwitchEntry key={entry.key} entry={entry} now={now} />;
                case "attempt":
                  return <AttemptEntry key={entry.key} entry={entry} detail={detail} ticket={ticket} now={now} actions={actions} />;
              }
            })}
          </ol>
          {offers.reply ? <Reply key={ticket.id} ticket={ticket.id} send={send} /> : null}
        </div>
        <div className="detail-side">
          <Panel ticket={ticket} known={known} actions={actions} openApproval={showApproval} now={now} />
          {ends.top && ends.bottom ? null : (
            <div className="ticket-jump" role="group" aria-label={text("ticket.timeline")}>
              <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" title={text("ticket.jumpTop")} disabled={ends.top} onClick={() => jump("top")}>
                <Icon name="up" />
                {text("ticket.jumpTopShort")}
              </button>
              <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" title={text("ticket.jumpBottom")} disabled={ends.bottom} onClick={() => jump("bottom")}>
                <Icon name="down" />
                {text("ticket.jumpBottomShort")}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
