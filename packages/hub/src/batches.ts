import type { TicketTurn } from "./ticket-versions.js";
import { randomBytes } from "node:crypto";
import { isDoneTicket, type Ticket } from "@super-agent2/protocol";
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
    if (ended(ticket)) return [];
    const next = ticket.waits.filter((wait) => !wait.waived)
      .map((wait) => `${wait.deployment || writes.get(wait.ticket)?.localBuild ? "d" : "t"}:${wait.ticket}`);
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
        return before === `d:${ticket.id}` ? [] : [{ batch, ticket }];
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

  async function finalize(batch: Batch) {
    if (batch.closing_ticket === null) return openCloser(batch);
    const ticket = tickets.get(batch.closing_ticket)!;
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
      if (batch.state === "closing" || batch.state === "verifying" || batch.state === "merged" || batch.state === "deployed") return finalize(batch);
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
    attach, settle, start, resume, moveToNext, get, members,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    integrated,
    recipients: (code: string) => sourceTopics.all(code).map((row) => Number(row["recipient"])),
    topics: (code: string) => sourceTopics.all(code).map((row) => String(row["conversation_id"])),
    onReady: (callback: () => void) => { ready = callback; },
    idle: async () => { while (running.size) await Promise.all(running.values()); },
    close: () => { closed = true; unsubscribe(); clearInterval(timer); },
  };
}
