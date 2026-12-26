import type { TicketTurn } from "./ticket-versions.js";
import { randomBytes } from "node:crypto";
import { text } from "@super-agent2/catalog";
import { hasRemainingWork, isDoneTicket, openIssueNumbers, parseOfflineQueueReason, type Ticket, ticketReference, waitMet } from "@super-agent2/protocol";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import type { GitHubApi } from "./github-api.js";
import { createStallNotices } from "./stall-notices.js";
import { TicketError, type TicketService, type TicketWrites } from "./tickets.js";

export type BatchForge = Pick<GitHubApi, "repository" | "commit" | "compare" | "createBranch" | "fastForward">;

interface Batch {
  code: string;
  repository: string;
  title: string;
  urgent: number;
  state: "queued" | "open" | "closing" | "verifying" | "merged" | "deployed" | "stopped";
  started_at: number | null;
  base_sha: string | null;
  ready: number;
  last_lane: number | null;
  closing_ticket: number | null;
  deployment_ticket: number | null;
  error: string | null;
  abandoned_at: number | null;
  stop_told: number | null;
}

export const batchErrorRepeats = 5;

type Movement = "moving" | "idle" | "stuck";

interface Failure {
  readonly lane: number | null;
  readonly error: unknown;
}

class LaneFailures extends Error {
  constructor(readonly failures: readonly Failure[], words: string) {
    super(words);
  }
}

interface Submission {
  ticket_id: number;
  submitted: string;
  attempt: number;
}

export interface BatchOptions {
  database: HubDatabase;
  tickets: TicketService;
  clock: Clock;
  contributor(repository: string): boolean;
  forge(repository: string): BatchForge;
  retry(ticket: number, note: string): boolean;
  deploy(ticket: Ticket): Promise<void>;
  deploymentBlocked(ticket: Ticket, reason: string): void;
  tell(ticket: number, notice: string, prompt: string): void;
  stallMinutes?: number;
  report(message: string): void;
}

export type Batches = ReturnType<typeof createBatches>;

const ended = (ticket: Ticket) => isDoneTicket(ticket.state) || ticket.state === "stopped";
const unstarted = (ticket: Ticket) => ticket.state === "pending" && !ticket.lane?.late;
const nodeId = (node: string) => Number(node.slice(2));

