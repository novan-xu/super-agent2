import type { TicketTurn } from "./ticket-versions.js";
import { randomBytes } from "node:crypto";
import { text } from "@super-agent2/catalog";
import { hasRemainingWork, openIssueNumbers, type Ticket, ticketReference } from "@super-agent2/protocol";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import type { GitHubApi } from "./github-api.js";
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
  report(message: string): void;
}

export type Batches = ReturnType<typeof createBatches>;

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
    WHERE l.batch = ? AND l.submitted IS NOT NULL AND t.state = 'working' ORDER BY l.rowid LIMIT 1`);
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
    db.prepare("INSERT INTO batch_lanes(ticket_id, batch, late) VALUES (?, ?, ?)").run(id, batch.code, Number(batch.started_at !== null));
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
    db.prepare("UPDATE batches SET state = 'open' WHERE repository = ? AND urgent = ? AND state = 'queued'").run(batch.repository, batch.urgent);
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
      db.prepare("UPDATE batch_lanes SET batch = ?, late = 0, previous_base = ? WHERE ticket_id = ?")
        .run(target.code, ticket.branch ? `batch/${batch.code}` : null, id);
      if (batch.started_at !== null) db.prepare("UPDATE batches SET started_at = COALESCE(started_at, ?) WHERE code = ?").run(batch.started_at, target.code);
      writes.touched(id);
      closeIfDone(batch.code);
      return target.code;
    }, turn);
    resume();
    return next;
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
    const notice = settled ? text("notice.batchSettled", { batch: code, lanes: names })
      : closer === stopped ? text("notice.batchStopped", { batch: code, lanes: names })
      : text("notice.batchRepair", { batch: code, lanes: names, repair: closer.code });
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
        if (!closed && batch.error !== String(error)) options.deploymentBlocked(ticket, String(error));
        throw error;
      }
    }
  }

  async function drain(code: string) {
    do {
      dirty.delete(code);
      const batch = get(code);
      if (closed || !batch || batch.started_at === null) return;
      if (batch.state === "closing" || batch.state === "verifying" || batch.state === "merged" || batch.state === "deployed"
        || (batch.state === "stopped" && batch.closing_ticket !== null && tickets.get(batch.closing_ticket)?.deployedAt != null)) return finalize(batch);
      if (batch.state !== "open") return;
      const branch = `batch/${code}`;
      if (!batch.ready) {
        await prepare(batch, options.forge(batch.repository), branch);
        if (closed) return;
        ready();
        continue;
      }
      const row = pending.get(code) as Submission | undefined;
      if (!row) return;
      await integrate(batch, options.forge(batch.repository), branch, row);
    } while (!closed);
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
      db.prepare("UPDATE batches SET error = NULL WHERE code = ? AND error IS NOT NULL").run(code);
    }).catch((error: unknown) => {
      dirty.delete(code);
      db.prepare("UPDATE batches SET error = ? WHERE code = ?").run(String(error), code);
      options.report(`Batch ${code} will retry: ${String(error)}`);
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
  }

  const unsubscribe = tickets.subscribe((ticket) => {
    if (ticket.closingBatch) wake(ticket.closingBatch.code);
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
    attach, start, resume, moveToNext, abandon, get, members,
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
