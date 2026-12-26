import { useEffect, useState, type ReactNode } from "react";
import { hubApi } from "../hub/api.js";
import { text } from "@super-agent2/catalog";
import { batchArrangement, chineseOf, type ChainsEntry, type Ticket } from "@super-agent2/protocol";
import { cardAddress } from "../parts/app-path.js";
import { startCards } from "../live/chains.js";
import { canStartCard } from "../live/choice.js";
import { type WaitingState, useOf } from "../live/waiting.js";
import { failureText } from "./HoldCard.js";
import { isUnchanged } from "../live/detail.js";
import { AbandonButton, MissingChoices, ProviderNote } from "./StartCard.js";
import { engineName, TicketCodeLabel } from "./TicketParts.js";

export function ConversationChains({ entry, waiting, tickets, start, stop }: { readonly stop?: ((ticket: number) => Promise<boolean>) | undefined; readonly entry: ChainsEntry; readonly waiting: WaitingState; readonly tickets: readonly Ticket[]; readonly start: (keys: readonly string[], fingerprints: Readonly<Record<string, string>>) => void }) {
  const [loaded, setLoaded] = useState<Readonly<Record<number, Ticket>>>({});
  const cards = startCards(waiting.cards);
  const missing = entry.chains.filter(({ ticket }) => !cards.some((card) => card.ticket.id === ticket) && !tickets.some((item) => item.id === ticket)).map(({ ticket }) => ticket).join(",");
  useEffect(() => {
    let active = true;
    if (waiting.known && missing !== "") void Promise.all(missing.split(",").map((id) => hubApi.ticket(Number(id)))).then((answers) => {
      if (active) setLoaded((before) => ({ ...before, ...Object.fromEntries(answers.flatMap((answer) => answer.ok && !isUnchanged(answer.value) ? [[answer.value.ticket.id, answer.value.ticket]] : [])) }));
    });
    return () => { active = false; };
  }, [missing, waiting.known]);
  const shown = new Set<string>();
  const rows = entry.chains.map((snapshot) => {
    const card = cards.find((item) => item.ticket.id === snapshot.ticket);
    const ticket = card?.ticket ?? tickets.find((item) => item.id === snapshot.ticket) ?? loaded[snapshot.ticket];
    const use = card === undefined ? undefined : useOf(waiting, card.key);
    const valid = card !== undefined && canStartCard(card) && use?.step === "idle";
    return { snapshot, card, ticket, valid, failure: use?.failure ?? null };
  }).filter(({ card }) => {
    const batch = card?.ticket.lane?.batch;
    if (!batch) return true;
    if (shown.has(batch)) return false;
    shown.add(batch);
    return true;
  });
  const ready = rows.flatMap(({ valid, card }) => valid && card !== undefined ? [card] : []);
  const begin = (items: typeof ready) => start(items.map((card) => card.key), Object.fromEntries(items.map((card) => [card.key, card.fingerprint])));
  const details = (item: typeof cards[number]) => <>
    {item.before.map((before) => <p key={before.id}>{before.waitingBatch ? text("board.waitBatch", { batch: before.waitingBatch }) : text("conversation.chains.waits", { title: chineseOf(before.title) })}</p>)}
    <ProviderNote choice={item.choice} />
    <MissingChoices card={item} />
  </>;
  const identity = (item: Ticket, choice?: typeof cards[number]["choice"]) => <div className="conversation-chain-identity">
    <a href={cardAddress(`start:${item.id}`)}><TicketCodeLabel code={item.code} /></a>
    <span className="conversation-chain-title" title={chineseOf(item.title)}>{chineseOf(item.title)}</span>
    {choice === undefined ? null : <span className="conversation-chain-where"><span className="conversation-chain-choice" title={choice.machine ?? "—"}>{choice.machine ?? "—"}</span><span className="conversation-chain-engine">{engineName(choice.engine) || "—"}</span></span>}
  </div>;
  return <section className="wcard conversation-chains" aria-label={text("conversation.chains.title")}>
    {rows.map(({ snapshot, card, ticket, valid, failure }) => <div key={snapshot.ticket} className="chain-block">
      {ticket?.lane?.number === undefined ? null : <strong>{text("board.batch", { n: ticket.lane.number })}</strong>}
      <div className="conversation-chain-row">
        {ticket === undefined ? <span>{text("conversation.chains.unavailable")}</span> : identity(ticket, card?.choice)}
        {card === undefined ? <span className="conversation-chain-state">{ticket?.joinedInto != null ? text("conversation.chains.joined") : ticket?.state === "stopped" ? text("conversation.chains.stopped") : ticket === undefined ? null : text("conversation.chains.started")}</span>
          : <ChainActions ticket={card.ticket.id} stop={stop}>
            <button className="ui-button ui-button-variant-default ui-button-size-sm" type="button" disabled={!valid} onClick={() => begin([card])}>{text("chains.start")}</button>
          </ChainActions>}
      </div>
      {card === undefined ? null : <>
        <div className="conversation-chain-details">
          {card.fingerprint !== snapshot.fingerprint ? <p>{text("conversation.chains.changed")}</p> : null}
          {details(card)}
          {failure === null ? null : <p role="alert">{failure === "conflict" ? text("conversation.chains.conflict") : failureText(failure)}</p>}
        </div>
        {batchArrangement(card.ticket.id, cards.map((item) => item.ticket)).filter((id) => id !== card.ticket.id).map((id) => {
          const follower = cards.find((item) => item.ticket.id === id);
          return follower === undefined ? null : <div key={id} className="conversation-chain-follower" aria-label={text("conversation.chains.with", { title: chineseOf(follower.ticket.title) })}>
            <div className="conversation-chain-row">{identity(follower.ticket, follower.choice)}</div>
            <div className="conversation-chain-details">{details(follower)}</div>
          </div>;
        })}
      </>}
    </div>)}
    {ready.length > 1 ? <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" onClick={() => begin(ready)}>{text("chains.startAll")}</button> : null}
  </section>;
}

function ChainActions({ ticket, stop, children }: { readonly ticket: number; readonly stop: ((ticket: number) => Promise<boolean>) | undefined; readonly children: ReactNode }) {
  return stop === undefined ? children : <AbandonButton ticket={ticket} stop={stop}>{children}</AbandonButton>;
}
