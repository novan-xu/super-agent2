import type { Batches } from "./batches.js";
import { readingBudget, type ReadingBudget, ticketReference } from "@super-agent2/protocol";
import type { GitHubAccount } from "@super-agent2/protocol";
import { text } from "@super-agent2/catalog";
import {
  changeLevel,
  checkFile,
  type ClosedChainIssue,
  deploymentFile,
  type FailedStep,
  failureExcerpt,
  GeneratedText,
  mergedIssueNumbers,
  openIssueNumbers,
  pipelineNeedsDecision,
  readCheck,
  Revision,
  uiConfigFile,
  type Ticket,
  VerificationRule,
  VerificationWait,
  type VerifiedPipeline,
  type VerifiedWorkflow,
} from "@super-agent2/protocol";
import picomatch from "picomatch";
import { parseDocument } from "yaml";
import { z } from "zod";
import type { LocalInstallation } from "./task-tickets.js";
import type { Tell } from "./chains.js";
import type { Clock } from "./clock.js";
import type { CredentialSource } from "./credentials.js";
import type { HubDatabase } from "./database.js";
import { accountFor } from "./filing.js";
import { type ContributorWaves, createWaveWatch, instructionAllowance, instructionFiles, instructionsAllowed, readChecks } from "./contributor.js";
import { createFollowUpRecords } from "./follow-ups.js";
import { createGitHubApi, type ChangedFile, type Fetch, ForgeError, type GitHubApi, type MergeMethod, type MergeMethods, type PullRequestState } from "./github-api.js";
import { type FailureReport, rerunAdvice } from "./failure-loop.js";
import { createPipelineTimes, durationChinese, durationWords, defaultFirstAllowanceMinutes, noticesDue, overrunFactor, thresholdOf, usualMinimum } from "./pipeline-times.js";
import { decisionReport } from "./reports.js";
import type { TicketService } from "./tickets.js";
import type { TicketTurn } from "./ticket-versions.js";
import { invalidUiConfig, screenshotProblem, touchesUi, uiPaths } from "./ui-verification.js";
import { closedIssuesOf, closesOf, logsOf, returnStreaksOf, type StepLog, VerificationRow, verificationOf } from "./verification-record.js";
import { createVerificationChecks } from "./verification-checks.js";
import { baseStayed, createReruns, failedStates, onlyFailedDecide, type OwnedRerun, passedWorkflows, pipelineEnded as hasEnded, type RerunRecord, runningStates } from "./verification-reruns.js";
import type { Runners } from "./runners.js";
import { createWoodpeckerApi, type Pipeline, pipelinePageSize, type PipelineSummary, type PipelineWorkflow, type WoodpeckerApi } from "./woodpecker.js";

export type Ticker = (tick: () => void) => () => void;

export type AgainOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export type SendBack = (ticket: number, note: string, reason: GeneratedText) => AgainOutcome;

export interface MergedPart {
  readonly pullRequest: number;
  readonly mergeCommit: string | null;
  readonly closes: readonly number[];
  readonly base: string;
}

export type Onward = (ticket: number, merged: MergedPart) => AgainOutcome;

export interface VerificationOptions {
  readonly budget?: (topic: string | null) => ReadingBudget;
  readonly batches?: Batches;
  readonly localInstallation?: LocalInstallation;
  readonly mergedCommit?: (repository: string, commit: string) => void;
  readonly accountOf?: (repository: string) => GitHubAccount;
  readonly moved?: (from: string, to: string) => void;
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly tickets: TicketService;
  readonly credentials: CredentialSource;
  readonly fetch?: Fetch;
  readonly gitHubBase?: string;
  readonly sendBack?: SendBack;
  readonly onward?: Onward;
  readonly resumeOpenIssues?: (ticket: number, note: string) => AgainOutcome;
  readonly tell?: Tell;
  readonly ticker?: Ticker;
  readonly pollMilliseconds?: number;
  readonly report?: (report: FailureReport) => void;
  readonly runners?: Runners;
  readonly firstAllowanceMinutes?: number;
  readonly contributor?: (repository: string) => boolean;
  readonly waves?: ContributorWaves;
}

export interface WaitedFor {
  readonly waited: number;
  readonly usual: number | null;
  readonly samples: number;
  readonly threshold: number;
}

export type SkipOutcome = { readonly ok: true; readonly ticket: Ticket } | { readonly ok: false; readonly reason: string };

export interface RerunRequest {
  readonly checks: readonly string[];
  readonly reason: GeneratedText;
}

export type RerunOutcome =
  | { readonly ok: true; readonly ticket: Ticket; readonly original: number; readonly pipeline: number; readonly passed: readonly string[]; readonly baseMoved: boolean }
  | { readonly ok: false; readonly reason: string };

export interface VerificationService {
  verifiesHead(repository: string): Promise<boolean>;
  check(ticket: number): Promise<void>;
  poll(): Promise<void>;
  refreshMerge(ticket: Ticket): Promise<boolean>;
  skip(ticket: number, reason: string, turn?: TicketTurn): Promise<SkipOutcome>;
  rerun(ticket: number, request: RerunRequest, turn?: TicketTurn): Promise<RerunOutcome>;
  logs(ticket: number): StepLog[];
  waitedFor(ticket: number): WaitedFor | null;
  resume(): void;
  idle(): Promise<void>;
  close(): void;
  contributorStarting(ticket: Ticket): void;
}

export const defaultVerificationPoll = 30_000;

function inRepository(name: string | null, repository: string, pull: PullRequestState): boolean {
  const key = name?.toLowerCase();
  return key !== undefined && (key === repository.toLowerCase() || key === pull.baseRepository?.toLowerCase());
}

export function intervalTicker(milliseconds: number): Ticker {
  return (tick) => {
    const timer = setInterval(tick, milliseconds);
    return () => clearInterval(timer);
  };
}

export type FailedAt = FailedStep & { readonly stepId: number | null };

export type Evidence =
  | { readonly kind: "green"; readonly workflows: readonly VerifiedWorkflow[] }
  | { readonly kind: "red"; readonly workflows: readonly VerifiedWorkflow[]; readonly failed: readonly FailedAt[]; readonly skipped: readonly string[]; readonly reason: string }
  | { readonly kind: "waiting"; readonly wait: VerificationWait; readonly workflows: readonly VerifiedWorkflow[]; readonly reason: string };

export function workflowName(path: string): string {
  const base = path.split("/").at(-1) ?? path;
  return base.replace(/\.ya?ml$/i, "").replace(/^\./, "");
}

const pattern = z.string().min(1);
const patterns = z.union([pattern.transform((value) => [value]), z.array(pattern)]);
const filter = z.union([
  patterns.transform((include) => ({ include, exclude: [] })),
  z.strictObject({ include: patterns.default([]), exclude: patterns.default([]) }),
]);
const condition = z.looseObject({ event: patterns.optional(), branch: filter.optional(), path: filter.optional() });
const workflowConfig = z.object({ when: z.union([condition.transform((value) => [value]), z.array(condition).min(1)]).optional() });

function matchesFilter({ include, exclude }: z.infer<typeof filter>, values: readonly string[]): boolean {
  const options = { dot: true, nonegate: true, windows: false, strictBrackets: true };
  const included = picomatch(include, options);
  const excluded = picomatch(exclude, options);
  return values.some((value) => (include.length === 0 || included(value)) && !excluded(value));
}

interface PullContext {
  readonly base: string;
  readonly files: () => Promise<ChangedFile[]>;
}

