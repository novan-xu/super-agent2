import { text } from "@super-agent2/catalog";
import { type Ticket, ticketReference } from "@super-agent2/protocol";
import { z } from "zod";
import type { Tell } from "./chains.js";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import type { ChangedFile, CheckRun, CommitStatus, GitHubApi, PullReview } from "./github-api.js";
import type { TicketService } from "./tickets.js";

export type WaveState = "open" | "merged" | "abandoned";

export interface Wave {
  readonly id: number;
  readonly repository: string;
  readonly branch: string;
  readonly pullRequest: number;
  readonly state: WaveState;
  readonly tickets: readonly number[];
  readonly approved: boolean;
  readonly told: readonly string[];
}

export interface ContributorWaves {
  open(repository: string): Wave | undefined;
  opened(): Wave[];
  join(repository: string, branch: string, pullRequest: number, ticket: number): Wave;
  end(id: number, state: Exclude<WaveState, "open">): void;
  setApproved(id: number, approved: boolean): void;
  tellOnce(id: number, key: string): boolean;
  clearConflict(id: number): void;
}

const WaveRow = z.object({
  id: z.number().int(),
  repository: z.string(),
  branch: z.string(),
  pull_request: z.number().int(),
  state: z.enum(["open", "merged", "abandoned"]),
  tickets: z.string(),
  approved: z.number().int(),
  told: z.string(),
});
const Numbers = z.array(z.number().int());
const Keys = z.array(z.string());

function waveOf(row: unknown): Wave {
  const parsed = WaveRow.parse(row);
  return {
    id: parsed.id,
    repository: parsed.repository,
    branch: parsed.branch,
    pullRequest: parsed.pull_request,
    state: parsed.state,
    tickets: Numbers.parse(JSON.parse(parsed.tickets)),
    approved: parsed.approved === 1,
    told: Keys.parse(JSON.parse(parsed.told)),
  };
}

export function createContributorWaves(database: HubDatabase, clock: Clock): ContributorWaves {
  const { connection } = database;
  const selectOpen = connection.prepare("SELECT * FROM contributor_waves WHERE repository = ? AND state = 'open'");
  const selectOpened = connection.prepare("SELECT * FROM contributor_waves WHERE state = 'open' ORDER BY id");
  const selectOne = connection.prepare("SELECT * FROM contributor_waves WHERE id = ?");
  const insert = connection.prepare("INSERT INTO contributor_waves (repository, branch, pull_request, state, tickets, started_at) VALUES (?, ?, ?, 'open', ?, ?)");
  const setTickets = connection.prepare("UPDATE contributor_waves SET tickets = ? WHERE id = ?");
  const setEnd = connection.prepare("UPDATE contributor_waves SET state = ?, ended_at = ? WHERE id = ? AND state = 'open'");
  const setApproved = connection.prepare("UPDATE contributor_waves SET approved = ? WHERE id = ?");
  const setTold = connection.prepare("UPDATE contributor_waves SET told = ? WHERE id = ?");

  const open = (repository: string): Wave | undefined => {
    const row = selectOpen.get(repository);
    return row === undefined ? undefined : waveOf(row);
  };

  return {
    open,
    opened: () => selectOpened.all().map(waveOf),
    join: (repository, branch, pullRequest, ticket) => {
      const found = open(repository);
      if (found === undefined) {
        const id = Number(insert.run(repository, branch, pullRequest, JSON.stringify([ticket]), clock.now()).lastInsertRowid);
        return waveOf(selectOne.get(id));
      }
      if (!found.tickets.includes(ticket)) setTickets.run(JSON.stringify([...found.tickets, ticket]), found.id);
      return waveOf(selectOne.get(found.id));
    },
    end: (id, state) => {
      setEnd.run(state, clock.now(), id);
    },
    setApproved: (id, approved) => {
      setApproved.run(Number(approved), id);
    },
    clearConflict: (id) => {
      const wave = waveOf(selectOne.get(id));
      const remaining = wave.told.filter((key) => !key.startsWith("conflict:"));
      if (remaining.length !== wave.told.length) setTold.run(JSON.stringify(remaining), id);
    },
    tellOnce: (id, key) => {
      const row = selectOne.get(id);
      if (row === undefined) return false;
      const wave = waveOf(row);
      if (wave.told.includes(key) || (key.startsWith("conflict:") && wave.told.some((old) => old.startsWith(key + ":")))) return false;
      setTold.run(JSON.stringify([...wave.told, key]), id);
      return true;
    },
  };
}

