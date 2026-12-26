import { text } from "@super-agent2/catalog";
import type { BoardBatch } from "@super-agent2/protocol";
import { Fragment, useState } from "react";
import { hubApi } from "../hub/api.js";
import { Icon } from "../parts/icons.js";
import { engineName } from "./TicketParts.js";

type Lane = BoardBatch["lanes"][number];
const stages = ["running", "closing", "verifying", "merged", "deployed"] as const;
export const batchName = (batch: BoardBatch) => text("board.batch", { n: batch.number });
export const laneName = (batch: BoardBatch, id: number) => text("board.lane", { n: batch.lanes.findIndex((lane) => lane.id === id) + 1 });
export const undelivered = (batch: BoardBatch) => batch.stage === "stopped" && !batch.finished
  ? text("board.undelivered", { lanes: batch.lanes.flatMap((lane, index) => lane.state === "merged" ? [index + 1] : []).join("、") }) : undefined;
const stateName = (batch: BoardBatch) => batch.blocked ? text("board.blocked") : text(`board.stage.${batch.stage}`);
const fraction = (batch: BoardBatch) => text("board.progress", { merged: batch.merged, total: batch.total });

function summary(batch: BoardBatch) {
  if (batch.stage === "merged" && !batch.finished) return text("board.deploying");
  if (batch.stage !== "running") return batch.title;
  const running = batch.lanes.filter((lane) => lane.state === "working" || lane.state === "verifying").length;
  const waiting = batch.lanes.filter((lane) => lane.state === "waiting" || lane.state === "pending").length;
  const stuck = batch.lanes.filter((lane) => lane.state === "stuck").length;
  return [running && text("board.parallel", { n: running }), waiting && text("board.waiting", { n: waiting }), stuck && text("board.stuck", { n: stuck })].filter(Boolean).join(" · ") || batch.title;
}

function Progress({ batch }: { batch: BoardBatch }) {
  return <span className="batch-meter" role="img" aria-label={fraction(batch)}>
    {Array.from({ length: batch.total }, (_, i) => <i key={i} data-filled={i < batch.merged} />)}
  </span>;
}

function MoveLane({ lane, batch }: { lane: Lane; batch: BoardBatch }) {
  const [step, setStep] = useState<"idle" | "sending" | "failed">("idle");
  const move = async () => {
    setStep("sending");
    const answer = await hubApi.moveLane(lane.id, batch.code);
    if (!answer.ok) setStep("failed");
  };
  return <>
    <button type="button" className="batch-chip batch-move" disabled={step === "sending"} onClick={move}><Icon name="chev" />{text("board.move")}</button>
    {step === "failed" ? <span role="alert">{text("board.moveFailed")}</span> : null}
  </>;
}

interface DetailProps {
  queueNotes: ReadonlyMap<number, string>;
  batch: BoardBatch;
  open: (id: number, source: HTMLElement) => void;
  selected: number | undefined;
}

function LaneRow({ queueNotes, lane, batch, open, selected }: DetailProps & { lane: Lane }) {
  const note = queueNotes.get(lane.id) ?? lane.update;
  const wait = lane.waits.map((id) => text("board.wait", { n: batch.lanes.findIndex((item) => item.id === id) + 1 })).join("、");
  const state = lane.state === "stuck" ? text("board.blocked") : lane.state === "merged" ? text("board.integrated")
    : queueNotes.has(lane.id) ? text("ticket.phase.queued") : lane.state === "working" ? text("board.stage.running") : wait || text(`ticket.phase.${lane.state}`);
  const where = [lane.machine, engineName(lane.engine)].filter(Boolean).join(" · ");
  const active = lane.issues.find((issue) => !issue.merged);
  return <section className="batch-lane wb-slot" data-ticket={lane.id} data-state={lane.state}>
    <button type="button" className="batch-line wb-card" data-selected={selected === lane.id} onClick={(event) => open(lane.id, event.currentTarget)}>
      <Icon name="flow" /><strong>{laneName(batch, lane.id)}</strong>
      {lane.late && <span className="board-tag">{text("board.late")}</span>}
      <span className="board-cut" title={lane.title}>{lane.title}</span>
      <span className="board-tag batch-state">{state}</span>
    </button>
    <div className="batch-issues">
      {lane.issues.map((issue) => {
        const status = issue.merged ? "merged" : issue === active ? lane.state : "pending";
        return <button type="button" key={issue.number} className="batch-chip" data-state={status}
          onClick={(event) => open(lane.id, event.currentTarget)}>
          <span className="sr-only">{status === "merged" ? text("board.integrated") : issue === active ? state : text("board.stage.pending")}</span>
          <i>{status === "merged" ? <Icon name="check" /> : status === "stuck" ? "!" : null}</i>
          <span>#{issue.number} {issue.title}</span>
        </button>;
      })}
      {(batch.stage === "pending" || batch.stage === "running") && lane.state !== "merged" && lane.state !== "stopped" && <MoveLane batch={batch} lane={lane} />}
    </div>
    {lane.waitingBatches?.map((code) => <div key={code} className="batch-note">{text("board.waitBatch", { batch: code })}</div>)}
    <div className="batch-line batch-note"><span className="board-cut" title={note ?? undefined}>{note ?? wait}</span><span>{where}</span></div>
  </section>;
}