export function createBatches(options: BatchOptions) {
  const { tickets, database: { connection: db }, clock } = options;
  const byCode = db.prepare("SELECT * FROM batches WHERE code = ?");
  const get = (code: string) => byCode.get(code) as Batch | undefined;
  const find = db.prepare("SELECT * FROM batches WHERE repository = ? AND urgent = ? AND state = ?");
  const lanes = db.prepare("SELECT ticket_id FROM batch_lanes WHERE batch = ? ORDER BY ticket_id");
  const members = (code: string) => lanes.all(code).map((row) => Number(row["ticket_id"]));
  const sourceTopics = db.prepare(`WITH RECURSIVE sources(id) AS (
    SELECT ticket_id FROM batch_lanes WHERE batch = ?
    UNION SELECT t.id FROM tickets t JOIN sources s ON t.joined_into = s.id
  ) SELECT conversation_id, MIN(id) AS recipient FROM tickets JOIN sources USING(id) WHERE conversation_id IS NOT NULL GROUP BY conversation_id`);
  const pending = db.prepare(`SELECT l.ticket_id, l.submitted, l.attempt FROM batch_lanes l JOIN tickets t ON t.id = l.ticket_id
    WHERE l.batch = ? AND l.submitted IS NOT NULL AND t.state = 'working' ORDER BY l.rowid`);
  const notices = createStallNotices(options.database);
  const stallAfter = (options.stallMinutes ?? 20) * 60_000;
  const stalls = new Map<string, number>();
  const repeats = new Map<string, Map<number | null, number>>();
  const listeners = new Set<() => void>();
  const running = new Map<string, Promise<void>>();
  const dirty = new Set<string>();
  const publishing = db.prepare("SELECT 1 FROM batch_lanes WHERE ticket_id = ? AND publishing = 1");
  const markPublishing = db.prepare("UPDATE batch_lanes SET publishing = ? WHERE ticket_id = ?");
  let closed = false;

  function batchFor(ticket: Ticket, urgent: number, state: "queued" | "open"): Batch {
    const existing = find.get(ticket.repository, urgent, state) as Batch | undefined;
    if (existing) return existing;
    const code = randomBytes(6).toString("hex");
    db.prepare("INSERT INTO batches(code, repository, title, urgent, state, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(code, ticket.repository, JSON.stringify(ticket.title), urgent, state, clock.now());
    return get(code)!;
  }

  function authorized(batch: Batch) {
    return batch.started_at !== null && members(batch.code).some((id) => {
      const ticket = tickets.get(id)!;
      return !ended(ticket) && !unstarted(ticket);
    });
  }

  function heldStart(writes: TicketWrites, code: string) {
    return members(code).map((id) => writes.get(id)!).filter(unstarted).flatMap((ticket) => ticket.waits).flatMap((wait) => {
      const before = wait.waived ? undefined : writes.get(wait.ticket);
      return before?.lane && unstarted(before) && get(before.lane.batch)?.state === "queued" ? [`t:${before.id}`] : [];
    });
  }

  function blockers(writes: TicketWrites, node: string, starts?: Map<string, string[]>): string[] {
    if (node.startsWith("b:")) {
      const code = node.slice(2);
      const state = get(code)?.state;
      return state === "open" || state === "queued" ? members(code).filter((id) => !ended(writes.get(id)!)).map((id) => `t:${id}`) : [];
    }
    const ticket = writes.get(nodeId(node));
    if (!ticket || ticket.state === "stopped") return [];
    const batch = ticket.lane && get(ticket.lane.batch);
    if (node.startsWith("d:")) return ticket.deployedAt !== null ? [] : [batch ? `b:${batch.code}` : `t:${ticket.id}`];
    if (node.startsWith("m:")) return batch && !ticket.lane?.batchMerged ? [`b:${batch.code}`] : [];
    if (ended(ticket)) return [];
    const next: string[] = ticket.waits.filter((wait) => !wait.waived).map((wait) => {
      const before = writes.get(wait.ticket);
      if (wait.deployment || before?.localBuild) return `d:${wait.ticket}`;
      if (before?.lane && before.lane.batch !== batch?.code) return `m:${wait.ticket}`;
      return `t:${wait.ticket}`;
    });
    if (batch?.state === "queued") next.push(`b:${(find.get(batch.repository, batch.urgent, "open") as Batch | undefined)!.code}`);
    if (starts && batch?.state === "open" && unstarted(ticket)) {
      const held = starts.get(batch.code) ?? heldStart(writes, batch.code);
      starts.set(batch.code, held);
      next.push(...held);
    }
    return next;
  }

  function waitingCycle(writes: TicketWrites, ids: readonly number[], starting: boolean): string[] | undefined {
    const starts = starting ? new Map<string, string[]>() : undefined;
    const done = new Set<string>();
    const path: string[] = [];
    const positions = new Map<string, number>();
    function visit(node: string): string[] | undefined {
      if (done.has(node)) return;
      const at = positions.get(node);
      if (at !== undefined) return [...path.slice(at), node];
      positions.set(node, path.length);
      path.push(node);
      for (const next of blockers(writes, node, starts)) {
        const cycle = visit(next);
        if (cycle) return cycle;
      }
      path.pop();
      positions.delete(node);
      done.add(node);
      return undefined;
    }
    for (const id of ids) {
      const cycle = visit(`t:${id}`) ?? visit(`d:${id}`);
      if (cycle) return cycle;
    }
    return undefined;
  }

  function cycleError(writes: TicketWrites, cycle: readonly string[], name: (id: number) => string) {
    const label = (node: string) => {
      if (!node.startsWith("b:")) return name(nodeId(node));
      const batch = get(node.slice(2))!;
      return `the ${batch.state === "queued" ? "next" : "open"}${batch.urgent ? " urgent" : ""} batch of ${batch.repository}`;
    };
    const steps = cycle.slice(1).map((to, index) => {
      const from = cycle[index]!;
      if (from.startsWith("b:")) return `${label(from)} closes after ${label(to)}`;
      if (from.startsWith("m:")) return `${label(from)} reaches the default branch after ${label(to)} closes`;
      if (to.startsWith("m:")) return `${label(from)} waits for the batch of ${label(to)} to merge`;
      if (to.startsWith("b:")) return from.startsWith("d:") ? `${label(from)} deploys after ${label(to)} closes` : `${label(from)} is in the next batch, which opens after ${label(to)} closes`;
      if (from.startsWith("d:")) return `${label(from)} deploys after it merges`;
      if (to.startsWith("d:")) return `${label(from)} waits for ${label(to)} to deploy`;
      const direct = writes.get(nodeId(from))?.waits.some((wait) => wait.ticket === nodeId(to));
      return direct ? `${label(from)} waits for ${label(to)}` : `${label(from)} starts together with its batch, which waits for ${label(to)}`;
    });
    return new TicketError(`These would wait for each other: ${steps.join("; ")}.`);
  }

  const referenced = (id: number) => `ticket ${tickets.reference(id) ?? "(unavailable)"}`;

  function refuseCycle(writes: TicketWrites, ids: readonly number[], name: (id: number) => string) {
    const cycle = waitingCycle(writes, ids, true);
    if (cycle) throw cycleError(writes, cycle, name);
  }

  function settle(writes: TicketWrites, ids: readonly number[], name: (id: number) => string = referenced) {
    const deferred: number[] = [];
    for (;;) {
      const cycle = waitingCycle(writes, [...ids, ...deferred], false);
      if (!cycle) break;
      const blocked = cycle.slice(0, -1).flatMap((node, index) => {
        const batch = node.startsWith("b:") ? get(node.slice(2)) : undefined;
        const ticket = batch?.state === "open" ? writes.get(nodeId(cycle[index + 1]!)) : undefined;
        if (!batch || ticket?.state !== "pending" || deferred.includes(ticket.id)) return [];
        const before = cycle.at(index === 0 ? -2 : index - 1);
        return before === `d:${ticket.id}` || before === `m:${ticket.id}` ? [] : [{ batch, ticket }];
      })[0];
      if (!blocked) throw cycleError(writes, cycle, name);
      const { batch, ticket } = blocked;
      const target = batchFor(ticket, batch.urgent, "queued");
      db.prepare("UPDATE batch_lanes SET batch = ?, late = ? WHERE ticket_id = ?").run(target.code, Number(ticket.lane!.late && authorized(target)), ticket.id);
      writes.touched(ticket.id);
      closeIfDone(batch.code);
      deferred.push(ticket.id);
    }
    refuseCycle(writes, [...ids, ...deferred], name);
    return deferred;
  }

  function attach(writes: TicketWrites, id: number, urgent?: boolean) {
    const ticket = writes.get(id);
    if (!ticket || ticket.form !== "code" || ticket.state !== "pending" || ticket.repository === null ||
      ticket.scheduleRun !== undefined || ticket.repairs !== null || ticket.followUpOf !== undefined || options.contributor(ticket.repository)) return;
    const direct = tickets.waitingFor(id).some((after) => after.commitRef === "merged" ||
      (after.repository === ticket.repository && after.waits.some((wait) => wait.ticket === id && wait.deployment && !wait.waived)));
    if (ticket.lane) {
      const current = get(ticket.lane.batch);
      if (!direct && (urgent === undefined || current?.urgent === Number(urgent))) return;
      db.prepare("DELETE FROM batch_lanes WHERE ticket_id = ?").run(id);
      writes.touched(id);
      closeIfDone(ticket.lane.batch);
    }
    if (direct) return;
    const batch = batchFor(ticket, Number(urgent === true), "open");
    db.prepare("INSERT INTO batch_lanes(ticket_id, batch, late) VALUES (?, ?, ?)").run(id, batch.code, Number(authorized(batch)));
    writes.touched(id);
  }

  function start(writes: TicketWrites, id: number) {
    attach(writes, id);
    const code = writes.get(id)?.lane?.batch;
    if (!code) return false;
    const batch = get(code);
    if (batch?.state !== "open") throw new TicketError("This batch is not open");
    db.prepare("UPDATE batches SET started_at = COALESCE(started_at, ?) WHERE code = ?").run(clock.now(), code);
    return true;
  }

  function closeIfDone(code: string) {
    const batch = get(code);
    if (batch?.state !== "open") return;
    const list = members(code).map((id) => tickets.get(id));
    if (list.some((ticket) => ticket?.state !== "merged" && ticket?.state !== "stopped")) return;
    const state = list.some((ticket) => ticket?.state === "merged") ? "closing" : "stopped";
    db.prepare("UPDATE batches SET state = ? WHERE code = ?").run(state, code);
    const next = find.get(batch.repository, batch.urgent, "queued") as Batch | undefined;
    if (!next) return;
    db.prepare("UPDATE batches SET state = 'open', started_at = ? WHERE code = ?").run(authorized(next) ? next.started_at : null, next.code);
    closeIfDone(next.code);
  }

  function moveToNext(id: number, turn?: TicketTurn) {
    const next = tickets.change((writes) => {
      const ticket = writes.get(id);
      const batch = ticket?.lane && get(ticket.lane.batch);
      if (!ticket || batch?.state !== "open" || ticket.state === "merged" || ticket.state === "stopped" || publishing.get(id)) {
        throw new TicketError("Only an unmerged lane outside a fast-forward can move");
      }
      if (tickets.waitingFor(id).some((after) => after.lane?.batch === batch.code && after.waits.some((wait) => wait.ticket === id && !wait.waived))) {
        throw new TicketError("Move dependent lanes first");
      }
      const target = batchFor(ticket, batch.urgent, "queued");
      db.prepare("UPDATE batch_lanes SET batch = ?, late = ?, previous_base = ? WHERE ticket_id = ?")
        .run(target.code, Number(ticket.state === "pending" && ticket.lane!.late), ticket.branch ? `batch/${batch.code}` : null, id);
      if (batch.started_at !== null && !unstarted(ticket)) db.prepare("UPDATE batches SET started_at = COALESCE(started_at, ?) WHERE code = ?").run(batch.started_at, target.code);
      writes.touched(id);
      refuseCycle(writes, [id], referenced);
      closeIfDone(batch.code);
      return target.code;
    }, turn);
    resume();
    return next;
  }

  function movement(ticket: Ticket): Movement {
    if (ticket.state === "stuck") return "stuck";
    if (ticket.state === "working") {
      const latest = ticket.work;
      const active = latest?.state === "preparing" || latest?.state === "running";
      return latest?.state === "finished" || (active && latest.unreachableSince === null) ? "moving" : "idle";
    }
    return ticket.state === "waiting" || ticket.state === "pending" ? "idle" : "moving";
  }

  function standing(ticket: Ticket): string {
    if (ticket.state === "stuck") return "stuck and waiting for the owner";
    if (ticket.state !== "working") {
      const before = ticket.waits.filter((wait) => !waitMet(wait, tickets.get(wait.ticket), ticket)).map((wait) => tickets.reference(wait.ticket) ?? wait.reference);
      return [ticket.state, before.length ? "after ticket " + before.join(", ") : null, ticket.startBlock?.en].filter(Boolean).join(", ");
    }
    const latest = ticket.work;
    if (latest === null) return "not started";
    if (latest.unreachableSince !== null) return `on ${latest.machine}, unreachable since ${new Date(latest.unreachableSince).toISOString()}`;
    return `${latest.state} on ${latest.machine}${latest.reason === null ? "" : `: ${latest.reason}`}`;
  }

  function watch(batch: Batch) {
    const { code, repository } = batch;
    const lanes = members(code).map((id) => tickets.get(id)!);
    const unfinished = new Map(lanes.filter((lane) => lane.state !== "merged" && lane.state !== "stopped").map((lane) => [lane.id, lane]));
    const rest = [...unfinished.values()];
    const states = rest.filter((lane) => lane.state !== "waiting" || !lane.waits.some((wait) => !wait.waived && unfinished.has(wait.ticket))).map(movement);
    if (states.length === 0 || states.includes("moving") || !lanes.some((lane) => lane.state === "merged")) {
      stalls.delete(code);
      notices.forget(`batch-stall:${code}:`);
      return;
    }
    const since = stalls.get(code) ?? clock.now();
    stalls.set(code, since);
    if (states.some((state) => state !== "stuck") && clock.now() - since < stallAfter) return;
    const only = rest.length === 1 ? rest[0]?.work : null;
    if (only?.state === "queued" && only.reason && parseOfflineQueueReason(only.machine, only.reason)) return;
    const key = `batch-stall:${code}:${rest.map((lane) => lane.id).join(",")}`;
    if (notices.sent(key)) return;
    options.tell(rest[0]!.id, text("notice.batchStalled", { tickets: rest.map((lane) => lane.code).join("、") }), [
      `[hub] Batch ${code} of ${repository} has changes merged into batch/${code}, and the batch cannot close while these lanes are not moving:`,
      ...rest.map((lane) => `- ticket ${ticketReference(lane)} (${lane.title.en}): ${standing(lane)}`),
      "To ship the merged lanes now, defer each of these with move_lane_to_next_batch, dependent lanes first. Otherwise unblock them, and tell the owner in Chinese what waits for what.",
    ].join("\n"));
    notices.mark(key);
  }

  function watchAll() {
    for (const batch of db.prepare("SELECT * FROM batches WHERE state = 'open' AND started_at IS NOT NULL").all() as unknown as Batch[]) {
      try {
        watch(batch);
      } catch (error) {
        options.report(`Could not check whether batch ${batch.code} is stalled: ${String(error)}`);
      }
    }
  }

  function settled(code: string, failing: ReadonlySet<number | null>) {
    const counts = repeats.get(code);
    if (failing.size === 0) {
      repeats.delete(code);
      notices.forget(`batch-error:${code}:`);
      return;
    }
    for (const scope of [null, ...members(code)]) {
      if (failing.has(scope)) continue;
      counts?.delete(scope);
      notices.forget(`batch-error:${code}:${scope ?? "batch"}:`);
    }
  }

  function failed(code: string, failures: readonly Failure[]) {
    settled(code, new Set(failures.map((failure) => failure.lane)));
    const counts = repeats.get(code) ?? new Map<number | null, number>();
    repeats.set(code, counts);
    const due: Failure[] = [];
    for (const failure of failures) {
      const count = (counts.get(failure.lane) ?? 0) + 1;
      counts.set(failure.lane, count);
      if (count >= batchErrorRepeats && !notices.sent(`batch-error:${code}:${failure.lane ?? "batch"}:`)) due.push(failure);
    }
    const batch = get(code);
    if (due.length === 0 || !batch) return;
    const lanes = due.flatMap((failure) => failure.lane === null ? [] : tickets.get(failure.lane) ?? []);
    const target = lanes[0]?.id ?? batch.closing_ticket ?? members(code)[0];
    if (target === undefined) return;
    options.tell(target, lanes.length === 0 ? text("notice.batchErrorWhole") : text("notice.batchError", { tickets: lanes.map((lane) => lane.code).join("、") }), [
      `[hub] Batch ${code} of ${batch.repository} has failed ${batchErrorRepeats} times in a row:`,
      ...due.map((failure) => {
        const lane = failure.lane === null ? undefined : tickets.get(failure.lane);
        return `- ${lane === undefined ? "the batch itself" : `lane of ticket ${ticketReference(lane)} (${lane.title.en})`}: ${String(failure.error)}`;
      }),
      `The hub keeps retrying${lanes.length === 0 ? "" : " and integrates the other lanes meanwhile. Outside a fast-forward, a lane can be deferred with move_lane_to_next_batch"}. Read the ticket and tell the owner in Chinese what is blocked and why.`,
    ].join("\n"));
    for (const failure of due) notices.mark(`batch-error:${code}:${failure.lane ?? "batch"}:`);
  }

  async function prepare(batch: Batch, github: BatchForge, branch: string) {
    const { repository, code } = batch;
    let base = batch.base_sha;
    if (base === null) {
      const repo = await github.repository(repository);
      base = repo && await github.commit(repository, repo.default_branch);
      if (!base) throw new Error("Missing default branch");
      db.prepare("UPDATE batches SET base_sha = ? WHERE code = ?").run(base, code);
    }
    const existing = await github.commit(repository, branch);
    if (existing === null) await github.createBranch(repository, branch, base);
    else if (existing !== base) throw new Error(`Unexpected existing branch ${branch}`);
    db.prepare("UPDATE batches SET ready = 1, error = NULL WHERE code = ?").run(code);
  }

  async function integrate(batch: Batch, github: BatchForge, branch: string, row: Submission) {
    const { ticket_id: id, submitted: head } = row;
    const { repository } = batch;
    const ticket = tickets.get(id);
    if (!ticket?.branch || ticket.lane?.batch !== batch.code) throw new Error("Missing lane branch");
    const current = () => {
      const latest = tickets.get(id);
      return !closed && latest?.state === "working" && latest.lane?.batch === batch.code && latest.work?.attempt === row.attempt;
    };
    const retry = (reason: string) => {
      if (current() && !options.retry(id, `${reason} Resolve any conflicts yourself, run the lane check your brief describes, push your lane and hand back its new HEAD. Do not open a pull request.`)) {
        throw new Error("Cannot resume lane worker");
      }
    };
    if (ticket.lane.previousBase) {
      retry(`This lane moved. Rebase only your lane commits from ${ticket.lane.previousBase} onto ${branch}. Use --force-with-lease only on your own lane branch if needed.`);
      return;
    }
    const base = await github.commit(repository, branch);
    if (!base) throw new Error(`Missing ${branch}`);
    if (!publishing.get(id) && await github.commit(repository, ticket.branch) !== head) {
      return retry("Your pushed branch differs from the submitted commit.");
    }
    const status = base === head ? "identical" : await github.compare(repository, base, head);
    if (status === "unknown") throw new Error("Cannot compare the submitted commit");
    if (status === "diverged" || (status === "behind" && !publishing.get(id))) return retry(`Merge the latest ${branch} at ${base} into your branch.`);
    if (status === "ahead") {
      if (!current()) return;
      markPublishing.run(1, id);
      if (!await github.fastForward(repository, branch, head)) {
        markPublishing.run(0, id);
        if (await github.commit(repository, branch) === base) throw new Error(`GitHub refused the fast-forward of ${branch}`);
        return;
      }
    }
    if (!current()) return;
    tickets.change((writes) => {
      db.prepare("UPDATE batch_lanes SET publishing = 0, submitted = NULL, merged_sha = ? WHERE ticket_id = ?").run(head, id);
      db.prepare("UPDATE batches SET last_lane = ? WHERE code = ?").run(id, batch.code);
      writes.move(id, "merged");
      closeIfDone(batch.code);
    });
  }

  function integrated(code: string) {
    return members(code).map((id) => tickets.get(id)!).filter((lane) => lane.lane?.merged);
  }

  const recipients = (code: string) => sourceTopics.all(code).map((row) => Number(row["recipient"]));

  function openCloser(batch: Batch) {
    const { code, repository } = batch;
    const lanes = integrated(code);
    const last = lanes.find((lane) => lane.id === batch.last_lane) ?? lanes.at(-1);
    if (!last) throw new Error("No integrated lanes");
    const issues = lanes.flatMap((lane) => lane.issues);
    const title = { en: `Close batch ${code}`, zh: `合并批次 ${code}` };
    const summary = {
      en: `Integrate the default branch and verify all ${lanes.length} lanes together.`,
      zh: `合入默认分支并统一验证 ${lanes.length} 条开发线。`,
    };
    tickets.change((writes) => {
      const id = writes.open({
        repository, title, summary, issues, kind: last.kind, conversation: writes.topic(last.id),
      });
      db.prepare("UPDATE batches SET closing_ticket = ?, last_lane = ? WHERE code = ?").run(id, last.id, code);
      writes.state(id, { kind: last.kind, difficulty: last.difficulty ?? "standard", difficultyReason: summary, platform: last.platform ?? "any" });
      writes.setBranch(id, `batch/${code}`);
      writes.move(id, "waiting");
    });
  }

  function tellStopped(batch: Batch, closer: Ticket) {
    const stopped = closer.state === "stopped" ? closer : closer.repairs === null ? undefined : tickets.get(closer.repairs);
    if (!stopped || batch.stop_told === stopped.id || batch.abandoned_at !== null) return;
    const { code } = batch;
    const lanes = integrated(code);
    const names = lanes.map((lane) => lane.code.toUpperCase()).join("、");
    const waiting = new Map(lanes.flatMap((lane) => tickets.waitingFor(lane.id).filter((after) =>
      (after.state === "pending" || after.state === "waiting") && after.waits.some((wait) => wait.ticket === lane.id && wait.deployment && !wait.waived),
    )).map((after) => [after.id, after]));
    const settled = closer === stopped && !hasRemainingWork(closer);
    const number = lanes[0]?.lane?.number;
    const label = number === undefined ? code : text("board.batch", { n: number });
    const notice = settled ? text("notice.batchSettled", { batch: label, lanes: names })
      : closer === stopped ? text("notice.batchStopped", { batch: label, lanes: names })
      : text("notice.batchRepair", { batch: label, lanes: names, repair: closer.code });
    const prompt = [
      `[hub] Closing ticket ${ticketReference(stopped)} of batch ${code} in ${batch.repository} stopped${stopped.stopReason === null ? "" : `: ${stopped.stopReason.en}`}.`,
      "The work of these lanes is on the batch branch and not on the default branch:",
      ...lanes.map((lane) => `Lane ticket ${ticketReference(lane)}: ${lane.issues.map((issue) => `#${issue.number} ${issue.title.en}`).join(", ")}.`),
      settled ? "Every issue of the batch was closed on GitHub, so nothing remains to continue."
        : closer === stopped
        ? `Ask the owner how to continue. open_repair_ticket for ticket ${ticketReference(closer)} finishes the batch on the same branch and deploys it once. abandon_batch for ticket ${ticketReference(closer)} opens fresh pending tickets for the lanes' issues so they can be arranged again. Act once the owner has chosen.`
        : `Repair ticket ${ticketReference(closer)} is ${closer.state} and closes the batch in its place.${closer.state === "pending" ? " The owner starts it with 开始 on its card." : ""} When it merges, the hub deploys the batch once and marks its lanes deployed.`,
      ...(waiting.size === 0 ? [] : [`Waiting for the deployment of these lanes: ${[...waiting.values()].map((after) => `ticket ${ticketReference(after)}`).join(", ")}.`]),
      "Tell the owner in Chinese, in a line or two. The other topics of this batch receive the same notice.",
    ].join("\n");
    for (const recipient of recipients(code)) options.tell(recipient, notice, prompt);
    db.prepare("UPDATE batches SET stop_told = ?, abandoned_at = ? WHERE code = ?").run(stopped.id, settled ? clock.now() : null, code);
  }

  function abandon(id: number, turn?: TicketTurn) {
    const result = tickets.change((writes) => {
      const closer = writes.get(id);
      const batch = closer?.closingBatch && get(closer.closingBatch.code);
      if (!closer || !batch) throw new TicketError("Name the latest closing or repair ticket of the batch");
      if (closer.state !== "stopped") throw new TicketError(`Ticket ${ticketReference(closer)} is ${closer.state}. Stop it before abandoning its batch`);
      if (batch.abandoned_at !== null) throw new TicketError(`Batch ${batch.code} is already abandoned`);
      const open = new Set(openIssueNumbers(closer));
      const lanes = integrated(batch.code);
      const replaced = new Map<number, number>();
      for (const lane of lanes) {
        const issues = lane.issues.filter((issue) => open.has(issue.number));
        if (issues.length === 0) continue;
        const fresh = writes.open({
          repository: lane.repository, issues, title: lane.title, summary: lane.summary, kind: lane.kind,
          difficulty: lane.difficulty ?? undefined, platform: lane.platform ?? undefined, conversation: lane.conversation ?? undefined,
        });
        writes.inheritPins(fresh, lane);
        replaced.set(lane.id, fresh);
      }
      for (const lane of lanes) {
        const fresh = replaced.get(lane.id);
        if (fresh === undefined) continue;
        writes.setWaits(fresh, lane.waits.flatMap((wait) => {
          const before = replaced.get(wait.ticket);
          return before === undefined || wait.waived ? [] : [{ ticket: before, deployment: false }];
        }));
        writes.redirectWaits(lane.id, fresh);
      }
      db.prepare("UPDATE batches SET state = 'stopped', abandoned_at = ?, error = NULL WHERE code = ?").run(clock.now(), batch.code);
      writes.touched(id);
      return { code: batch.code, replaced };
    }, turn);
    for (const listener of listeners) listener();
    return { code: result.code, replaced: [...result.replaced].map(([lane, fresh]) => ({ lane: tickets.get(lane)!, ticket: tickets.get(fresh)! })) };
  }

  async function finalize(batch: Batch) {
    if (batch.closing_ticket === null) return openCloser(batch);
    const ticket = tickets.get(batch.closing_ticket)!;
    tellStopped(batch, ticket);
    const state = ticket.state === "merged" ? ticket.deployedAt === null ? "merged" : "deployed"
      : ticket.state === "stopped" ? "stopped" : ticket.state === "verifying" ? "verifying" : "closing";
    if (state === "deployed") {
      tickets.change((writes) => {
        db.prepare("UPDATE batches SET state = 'deployed' WHERE code = ?").run(batch.code);
        for (const lane of integrated(batch.code)) writes.deployed(lane.id);
      });
      return;
    }
    if (batch.state !== state) db.prepare("UPDATE batches SET state = ? WHERE code = ?").run(state, batch.code);
    if (state === "merged" && ticket.verification?.deployment && batch.deployment_ticket === null) {
      try {
        await options.deploy(ticket);
      } catch (error) {
        if (!closed) {
          if (batch.error !== String(error)) options.deploymentBlocked(ticket, String(error));
          notices.mark(`batch-error:${batch.code}:batch:`);
        }
        throw error;
      }
    }
  }

  function canUseBranch(id: number) {
    const lane = tickets.get(id);
    return lane && (lane.state === "waiting" || lane.state === "working") &&
      lane.waits.every((wait) => waitMet(wait, tickets.get(wait.ticket), lane));
  }

  async function drain(code: string) {
    const failures = new Map<number, unknown>();
    do {
      dirty.delete(code);
      const batch = get(code);
      if (closed || !batch || batch.started_at === null) return;
      if (batch.state === "closing" || batch.state === "verifying" || batch.state === "merged" || batch.state === "deployed"
        || (batch.state === "stopped" && batch.closing_ticket !== null && tickets.get(batch.closing_ticket)?.deployedAt != null)) return finalize(batch);
      if (batch.state !== "open") return;
      const branch = `batch/${code}`;
      if (!batch.ready) {
        if (!members(code).some(canUseBranch)) return;
        await prepare(batch, options.forge(batch.repository), branch);
        if (closed) return;
        ready();
        continue;
      }
      const row = (pending.all(code) as unknown as Submission[]).find((submission) =>
        !failures.has(submission.ticket_id) && canUseBranch(submission.ticket_id));
      if (!row) break;
      try {
        await integrate(batch, options.forge(batch.repository), branch, row);
      } catch (error) {
        failures.set(row.ticket_id, error);
      }
    } while (!closed);
    if (!closed && failures.size > 0) {
      throw new LaneFailures([...failures].map(([lane, error]) => ({ lane, error })),
        [...failures].map(([lane, error]) => `Lane ${tickets.reference(lane) ?? lane}: ${String(error)}`).join("; "));
    }
  }

  let ready: () => void = () => undefined;
  function wake(code: string) {
    if (closed) return;
    if (running.has(code)) {
      dirty.add(code);
      return;
    }
    const before = get(code);
    const task = Promise.resolve().then(() => drain(code)).then(() => {
      if (closed) return;
      db.prepare("UPDATE batches SET error = NULL WHERE code = ? AND error IS NOT NULL").run(code);
      settled(code, new Set());
    }).catch((error: unknown) => {
      dirty.delete(code);
      const words = error instanceof LaneFailures ? error.message : String(error);
      db.prepare("UPDATE batches SET error = ? WHERE code = ?").run(words, code);
      options.report(`Batch ${code} will retry: ${words}`);
      if (!closed) failed(code, error instanceof LaneFailures ? error.failures : [{ lane: null, error }]);
    }).catch((error: unknown) => {
      options.report(`Could not report the error of batch ${code}: ${String(error)}`);
    }).finally(() => {
      running.delete(code);
      const after = get(code);
      if (before?.error !== after?.error || before?.state !== after?.state) for (const listener of listeners) listener();
      if (dirty.delete(code)) wake(code);
    });
    running.set(code, task);
  }

  function resume() {
    for (const row of db.prepare(`SELECT b.code FROM batches b LEFT JOIN tickets t ON t.id = b.closing_ticket
      LEFT JOIN ticket_verifications v ON v.ticket_id = t.id
      WHERE b.started_at IS NOT NULL AND (b.state IN ('open','closing','verifying')
        OR (b.state = 'stopped' AND t.deployed_at IS NOT NULL)
        OR (b.state = 'merged' AND (t.deployed_at IS NOT NULL OR (v.deployment = 1 AND b.deployment_ticket IS NULL))))`).all()) {
      wake(String(row["code"]));
    }
    if (!closed) watchAll();
  }

  const unsubscribe = tickets.subscribe((ticket) => {
    if (ticket.closingBatch) {
      wake(ticket.closingBatch.code);
      if (ticket.state === "merged") resume();
    }
    if (!ticket.lane) return;
    const code = ticket.lane.batch;
    if (ticket.state === "stopped") {
      tickets.change(() => closeIfDone(code));
      resume();
    } else if (ticket.state === "merged") resume();
    else if (ticket.state === "waiting" || ticket.work?.state === "finished") wake(code);
  });
  const timer = setInterval(resume, 30_000);
  timer.unref();

  return {
    attach, settle, start, resume, moveToNext, abandon, get, members, wake,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    integrated,
    recipients,
    topics: (code: string) => sourceTopics.all(code).map((row) => String(row["conversation_id"])),
    onReady: (callback: () => void) => { ready = callback; },
    idle: async () => { while (running.size) await Promise.all(running.values()); },
    close: () => { closed = true; unsubscribe(); clearInterval(timer); },
  };
}
