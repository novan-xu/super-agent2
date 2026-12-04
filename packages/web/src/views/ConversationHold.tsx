import { text } from "@super-agent2/catalog";
import { cardKey, type HoldEntry } from "@super-agent2/protocol";
import { rawSegments } from "../live/raw.js";
import { type Verdict, type WaitingState, cardOf, useOf } from "../live/waiting.js";
import { Icon } from "../parts/icons.js";
import { clockOf } from "./Entries.js";
import { failureText } from "./HoldCard.js";

export interface ConversationHoldProps {
  readonly entry: HoldEntry;
  readonly waiting: WaitingState;
  readonly answer: (key: string, verdict: Verdict) => void;
}

export function ConversationHold({ entry, waiting, answer }: ConversationHoldProps) {
  const key = cardKey("hold", entry.command);
  const live = entry.state === "waiting" ? cardOf(waiting, key) : undefined;
  const answerable = live?.kind === "hold" && live.hold.fingerprint === entry.fingerprint;
  const use = useOf(waiting, key);
  const sending = use.step === "sending";
  const busy = (verdict: Verdict) => (sending && use.verdict === verdict ? " is-busy" : "");
  return (
    <section className={`wcard conversation-hold conversation-hold--${entry.state}`} data-hold={entry.command} aria-labelledby={`hold-${entry.id}-title`}>
      <div className="wcard-kind">
        <h3 id={`hold-${entry.id}-title`}>{entry.description}</h3>
        <span className="z-badge z-badge-variant-secondary badge-mono" title={text("hold.target")}>
          <Icon name="terminal" />
          <span><span className="sr-only">{text("hold.target")} </span>{entry.target}</span>
        </span>
        <span className="card-time num">{clockOf(entry.at)}</span>
      </div>
      <pre className="raw" tabIndex={0} aria-label={text("hold.command")}>
        {rawSegments(entry.text).map((segment, index) => segment.hidden
          ? <mark key={index} className="raw-hidden" title={text("hold.hidden")}>{segment.text}</mark> : segment.text)}
      </pre>
      {entry.cut ? <p className="hold-cut">{text("hold.cut")}</p> : null}
      {entry.cwd === null ? null : (
        <div className="raw-folder" title={text("hold.folder")}>
          <Icon name="folder" />
          <span className="mono" aria-label={text("hold.folder")}>{entry.cwd}</span>
        </div>
      )}
      {use.failure === null || !answerable ? null : <p className="field-err" role="alert">{failureText(use.failure)}</p>}
      {answerable ? (
        <div className="card-actions">
          <button className={`ui-button ui-button-variant-default ui-button-size-default${busy("release")}`} type="button" disabled={sending} onClick={() => answer(key, "release")}>
            <Icon name="check" />
            {text("hold.confirm")}
          </button>
          <button className={`ui-button ui-button-variant-outline ui-button-size-default${busy("refuse")}`} type="button" disabled={sending} onClick={() => answer(key, "refuse")}>
            {text("hold.refuse")}
          </button>
        </div>
      ) : <p className="hold-state" role="status">{text(`hold.state.${entry.state}`)}</p>}
    </section>
  );
}