export function BatchDetail({ queueNotes, batch, open, selected }: DetailProps) {
  const primary = batch.deployment ?? batch.closer ?? batch.lanes[0]!.id;
  const stopped = undelivered(batch);
  return <article className="board-panel batch-detail">
    <button type="button" className="batch-line batch-heading" onClick={(event) => open(primary, event.currentTarget)}>
      <strong>{batchName(batch)}</strong><b className="board-cut" title={batch.title}>{batch.title}</b>
      <span className="board-tag batch-state" data-state={batch.blocked ? "stuck" : batch.stage}>{stateName(batch)}</span><Icon name="arrowUpRight" />
    </button>
    <div className="batch-line batch-total" data-state={stopped ? "stuck" : "merged"}>{stopped ?? <>{fraction(batch)}<Progress batch={batch} /></>}</div>
    <div className="batch-line batch-track">
      {stages.map((stage, index) => <Fragment key={stage}>
        {index > 0 && <Icon name="chev" />}
        <span aria-current={batch.stage === stage ? "step" : undefined} data-past={stages.findIndex((item) => item === batch.stage) > index}>{text(`board.stage.${stage}`)}</span>
      </Fragment>)}
    </div>
    {batch.lanes.map((lane) => <LaneRow queueNotes={queueNotes} key={lane.id} lane={lane} batch={batch} open={open} selected={selected} />)}
  </article>;
}

export function BatchRow({ batch, label, active, select }: { batch: BoardBatch; label: string; active: boolean; select: () => void }) {
  const stopped = undelivered(batch);
  return <button type="button" className="batch-row" data-state={batch.blocked ? "stuck" : batch.stage} aria-expanded={active} onClick={select}>
    <span className="batch-line">
      <strong className="board-cut" title={batch.repository}>{label}</strong>
      {batch.urgent && <span className="board-tag" data-state="stuck">{text("board.urgent")}</span>}
      <span>{batchName(batch)}</span><b>{stateName(batch)}</b><Icon name="chev" />
    </span>
    <span className="batch-line batch-summary">
      {stopped ?? <><Progress batch={batch} /><span>{batch.merged} / {batch.total}</span><span className="board-cut">{summary(batch)}</span></>}
    </span>
  </button>;
}

export function PastBatch({ batch, label, open }: Pick<DetailProps, "batch" | "open"> & { label: string }) {
  const result = batch.deploymentState === "stopped" ? text("board.deployStopped")
    : batch.stage === "stopped" && batch.closer !== null ? text("board.abandoned")
    : batch.stage === "merged" ? text("board.noDeploy") : stateName(batch);
  return <div className="past-batch">
    <button type="button" onClick={(event) => open(batch.closer ?? batch.lanes[0]!.id, event.currentTarget)}>
      <strong>{label} · {batchName(batch)} · {batch.title}</strong> {batch.commit?.slice(0, 8)} · {result}
    </button>
    {batch.lanes.map((lane) => <button type="button" key={lane.id} onClick={(event) => open(lane.id, event.currentTarget)}>
      {lane.issues.map((issue) => `#${issue.number} ${issue.title}`).join("、")} · {lane.state === "merged" ? text("board.integrated") : lane.state === "working" ? text("board.stage.running") : text(`ticket.phase.${lane.state}`)}
    </button>)}
  </div>;
}