export const passingConclusions: readonly string[] = ["success", "neutral", "skipped"];
export const failingConclusions: readonly string[] = ["failure", "cancelled", "timed_out", "action_required"];
const failingStatuses: readonly string[] = ["failure", "error"];

export interface FailedCheck {
  readonly name: string;
  readonly conclusion: string;
  readonly url: string | null;
}

export type ChecksVerdict =
  | { readonly kind: "green"; readonly passed: readonly string[] }
  | { readonly kind: "waiting"; readonly reason: string }
  | { readonly kind: "red"; readonly failed: readonly FailedCheck[]; readonly reason: string };

export function judgeChecks(runs: readonly CheckRun[], statuses: readonly CommitStatus[], required: readonly string[], workflowsDefined: boolean): ChecksVerdict {
  const failed: FailedCheck[] = [
    ...runs.filter((run) => run.status === "completed" && run.conclusion !== null && failingConclusions.includes(run.conclusion))
      .map((run) => ({ name: run.name, conclusion: run.conclusion ?? "", url: run.url })),
    ...statuses.filter((status) => failingStatuses.includes(status.state)).map((status) => ({ name: status.context, conclusion: status.state, url: status.url })),
  ];
  const running = [
    ...runs.filter((run) => run.status !== "completed").map((run) => `${run.name} (${run.status})`),
    ...statuses.filter((status) => status.state === "pending").map((status) => `${status.context} (pending)`),
  ];
  const broken = `GitHub checks failed: ${failed.map((check) => `${check.name} (${check.conclusion})`).join(", ")}`;
  if (running.length > 0) return { kind: "waiting", reason: `${failed.length === 0 ? "" : `${broken}. Every failure is reported together once the others end. `}Waiting for GitHub checks: ${running.join(", ")}` };
  if (failed.length > 0) return { kind: "red", failed, reason: broken };
  const passed = new Set([
    ...runs.filter((run) => run.conclusion !== null && passingConclusions.includes(run.conclusion)).map((run) => run.name),
    ...statuses.filter((status) => status.state === "success").map((status) => status.context),
  ]);
  const missing = required.filter((name) => !passed.has(name));
  if (missing.length > 0) return { kind: "waiting", reason: `Waiting for the required checks to report on the head: ${missing.join(", ")}` };
  const other = runs.filter((run) => run.conclusion === null || (!passingConclusions.includes(run.conclusion) && !failingConclusions.includes(run.conclusion)));
  if (other.length > 0) return { kind: "waiting", reason: `Waiting for GitHub checks to conclude: ${other.map((run) => `${run.name} (${run.conclusion ?? "no conclusion"})`).join(", ")}` };
  if (runs.length === 0 && statuses.length === 0 && workflowsDefined) {
    return { kind: "waiting", reason: "The head defines GitHub Actions workflows, and GitHub has reported no check for it yet" };
  }
  return { kind: "green", passed: [...passed].sort() };
}

export async function readChecks(gitHub: GitHubApi, repository: string, head: string, base: string): Promise<ChecksVerdict> {
  const [runs, statuses, required, workflows] = await Promise.all([
    gitHub.checkRuns(repository, head),
    gitHub.commitStatuses(repository, head),
    gitHub.requiredChecks(repository, base),
    gitHub.contents(repository, ".github/workflows", head),
  ]);
  const defined = workflows !== null && (workflows.kind === "file" || workflows.files.some((name) => /\.ya?ml$/i.test(name)));
  return judgeChecks(runs, statuses, required, defined);
}

export const instructionAllowance = "Allow-instruction-file-changes: yes";
const instructionNames: readonly string[] = ["agents.md", "claude.md"];
const allowancePattern = /^\s*Allow-instruction-file-changes:\s*yes\s*$/im;

