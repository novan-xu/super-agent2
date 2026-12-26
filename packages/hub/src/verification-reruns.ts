import { FailedStep, GeneratedText, pipelineNeedsDecision, RerunState } from "@super-agent2/protocol";
import { z } from "zod";
import type { HubDatabase } from "./database.js";
import { StepLog } from "./verification-record.js";
import type { Pipeline } from "./woodpecker.js";

export const RerunRecord = z.object({
  head: z.string(),
  pullRequest: z.number().int(),
  base: z.string(),
  original: z.number().int(),
  originalCreated: z.number().int().nullable(),
  pipeline: z.number().int().nullable(),
  state: RerunState,
  passed: z.array(z.string()),
  checks: z.array(z.string()),
  reason: GeneratedText,
  failures: z.array(FailedStep),
  logs: z.array(StepLog),
});
export type RerunRecord = z.infer<typeof RerunRecord>;

export interface OwnedRerun {
  readonly ticket: number;
  readonly record: RerunRecord;
}

const Row = z.object({ ticket_id: z.number().int(), data: z.string() });

export const failedStates = new Set(["failure", "error", "killed"]);
export const runningStates = new Set(["pending", "running", "created"]);

export const clockSkew = 60_000;

export function createReruns({ connection }: HubDatabase) {
  const ofHead = connection.prepare(
    "SELECT r.ticket_id, r.data FROM verification_reruns r JOIN tickets t ON t.id = r.ticket_id WHERE r.head = ? AND t.repository = ? COLLATE NOCASE ORDER BY r.ticket_id DESC LIMIT 1",
  );
  const ofTicket = connection.prepare("SELECT ticket_id, data FROM verification_reruns WHERE ticket_id = ? ORDER BY rowid");
  const store = connection.prepare("INSERT INTO verification_reruns (ticket_id, head, data) VALUES (?, ?, ?) ON CONFLICT (ticket_id, head) DO UPDATE SET data = excluded.data");
  const discard = connection.prepare("DELETE FROM verification_reruns WHERE ticket_id = ? AND head = ?");

  const parsed = (raw: unknown): OwnedRerun => {
    const row = Row.parse(raw);
    return { ticket: row.ticket_id, record: RerunRecord.parse(JSON.parse(row.data)) };
  };

  return {
    of: (repository: string, head: string): OwnedRerun | undefined => {
      const row = ofHead.get(head, repository);
      return row === undefined ? undefined : parsed(row);
    },
    forTicket: (ticket: number): RerunRecord[] => ofTicket.all(ticket).map((row) => parsed(row).record),
    save: ({ ticket, record }: OwnedRerun): void => void store.run(ticket, record.head, JSON.stringify(record)),
    remove: ({ ticket, record }: OwnedRerun): void => void discard.run(ticket, record.head),
  };
}

export function passedWorkflows(pipeline: Pipeline): string[] {
  if (pipeline.errors !== null || !pipeline.workflows.some((workflow) => workflow.state !== "success")) return [];
  return pipeline.workflows.filter((workflow) => workflow.state === "success").map((workflow) => workflow.name);
}

export function pipelineEnded(pipeline: Pipeline): boolean {
  return pipelineNeedsDecision(pipeline.status) || failedStates.has(pipeline.status)
    || (!runningStates.has(pipeline.status) && !pipeline.workflows.some((workflow) => runningStates.has(workflow.state)));
}

export function onlyFailedDecide(pipeline: Pipeline, passed: readonly string[]): Pipeline {
  const kept = (name: string) => passed.includes(name);
  if (
    pipeline.errors !== null || pipelineNeedsDecision(pipeline.status)
    || !pipeline.workflows.some((workflow) => !kept(workflow.name))
    || !pipeline.workflows.some((workflow) => kept(workflow.name) && workflow.state !== "success")
  ) return pipeline;
  const workflows = pipeline.workflows.map((workflow) => kept(workflow.name) ? { ...workflow, state: "success" } : workflow);
  const status = workflows.some((workflow) => runningStates.has(workflow.state))
    ? "running"
    : workflows.some((workflow) => failedStates.has(workflow.state))
      ? "failure"
      : workflows.every((workflow) => workflow.state === "success") ? "success" : pipeline.status;
  return { ...pipeline, workflows, status };
}

export function baseStayed(pushes: readonly number[], complete: boolean, from: number | null, to: number): boolean {
  if (from === null || pushes.length === 0) return false;
  const since = from - clockSkew;
  if (!complete && Math.min(...pushes) >= since) return false;
  return !pushes.some((at) => at >= since && at <= to + clockSkew);
}
