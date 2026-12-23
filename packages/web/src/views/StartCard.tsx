import { useState, type ReactNode } from "react";
import { providerGapText, providerNoteText, text } from "@super-agent2/catalog";
import { needsPhone, chineseOf, providerSettled, type ChainBefore, type ChoiceChange, type StartCard as Card, ticketProject } from "@super-agent2/protocol";
import type { StartView } from "../live/chains.js";
import { canStartCard, changeOfEffort, changeOfEngine, changeOfMachine, changeOfModel, choiceOptions } from "../live/choice.js";
import { useHiddenLevels } from "../live/features.js";
import { kindKey } from "../live/phase.js";
import { type CardUse, type WaitingState, useOf } from "../live/waiting.js";
import { Icon } from "../parts/icons.js";
import { failureText } from "./HoldCard.js";
import { RepairChip, TicketCodeLabel } from "./TicketParts.js";

export function AbandonButton({ ticket, stop, children }: { readonly ticket: number; readonly stop: (ticket: number) => Promise<boolean>; readonly children?: ReactNode }) {
  const [step, setStep] = useState<"idle" | "armed" | "sending">("idle");
  return <span className="start-actions">
    <button type="button" className={step === "armed" ? "ui-button ui-button-variant-destructive ui-button-size-sm" : "ui-button ui-button-variant-destructive ui-button-size-sm"} disabled={step === "sending"} onClick={() => {
      if (step === "idle") setStep("armed");
      else { setStep("sending"); void stop(ticket).then(() => setStep("idle")); }
    }}>{text("ticket.abandon")}</button>
    {step === "armed" ? <button type="button" className="ui-button ui-button-variant-outline ui-button-size-sm" onClick={() => setStep("idle")}>{text("ticket.cancel")}</button> : null}
    {step === "idle" ? children : null}
  </span>;
}

export interface StartCardProps {
  readonly card: Card;
  readonly use: CardUse;
  readonly focused: boolean;
  readonly inDialog?: boolean;
  readonly start: () => void;
  readonly choose: (change: ChoiceChange) => void;
  readonly stop?: (ticket: number) => Promise<boolean>;
}