function isInstructionFile(path: string): boolean {
  return instructionNames.includes((path.split("/").at(-1) ?? "").toLowerCase());
}

export function instructionFiles(files: readonly ChangedFile[]): string[] {
  const touched = files.flatMap((file) => [file.path, ...(file.previous === null ? [] : [file.previous])]).filter(isInstructionFile);
  return [...new Set(touched)].sort();
}

export function allowsInstructionChanges(body: string | undefined): boolean {
  return body !== undefined && allowancePattern.test(body);
}

export async function instructionsAllowed(gitHub: GitHubApi, repository: string, pullRequest: number): Promise<boolean> {
  for (const number of await gitHub.closingIssues(repository, pullRequest)) {
    if (allowsInstructionChanges((await gitHub.issue(repository, number))?.body)) return true;
  }
  return false;
}

const occupyingStates = ["working", "verifying", "stuck"] as const;

export function contributorOccupant(database: HubDatabase, ticket: Pick<Ticket, "id" | "form" | "repository">): number | undefined {
  if (ticket.form !== "code" || ticket.repository === null) return undefined;
  const row = database.connection.prepare(
    `SELECT id FROM tickets WHERE form = 'code' AND repository = ? COLLATE NOCASE AND id <> ? AND state IN (${occupyingStates.map((state) => `'${state}'`).join(", ")}) ORDER BY id LIMIT 1`,
  ).get(ticket.repository, ticket.id);
  return row === undefined ? undefined : z.object({ id: z.number().int() }).parse(row).id;
}

export interface WaveWatchOptions {
  readonly waves: ContributorWaves;
  readonly tickets: TicketService;
  readonly gitHubFor: (repository: string) => GitHubApi | string;
  readonly tell: Tell;
  readonly closed: () => boolean;
}

