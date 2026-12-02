import { text } from "@super-agent2/catalog";
import type { HoldCard as Card } from "@super-agent2/protocol";
import type { Failure } from "../hub/api.js";
import { type CardUse, type Verdict } from "../live/waiting.js";
import { rawSegments } from "../live/raw.js";
import { Icon } from "../parts/icons.js";
import { clockOf } from "./Entries.js";

export function failureText(failure: Failure): string {
  return failure === "network" || failure === "timeout" ? text(`failure.${failure}`) : text(`refusal.${failure}`);
}

export interface HoldCardProps {
  readonly card: Card;
  readonly use: CardUse;
  readonly focused: boolean;
  readonly answer: (verdict: Verdict) => void;
}

export function HoldCard({ card, use, focused, answer }: HoldCardProps) {
  const { command, hold } = card;
  const sending = use.step === "sending";
  const busy = (verdict: Verdict) => (sending && use.verdict === verdict ? " is-busy" : "");
  return (
    <article className={focused ? "wcard wcard--focus" : "wcard"} id={`card-${card.key}`} data-card={card.key} aria-labelledby={`card-${card.key}-form`}>
      <div className="wcard-kind">
        <h3 id={`card-${card.key}-form`}>
          {hold.description}
        </h3>
        <span className="z-badge z-badge-variant-secondary badge-mono" title={text("hold.target")}>
          <Icon name="terminal" />
          <span><span className="sr-only">{text("hold.target")} </span>{command.target}</span>
        </span>
        <span className="z-badge z-badge-variant-secondary badge-mono" title={text("hold.account")}>
          <Icon name="user" />
          <span><span className="sr-only">{text("hold.account")} </span>{command.account}</span>
        </span>
        <span className="card-time num">{clockOf(card.at)}</span>
      </div>
      {hold.evidence === "" || hold.evidence === command.command ? null : <p className="hold-evidence"><strong>{text("hold.evidence")}</strong>
        <code>{rawSegments(hold.evidence).map((segment, index) => segment.hidden
          ? <mark key={index} className="raw-hidden" title={text("hold.hidden")}>{segment.text}</mark> : segment.text)}</code>
      </p>}
      <pre className="raw" tabIndex={0} aria-label={text("hold.command")}>
        {rawSegments(command.command).map((segment, index) =>
          segment.hidden ? (
            <mark key={index} className="raw-hidden" title={text("hold.hidden")}>
              {segment.text}
            </mark>
          ) : (
            segment.text
          ),
        )}
      </pre>
      {command.cwd === null ? null : (
        <div className="raw-folder" title={text("hold.folder")}>
          <Icon name="folder" />
          <span className="mono" aria-label={text("hold.folder")}>
            {command.cwd}
          </span>
        </div>
      )}
      {use.failure === null ? null : (
        <p className="field-err" role="alert">
          {failureText(use.failure)}
        </p>
      )}
      <div className="card-actions">
        <button className={`ui-button ui-button-variant-default ui-button-size-default${busy("release")}`} type="button" disabled={sending} onClick={() => answer("release")}>
          <Icon name="check" />
          {text("hold.confirm")}
        </button>
        <button className={`ui-button ui-button-variant-outline ui-button-size-default${busy("refuse")}`} type="button" disabled={sending} onClick={() => answer("refuse")}>
          {text("hold.refuse")}
        </button>
      </div>
    </article>
  );
}
