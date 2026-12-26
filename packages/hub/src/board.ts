import { text } from "@super-agent2/catalog";
import { type BoardActivity, type BoardBatch, type BoardUpdate, type Ticket, unmetWaits, waitingBatch } from "@super-agent2/protocol";
import type { HubDatabase } from "./database.js";
import type { TicketService } from "./tickets.js";

export function createBoard({ connection: db }: HubDatabase, tickets: TicketService) {
  const list = db.prepare(`WITH numbered AS (
    SELECT b.*, row_number() OVER (PARTITION BY b.repository ORDER BY b.created_at, b.rowid) AS ordinal
    FROM batches b
  ), ranked AS (
    SELECT b.*, c.state AS closing, c.deployed_at, d.state AS deployment,
      CASE WHEN b.state = 'deployed' OR c.deployed_at IS NOT NULL OR
        (b.state = 'stopped' AND (c.state IS NOT 'stopped' OR b.abandoned_at IS NOT NULL)) OR
        (c.state = 'merged' AND (coalesce(v.deployment, 0) = 0 OR d.state IN ('delivered','stopped')))
        THEN 1 ELSE 0 END AS finished
    FROM numbered b LEFT JOIN tickets c ON b.closing_ticket = c.id
    LEFT JOIN ticket_verifications v ON c.id = v.ticket_id
    LEFT JOIN tickets d ON b.deployment_ticket = d.id
    WHERE EXISTS (SELECT 1 FROM batch_lanes l WHERE l.batch = b.code)
  )
  SELECT * FROM ranked WHERE finished = 0 OR code IN
    (SELECT code FROM ranked WHERE finished = 1 ORDER BY created_at DESC, ordinal DESC LIMIT 12)
  ORDER BY finished, state = 'queued', urgent DESC, created_at DESC, ordinal DESC`);
  const members = db.prepare("SELECT ticket_id FROM batch_lanes WHERE batch = ? ORDER BY ticket_id");
  const openTasks = db.prepare("SELECT id FROM tickets WHERE form = 'task' AND state NOT IN ('merged','delivered','stopped')");
  const finishedTasks = db.prepare(`SELECT id FROM tickets WHERE form = 'task' AND state = 'delivered'
    AND joined_into IS NULL ORDER BY ended_at DESC, id DESC LIMIT 12`);
  const pending = db.prepare(`SELECT json_extract(e.body, '$.questions[0].prompt') AS prompt FROM light_task_questions q
    JOIN conversation_entries e ON e.id = q.entry WHERE q.ticket = ? AND q.answered_by IS NULL
    AND json_extract(e.body, '$.answer') IS NULL ORDER BY e.stream_seq DESC LIMIT 1`);
  const files = db.prepare("SELECT name FROM ticket_files WHERE ticket_id = ? ORDER BY name");
  const latest = db.prepare(`SELECT json_extract(event, '$.block') AS block, json_extract(event, '$.delta') AS delta
    FROM ticket_work_events WHERE ticket_id = ? AND attempt = ? AND json_extract(event, '$.kind') = 'text'
    ORDER BY id DESC LIMIT 32`);
  function update(ticket: Ticket) {
    if (ticket.stuck?.where) return ticket.stuck.where.zh;
    if (ticket.startBlock) return ticket.startBlock.zh;
    if (ticket.approval) return text("flows.run.approvalPush", { node: ticket.approval.title ?? text("adoption.title") });
    if (ticket.state === "working") {
      const question = pending.get(ticket.id);
      if (question) return String(question["prompt"]);
    }
    if (ticket.work && ticket.state === "working") {
      const chunks = latest.all(ticket.id, ticket.work.attempt);
      const message = chunks.filter((chunk) => chunk["block"] === chunks[0]?.["block"])
        .reverse().map((chunk) => chunk["delta"]).join("").trim();
      if (/\p{Script=Han}/u.test(message)) return message.slice(0, 300);
    }
    return ticket.report?.zh ?? null;
  }
  function snapshot(): BoardUpdate {
    const batches = list.all().map((row): BoardBatch => {
      const code = String(row["code"]);
      const closer = row["closing_ticket"] === null ? null : tickets.get(Number(row["closing_ticket"]))!;
      const stage = row["deployed_at"] != null ? "deployed" : row["closing"] === "merged" ? "merged"
        : row["closing"] === "verifying" ? "verifying" : row["state"] === "open" ? row["started_at"] === null ? "pending" : "running"
        : row["state"] as BoardBatch["stage"];
      const index = new Map(members.all(code).map((item) => {
        const ticket = tickets.get(Number(item["ticket_id"]))!;
        return [ticket.id, ticket];
      }));
      const lanes = [...index.values()].map((ticket) => {
        const waits = unmetWaits(ticket, index);
        const waitingBatches = new Set(waits.flatMap((wait) => waitingBatch(wait, index.get(wait.ticket), ticket) ?? []));
        return {
          id: ticket.id, title: ticket.title.zh, state: ticket.state, late: ticket.lane!.late,
          waits: waits.map((wait) => wait.ticket).filter((id) => index.has(id)),
          ...(waitingBatches.size ? { waitingBatches: [...waitingBatches] } : {}),
          issues: ticket.issues.map((issue) => ({ number: issue.number, title: issue.title.zh, merged: !!ticket.lane?.merged })),
          machine: ticket.work?.machine ?? ticket.machine ?? ticket.ownerChoice.machine ?? ticket.requiredMachine ?? ticket.brainMachine?.name ?? null,
          engine: ticket.work?.engine ?? ticket.engine ?? ticket.ownerChoice.engine ?? ticket.enginePin ?? ticket.brainEngine,
          update: update(ticket),
        };
      });
      const issues = lanes.flatMap((lane) => lane.issues);
      return {
        code, number: Number(row["ordinal"]), repository: String(row["repository"]), title: JSON.parse(String(row["title"])).zh,
        urgent: !!row["urgent"], stage, finished: !!row["finished"],
        blocked: !!row["error"] || (stage === "stopped" && !row["finished"]) || closer?.state === "stuck" || closer?.verification?.state === "failed" || row["deployment"] === "stuck"
          || (stage === "running" && lanes.every((lane) => ["stuck", "merged", "stopped", "waiting"].includes(lane.state)) && lanes.some((lane) => lane.state === "stuck")),
        closer: closer?.id ?? null, deployment: row["deployment_ticket"] as number | null,
        deploymentState: row["deployment"] as Ticket["state"] | null,
        commit: closer?.pullRequests.findLast((pull) => pull.state === "merged")?.mergeCommit ?? null,
        merged: issues.filter((issue) => issue.merged).length, total: issues.length, lanes,
      };
    });
    const deliveries = finishedTasks.all().map((row) => tickets.get(Number(row["id"]))!);
    const work = [...openTasks.all().map((row) => tickets.get(Number(row["id"]))!), ...deliveries]
      .map((ticket) => ({ id: ticket.id, update: update(ticket), files: files.all(ticket.id).map((file) => String(file["name"])) }));
    return { type: "board", batches, work, deliveries };
  }
  function activity(ids: Set<number>): BoardActivity {
    const changes = [...ids].flatMap((id) => {
      const ticket = tickets.get(id);
      return ticket && (ticket.lane || ticket.form === "task") ? [{ id, update: update(ticket) }] : [];
    });
    return { type: "board.activity", changes };
  }
  return { snapshot, activity };
}