function capital(words: string): string {
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

function latestReviews(reviews: readonly PullReview[]): PullReview[] {
  const latest = new Map<string, PullReview>();
  for (const review of reviews) {
    if (review.state === "APPROVED" || review.state === "CHANGES_REQUESTED" || review.state === "DISMISSED") latest.set(review.reviewer, review);
  }
  return [...latest.values()];
}

export function createWaveWatch(options: WaveWatchOptions): { poll(): Promise<void>; starting(ticket: Ticket): void } {
  const { waves, tickets, tell } = options;
  const lastTicket = (wave: Wave): Ticket | undefined => {
    for (const id of [...wave.tickets].reverse()) {
      const ticket = tickets.get(id);
      if (ticket !== undefined) return ticket;
    }
    return undefined;
  };
  const pullLink = (wave: Wave) => `https://github.com/${wave.repository}/pull/${wave.pullRequest}`;
  const ticketsOf = (wave: Wave) => wave.tickets.map((id) => tickets.get(id)).filter((ticket) => ticket !== undefined);
  const say = (wave: Wave, key: string, notice: string, lines: readonly string[]) => {
    const ticket = lastTicket(wave);
    if (ticket === undefined || options.closed() || !waves.tellOnce(wave.id, key)) return;
    tell(ticket.id, notice, lines.join("\n"));
  };
  const waveWords = (wave: Wave) =>
    `the contributor wave of ${wave.repository}: pull request #${wave.pullRequest} (${pullLink(wave)}) on branch ${wave.branch}, with ${ticketsOf(wave).map((ticket) => `ticket ${ticketReference(ticket)}`).join(", ") || "no ticket"}`;

  const watch = async (wave: Wave): Promise<void> => {
    const gitHub = options.gitHubFor(wave.repository);
    if (typeof gitHub === "string") return;
    const pull = await gitHub.pullRequest(wave.repository, wave.pullRequest);
    if (options.closed()) return;
    if (pull.merged) {
      const issues = ticketsOf(wave).flatMap((ticket) => ticket.issues.map((issue) => issue.number));
      const states = await Promise.all([...new Set(issues)].map(async (number) => [number, (await gitHub.issue(wave.repository, number).catch((error) => {
        console.error(`Issue #${number} lookup failed for tickets ${wave.tickets.join(", ")}`, error);
        return null;
      }))?.state ?? "unknown"] as const));
      if (options.closed()) return;
      waves.end(wave.id, "merged");
      const closed = states.filter(([, state]) => state === "closed").map(([number]) => `#${number}`);
      const open = states.filter(([, state]) => state !== "closed").map(([number]) => `#${number}`);
      say(wave, "merged", text("notice.waveMerged", { pull: wave.pullRequest }), [
        `[hub] A human merged ${waveWords(wave)}${pull.mergeCommit === null ? "" : ` as commit ${pull.mergeCommit}`}. The wave has ended; the next ticket of ${wave.repository} starts a new branch from the updated default branch.`,
        `Issues GitHub shows as closed: ${closed.join(", ") || "none"}.${open.length === 0 ? "" : ` Still open: ${open.join(", ")}.`}`,
        "This is someone else's repository: arrange no deployment, local build or development-standard work for it. Tell the owner in Chinese, in a line or two.",
      ]);
      return;
    }
    if (!pull.open) {
      waves.end(wave.id, "abandoned");
      say(wave, "closed", text("notice.waveClosed", { pull: wave.pullRequest }), [
        `[hub] ${capital(waveWords(wave))} was closed on GitHub without merging. The wave is abandoned; the next ticket of ${wave.repository} starts from the default branch.`,
        "Tell the owner in Chinese and ask what they want to do with the work.",
      ]);
      return;
    }
    if (pull.mergeable === true) waves.clearConflict(wave.id);
    const reviews = latestReviews(await gitHub.reviews(wave.repository, wave.pullRequest));
    const approved = reviews.some((review) => review.state === "APPROVED");
    if (approved !== wave.approved) waves.setApproved(wave.id, approved);
    for (const review of reviews.filter((entry) => entry.state === "CHANGES_REQUESTED" && !wave.told.includes(`review:${entry.id}`))) {
      const comments = await gitHub.reviewComments(wave.repository, wave.pullRequest, review.id);
      if (options.closed()) return;
      say(wave, `review:${review.id}`, text("notice.waveChangesRequested", { pull: wave.pullRequest, reviewer: review.reviewer }), [
        `[hub] ${review.reviewer} requested changes on ${waveWords(wave)}${review.url === null ? "" : ` (${review.url})`}.`,
        `Review: ${JSON.stringify(review.body)}`,
        ...comments.map((comment) => `Comment on ${comment.path}${comment.line === null ? "" : `:${comment.line}`}: ${JSON.stringify(comment.body)}`),
        "Nothing was sent to a worker. Tell the owner in Chinese what the reviewer asked for, with a proposal for each point; when the owner agrees, file the work as a ticket in this wave.",
      ]);
    }
    if (pull.mergeable === false) {
      say(wave, `conflict:${pull.head}`, text("notice.waveConflict", { pull: wave.pullRequest, base: pull.base }), [
        `[hub] ${capital(waveWords(wave))} conflicts with ${pull.base} at ${pull.head}.`,
        `Tell the owner in Chinese; when they agree, open a code ticket for ${wave.repository} to merge ${pull.base} into ${wave.branch} and resolve the conflict. It joins this wave.`,
      ]);
    }
  };

  return {
    poll: async () => {
      for (const wave of waves.opened()) {
        if (options.closed()) return;
        try {
          await watch(wave);
        } catch (error) {
          console.error(`Contributor poll failed for tickets ${wave.tickets.join(", ")} (${pullLink(wave)})`, error);
        }
      }
    },
    starting: (ticket) => {
      if (ticket.form !== "code" || ticket.repository === null) return;
      const wave = waves.open(ticket.repository);
      if (wave === undefined || !wave.approved || options.closed() || !waves.tellOnce(wave.id, `approval:${ticket.id}`)) return;
      tell(ticket.id, text("notice.waveApprovalDismissed", { ticket: ticket.code, pull: wave.pullRequest }), [
        `[hub] Ticket ${ticketReference(ticket)} (${ticket.title.en}) is starting and will push to ${waveWords(wave)}, which has an approving review.`,
        "Under the repository's rules a new push may dismiss that approval, so the reviewer may need to approve again. Tell the owner in Chinese; stop the ticket with stop_ticket if they want the approved state kept.",
      ].join("\n"));
    },
  };
}