function Choice({ card, busy, choose }: { readonly card: Card; readonly busy: boolean; readonly choose: (change: ChoiceChange) => void }) {
  const options = choiceOptions(card, useHiddenLevels());
  const { choice } = card;
  const id = `choice-${card.ticket.id}`;
  const pinnedMachine = card.ticket.machinePinned || (choice.by.machine === "brain" && card.ticket.brainMachine?.constraint === "hard");
  const owned = (field: "machine" | "engine" | "model" | "effort") => (choice.by[field] === "owner" ? "ui-native-select start-owned" : "ui-native-select");
  return (
    <div className="wcard-where">
      <div className="form-row">
        <label htmlFor={`${id}-machine`}>{text("chains.machine")}</label>
        <select
          data-size="sm"
          className={owned("machine")}
          id={`${id}-machine`}
          value={choice.machine ?? ""}
          disabled={busy || options.machines.length === 0}
          onChange={(event) => choose(changeOfMachine(card, event.target.value))}
        >
          {choice.machine === null ? <option value="" /> : null}
          {options.machines.map((name) => (
            <option key={name} value={name}>
              {pinnedMachine && name === choice.machine ? text("chains.pinned", { value: name }) : name}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label htmlFor={`${id}-engine`}>{text("chains.engine")}</label>
        <select
          data-size="sm"
          className={owned("engine")}
          id={`${id}-engine`}
          value={choice.engine ?? ""}
          disabled={busy || options.engines.length === 0}
          onChange={(event) => {
            const engine = options.engines.find((entry) => entry === event.target.value);
            if (engine !== undefined) {
              choose(changeOfEngine(engine));
            }
          }}
        >
          {choice.engine === null ? <option value="" /> : null}
          {options.engines.map((engine) => (
            <option key={engine} value={engine}>
              {card.ticket.enginePin !== undefined && engine === choice.engine ? text("chains.pinned", { value: text(`engine.${engine}`) }) : text(`engine.${engine}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label htmlFor={`${id}-model`}>{text("chains.model")}</label>
        <select
          data-size="sm"
          className={owned("model")}
          id={`${id}-model`}
          value={choice.model ?? ""}
          disabled={busy || options.models.length === 0}
          onChange={(event) => {
            if (event.target.value !== "") {
              choose(changeOfModel(card, event.target.value));
            }
          }}
        >
          {choice.model === null ? <option value="" /> : null}
          {options.models.map((model) => (
            <option key={model} value={model}>
              {model}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label htmlFor={`${id}-effort`}>{text("chains.effort")}</label>
        <select
          data-size="sm"
          className={owned("effort")}
          id={`${id}-effort`}
          value={choice.effort ?? ""}
          disabled={busy || options.efforts.length === 0}
          onChange={(event) => {
            if (event.target.value !== "") {
              choose(changeOfEffort(event.target.value));
            }
          }}
        >
          {choice.effort === null ? <option value="" /> : null}
          {options.efforts.map((effort) => (
            <option key={effort} value={effort}>
              {effort}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

export function ProviderNote({ choice }: { readonly choice: Card["choice"] }) {
  if (!providerSettled(choice) || choice.engine === null) return null;
  const note = providerNoteText(choice.by.skipped, { engine: choice.engine, machine: choice.machine, movedFrom: choice.by.movedFrom });
  return note === null ? null : <p className="chain-reason">{note}</p>;
}

export function MissingChoices({ card }: { readonly card: Card }) {
  const { ticket, choice } = card;
  const machine = choice.machine;
  const usb = needsPhone(ticket) && (machine === null ? choice.missing.includes("machine") : !card.machines.some((item) => item.name === machine && item.phone));
  return choice.missing.length === 0 && !usb ? null : (
    <ul className="chain-missing">
      {usb ? <li>{machine === null ? text("ticket.usbMissing") : text("ticket.usbDetached", { machine })}</li> : null}
      {choice.missing.map((part) => {
        if (usb && part === "machine") return null;
        const key = part === "provider" && ticket.enginePin !== undefined ? "pinnedProvider"
          : part === "machine" && ticket.machinePinned === true ? "pinnedMachine"
            : part;
        return <li key={part}>{text(`chains.missing.${key}`)}</li>;
      })}
      {providerSettled(choice) ? null : choice.by.skipped?.map((gap) => <li key={gap.engine}>{providerGapText(gap)}</li>)}
    </ul>
  );
}

export function StartCard({ card, use, focused, start, choose, stop, inDialog = false }: StartCardProps) {
  const { ticket } = card;
  const repository = ticketProject(ticket);
  const sending = use.step === "sending";
  const startButton = canStartCard(card) ? <button className={`ui-button ui-button-variant-default ui-button-size-default${sending ? " is-busy" : ""}`} type="button" disabled={sending} aria-busy={sending} onClick={start}><Icon name="check" />{text("chains.start")}</button> : null;
  return (
    <article className={focused ? "wcard wcard--focus" : "wcard"} id={`card-${card.key}`} data-card={card.key} aria-label={`${chineseOf(ticket.title)} ${ticket.code.toUpperCase()}`}>
      <div className="wcard-kind">
        {repository === null ? null : (
          <span className="z-badge z-badge-variant-secondary badge-mono">
            <Icon name="repo" />
            {repository}
          </span>
        )}
        <span className="z-badge z-badge-variant-secondary">{text(kindKey(ticket))}</span>
        <RepairChip ticket={ticket} />
        {ticket.difficulty === null ? null : <span className="z-badge z-badge-variant-secondary">{text(`ticket.difficulty.${ticket.difficulty}`)}</span>}
        {ticket.platform === null ? null : <span className="z-badge z-badge-variant-secondary">{text(`ticket.platform.${ticket.platform}`)}</span>}
      </div>
      {inDialog || ticket.issues.length > 0 ? null : (
        <>
          <p className="card-title"><TicketCodeLabel code={ticket.code} /> {chineseOf(ticket.title)}</p>
          <p className="chain-reason">{chineseOf(ticket.summary)}</p>
        </>
      )}
      {ticket.difficultyReason === null ? null : <p className="chain-reason">{chineseOf(ticket.difficultyReason)}</p>}
      <ol className="chain-issues" aria-label={text("chains.issues")}>
        {ticket.issues.map((issue) => (
          <li key={`${issue.repository}#${issue.number}`} className="chain-issue">
            <span className="check-title">{chineseOf(issue.title)}</span>
            <span className="check-meta mono">{`#${issue.number}`}</span>
          </li>
        ))}
      </ol>
      <Choice card={card} busy={sending} choose={choose} />
      <p className="chain-reason">
        {card.choice.by.machine === "brain" && ticket.brainMachine
          ? text("chains.brainMachine", { reason: chineseOf(ticket.brainMachine.reason) })
          : card.choice.by.machine === "owner" ? text("chains.ownerMachine") : text("chains.defaultMachine")}
      </p>
      <ProviderNote choice={card.choice} />
      <MissingChoices card={card} />
      {use.failure === null ? null : (
        <p className="field-err" role="alert">
          {failureText(use.failure)}
        </p>
      )}
      <div className="card-actions start-card-actions">
        {stop === undefined ? startButton : <AbandonButton ticket={ticket.id} stop={stop}>{startButton}</AbandonButton>}
      </div>
    </article>
  );
}

function Before({ before }: { readonly before: readonly ChainBefore[] }) {
  return (
    <div className="chain-before">
      {before.map((entry) => (
        <span key={entry.id} className="chain-before-item">
          <span className={`dot dot--${entry.state === "working" || entry.state === "verifying" ? "ok" : "mute"}`} />
          <span>{chineseOf(entry.title)}</span>
        </span>
      ))}
    </div>
  );
}

export interface StartBlocksProps {
  readonly view: StartView;
  readonly waiting: WaitingState;
  readonly focus: string | null;
  readonly start: (keys: readonly string[]) => void;
  readonly choose: (key: string, change: ChoiceChange) => void;
}

export function StartBlocks({ view, waiting, focus, start, choose }: StartBlocksProps) {
  const total = view.all.length;
  const allIdle = view.all.every((key) => useOf(waiting, key).step === "idle");
  const startAll =
    total > 1 ? (
      <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" disabled={!allIdle} onClick={() => start(view.all)}>
        <Icon name="check" />
        {text("chains.startAll")}
      </button>
    ) : null;
  const one = (card: Card) => (
    <StartCard
      key={card.key}
      card={card}
      use={useOf(waiting, card.key)}
      focused={focus === card.key}
      start={() => start([card.key])}
      choose={(change) => choose(card.key, change)}
    />
  );
  return (
    <>
      {view.now.length > 0 ? (
        <div className="chain-block" aria-label={text("chains.now")}>
          <div className="chain-head">
            <h3>{text("chains.now")}</h3>
            <span className="spacer" />
            {startAll}
          </div>
          <div className="chain-stack">{view.now.map(one)}</div>
        </div>
      ) : null}
      {view.later.length > 0 ? (
        <div className="chain-block" aria-label={text("chains.later")}>
          <div className="chain-head">
            <h3>{text("chains.later")}</h3>
            <span className="spacer" />
            {view.now.length > 0 ? null : startAll}
          </div>
          {view.later.map((group) => (
            <div key={group.key} className="chain-group">
              <Before before={group.before} />
              <div className="chain-stack">{group.cards.map(one)}</div>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
