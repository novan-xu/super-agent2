import { text } from "@super-agent2/catalog";
import { type ApprovalCard as Card, chineseOf } from "@super-agent2/protocol";
import { useId, useState } from "react";
import type { CardUse } from "../live/waiting.js";
import { Icon } from "../parts/icons.js";
import { followLink } from "../parts/Shell.js";
import { AdoptionCounts } from "./AdoptionCard.js";
import { clockOf } from "./Entries.js";
import { FlowApprovalContent } from "./FlowApprovalContent.js";
import { failureText } from "./HoldCard.js";
import { TicketCodeLabel } from "./TicketParts.js";

export interface ApprovalCardProps {
  readonly card: Card;
  readonly use: CardUse;
  readonly focused: boolean;
  readonly href: string;
  readonly open: () => void;
  readonly answer: (approved: boolean, comment: string) => void;
}

export function ApprovalCard({ card, use, focused, href, open, answer }: ApprovalCardProps) {
  const [comment, setComment] = useState("");
  const heading = useId();
  const { request, ticket } = card;
  const sending = use.step === "sending";
  const busy = (verdict: "approve" | "return") => sending && use.verdict === verdict ? " is-busy" : "";
  return <article className={focused ? "wcard wcard--focus" : "wcard"} id={`card-${card.key}`} data-card={card.key} aria-labelledby={heading}>
    <div className="wcard-kind">
      <h3 id={heading}>{request.type === "flow" ? text("flows.run.approvalTitle", { node: request.title }) : text("adoption.title")}</h3>
      <span className="card-time num">{clockOf(card.at)}</span>
    </div>
    <span><TicketCodeLabel code={ticket.code} /> {chineseOf(ticket.title)}</span>
    {request.type === "flow" ? <FlowApprovalContent ticket={ticket.id} request={request} /> : <>
      <p className="adoption-summary">{chineseOf(request.summary)}</p>
      <AdoptionCounts counts={request.counts} workstreams={request.workstreams} />
    </>}
    <a className="approval-content" href={href} onClick={(event) => followLink(event, open)}>
      {text(request.type === "flow" ? "approval.openFlow" : "approval.openPlan")}<Icon name="arrowUpRight" />
    </a>
    <textarea className="ui-textarea" data-size="md" rows={2} value={comment} placeholder={text("flows.run.comment")} aria-label={text("flows.run.comment")}
      disabled={sending} onChange={(event) => setComment(event.target.value)} />
    {use.failure === null ? null : <p className="field-err" role="alert">{failureText(use.failure)}</p>}
    <div className="card-actions">
      <button className={`ui-button ui-button-variant-default ui-button-size-default${busy("approve")}`} type="button" disabled={sending} onClick={() => answer(true, "")}>
        <Icon name="check" />{text(request.type === "flow" ? "flows.run.approve" : "adoption.approve")}
      </button>
      <button className={`ui-button ui-button-variant-outline ui-button-size-default${busy("return")}`} type="button" disabled={sending} onClick={() => answer(false, comment)}>{text("flows.run.reject")}</button>
    </div>
  </article>;
}