async function runsOnPull(content: string | null, pull?: PullContext): Promise<boolean> {
  try {
    const document = parseDocument(content ?? "", { merge: true });
    if (document.errors.length || document.warnings.length) return true;
    const { when } = workflowConfig.parse(document.toJS());
    if (!when) return true;
    for (const { event, branch, path, ...other } of when) {
      if (event?.length && !event.includes("pull_request")) continue;
      if (Object.keys(other).length || (!branch && !path)) return true;
      if (!pull || (branch && !matchesFilter(branch, [pull.base]))) continue;
      if (!path) return true;
      const paths = (await pull.files()).flatMap((file) => file.previous === null ? [file.path] : [file.path, file.previous]);
      if (matchesFilter(path, paths)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

function short(sha: string): string {
  return sha.slice(0, 7);
}

export function judge(head: string, expected: readonly string[], pipeline: Pipeline, config: readonly string[]): Evidence {
  const workflows = pipeline.workflows.map((workflow) => ({ name: workflow.name, state: workflow.state }));
  if (pipeline.commit !== head) {
    return { kind: "waiting", wait: "pipeline", workflows: [], reason: `Pipeline #${pipeline.number} ran commit ${short(pipeline.commit)}, not the head ${short(head)}` };
  }
  const failed = pipeline.workflows.filter((workflow) => failedStates.has(workflow.state));
  const unfinished = pipeline.workflows.filter((workflow) => runningStates.has(workflow.state));
  if (failedStates.has(pipeline.status) || (failed.length > 0 && (unfinished.length === 0 || pipelineNeedsDecision(pipeline.status)))) {
    const steps = failed.flatMap((workflow): FailedAt[] => {
      const broken = workflow.steps.filter((step) => failedStates.has(step.state));
      return broken.length === 0
        ? [{ workflow: workflow.name, step: "", exitCode: null, stepId: null }]
        : broken.map((step) => ({ workflow: workflow.name, step: step.name, exitCode: step.exitCode, stepId: step.id }));
    });
    const listed: FailedAt[] = steps.length === 0 ? [{ workflow: "", step: "", exitCode: null, stepId: null }] : steps;
    const said = listed.map((step) => {
      const workflow = failed.find((entry) => entry.name === step.workflow);
      const state = step.stepId === null ? workflow?.state ?? pipeline.status : workflow?.steps.find((entry) => entry.id === step.stepId)?.state;
      const name = step.workflow === "" ? "the pipeline" : step.step === "" ? `workflow ${step.workflow}` : `workflow ${step.workflow}, step ${step.step}`;
      return `${name}${state === "killed" ? " was killed" : step.step === "" ? ` ${state}` : ""}${step.exitCode === null ? "" : ` (exit code ${step.exitCode})`}`;
    });
    const skipped = pipeline.workflows.flatMap((workflow) => workflow.state === "skipped"
      ? [`workflow ${workflow.name}`]
      : workflow.steps.filter((step) => step.state === "skipped").map((step) => `workflow ${workflow.name}, step ${step.name}`));
    return { kind: "red", workflows, failed: listed, skipped, reason: `Pipeline #${pipeline.number} on ${short(head)} failed: ${said.join("; ")}${pipeline.errors === null ? "" : `. Errors: ${pipeline.errors}`}` };
  }
  if (pipelineNeedsDecision(pipeline.status)) {
    const ended = pipeline.status === "blocked" ? "is blocked until somebody approves it in Woodpecker" : "was declined in Woodpecker and will not run";
    return { kind: "waiting", wait: "halted", workflows, reason: `Pipeline #${pipeline.number} on ${short(head)} ${ended}` };
  }
  const missing = expected.filter((name) => !config.includes(name));
  if (missing.length > 0) {
    return { kind: "waiting", wait: "halted", workflows, reason: `Pipeline #${pipeline.number} was built without ${missing.join(", ")}, which the head defines` };
  }
  if (pipeline.workflows.length === 0) {
    return { kind: "waiting", wait: runningStates.has(pipeline.status) ? "workflows" : "halted", workflows, reason: `Pipeline #${pipeline.number} on ${short(head)} has no workflow yet (${pipeline.status})` };
  }
  if (unfinished.length > 0 || runningStates.has(pipeline.status)) {
    const known = failed.length === 0 ? "" : `. Already failed: ${failed.map((workflow) => `workflow ${workflow.name}`).join(", ")}. Every failure is reported together once the other workflows end`;
    return { kind: "waiting", wait: "workflows", workflows, reason: `Pipeline #${pipeline.number} on ${short(head)} is ${pipeline.status}${known}` };
  }
  const notGreen = pipeline.workflows.filter((workflow) => workflow.state !== "success");
  if (notGreen.length > 0 || pipeline.status !== "success") {
    const which = notGreen.map((workflow) => `${workflow.name} ${workflow.state}`).join(", ");
    return { kind: "waiting", wait: "halted", workflows, reason: `Pipeline #${pipeline.number} on ${short(head)} is ${pipeline.status}${which === "" ? "" : ` (${which})`}, which is not green` };
  }
  return { kind: "green", workflows };
}

const ruleWords: Readonly<Record<VerificationRule, string>> = {
  documentation: "only text and documentation files changed, so no pipeline was waited for",
  workflows: "every applicable Woodpecker workflow on the head commit was green",
  check: "the repository's check on the head commit was green",
  "no-check": "the repository declares no check",
  none: "no Woodpecker workflow applies to this pull request, so there was no rule to wait for",
  skipped: "you merged it with the rules skipped",
  outside: "it was merged on GitHub outside the hub",
  "github-checks": "the repository's own GitHub checks on the head commit passed",
};

type Patch = Partial<Omit<VerificationRow, "ticket_id">>;

type Outcome = { readonly kind: "none"; readonly reason: string; readonly filtered?: boolean } | { readonly kind: "green"; readonly pipeline: VerifiedPipeline; readonly workflows: readonly VerifiedWorkflow[] } | {
  readonly kind: "red";
  readonly pipeline: VerifiedPipeline;
  readonly workflows: readonly VerifiedWorkflow[];
  readonly failed: readonly FailedStep[];
  readonly skipped: readonly string[];
  readonly logs: readonly StepLog[];
  readonly reason: string;
} | { readonly kind: "waiting"; readonly wait: VerificationWait; readonly reason: string; readonly pipeline: VerifiedPipeline | null; readonly workflows: readonly VerifiedWorkflow[]; readonly detail?: Pipeline };

const columns = [
  "entry",
  "head",
  "level",
  "ui_required",
  "ui_base",
  "rule",
  "state",
  "waiting",
  "reason",
  "pipeline",
  "workflows",
  "failures",
  "logs",
  "told",
  "skip_reason",
  "skip_at",
  "conflict_returns",
  "merging_head",
  "merging_rule",
  "merge_commit",
  "merged_at",
  "closed_issues",
  "closes",
  "branch_done",
  "deployment",
  "reported_at",
  "checked_at",
  "head_at",
  "wait_since",
  "notice_key",
  "notice_count",
  "stall_entry",
  "stall_since",
  "stall_count",
  "return_streaks",
] as const;

const IdRow = z.object({ ticket_id: z.number().int() });
const SeqRow = z.object({ seq: z.number().int().nullable() });

const pipelinePages = 5;
const earlierPipelines = 6;
const returnsBeforeNotice = 3;
const unstalled = { stall_entry: null, stall_since: null, stall_count: 0 } as const;

type ReturnKind = "batch" | "conflict" | "screenshots" | "wave" | "instructions";

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function capitalized(words: string): string {
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

function methodOf(methods: MergeMethods): MergeMethod {
  return methods.squash ? "squash" : methods.merge ? "merge" : "rebase";
}

export function createVerification(options: VerificationOptions): VerificationService {
  const budget = options.budget ?? (() => readingBudget("gpt"));
  const followUps = createFollowUpRecords(options.database);
  const { tickets, clock } = options;
  const { connection } = options.database;
  const doFetch = options.fetch ?? fetch;
  const tell: Tell = options.tell ?? (() => undefined);
  const ticker = options.ticker ?? intervalTicker(options.pollMilliseconds ?? defaultVerificationPoll);
  const times = createPipelineTimes(options.database);
  const reruns = createReruns(options.database);
  const firstAllowance = (options.firstAllowanceMinutes ?? defaultFirstAllowanceMinutes) * 60_000;
  const tails = new Map<number, Promise<void>>();
  const pending = new Set<number>();
  const states = new Map<number, string>();
  let stopTicker: (() => void) | undefined;
  let closed = false;
  const checks = createVerificationChecks(options.database, clock, options.runners, (id) => { void check(id); });

  const promisedCheck = connection.prepare("SELECT 1 FROM ticket_attempts WHERE ticket_id = ? AND verified_branch = ? LIMIT 1");
  const stopped = connection.prepare("SELECT 1 FROM tickets WHERE id = ? AND state = 'stopped'");
  const selectRow = connection.prepare("SELECT * FROM ticket_verifications WHERE ticket_id = ?");
  const deleteRow = connection.prepare("DELETE FROM ticket_verifications WHERE ticket_id = ?");
  const insertRow = connection.prepare("INSERT OR IGNORE INTO ticket_verifications (ticket_id, state) VALUES (?, 'checking')");
  const updateRow = connection.prepare(`UPDATE ticket_verifications SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE ticket_id = ?`);
  const selectOutside = connection.prepare("SELECT id AS ticket_id FROM tickets WHERE state IN ('stuck', 'working') AND pull_request IS NOT NULL");
  const selectVerifying = connection.prepare("SELECT id AS ticket_id FROM tickets WHERE state = 'verifying' ORDER BY id");
  const selectSettling = connection.prepare(`
    SELECT t.id AS ticket_id FROM tickets t
    JOIN ticket_attempts a ON a.ticket_id = t.id AND a.attempt = (SELECT MAX(attempt) FROM ticket_attempts WHERE ticket_id = t.id)
    JOIN ticket_work_events e ON e.ticket_id = a.ticket_id AND e.attempt = a.attempt AND e.seq = a.last_seq
    WHERE t.form = 'code' AND t.state = 'working' AND a.state = 'finished' AND json_extract(e.event, '$.kind') = 'settled'
    ORDER BY t.id
  `);
  const settlingAttempt = connection.prepare(`
    SELECT 1 FROM ticket_work_events WHERE ticket_id = ? AND attempt = ? AND seq = ? AND json_extract(event, '$.kind') = 'settled'
  `);
  const selectUnreported = connection.prepare(
    "SELECT v.ticket_id FROM ticket_verifications v JOIN tickets t ON t.id = v.ticket_id WHERE t.state = 'merged' AND v.merged_at IS NOT NULL AND v.reported_at IS NULL ORDER BY v.ticket_id",
  );
  const selectEntry = connection.prepare("SELECT MAX(seq) AS seq FROM ticket_moves WHERE ticket_id = ? AND to_state = 'verifying' AND from_state = 'working'");

  const rowOf = (id: number): VerificationRow | undefined => {
    const row = selectRow.get(id);
    return row === undefined ? undefined : VerificationRow.parse(row);
  };

  const write = (id: number, patch: Patch): boolean => {
    if (stopped.get(id)) return false;
    insertRow.run(id);
    const current = rowOf(id);
    if (current === undefined) {
      return false;
    }
    const changed = Object.entries(patch).some(([column, value]) => current[column as keyof VerificationRow] !== value);
    if (!changed) {
      return false;
    }
    const next: VerificationRow = { ...current, ...patch, checked_at: clock.now() };
    updateRow.run(...columns.map((column) => next[column]), id);
    return true;
  };

  const save = (id: number, patch: Patch, turn?: TicketTurn) => {
    if (closed) {
      return;
    }
    tickets.change((writes) => {
      if (write(id, patch)) {
        writes.touched(id);
      }
    }, turn);
  };

  const unwatched: Patch = { wait_since: null };

  const wait = (id: number, waiting: VerificationWait, reason: string, extra: Patch = {}) => {
    save(id, { state: "waiting", waiting, reason, ...unwatched, ...extra });
  };

  const tellOnce = (ticket: Ticket, key: string, notice: string, prompt: string) => {
    if (closed || rowOf(ticket.id)?.told === key) {
      return;
    }
    tickets.change((writes) => {
      if (!write(ticket.id, { told: key })) return;
      tell(ticket.id, notice, prompt);
      writes.touched(ticket.id);
    });
  };

  const reportOnce = (ticket: Ticket, key: string, report: FailureReport, notice: string, prompt: string) => {
    if (options.report === undefined) {
      tellOnce(ticket, key, notice, prompt);
      return;
    }
    if (closed || rowOf(ticket.id)?.told === key) {
      return;
    }
    save(ticket.id, { told: key });
    options.report(report);
  };

  const returned = (ticket: Ticket, kind: ReturnKind, why: string) => {
    const row = rowOf(ticket.id);
    if (closed || row === undefined) return;
    const streaks = returnStreaksOf(row);
    const times = (streaks[kind] ?? 0) + 1;
    save(ticket.id, { return_streaks: JSON.stringify({ ...streaks, [kind]: times }) });
    if (times < returnsBeforeNotice) return;
    tell(ticket.id, text("notice.returnedAgain", { ticket: ticket.code, times, why: text(`verification.returned.${kind}`) }), [
      `[hub] ${described(ticket)} has gone back to its worker ${times} times in a row for the same kind of reason, and none of these returns counts as a guided round.`,
      `Pull request #${ticket.pullRequest ?? 0} in ${ticket.repository ?? ""}. The latest reason: ${why}`,
      "Nothing failed, and the worker has it again. Find out why it keeps coming back: use read_ticket, and message_worker if the worker needs something spelled out. If something outside the worker causes it, such as other merges arriving faster than it can update, tell the owner what would break the cycle.",
      "Tell the owner briefly in Chinese.",
    ].join("\n"));
  };

  const passed = (id: number, kind: ReturnKind) => {
    const row = rowOf(id);
    if (row === undefined) return;
    const { [kind]: streak, ...others } = returnStreaksOf(row);
    if (streak !== undefined) save(id, { return_streaks: JSON.stringify(others) });
  };

  const checkContext = (repository: string, id: number): string[] => {
    const holder = checks.holder(repository);
    if (!holder) return [];
    const { machine } = holder;
    const details = holder.ticket_id === id
      ? checks.behind(repository, id).flatMap((other) => tickets.reference(other) ?? [])
      : [];
    return [
      holder.ticket_id === id
        ? `This repository runs one check at a time${details.length === 0 ? "." : `, so these tickets wait behind this one: ${details.join(", ")}.`}`
        : `The current check belongs to ticket ${tickets.reference(holder.ticket_id) ?? holder.ticket_id}.`,
      ...(checks.offline(machine) === "" ? [] : [`If ${machine} will not come back, ask the owner to revoke it in machine settings to free the check.`]),
    ];
  };

  const stalled = (id: number) => {
    const ticket = tickets.get(id);
    const row = rowOf(id);
    if (closed || ticket?.state !== "verifying" || row === undefined) return;
    if (row.state === "failed") {
      save(id, { ...unstalled, return_streaks: "{}" });
      return;
    }
    if (row.waiting === "pipeline" || row.waiting === "workflows") {
      save(id, unstalled);
      return;
    }
    const kind = row.state === "conflict" ? "conflict" : VerificationWait.nullable().catch(null).parse(row.waiting);
    if (kind === null) return;
    const now = clock.now();
    const entry = entryOf(id);
    if (row.stall_since === null || row.stall_entry !== entry) {
      save(id, { stall_entry: entry, stall_since: now, stall_count: 0 });
      return;
    }
    const waited = now - row.stall_since;
    const threshold = kind === "check" || ticket.repository === null ? firstAllowance : thresholdOf(times.usual(ticket.repository), firstAllowance);
    const due = noticesDue(waited, threshold);
    if (due <= row.stall_count) return;
    save(id, { stall_count: due });
    const what = kind === "conflict" ? text("verification.returned.conflict") : text(`verification.wait.${kind}`, { commit: row.head === null ? "" : short(row.head) });
    tell(id, text("notice.verificationStalled", { ticket: ticket.code, waited: durationChinese(waited), what }), [
      `[hub] ${described(ticket)} has waited ${durationWords(waited)} in verifying, and its verification cannot go on by itself yet. This is notice ${due} for this wait.`,
      `Pull request #${ticket.pullRequest ?? 0} in ${ticket.repository ?? ""}${row.head === null ? "" : `, head ${row.head}`}, branch ${ticket.branch ?? "(none)"}.`,
      `What holds it (${kind}): ${row.reason ?? "no reason was recorded"}`,
      ...(kind === "check" && ticket.repository !== null ? checkContext(ticket.repository, id) : []),
      "Nothing is decided from the time: the ticket stays verifying and no guided round is counted. The hub keeps checking and goes on by its rules as soon as the cause is gone.",
      `Find the cause and use the smallest fix. A sign-in, setting or outage that you cannot repair is for the owner.${kind === "halted" && pipelineNeedsDecision(ticket.verification?.pipeline?.status) ? " Ask the owner about approval or call guide_ticket if the worker needs to make a change." : ""} Use merge_ticket only if the owner asks to skip the rules, and stop_ticket if the work cannot be done.`,
      "Tell the owner briefly in Chinese what it waits for.",
      `If it still waits, the hub tells you again at ${durationWords(threshold * 2 ** due)} of waiting.`,
    ].join("\n"));
  };

  const pipelineEnded = (ticket: Ticket, entry: number, head: string, pipeline: VerifiedPipeline, status: "blocked" | "declined", reason: string) => {
    tellOnce(
      ticket,
      `${status}:${entry}:${head}:${pipeline.number}`,
      text(status === "blocked" ? "notice.pipelineBlocked" : "notice.pipelineDeclined", { ticket: ticket.code }),
      [
        `[hub] ${reason}, so ${described(ticket)} cannot be verified by it.`,
        `Pull request #${ticket.pullRequest ?? 0} in ${ticket.repository ?? ""}, head ${head}, branch ${ticket.branch ?? "(none)"}; pipeline ${pipeline.url}.`,
        status === "blocked"
          ? "Tell the owner in Chinese that it needs their approval in Woodpecker; once approved, verification goes on by itself. If the pipeline should not run as it is, call guide_ticket to send the worker back with a concrete change."
          : "Tell the owner in Chinese. Call guide_ticket to send the worker back with a concrete change, or restart the pipeline in Woodpecker if the owner wants it run after all.",
        "The ticket stays verifying and nothing failed by itself. Use merge_ticket only if the owner asks to skip the rules, and stop_ticket if the work cannot be done.",
      ].join("\n"),
    );
  };

  const bothSides = async (gitHub: GitHubApi, ticket: Ticket, head: string, base: string): Promise<string> => {
    const repository = ticket.repository ?? "";
    try {
      const ours = new Set((await gitHub.files(repository, ticket.pullRequest ?? 0)).map((file) => file.path));
      const theirs = await gitHub.changedOn(repository, head, base);
      const shared = theirs.filter((path) => ours.has(path));
      return shared.length === 0
        ? `no file is changed both by the pull request and on ${base} since it branched (${theirs.length} file(s) changed on ${base})`
        : `files changed both by the pull request and on ${base} since it branched: ${shared.join(", ")}`;
    } catch (error) {
      return `the files changed on both sides could not be read: ${reasonOf(error)}`;
    }
  };

  const workflowLine = (workflow: PipelineWorkflow, now: number): string => {
    if (workflow.state === "pending" || workflow.state === "created") {
      return `${workflow.name}: ${workflow.state}, ${workflow.agent === null ? "no agent has picked it up" : `assigned to agent ${workflow.agent}, not started`}`;
    }
    if (workflow.state === "running") {
      return `${workflow.name}: running${workflow.agent === null ? "" : ` on agent ${workflow.agent}`}${workflow.started === null ? "" : `, started ${durationWords(now - workflow.started)} ago`}`;
    }
    return `${workflow.name}: ${workflow.state}`;
  };

  const woodpeckerSays = (detail: Pipeline | undefined, waited: number, now: number): string[] => {
    if (detail === undefined) {
      return [`Woodpecker says: it has no pipeline for this head, ${durationWords(waited)} after the hub first saw the head.`];
    }
    return [
      `Woodpecker says now: pipeline #${detail.number} is ${detail.status}${detail.created === null ? "" : `, created ${durationWords(now - detail.created)} ago`}.`,
      ...(detail.workflows.length === 0 ? ["It has no workflow yet."] : detail.workflows.map((workflow) => `  ${workflowLine(workflow, now)}`)),
    ];
  };

  const overrun = (ticket: Ticket, repository: string, head: string, entry: number, outcome: { readonly pipeline: VerifiedPipeline | null; readonly detail?: Pipeline }, since: number): void => {
    const now = clock.now();
    const waited = now - since;
    const usual = times.usual(repository);
    const threshold = thresholdOf(usual, firstAllowance);
    const due = noticesDue(waited, threshold);
    const key = `${entry}:${head}:${outcome.pipeline?.number ?? 0}`;
    const row = rowOf(ticket.id);
    const sent = row?.notice_key === key ? row.notice_count : 0;
    if (closed || due === 0 || due <= sent) {
      return;
    }
    save(ticket.id, { notice_key: key, notice_count: due });
    const failed = outcome.detail?.workflows.filter((workflow) => failedStates.has(workflow.state)) ?? [];
    const basis =
      usual.milliseconds === null
        ? `The hub has no usual time for ${repository} yet (${usual.samples} green pipeline${usual.samples === 1 ? "" : "s"} recorded, ${usualMinimum} needed), so it uses a first-time allowance of ${durationWords(firstAllowance)}; it tells you when a wait reaches that, and again at each doubling.`
        : `What is usual for ${repository}: ${durationWords(usual.milliseconds)}, the median of its last ${usual.samples} green pipelines, each from creation to finish, so waiting for an agent counts. The hub tells you when a wait reaches ${overrunFactor} times that, ${durationWords(threshold)}, and again at each doubling.`;
    const prompt = [
      `[hub] ${described(ticket)} has waited ${durationWords(waited)} for its verification, far beyond what is usual. This is notice ${due} for this ${outcome.pipeline === null ? "head" : "pipeline"}.`,
      `Pull request #${ticket.pullRequest ?? 0} in ${repository}, head ${head}, branch ${ticket.branch ?? "(none)"}${outcome.pipeline === null ? "" : `; pipeline ${outcome.pipeline.url}`}.`,
      ...woodpeckerSays(outcome.detail, waited, now),
      basis,
      ...(failed.length === 0
        ? ["Nothing is decided from the time: the ticket stays verifying, nothing failed, no guided round is counted, and nothing was cancelled or restarted. The hub keeps checking by itself and merges by its rules when the pipeline is green."]
        : [
          `Already failed: ${failed.map((workflow) => `workflow ${workflow.name}`).join(", ")}. The hub reports every failure together, with the log of each failed workflow, once the other workflows end; until then no guided round can start, and nothing was cancelled or restarted.`,
          "If a remaining workflow cannot run, for example because no agent can pick it up, and you cannot repair that, cancel the pipeline with POST /api/repos/<id>/pipelines/<number>/cancel: the hub then reports the failure at once.",
        ]),
      "Use run_command on hub to inspect steps, logs and agents without interrupting the pipeline. Use WOODPECKER_SERVER with Authorization: Bearer $WOODPECKER_TOKEN. The link identifies the repository and pipeline numbers.",
      "Read /api/repos/<id>/pipelines/<number> for steps, /api/repos/<id>/logs/<number>/<step id> for base64 log lines, or /api/agents for agent status.",
      "Leave a progressing pipeline alone. Look for offline agents, stalled steps or queues, or a missing webhook if the head has no pipeline. Use the smallest fix, such as restarting a stuck pipeline through Woodpecker (the hub follows the newest one), messaging a running worker who can push, or telling the owner if only they can fix it.",
      "Never cancel a progressing pipeline or use merge_ticket to bypass a slow one. Report any diagnosis and action briefly in Chinese. If it is only slow, wait and say at most one line.",
      `If it still waits, the hub tells you again at ${durationWords(threshold * 2 ** due)} of waiting.`,
    ].join("\n");
    const notice =
      usual.milliseconds === null
        ? text("notice.pipelineLongFirst", { ticket: ticket.code, waited: durationChinese(waited), usual: durationChinese(firstAllowance) })
        : text("notice.pipelineLong", { ticket: ticket.code, waited: durationChinese(waited), usual: durationChinese(usual.milliseconds) });
    tell(ticket.id, notice, prompt);
  };

  const entryOf = (id: number): number => SeqRow.parse(selectEntry.get(id)).seq ?? 0;

  const described = (ticket: Ticket) => `ticket ${ticketReference(ticket)} (${ticket.title.en})`;

  const gitHubFor = (repository: string): GitHubApi | string => {
    const found = options.credentials((options.accountOf ?? accountFor)(repository));
    if (!found.ok) {
      return found.reason;
    }
    const token = found.credentials["GH_TOKEN"];
    if (token === undefined || token === "") {
      return `There is no GitHub token for ${repository}`;
    }
    return createGitHubApi({ fetch: doFetch, token, ...(options.gitHubBase === undefined ? {} : { base: options.gitHubBase }) });
  };

  const woodpeckerFor = (repository: string): WoodpeckerApi | "incomplete" | undefined => {
    const found = options.credentials((options.accountOf ?? accountFor)(repository));
    if (!found.ok) {
      return undefined;
    }
    const server = found.credentials["WOODPECKER_SERVER"];
    const token = found.credentials["WOODPECKER_TOKEN"];
    if (!server || !token) return server || token ? "incomplete" : undefined;
    return createWoodpeckerApi({ fetch: doFetch, server, token });
  };

  const configured = async (gitHub: GitHubApi, repository: string, head: string, configFile: string): Promise<string[]> => {
    const candidates = configFile === "" ? [".woodpecker", ".woodpecker.yaml", ".woodpecker.yml"] : [configFile];
    for (const path of candidates) {
      const found = await gitHub.contents(repository, path, head);
      if (found === null) {
        continue;
      }
      if (found.kind === "file") {
        return [path];
      }
      const names = found.files.filter((name) => /\.ya?ml$/i.test(name)).map((name) => `${path.replace(/\/$/, "")}/${name}`);
      if (names.length > 0) {
        return names.sort();
      }
    }
    return [];
  };

  const findPipeline = async (woodpecker: WoodpeckerApi, repository: number, name: string, pullRequest: number, head: string): Promise<PipelineSummary | undefined> => {
    const prefix = `refs/pull/${pullRequest}/`;
    for (let page = 1; page <= pipelinePages; page += 1) {
      const list = await woodpecker.pipelines(repository, pullRequest, page);
      for (const entry of list) {
        if (entry.status === "success" && entry.created !== null && entry.finished !== null) {
          times.record(name, entry.number, entry.created, entry.finished);
        }
      }
      const found = list
        .filter((entry) => entry.commit === head && entry.ref.startsWith(prefix) && (entry.event === "" || entry.event === "pull_request"))
        .sort((a, b) => b.number - a.number)[0];
      if (found !== undefined) {
        return found;
      }
      if (list.length < pipelinePageSize) {
        return undefined;
      }
    }
    return undefined;
  };

  const keepRerun = (owned: OwnedRerun, turn?: TicketTurn) => {
    if (closed) return;
    tickets.change((writes) => {
      reruns.save(owned);
      writes.touched(owned.ticket);
    }, turn);
  };

  const startedRerun = (owned: OwnedRerun, pipeline: number): OwnedRerun => {
    const next: OwnedRerun = { ticket: owned.ticket, record: { ...owned.record, pipeline, state: "running" } };
    keepRerun(next);
    return next;
  };

  const sameBase = async (gitHub: GitHubApi, repository: string, record: RerunRecord, pipeline: Pipeline): Promise<boolean> => {
    let pushes;
    try {
      pushes = await gitHub.pushes(repository, record.base);
    } catch (error) {
      if (error instanceof ForgeError && (error.status === 403 || error.status === 404)) return false;
      throw error;
    }
    const cloned = Math.max(pipeline.created ?? 0, ...pipeline.workflows.map((workflow) => workflow.started ?? 0));
    return baseStayed(pushes.times, pushes.complete, record.originalCreated, cloned || clock.now());
  };

  const workflowsOutcome = async (woodpecker: WoodpeckerApi | "incomplete", repository: string, pull: PullRequestState, gitHub: GitHubApi, files: PullContext["files"], logLimit: number): Promise<Outcome> => {
    const { head, number: pullRequest } = pull;
    if (woodpecker === "incomplete") {
      return {
        kind: "waiting",
        wait: "woodpecker",
        reason: "Set both WOODPECKER_SERVER and WOODPECKER_TOKEN to read Woodpecker results",
        pipeline: null,
        workflows: [],
      };
    }
    let known;
    try {
      known = await woodpecker.repository(repository);
    } catch (error) {
      return { kind: "waiting", wait: "woodpecker", reason: reasonOf(error), pipeline: null, workflows: [] };
    }
    if (known === null || !known.active) {
      return { kind: "none", reason: `Woodpecker does not run ${repository}` };
    }
    const source = pull.headRepository ?? repository;
    const paths = await configured(gitHub, source, head, known.configFile);
    if (paths.length === 0) {
      return { kind: "none", reason: `The head ${short(head)} defines no Woodpecker workflow` };
    }
    const names: string[] = [];
    for (const path of paths) {
      if (await runsOnPull(await gitHub.fileText(source, path, head), { base: pull.base, files })) names.push(workflowName(path));
    }
    if (!names.length) {
      return { kind: "none", filtered: true, reason: `The head defines no Woodpecker workflow that runs on this pull request (${paths.map(workflowName).join(", ")} do not trigger on pull_request for these files)` };
    }
    try {
      const summary = await findPipeline(woodpecker, known.id, repository, pullRequest, head);
      if (summary === undefined) {
        return { kind: "waiting", wait: "pipeline", reason: `Woodpecker has no pipeline for the head ${short(head)} yet; the head defines ${names.join(", ")}`, pipeline: null, workflows: [] };
      }
      let rerun = reruns.of(repository, head);
      if (rerun?.record.state === "requested" && summary.number > rerun.record.original) rerun = startedRerun(rerun, summary.number);
      const number = Math.max(summary.number, rerun?.record.pipeline ?? 0);
      const pipeline = await woodpecker.pipeline(known.id, number);
      const config = pipelineNeedsDecision(pipeline.status) ? [] : await woodpecker.config(known.id, number);
      const shown: VerifiedPipeline = { number: pipeline.number, url: woodpecker.pipelineUrl(known.id, pipeline.number), status: pipeline.status };
      let judged = pipeline;
      if (rerun?.record.pipeline === pipeline.number) {
        const settled = onlyFailedDecide(pipeline, rerun.record.passed);
        if (settled !== pipeline && pull.base === rerun.record.base && (rerun.record.state === "passed" || await sameBase(gitHub, repository, rerun.record, pipeline))) judged = settled;
      }
      const evidence = judge(head, names, judged, config);
      if (evidence.kind === "green") {
        if (pipeline.created !== null && pipeline.finished !== null) {
          times.record(repository, pipeline.number, pipeline.created, pipeline.finished);
        }
        return { kind: "green", pipeline: shown, workflows: evidence.workflows };
      }
      if (evidence.kind === "waiting") {
        return { kind: "waiting", wait: evidence.wait, reason: evidence.reason, pipeline: shown, workflows: evidence.workflows, detail: pipeline };
      }
      const logs: StepLog[] = [];
      for (const step of evidence.failed) {
        let log = "";
        if (step.stepId !== null) {
          try {
            log = failureExcerpt(await woodpecker.log(known.id, pipeline.number, step.stepId), logLimit);
          } catch (error) {
            log = `(the log could not be read: ${reasonOf(error)})`;
          }
        } else if (pipeline.errors !== null) {
          log = failureExcerpt(pipeline.errors, logLimit);
        }
        logs.push({ workflow: step.workflow, step: step.step, exitCode: step.exitCode, log });
      }
      return {
        kind: "red",
        pipeline: shown,
        workflows: evidence.workflows,
        failed: evidence.failed.map((step) => ({ workflow: step.workflow, step: step.step, exitCode: step.exitCode })),
        skipped: evidence.skipped,
        logs,
        reason: evidence.reason,
      };
    } catch (error) {
      return { kind: "waiting", wait: "woodpecker", reason: reasonOf(error), pipeline: null, workflows: [] };
    }
  };

  const rerunsOf = (ticket: number): RerunRecord[] => [...tickets.lineage(ticket).map((piece) => piece.id), ticket].flatMap((id) => reruns.forTicket(id));

  const history = async (ticket: number, repository: string, pullRequest: number, current: number): Promise<string[]> => {
    const asked = rerunsOf(ticket)
      .filter((record) => record.pullRequest === pullRequest && record.pipeline !== null && record.pipeline < current)
      .map((record) => `Pipeline #${record.pipeline} was a rerun of #${record.original} for ${record.checks.join("; ")}; it ${record.state === "passed" ? "passed" : record.state === "failed" ? "failed again" : "did not finish"}.`);
    const woodpecker = woodpeckerFor(repository);
    if (woodpecker === undefined || woodpecker === "incomplete") return asked;
    try {
      const known = await woodpecker.repository(repository);
      if (known === null) return asked;
      const prefix = `refs/pull/${pullRequest}/`;
      const earlier = (await woodpecker.pipelines(known.id, pullRequest, 1))
        .filter((entry) => entry.number < current && entry.ref.startsWith(prefix) && (entry.event === "" || entry.event === "pull_request"))
        .sort((a, b) => b.number - a.number)
        .slice(0, earlierPipelines);
      const lines = await Promise.all(earlier.map(async (entry) => {
        const label = `#${entry.number} on ${short(entry.commit)}: ${entry.status}`;
        if (entry.status === "success") return `${label}, every workflow passed.`;
        const { workflows } = await woodpecker.pipeline(known.id, entry.number);
        const failed = workflows.filter((workflow) => failedStates.has(workflow.state)).flatMap((workflow) =>
          workflow.steps.filter((step) => failedStates.has(step.state)).map((step) => `${workflow.name}, step ${step.name} (step id ${step.id})`));
        const passed = workflows.filter((workflow) => workflow.state === "success").map((workflow) => workflow.name);
        return `${label}; failed: ${failed.join("; ") || "no step"}; passed: ${passed.join(", ") || "no workflow"}.`;
      }));
      return lines.length === 0 ? asked : [`Earlier pipelines of pull request #${pullRequest}, newest first (read a log at /api/repos/${known.id}/logs/<pipeline>/<step id> on Woodpecker):`, ...lines, ...asked];
    } catch (error) {
      return [...asked, `The earlier pipelines of pull request #${pullRequest} could not be read: ${reasonOf(error)}`];
    }
  };

  const outstanding = (ticket: Ticket): number[] => {
    const merged = new Set(mergedIssueNumbers(ticket));
    return ticket.issues.filter((issue) => !merged.has(issue.number)).map((issue) => issue.number);
  };

  const readIssues = async (gitHub: GitHubApi, repository: string, numbers: readonly number[]) =>
    new Map(await Promise.all(numbers.map(async (number) => [number, await gitHub.issue(repository, number)] as const)));

  const readClosures = async (
    gitHub: GitHubApi,
    repository: string,
    issues: Awaited<ReturnType<typeof readIssues>>,
  ): Promise<ClosedChainIssue[]> => {
    const entries = [...issues].flatMap(([number, issue]) => issue?.state === "closed" ? [{ number, issue }] : []);
    return Promise.all(entries.map(async ({ number, issue }) => ({
      number,
      stateReason: issue.stateReason,
      comment: issue.comments === 0 ? null : await gitHub.closingComment(repository, number),
    })));
  };

  const closureLines = (ticket: Ticket) => (ticket.closedOutside ?? []).map((issue) =>
    `Issue #${issue.number} was closed on GitHub without a pull request of this chain (stateReason: ${issue.stateReason ?? "unavailable"}).${issue.comment === null ? "" : ` Closing comment: ${JSON.stringify(issue.comment)}`}`);

  const mergedPullsOf = (ticket: Ticket) =>
    [...tickets.lineage(ticket.id), ticket].flatMap((piece) => piece.pullRequests.filter((pull) => pull.state === "merged"));

  const isLocalBuild = (repository: string | null): boolean =>
    repository !== null && repository.toLowerCase() === options.localInstallation?.repository.toLowerCase();

  const report = (id: number) => {
    const ticket = tickets.get(id);
    const row = rowOf(id);
    if (closed || ticket === undefined || row === undefined || ticket.state !== "merged" || row.reported_at !== null) {
      return;
    }
    const rule = VerificationRule.nullable().catch(null).parse(row.rule);
    const issues = (tickets.lineage(id)[0] ?? ticket).issues.map((issue) => `#${issue.number}`).join(", ");
    const deployed = row.deployment === 1;
    const localBuild = isLocalBuild(ticket.repository);
    const waitingForDeployment = tickets.waitingFor(id).filter((after) => after.waits.some((entry) => entry.ticket === id && entry.deployment && !entry.waived) && (after.state === "waiting" || after.state === "pending"));
    const deploying = tickets.waitingFor(id).filter((after) => after.form === "task" && after.deploys && after.waits.some((entry) => entry.ticket === id && !entry.waived) && (after.state === "waiting" || after.state === "working"));
    const merged = mergedPullsOf(ticket);
    const followUp = [ticket, ...tickets.lineage(id).reverse()].map((piece) => followUps.get(piece.id)).find((link) => link !== undefined);
    const original = followUp === undefined ? undefined : tickets.reference(followUp.original);
    const followed = followUps.outcome(id) ?? (followUp !== undefined && followUp.ticket_id !== id ? "takeover" : undefined);
    const flaky = rerunsOf(id).filter((record) => record.state === "passed").map((record) =>
      `Unstable checks: ${record.checks.join("; ")} failed in pipeline #${record.original} and passed on the rerun of the same commit, #${record.pipeline} (${record.reason.en}). Name them to the owner.`);
    const fileIssues = `Then file an issue in ${ticket.repository ?? ""} for each cause of these unstable checks: search the open issues first (gh issue list --search) and use file_issue only when none covers it. The usual start rules apply to those tickets.`;
    const pieces = merged.map((pull) => `#${pull.number} (closed ${pull.closes.length === 0 ? "no issue of the chain" : pull.closes.map((number) => `#${number}`).join(", ")}${pull.mergeCommit === null ? "" : `, commit ${pull.mergeCommit}`})`);
    const lines = [
      `[hub] Ticket ${ticketReference(ticket)} (${ticket.title.en}) is merged: every issue of its chain is settled.`,
      ...(original === undefined ? [] : [
        `This was a follow-up of ticket ${original} on issue #${followUp?.issue}. ${followed === "resumed" ? "The worker resumed the original session." : followed === "takeover" ? "A takeover worker completed the adjustment." : "No worker session outcome was reported."}`,
      ]),
      `Pull requests merged in ${ticket.repository ?? ""}, in order: ${pieces.length === 0 ? `#${ticket.pullRequest ?? 0}` : pieces.join("; ")}.`,
      `The last, #${ticket.pullRequest ?? 0}, was merged${row.head === null ? "" : ` at ${row.head}`}${row.merge_commit === null ? "" : ` as commit ${row.merge_commit}`}${rule === null ? "" : `, because ${ruleWords[rule]}${rule === "skipped" && row.skip_reason !== null ? ` (${row.skip_reason})` : ""}`}. That is the final merge commit; it contains every earlier one.`,
      `Issues closed: ${issues === "" ? "none" : issues}. Its worktree is removed, and the tickets that waited for it begin by themselves.`,
      ...closureLines(ticket),
      ...flaky,
      ...(ticket.closingBatch && options.batches ? options.batches.integrated(ticket.closingBatch.code).flatMap((lane) => [
        `Lane ticket ${ticketReference(lane)}: ${lane.issues.map((issue) => `#${issue.number}`).join(", ")}.`,
        ...decisionReport(lane),
      ]) : []),
      ticket.closingBatch && deployed
        ? "The batch start authorized one automatic deployment at the merge commit. Do not arrange another deployment."
        : localBuild
        ? deploying.length > 0
          ? `Local edition: the build ${deploying.map((after) => `ticket ${ticketReference(after)}`).join(", ")} starts after this chain. The hub reports the result after restarting on the new commit.`
          : `Local edition: skip a batch-owned deployment. Otherwise read deployment.md and arrange one build ticket after the last chain for this update. If this is the last chain and the owner has not deferred the update, use open_task_ticket (deploy true, after ["${ticketReference(ticket)}"], commit ${row.merge_commit ?? "merged"}). State its defaults. The owner starts it.`
        : deployed
        ? deploying.length > 0
          ? `Deployment: the repository has a deployment (${deploymentFile} at the merged commit), and ${deploying.map((after) => `task ticket ${ticketReference(after)}`).join(", ")} deploys it, arranged after this chain: it begins by itself now. You are told when it is done or fails.`
          : `Deployment: the repository has a deployment (${deploymentFile} at the merged commit), and no task ticket is arranged to deploy it. Read deployment.md and skip separate deployment if a batch owns it. Otherwise check whether this installation has a registered machine named in the recipe. If it does and the owner has not deferred, grouped or declined deployment, open one with open_task_ticket (deploy true, after ["${ticketReference(ticket)}"], commit ${row.merge_commit ?? "merged"}). State its defaults. The owner starts it.`
        : `Deployment: the repository has no deployment (no ${deploymentFile} at the merged commit), so nothing needs deploying.`,
      ...(deployed && waitingForDeployment.length > 0
        ? [`Waiting for this deployment: ${waitingForDeployment.map((after) => `ticket ${ticketReference(after)}`).join(", ")}; they begin once a task ticket that deploys this commit is done.`]
        : []),
      "Tell the owner in Chinese, in a line or two.",
      ...decisionReport(ticket),
    ];
    save(id, { reported_at: clock.now() });
    const notice = text(localBuild ? "notice.localBuildMerged" : deployed ? (deploying.length > 0 ? "notice.ticketMergedDeploying" : "notice.ticketMergedDeploy") : "notice.ticketMerged", { ticket: ticket.code });
    const screenshots = [...tickets.lineage(id), ticket].flatMap((piece) => piece.pullRequests.flatMap((pull) =>
      pull.state === "merged" && pull.screenshots !== undefined ? [{ ticket: piece.id, pullRequest: pull.number, images: pull.screenshots.images }] : []));
    if (screenshots.length > 0) {
      const references = new Set(screenshots.map(({ ticket }) => tickets.reference(ticket)));
      lines.push(`Review the worker's screenshots with list_ticket_files and read_ticket_file for ${[...references].join(", ")} before reporting.`);
    }
    const recipients = ticket.closingBatch && options.batches ? options.batches.recipients(ticket.closingBatch.code) : [id];
    for (const [index, recipient] of recipients.entries()) {
      const prompt = [...lines, ...(index === 0 && flaky.length > 0 ? [fileIssues] : [])].join("\n");
      if (screenshots.length === 0) tell(recipient, notice, prompt);
      else tell(recipient, notice, prompt, false, screenshots);
    }
  };

  const isSettling = (ticket: Ticket): boolean =>
    ticket.state === "working" && ticket.work?.state === "finished" && settlingAttempt.get(ticket.id, ticket.work.attempt, ticket.work.last) !== undefined;

  const settle = async (ticket: Ticket, gitHub: GitHubApi, repository: string): Promise<boolean> => {
    const numbers = outstanding(ticket);
    const issues = await readIssues(gitHub, repository, numbers);
    if ([...issues.values()].some((issue) => issue === null)) {
      return false;
    }
    const closures = await readClosures(gitHub, repository, issues);
    const current = tickets.get(ticket.id);
    if (closed || current === undefined || current.state !== ticket.state || current.work?.attempt !== ticket.work?.attempt || current.pullRequest !== ticket.pullRequest) {
      return true;
    }
    const remaining = openIssueNumbers({ ...current, closedOutside: closures });
    const last = mergedPullsOf(current).at(-1);
    const reason = { en: "Every issue was closed on GitHub without a pull request", zh: text("notice.chainClosedReason") };
    tickets.change((writes) => {
      writes.setClosedOutside(ticket.id, closures);
      if (remaining.length > 0) {
        return;
      }
      if (ticket.state === "verifying" && ticket.pullRequest !== null) {
        writes.pullRequestClosed(ticket.id, ticket.pullRequest);
      }
      if (last === undefined) {
        writes.move(ticket.id, "stopped", reason);
        return;
      }
      deleteRow.run(ticket.id);
      write(ticket.id, { state: "merged", merge_commit: last.mergeCommit, merged_at: last.mergedAt ?? clock.now(), deployment: last.deployment === null ? null : last.deployment ? 1 : 0 });
      writes.setFinalPullRequest(ticket.id, last.number);
      writes.move(ticket.id, "merged", { en: "Every remaining issue was closed on GitHub", zh: text("verification.chainClosed") });
    });
    if (remaining.length > 0) {
      if (ticket.state === "working") {
        options.resumeOpenIssues?.(ticket.id, `GitHub still shows work to do on ${remaining.map((number) => `#${number}`).join(", ")}. Check the current issue state and continue on the same branch.`);
      }
      return false;
    } else if (last === undefined) {
      tell(ticket.id, text("notice.chainClosed", { ticket: ticket.code }), [
        `[hub] Ticket ${ticketReference(ticket)} (${ticket.title.en}) stopped. ${reason.en}.`,
        ...closureLines({ ...ticket, closedOutside: closures }),
        "Tell the owner in Chinese.",
        ...decisionReport(ticket),
      ].join("\n"));
    } else {
      report(ticket.id);
    }
    return true;
  };

  const finish = async (ticket: Ticket, gitHub: GitHubApi, pull: PullRequestState, rule: VerificationRule): Promise<void> => {
    const repository = ticket.repository ?? "";
    const before = rowOf(ticket.id);
    const commit = pull.mergeCommit ?? before?.merge_commit ?? null;
    if (ticket.closingBatch && !commit) {
      wait(ticket.id, "finishing", "Waiting for GitHub to return the batch merge commit");
      return;
    }
    save(ticket.id, { rule, state: "merging", waiting: null, reason: rule === "no-check" && before?.state === "merging" ? before.reason : null, merge_commit: commit, merged_at: before?.merged_at ?? clock.now(), head: pull.head });
    let closing: number[];
    let closures: ClosedChainIssue[];
    try {
      const current = rowOf(ticket.id);
      const read = current === undefined ? null : closesOf(current);
      const closes = read ?? (await gitHub.closingIssues(repository, pull.number));
      if (read === null) {
        save(ticket.id, { closes: JSON.stringify(closes) });
      }
      const numbers = outstanding(ticket);
      const recorded = ticket.pullRequests.find((entry) => entry.number === pull.number && entry.state === "merged");
      closing = [...(recorded?.closes ?? [])];
      const done = new Set(current === undefined ? [] : closedIssuesOf(current));
      for (const number of numbers.filter((issue) => closes.includes(issue))) {
        if (done.has(number)) {
          closing.push(number);
          continue;
        }
        const issue = await gitHub.issue(repository, number);
        if (issue?.state === "closed" && (
          issue.stateReason === "NOT_PLANNED" || issue.stateReason === "DUPLICATE"
          || (issue.closedAt !== null && pull.mergedAt !== null && Date.parse(issue.closedAt) < Date.parse(pull.mergedAt))
        )) {
          continue;
        }
        if (issue?.state === "open") {
          try {
            await gitHub.closeIssue(repository, number);
          } catch (error) {
            if ((await gitHub.issue(repository, number))?.state === "open") {
              throw error;
            }
          }
        }
        closing.push(number);
        done.add(number);
        save(ticket.id, { closed_issues: JSON.stringify([...done]) });
      }
      const issues = await readIssues(gitHub, repository, numbers.filter((number) => !closing.includes(number)));
      closures = await readClosures(gitHub, repository, issues);
      const row = rowOf(ticket.id);
      if (row !== undefined && row.branch_done === 0) {
        if (ticket.branch !== null && pull.headRef === ticket.branch && (pull.headRepository === null || inRepository(pull.headRepository, repository, pull))) {
          await gitHub.deleteBranch(repository, ticket.branch);
        }
        save(ticket.id, { branch_done: 1 });
      }
      if (rowOf(ticket.id)?.deployment === null) {
        const needsUpdate = isLocalBuild(repository) || await gitHub.contents(repository, deploymentFile, commit ?? pull.head) !== null;
        save(ticket.id, { deployment: needsUpdate ? 1 : 0 });
      }
    } catch (error) {
      wait(ticket.id, "finishing", `Merged on GitHub; finishing failed and is tried again: ${reasonOf(error)}`, { state: "merging" });
      return;
    }
    if (closed) {
      return;
    }
    const deployment = rowOf(ticket.id)?.deployment ?? null;
    let remaining: number[] = [];
    tickets.change((writes) => {
      const before = writes.get(ticket.id);
      if (before?.state !== "verifying") {
        return;
      }
      const firstMerge = !before.pullRequests.some((entry) => entry.number === pull.number && entry.state === "merged");
      writes.pullRequestMerged(ticket.id, { number: pull.number, closes: closing, mergeCommit: commit, deployment: deployment === null ? null : deployment === 1, head: pull.head });
      writes.setClosedOutside(ticket.id, closures);
      const now = writes.get(ticket.id);
      remaining = now === undefined ? [] : openIssueNumbers(now);
      write(ticket.id, { state: "merged", waiting: null });
      if (firstMerge && commit !== null) options.mergedCommit?.(repository, commit);
      if (remaining.length > 0) {
        return;
      }
      writes.move(ticket.id, "merged", { en: `Merged: ${ruleWords[rule]}`, zh: text(`verification.merged.${rule}`) });
    });
    if (remaining.length > 0) {
      const outcome = options.onward?.(ticket.id, { pullRequest: pull.number, mergeCommit: commit, closes: closing, base: pull.base }) ?? {
        ok: false,
        reason: "The hub has no worker service to continue the chain with",
      };
      if (!outcome.ok && tickets.get(ticket.id)?.state === "verifying") {
        const reason = `Pull request #${pull.number} is merged, and the worker could not continue with ${remaining.map((number) => `#${number}`).join(", ")}: ${outcome.reason}`;
        wait(ticket.id, "finishing", reason, { state: "merging" });
        tellOnce(
          ticket,
          `onward:${entryOf(ticket.id)}:${pull.number}`,
          text("notice.verificationFailed", { ticket: ticket.code }),
          `[hub] ${reason}. The ticket stays verifying and the hub tries again at every check. Tell the owner in Chinese what happened.`,
        );
      }
      return;
    }
    report(ticket.id);
  };

  const conflict = async (ticket: Ticket, head: string, base: string, gitHub: GitHubApi): Promise<void> => {
    const files = await bothSides(gitHub, ticket, head, base);
    if (closed) {
      return;
    }
    const returns = (rowOf(ticket.id)?.conflict_returns ?? 0) + 1;
    save(ticket.id, {
      state: "conflict",
      waiting: null,
      reason: `The pull request conflicts with ${base} at ${short(head)}; ${files}`,
      merging_head: null,
      merging_rule: null,
      skip_at: null,
      skip_reason: null,
    });
    const again = returns === 1 ? "" : ` It has come back for a conflict before; this is time ${returns}.`;
    const note = `Pull request #${ticket.pullRequest ?? 0} cannot be merged: it conflicts with ${base} at ${short(head)}.${again} ${files.charAt(0).toUpperCase()}${files.slice(1)}. Merge the latest ${base} into this branch, resolve every conflict, run the tests, push, and hand back the same pull request.`;
    const outcome = options.sendBack?.(ticket.id, note, { en: `The pull request conflicts with ${base}; it went back to the worker`, zh: text("verification.conflictReturned", { base }) }) ?? {
      ok: false,
      reason: "The hub has no worker service to send it back to",
    };
    if (outcome.ok) {
      save(ticket.id, { conflict_returns: returns, reason: `The pull request conflicts with ${base} at ${short(head)}; it went back to the worker, time ${returns}` });
      returned(ticket, "conflict", `The pull request conflicts with ${base} at ${short(head)}; ${files}`);
      return;
    }
    save(ticket.id, { reason: `The pull request conflicts with ${base} at ${short(head)}, and it could not go back to the worker: ${outcome.reason}` });
    tellOnce(
      ticket,
      `again:${head}`,
      text("notice.verificationFailed", { ticket: ticket.code }),
      `[hub] The pull request #${ticket.pullRequest ?? 0} of ${described(ticket)} conflicts with ${base} at ${head}, and it could not go back to its worker: ${outcome.reason}. Tell the owner in Chinese what happened.`,
    );
  };

  const returnBatch = (ticket: Ticket, note: string) => {
    if (closed || tickets.get(ticket.id)?.state !== "verifying") return;
    const result = options.sendBack?.(ticket.id, `${note} Update and hand back the same batch pull request #${ticket.pullRequest ?? 0}.`, {
      en: note, zh: "请在同一合并请求中更新批次。",
    });
    if (!result?.ok) wait(ticket.id, "github", `${note} It could not go back to the worker: ${result?.reason ?? "the hub has no worker service"}.`);
    else returned(ticket, "batch", note);
  };

  const batchBaseProblem = async (ticket: Ticket, gitHub: GitHubApi, repository: string, pull: PullRequestState): Promise<string | undefined> => {
    const repo = await gitHub.repository(repository);
    if (!repo) throw new Error("Missing batch repository");
    if (pull.headRef !== ticket.branch || !inRepository(pull.headRepository, repository, pull) || pull.base !== repo.default_branch) {
      return `The batch must merge ${ticket.branch} into ${repo.default_branch} in ${repository}.`;
    }
    const base = await gitHub.commit(repository, repo.default_branch);
    if (!base) throw new Error("Missing default branch");
    const relation = await gitHub.compare(repository, base, pull.head);
    if (relation === "unknown") throw new Error("Cannot compare the batch head with the default branch");
    return relation === "behind" || relation === "diverged" ? `Merge the latest ${pull.base} at ${base}, resolve conflicts and run the full check again.` : undefined;
  };

  const mergingBatches = new Set<string>();
  const merge = async (ticket: Ticket, gitHub: GitHubApi, pull: PullRequestState, rule: VerificationRule, reason: string | null = null): Promise<void> => {
    if (!ticket.closingBatch) return mergeHead(ticket, gitHub, pull, rule, reason);
    const key = ticket.repository!.toLowerCase();
    if (mergingBatches.has(key)) return;
    mergingBatches.add(key);
    try {
      await mergeHead(ticket, gitHub, pull, rule, reason);
    } finally {
      mergingBatches.delete(key);
    }
  };

  const mergeHead = async (ticket: Ticket, gitHub: GitHubApi, pull: PullRequestState, rule: VerificationRule, reason: string | null = null): Promise<void> => {
    const repository = ticket.repository ?? "";
    const number = ticket.pullRequest ?? 0;
    const { head } = pull;
    const fresh = await gitHub.pullRequest(repository, number);
    if (closed) {
      return;
    }
    if (fresh.merged) {
      await finish(ticket, gitHub, fresh, rule);
      return;
    }
    if (!fresh.open) {
      wait(ticket.id, "closed", `The pull request #${number} was closed without merging`);
      return;
    }
    if (fresh.head !== head) {
      save(ticket.id, { state: "checking", waiting: null, reason: `The head moved from ${short(head)} to ${short(fresh.head)} while it was checked` });
      void check(ticket.id);
      return;
    }
    if (fresh.base !== pull.base || fresh.baseHead !== pull.baseHead) {
      save(ticket.id, { state: "checking", waiting: null, reason: "The pull request base changed while it was checked" });
      void check(ticket.id);
      return;
    }
    if (fresh.mergeable === null) {
      wait(ticket.id, "mergeable", `GitHub has not yet worked out whether ${short(head)} merges cleanly into ${fresh.base}`, { rule });
      return;
    }
    if (!fresh.mergeable) {
      await conflict(ticket, head, fresh.base, gitHub);
      return;
    }
    const method = methodOf(await gitHub.mergeMethods(repository));
    const references = await gitHub.closingIssues(repository, number);
    if (ticket.closingBatch) {
      const missing = outstanding(ticket).filter((issue) => !references.includes(issue));
      for (const issue of missing) {
        if ((await gitHub.issue(repository, issue))?.state !== "closed") return returnBatch(ticket, `Include Closes #${issue} and every other open batch issue.`);
      }
      const integrated = tickets.get(ticket.closingBatch.lastLane)?.lane?.merged;
      if (!integrated) throw new Error("Missing integrated batch commit");
      if (integrated !== head) {
        const result = await gitHub.compare(repository, integrated, head);
        if (result === "unknown") throw new Error("Cannot compare the last integrated commit with the batch head");
        if (result !== "ahead" && result !== "identical") {
          return returnBatch(ticket, `Restore the integrated changes at ${integrated} and run the full check again.`);
        }
      }
      const problem = await batchBaseProblem(ticket, gitHub, repository, fresh);
      if (problem !== undefined) return returnBatch(ticket, problem);
      if (closed || tickets.get(ticket.id)?.state !== "verifying") return;
    }
    const candidates = outstanding(ticket).filter((issue) => references.includes(issue));
    const closes = (await Promise.all(candidates.map(async (number) => {
      const issue = await gitHub.issue(repository, number).catch(() => null);
      return issue?.state === "closed" ? [] : [number];
    }))).flat();
    save(ticket.id, { rule, state: "merging", waiting: null, reason, merging_head: head, merging_rule: rule, closes: JSON.stringify(closes) });
    const answer = await gitHub.merge(repository, number, head, method);
    if (closed) {
      return;
    }
    if (answer.ok) {
      save(ticket.id, { merge_commit: answer.sha, merged_at: clock.now() });
      await finish(ticket, gitHub, { ...fresh, merged: true, open: false, mergeCommit: answer.sha }, rule);
      return;
    }
    save(ticket.id, { merging_head: null, merging_rule: null });
    if (answer.kind === "moved") {
      save(ticket.id, { state: "checking", reason: answer.message });
      void check(ticket.id);
      return;
    }
    if (answer.kind === "unmergeable") {
      const again = await gitHub.pullRequest(repository, number);
      if (again.open && again.head === head && again.mergeable === false) {
        await conflict(ticket, head, again.base, gitHub);
        return;
      }
    }
    wait(ticket.id, "mergeable", answer.message, { rule });
    tellOnce(
      ticket,
      `refused:${head}`,
      text("notice.verificationFailed", { ticket: ticket.code }),
      `[hub] GitHub refused to merge pull request #${number} of ${described(ticket)} at ${head}: ${answer.message}. The ticket stays verifying and the merge is tried again on the next check. Tell the owner in Chinese if it keeps failing.`,
    );
  };

  const returnScreenshots = (ticket: Ticket, problem: string) => {
    const prefix = `Pull request #${ticket.pullRequest ?? 0} was returned for UI verification.`;
    const outcome = options.sendBack?.(ticket.id,
      `${prefix} ${problem} Hand in the same pull request again with the corrected screenshots or UI declaration.`,
      { en: `${prefix} ${problem}`, zh: text("verification.screenshotsReturned") });
    wait(ticket.id, "screenshots", outcome?.ok === true ? `${prefix} ${problem}` : `${problem} The hand-in could not be returned: ${outcome?.reason ?? "the hub has no worker service"}.`);
    if (outcome?.ok === true) returned(ticket, "screenshots", problem);
  };

  const repositoryCheck = async (ticket: Ticket, repository: string, pull: PullRequestState, entry: number, gitHub: GitHubApi, promised: boolean): Promise<VerificationRule | undefined> => {
    const id = ticket.id;
    const source = pull.headRepository ?? repository;
    const contents = await gitHub.contents(source, checkFile, pull.head);
    const body = contents?.kind === "file" ? await gitHub.fileText(source, checkFile, pull.head) : undefined;
    const baseCheck = contents === null && !promised ? await gitHub.contents(repository, checkFile, pull.baseHead ?? pull.base) : null;
    if (closed || tickets.get(id)?.state !== "verifying") return undefined;

    const failed = (reason: string, logs: StepLog[] = []) => {
      const evidence = [`Pull request #${pull.number} in ${repository}, head ${pull.head}.`, reason,
        ...logs.map(({ log }) => `The repository check output ends with:\n${failureExcerpt(log || "(empty)", budget(ticket.conversation).report)}`)].join("\n");
      const notice = text("notice.verificationFailed", { ticket: ticket.code });
      save(id, { rule: "check", state: "failed", waiting: null, reason, logs: JSON.stringify(logs), ...unwatched });
      reportOnce(ticket, `check-failed:${entry}:${pull.head}`, { ticket: id, failure: { kind: "check", detail: reason }, evidence }, notice, `[hub] ${described(ticket)} failed its repository check.\n${evidence}`);
    };

    if (contents === null) {
      if (!promised && baseCheck === null) return "no-check";
      failed(`The head must provide ${checkFile} or a passing Woodpecker workflow to satisfy repository verification.`);
      return undefined;
    }
    const command = typeof body === "string" ? readCheck(body) : undefined;
    if (command === undefined) {
      failed(`${checkFile} must contain only a nonempty single-line command of at most 4096 characters.`);
      return undefined;
    }
    if (!inRepository(pull.headRepository, repository, pull) || pull.headRef !== ticket.branch || !Revision.safeParse(pull.head).success) {
      wait(id, "check", "Waiting for the check declaration on the ticket's own branch in this repository", { rule: "check" });
      return undefined;
    }
    save(id, { rule: "check" });
    const outcome = checks.evaluate({ ticket: id, repository, pullRequest: pull.number, head: pull.head, entry, preferred: ticket.work?.machine ?? ticket.machine, command });
    if (outcome.kind === "finished") {
      const { artifact, exitCode, output } = outcome.result;
      if (exitCode === 0) return "check";
      failed(`The check on ${outcome.machine} exited with code ${exitCode}. Full log: ${artifact}`,
        [{ workflow: "", step: "Repository check", log: output, exitCode }]);
      return undefined;
    }
    wait(id, "check", outcome.reason, { rule: "check" });
    return undefined;
  };

  const isContributor = (repository: string): boolean => options.contributor?.(repository) === true && options.waves !== undefined;
  const watch = options.waves === undefined ? undefined : createWaveWatch({ waves: options.waves, tickets, gitHubFor, tell, closed: () => closed });

  const deliver = (ticket: Ticket, pull: PullRequestState, branch: string, why: string, passed: readonly string[]) => {
    const id = ticket.id;
    let moved = false;
    tickets.change((writes) => {
      if (writes.get(id)?.state !== "verifying") return;
      write(id, { rule: "github-checks", state: "checking", waiting: null, reason: `Delivered at ${short(pull.head)}: ${why}; the pull request waits for a human review`, ...unwatched });
      writes.move(id, "delivered", { en: `${capitalized(why)}; the pull request waits for a human review`, zh: text("verification.delivered") });
      moved = true;
    });
    if (!moved || closed) return;
    const closes = ticket.pullRequests.find((entry) => entry.number === pull.number)?.closes ?? [];
    tell(id, text("notice.contributorDelivered", { ticket: ticket.code, pull: pull.number }), [
      `[hub] ${capitalized(described(ticket))} is delivered: ${why}, on head ${pull.head} of pull request #${pull.number} (${pull.url}) on branch ${branch}.`,
      ...(passed.length === 0 ? [] : [`Passed checks: ${passed.join(", ")}.`]),
      `The pull request closes ${closes.length === 0 ? "no issue of the chain" : closes.map((number) => `#${number}`).join(", ")} when it is merged.`,
      `${ticket.repository ?? ""} is in contributor mode: the hub never merges its pull requests; a human reviews and merges them, and the hub tells you when the pull request is merged, closed, gets a review asking for changes, or conflicts.`,
      "Tell the owner in Chinese, in a line or two, that it waits for review, with the pull-request link.",
      ...decisionReport(ticket),
    ].join("\n"));
  };

  const contributorExamine = async (ticket: Ticket, gitHub: GitHubApi, pull: PullRequestState, entry: number, waves: ContributorWaves): Promise<void> => {
    const id = ticket.id;
    const repository = ticket.repository ?? "";
    if (pull.merged) {
      deliver(ticket, pull, pull.headRef, "the pull request was merged on GitHub", []);
      return;
    }
    if (!pull.open) {
      wait(id, "closed", `The pull request #${pull.number} was closed without merging`);
      tellOnce(ticket, `closed:${entry}:${pull.head}`, text("notice.pullRequestClosed", { ticket: ticket.code }),
        `[hub] The pull request #${pull.number} of ${described(ticket)} was closed on GitHub without merging. The ticket stays verifying, and is delivered by its rules if the pull request is reopened. Tell the owner in Chinese; stop it with stop_ticket if the work is abandoned.`);
      return;
    }
    const open = waves.open(repository);
    if (open !== undefined && open.pullRequest !== pull.number) {
      const known = rowOf(id);
      if (known?.waiting === "wave" && known.head === pull.head && known.entry === entry) return;
      const note = `This repository's open wave is pull request #${open.pullRequest} on branch ${open.branch}. Put your work on ${open.branch}, add a "Closes #<number>" line to #${open.pullRequest} for each issue it resolves, close #${pull.number}, and hand in #${open.pullRequest}.`;
      const outcome = options.sendBack?.(id, note, { en: `The pull request is not the wave's pull request #${open.pullRequest}; it went back to the worker`, zh: text("verification.waveReturned", { pull: open.pullRequest }) });
      save(id, { entry, head: pull.head, rule: "github-checks", state: "waiting", waiting: "wave", reason: outcome?.ok === true ? note : `${note} It could not go back to the worker: ${outcome?.reason ?? "the hub has no worker service"}.`, ...unwatched });
      if (outcome?.ok === true) returned(ticket, "wave", note);
      return;
    }
    passed(id, "wave");
    const wave = waves.join(repository, pull.headRef, pull.number, id);
    const known = rowOf(id);
    if (known === undefined || known.head !== pull.head || known.entry !== entry) {
      save(id, { entry, head: pull.head, level: null, ui_required: null, ui_base: null, rule: "github-checks", state: "checking", waiting: null, reason: null, head_at: clock.now(), ...unwatched,
        pipeline: null, workflows: "[]", failures: "[]", logs: "[]", merging_head: null, merging_rule: null, closes: null });
    }
    const touched = instructionFiles(await gitHub.files(repository, pull.number));
    if (touched.length > 0 && !(await instructionsAllowed(gitHub, repository, pull.number))) {
      if (closed || tickets.get(id)?.state !== "verifying") return;
      const current = rowOf(id);
      if (current?.waiting === "instructions" && current.head === pull.head) return;
      const note = `Pull request #${pull.number} changes the project's instruction files: ${touched.join(", ")}. Restore each to its version on ${pull.base} (for example git checkout origin/${pull.base} -- <path>, and bring back a deleted or renamed file under its old name), push, and hand in the same pull request. These files may change only when one of the issues the pull request closes has the line "${instructionAllowance}".`;
      const outcome = options.sendBack?.(id, note, { en: `The pull request changes ${touched.join(", ")}; it went back to the worker`, zh: text("verification.instructionsReturned") });
      wait(id, "instructions", outcome?.ok === true ? note : `${note} It could not go back to the worker: ${outcome?.reason ?? "the hub has no worker service"}.`, { rule: "github-checks" });
      if (outcome?.ok === true) returned(ticket, "instructions", note);
      return;
    }
    if (closed || tickets.get(id)?.state !== "verifying") return;
    passed(id, "instructions");
    const row = rowOf(id);
    if (row === undefined) return;
    if (row.skip_at !== null) {
      deliver(ticket, pull, wave.branch, `the owner skipped the verification rules (${row.skip_reason ?? "no reason given"})`, []);
      return;
    }
    if (row.state === "failed") return;
    const verdict = await readChecks(gitHub, repository, pull.head, pull.base);
    if (closed || tickets.get(id)?.state !== "verifying") return;
    if (verdict.kind === "waiting") {
      wait(id, "github-checks", verdict.reason, { rule: "github-checks" });
      return;
    }
    if (verdict.kind === "red") {
      const failures = verdict.failed.map((check) => ({ workflow: check.name, step: check.conclusion, exitCode: null }));
      save(id, { rule: "github-checks", state: "failed", waiting: null, reason: verdict.reason, failures: JSON.stringify(failures), ...unwatched });
      const lines = [
        `The repository's own GitHub checks failed for ${described(ticket)}: ${verdict.reason}.`,
        `Pull request #${pull.number} in ${repository}, head ${pull.head}, branch ${wave.branch}.`,
        ...verdict.failed.map((check) => `${check.name}: ${check.conclusion}${check.url === null ? "" : ` (${check.url})`}`),
        "Read the logs with gh run view --log-failed or the links above. Fix the cause on the same branch; never weaken a test or a check.",
      ];
      reportOnce(ticket, `checks-failed:${entry}:${pull.head}`, { ticket: id, failure: { kind: "workflow", detail: verdict.reason }, evidence: lines.join("\n") },
        text("notice.verificationFailed", { ticket: ticket.code }), `[hub] ${lines.join("\n")}\nTell the owner in Chinese what failed.`);
      return;
    }
    deliver(ticket, pull, wave.branch, "the repository's own GitHub checks passed", verdict.passed);
  };

  const examine = async (id: number): Promise<void> => {
    const ticket = tickets.get(id);
    if (ticket === undefined || closed) {
      return;
    }
    if (ticket.state === "merged") {
      report(id);
      return;
    }
    if (ticket.state === "working") {
      if (isSettling(ticket) && ticket.repository !== null) {
        const gitHub = gitHubFor(ticket.repository);
        if (typeof gitHub !== "string") {
          await settle(ticket, gitHub, ticket.repository);
        }
      }
      return;
    }
    if (ticket.state !== "verifying") {
      return;
    }
    const repository = ticket.repository;
    const number = ticket.pullRequest;
    if (repository === null || number === null) {
      wait(id, "github", `Ticket ${ticketReference(ticket)} has no pull request to verify`);
      return;
    }
    const gitHub = gitHubFor(repository);
    if (typeof gitHub === "string") {
      wait(id, "github", gitHub);
      return;
    }
    let pull: PullRequestState;
    try {
      pull = await gitHub.pullRequest(repository, number);
    } catch (error) {
      wait(id, "github", reasonOf(error));
      return;
    }
    if (pull.baseRepository !== undefined && pull.baseRepository.toLowerCase() !== repository.toLowerCase()) {
      options.moved?.(repository, pull.baseRepository);
    }
    if (closed) {
      return;
    }
    const entry = entryOf(id);
    if (isContributor(repository) && options.waves !== undefined) {
      await contributorExamine(ticket, gitHub, pull, entry, options.waves);
      return;
    }
    const known = rowOf(id);
    if (pull.merged) {
      const ours = known !== undefined && known.merging_head === pull.head ? known.merging_rule : null;
      const recorded = known !== undefined && known.merged_at !== null ? known.rule : null;
      await finish(ticket, gitHub, pull, VerificationRule.catch("outside").parse(ours ?? recorded ?? "outside"));
      return;
    }
    if (!pull.open) {
      if (await settle(ticket, gitHub, repository)) {
        return;
      }
      wait(id, "closed", `The pull request #${number} was closed without merging`);
      tellOnce(
        ticket,
        `closed:${entry}:${pull.head}`,
        text("notice.pullRequestClosed", { ticket: ticket.code }),
        `[hub] The pull request #${number} of ${described(ticket)} was closed on GitHub without merging. The ticket stays verifying, and merges by its rules if the pull request is reopened. Tell the owner in Chinese; stop it with stop_ticket if the work is abandoned.`,
      );
      return;
    }
    if (known === undefined || known.head !== pull.head || known.entry !== entry) {
      const sameHead = known?.head === pull.head;
      save(id, {
        entry,
        head: pull.head,
        level: sameHead ? (known?.level ?? null) : null,
        ui_required: null,
        ui_base: null,
        rule: null,
        state: "checking",
        waiting: null,
        reason: null,
        head_at: clock.now(),
        ...unwatched,
        pipeline: null,
        workflows: "[]",
        failures: "[]",
        logs: "[]",
        ...(sameHead ? {} : { merging_head: null, merging_rule: null, closes: null }),
      });
    }
    const row = rowOf(id);
    if (row === undefined) {
      return;
    }
    const skipping = row.skip_at !== null;
    if (!skipping && row.state === "conflict") {
      return;
    }
    if (ticket.closingBatch && row.state !== "failed") {
      const problem = await batchBaseProblem(ticket, gitHub, repository, pull);
      if (closed || tickets.get(id)?.state !== "verifying") return;
      if (problem !== undefined) return returnBatch(ticket, problem);
    }
    let changed: Promise<ChangedFile[]> | undefined;
    const changedFiles = () => changed ??= gitHub.files(repository, number);
    let level = row.level;
    let uiRequired = row.ui_required === 1;
    const base = JSON.stringify([number, pull.base, pull.baseHead]);
    if (row.ui_base !== base || row.ui_required === null || (!skipping && level === null)) {
      const content = await gitHub.fileText(pull.headRepository ?? repository, uiConfigFile, pull.head);
      const paths = content === null ? [] : uiPaths(content);
      if (closed || tickets.get(id)?.state !== "verifying") return;
      if (paths === undefined) {
        returnScreenshots(ticket, invalidUiConfig);
        return;
      }
      const files = paths.length > 0 || !skipping ? await changedFiles() : [];
      if (closed || tickets.get(id)?.state !== "verifying") return;
      if (!skipping) level = changeLevel(files);
      uiRequired = touchesUi(files, paths);
      save(id, { level, ui_required: uiRequired ? 1 : 0, ui_base: base });
    }
    if (uiRequired) {
      const problem = screenshotProblem(pull.head, ticket.pullRequests.find((entry) => entry.number === number)?.screenshots);
      if (problem !== undefined) {
        returnScreenshots(ticket, problem);
        return;
      }
    }
    passed(id, "screenshots");
    const promised = promisedCheck.get(id, ticket.branch) !== undefined;
    let rule: VerificationRule;
    let mergeReason: string | null = null;
    if (skipping) {
      rule = "skipped";
    } else {
      if (level === "documentation" && !promised) {
        rule = "documentation";
      } else {
        const woodpecker = woodpeckerFor(repository);
        if (woodpecker === undefined) {
          if (row.state === "failed" && row.rule === "check") return;
          const result = await repositoryCheck(ticket, repository, pull, entry, gitHub, promised);
          if (result !== undefined) await merge(ticket, gitHub, pull, result);
          return;
        }
        const outcome = await workflowsOutcome(woodpecker, repository, pull, gitHub, changedFiles, budget(ticket.conversation).report);
        if (closed) {
          return;
        }
        if (outcome.kind === "waiting") {
          const watched = outcome.wait === "pipeline" || outcome.wait === "workflows";
          const since = outcome.detail?.created ?? row.head_at ?? clock.now();
          wait(id, outcome.wait, outcome.reason, {
            rule: "workflows",
            pipeline: outcome.pipeline === null ? null : JSON.stringify(outcome.pipeline),
            workflows: JSON.stringify(outcome.workflows),
            ...(watched ? { wait_since: since, head_at: row.head_at ?? clock.now() } : {}),
          });
          if (watched) {
            overrun(ticket, repository, pull.head, entry, outcome, since);
          }
          const status = outcome.pipeline?.status;
          if (outcome.wait === "halted" && outcome.pipeline !== null && pipelineNeedsDecision(status)) {
            pipelineEnded(ticket, entry, pull.head, outcome.pipeline, status, outcome.reason);
          }
          return;
        }
        if (outcome.kind === "red") {
          const found = reruns.of(repository, pull.head);
          const rerun = found?.record.pipeline === outcome.pipeline.number ? found : undefined;
          if (rerun?.record.state === "running") keepRerun({ ticket: rerun.ticket, record: { ...rerun.record, state: "failed" } });
          save(id, {
            rule: "workflows",
            state: "failed",
            waiting: null,
            ...unwatched,
            reason: outcome.reason,
            pipeline: JSON.stringify(outcome.pipeline),
            workflows: JSON.stringify(outcome.workflows),
            failures: JSON.stringify(outcome.failed),
            logs: JSON.stringify(outcome.logs),
          });
          const key = `failed:${entry}:${pull.head}:${outcome.pipeline.number}`;
          if (rowOf(id)?.told === key) return;
          const earlier = await history(id, repository, number, outcome.pipeline.number);
          if (closed || tickets.get(id)?.state !== "verifying") return;
          const open = found === undefined || found.record.state === "requested";
          const logged = (logs: readonly StepLog[], where: string) =>
            logs.flatMap((log) => [`The log of workflow ${log.workflow}, step ${log.step}${log.exitCode === null ? "" : ` (exit code ${log.exitCode})`}${where}, ends with:`, log.log || "(empty)"]);
          const details = [
            ...(outcome.skipped.length === 0 ? [] : [`Did not run: ${outcome.skipped.join("; ")}.`]),
            ...(rerun === undefined ? logged(outcome.logs, "") : [
              `Pipeline #${outcome.pipeline.number} was the rerun of pipeline #${rerun.record.original} on the same head, asked for because: ${rerun.record.reason.en} (${rerun.record.checks.join("; ")}). It failed again.`,
              ...logged(rerun.record.logs, ` in pipeline #${rerun.record.original}`),
              ...logged(outcome.logs, ` in the rerun, pipeline #${outcome.pipeline.number}`),
            ]),
            ...earlier,
          ];
          reportOnce(
            ticket,
            key,
            {
              ticket: id,
              failure: { kind: "workflow", detail: outcome.reason },
              rerun: open ? "open" : "used",
              evidence: [
                `The verification rules failed for ${described(ticket)}: ${outcome.reason}.`,
                `Pull request #${number} in ${repository}, head ${pull.head}, branch ${ticket.branch ?? "(none)"}; pipeline ${outcome.pipeline.url}.`,
                ...details,
              ].join("\n"),
            },
            text("notice.verificationFailed", { ticket: ticket.code }),
            [
              `[hub] The verification rules failed for ${described(ticket)}: ${outcome.reason}.`,
              `Pull request #${number} in ${repository}, head ${pull.head}; pipeline ${outcome.pipeline.url}.`,
              ...details,
              ...rerunAdvice(open ? "open" : "used"),
              "The ticket stays verifying with this failure recorded. Nothing is retried by itself. Tell the owner in Chinese what failed. Merge it with merge_ticket only if the owner asks you to skip the rules; stop it with stop_ticket if it cannot be done.",
            ].join("\n"),
          );
          return;
        }
        if (outcome.kind === "green") {
          rule = "workflows";
          const found = reruns.of(repository, pull.head);
          if (found?.record.state === "running" && found.record.pipeline === outcome.pipeline.number) keepRerun({ ticket: found.ticket, record: { ...found.record, state: "passed" } });
          save(id, { rule, pipeline: JSON.stringify(outcome.pipeline), workflows: JSON.stringify(outcome.workflows), reason: null, ...unwatched });
        } else if (promised || outcome.filtered) {
          if (row.state === "failed" && row.rule === "check") return;
          const result = await repositoryCheck(ticket, repository, pull, entry, gitHub, promised);
          if (result === undefined) return;
          rule = result;
          if (rule === "no-check") mergeReason = outcome.reason;
        } else {
          rule = "none";
          save(id, { rule, reason: outcome.reason });
        }
      }
    }
    await merge(ticket, gitHub, pull, rule, mergeReason);
  };

  const requestRerun = async (id: number, request: RerunRequest, turn?: TicketTurn): Promise<RerunOutcome> => {
    const refuse = (reason: string): RerunOutcome => ({ ok: false, reason });
    const ticket = tickets.get(id);
    if (ticket === undefined) return refuse(`There is no ticket ${tickets.reference(id) ?? "(unavailable)"}.`);
    const name = `Ticket ${ticketReference(ticket)}`;
    const notFailed = `${name} has no failed Woodpecker verification.`;
    if (ticket.state !== "verifying") return refuse(`${name} is ${ticket.state}; only a failed verification can be rerun.`);
    const checks = request.checks.map((check) => check.trim()).filter((check) => check !== "");
    const reason = GeneratedText.safeParse(request.reason);
    if (checks.length === 0 || !reason.success) return refuse("Name the failed checks and say in English and Chinese why they are intermittent.");
    const repository = ticket.repository;
    const number = ticket.pullRequest;
    const row = rowOf(id);
    if (row?.rule === "check") return refuse(`${name} failed its repository check; only a Woodpecker pipeline can be rerun.`);
    if (repository === null || number === null || row === undefined || row.rule !== "workflows" || row.head === null) return refuse(notFailed);
    const head = row.head;
    const found = reruns.of(repository, head);
    if (found !== undefined && found.record.state !== "requested") {
      return refuse(`Head ${short(head)} was already rerun once, as pipeline #${found.record.pipeline}; a head is rerun only once.`);
    }
    const gitHub = gitHubFor(repository);
    const woodpecker = woodpeckerFor(repository);
    if (typeof gitHub === "string") return refuse(gitHub);
    if (woodpecker === undefined || woodpecker === "incomplete") return refuse(notFailed);
    const pull = await gitHub.pullRequest(repository, number);
    if (!pull.open || pull.head !== head) return refuse(`Pull request #${number} is no longer open at the head ${short(head)} that failed.`);
    const known = await woodpecker.repository(repository);
    if (known === null) return refuse(`Woodpecker does not run ${repository}.`);
    const latest = async () => (await findPipeline(woodpecker, known.id, repository, number, head))?.number;
    const newest = await latest();
    if (newest === undefined) return refuse(notFailed);

    const done = (owned: OwnedRerun, pipeline: number, baseMoved: boolean): RerunOutcome => {
      const started = startedRerun(owned, pipeline);
      const after = tickets.get(id) ?? ticket;
      return { ok: true, ticket: after, original: started.record.original, pipeline, passed: started.record.passed, baseMoved };
    };

    let owned: OwnedRerun;
    let detail: Pipeline;
    if (found !== undefined) {
      if (newest > found.record.original) return done(found, newest, false);
      owned = found;
      detail = await woodpecker.pipeline(known.id, found.record.original);
    } else {
      detail = await woodpecker.pipeline(known.id, newest);
      if (!hasEnded(detail)) return refuse(`Pipeline #${newest} is still running; only a pipeline that has ended can be rerun.`);
      const failed = failedStates.has(detail.status) || detail.workflows.some((workflow) => failedStates.has(workflow.state));
      if (row.state !== "failed" || !failed) return refuse(notFailed);
      owned = {
        ticket: id,
        record: {
          head,
          pullRequest: number,
          base: pull.base,
          original: newest,
          originalCreated: detail.created,
          pipeline: null,
          state: "requested",
          passed: passedWorkflows(detail),
          checks,
          reason: reason.data,
          failures: verificationOf(row).failures,
          logs: logsOf(row),
        },
      };
    }
    const baseMoved = !(await sameBase(gitHub, repository, owned.record, { ...detail, created: clock.now(), workflows: [] }).catch(() => false));
    if (closed || tickets.get(id)?.state !== "verifying") return refuse(`${name} changed meanwhile; read it again.`);
    keepRerun(owned, turn);
    let pipeline: number;
    try {
      pipeline = await woodpecker.restart(known.id, owned.record.original);
    } catch (error) {
      if (error instanceof ForgeError && error.status !== null && error.status < 500) {
        tickets.change((writes) => {
          reruns.remove(owned);
          writes.touched(owned.ticket);
        });
        return refuse(`${reasonOf(error)}; nothing was restarted.`);
      }
      const seen = await latest().catch(() => undefined);
      if (seen !== undefined && seen > owned.record.original) return done(owned, seen, baseMoved);
      return refuse(`The restart call got no usable answer (${reasonOf(error)}) and no new pipeline shows yet. The hub sends nothing again by itself: call rerun_verification once more, which looks for the pipeline before asking a second time.`);
    }
    return done(owned, pipeline, baseMoved);
  };

  const queued = <T>(id: number, run: () => Promise<T>): Promise<T> => {
    const result = (tails.get(id) ?? Promise.resolve()).then(run);
    const next: Promise<void> = result.then(() => undefined, () => undefined);
    tails.set(id, next);
    void next.then(() => {
      if (tails.get(id) === next) {
        tails.delete(id);
      }
    });
    return result;
  };

  const guarded = async (id: number): Promise<void> => {
    try {
      await examine(id);
    } catch (error) {
      if (closed) {
        return;
      }
      try {
        const ticket = tickets.get(id);
        if (ticket?.state === "verifying") {
          wait(id, "github", reasonOf(error));
        }
      } catch {
        return;
      }
    }
    try {
      stalled(id);
    } catch {
      return;
    }
  };

  const check = (id: number): Promise<void> => {
    if (closed) {
      return Promise.resolve();
    }
    const tail = tails.get(id) ?? Promise.resolve();
    if (pending.has(id)) {
      return tail;
    }
    pending.add(id);
    const next = tail.then(() => {
      pending.delete(id);
      return guarded(id);
    });
    tails.set(id, next);
    void next.then(() => {
      if (tails.get(id) === next) {
        tails.delete(id);
      }
    });
    return next;
  };

  const refreshMerge = async (ticket: Ticket): Promise<boolean> => {
    const { id, repository, pullRequest } = ticket;
    if (repository === null || pullRequest === null || ticket.pullRequests.some((pull) => pull.number === pullRequest && pull.state === "merged")) return true;
    try {
      const gitHub = gitHubFor(repository);
      if (typeof gitHub === "string") throw new Error(gitHub);
      const pull = await gitHub.pullRequest(repository, pullRequest);
      const current = tickets.get(id);
      if (closed || current?.state !== ticket.state || current.pullRequest !== pullRequest || current.stuck?.at !== ticket.stuck?.at) return false;
      if (!pull.merged) return true;
      tickets.change((writes) => {
        const resumed = current.state === "stuck" ? writes.resume(id, { en: "Merged on GitHub", zh: text("verification.merged.outside") }) : current;
        if (resumed.state === "working") writes.move(id, "verifying");
      });
      await check(id);
      return true;
    } catch (error) {
      console.error(`Cannot refresh pull request for ticket ${ticketReference(ticket)}`, error);
      return false;
    }
  };

  const poll = async (): Promise<void> => {
    if (closed) {
      return;
    }
    const outside = selectOutside.all().map((row) => tickets.get(IdRow.parse(row).ticket_id));
    const ids = [...selectVerifying.all(), ...selectUnreported.all(), ...selectSettling.all()].map((row) => IdRow.parse(row).ticket_id);
    await Promise.all([...new Set(ids)].map((id) => check(id)));
    for (const ticket of outside) {
      if (!closed && ticket && !isSettling(ticket)) await refreshMerge(ticket);
    }
    if (!closed) checks.cancelRetired();
    if (!closed) await watch?.poll();
  };

  const unsubscribe = tickets.subscribe((ticket) => {
    const before = states.get(ticket.id);
    if (ticket.state === "verifying" || ticket.state === "working") {
      states.set(ticket.id, ticket.state);
    } else {
      states.delete(ticket.id);
    }
    if (!closed && ((ticket.state === "verifying" && before !== "verifying") || isSettling(ticket))) {
      void check(ticket.id);
    }
  });

  return {
    check,
    refreshMerge,
    poll,
    verifiesHead: async (repository) => {
      if (options.contributor?.(repository)) return false;
      const gitHub = gitHubFor(repository);
      const woodpecker = woodpeckerFor(repository);
      if (typeof gitHub === "string" || woodpecker === "incomplete") return false;
      if ((await gitHub.contents(repository, checkFile, "HEAD"))?.kind === "file") return true;
      const known = await woodpecker?.repository(repository);
      if (!known?.active) return false;
      for (const path of await configured(gitHub, repository, "HEAD", known.configFile)) {
        if (await runsOnPull(await gitHub.fileText(repository, path, "HEAD"))) return true;
      }
      return false;
    },
    skip: async (id, reason, turn) => {
      const ticket = tickets.get(id);
      if (ticket === undefined) {
        return { ok: false, reason: `There is no ticket ${tickets.reference(id) ?? "(unavailable)"}.` };
      }
      if (ticket.state !== "verifying") {
        return {
          ok: false,
          reason:
            ticket.state === "merged"
              ? `Ticket ${ticketReference(ticket)} is already merged.`
              : `Ticket ${ticketReference(ticket)} is ${ticket.state}; only a ticket in verifying, whose worker has handed back its pull request, can be merged.`,
        };
      }
      if (reason.trim() === "") {
        return { ok: false, reason: "Say why the rules are skipped: what the owner asked." };
      }
      save(id, { skip_at: clock.now(), skip_reason: reason.trim() }, turn);
      await check(id);
      const after = tickets.get(id);
      return after === undefined ? { ok: false, reason: `There is no ticket ${tickets.reference(id) ?? "(unavailable)"}.` } : { ok: true, ticket: after };
    },
    rerun: async (id, request, turn) => {
      const outcome = await queued(id, () => requestRerun(id, request, turn).catch((error: unknown): RerunOutcome => {
        if (error instanceof ForgeError) return { ok: false, reason: error.message };
        throw error;
      }));
      if (!outcome.ok) return outcome;
      await check(id);
      return { ...outcome, ticket: tickets.get(id) ?? outcome.ticket };
    },
    logs: (id) => {
      const row = rowOf(id);
      return row === undefined ? [] : logsOf(row);
    },
    waitedFor: (id) => {
      const ticket = tickets.get(id);
      const row = rowOf(id);
      if (ticket === undefined || row === undefined || ticket.repository === null || ticket.state !== "verifying" || row.state !== "waiting" || row.wait_since === null) {
        return null;
      }
      const usual = times.usual(ticket.repository);
      return { waited: clock.now() - row.wait_since, usual: usual.milliseconds, samples: usual.samples, threshold: thresholdOf(usual, firstAllowance) };
    },
    resume: () => {
      if (closed || stopTicker !== undefined) {
        return;
      }
      for (const ticket of tickets.list({ open: true, limit: 100_000 })) {
        if (ticket.state === "verifying" || ticket.state === "working") {
          states.set(ticket.id, ticket.state);
        }
      }
      stopTicker = ticker(() => {
        void poll();
      });
      void poll();
    },
    idle: async () => {
      while (tails.size > 0) {
        await Promise.all([...tails.values()]);
      }
    },
    contributorStarting: (ticket) => {
      if (ticket.repository !== null && isContributor(ticket.repository)) watch?.starting(ticket);
    },
    close: () => {
      closed = true;
      stopTicker?.();
      checks.close();
      unsubscribe();
    },
  };
}
