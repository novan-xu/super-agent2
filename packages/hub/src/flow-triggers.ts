import { type FlowDefinition, type FlowNode, type FlowTriggerAction, type FlowTriggerInfo, FlowTriggerState } from "@super-agent2/protocol";
import { CronExpressionParser } from "cron-parser";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import { FlowRefused } from "./flows.js";
import type { FlowRuns } from "./flow-runs.js";
import { intervalTicker, type Ticker } from "./verification.js";

const TriggerRow = z.object({ flow: z.string(), node: z.string(), state: FlowTriggerState, next_at: z.number().int().nullable(), pending_at: z.number().int().nullable() });
type TriggerRow = z.infer<typeof TriggerRow>;
type TriggerNode = Extract<FlowNode, { kind: "trigger" }>;

interface FlowTriggerOptions {
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly runs: () => FlowRuns | undefined;
  readonly definition: (flow: string) => FlowDefinition | undefined;
  readonly notice: (flow: string, notice: { readonly kind: "skipped"; readonly trigger: string } | { readonly kind: "refused"; readonly trigger: string; readonly reason: string }) => void;
  readonly changed: (flow: string) => void;
  readonly ticker?: Ticker | undefined;
  readonly report: (line: string) => void;
}

export interface FlowTriggers {
  sync(flow: string, definition: FlowDefinition): void;
  clear(flow: string): void;
  info(flow: string, definition: FlowDefinition | undefined): FlowTriggerInfo[];
  has(flow: string): boolean;
  change(flow: string, action: Exclude<FlowTriggerAction, "delete">): void;
  request(source: string): number;
  tick(): void;
  resume(): void;
  close(): void;
}

export function createFlowTriggers({ database, clock, runs, definition, notice, changed, ticker, report }: FlowTriggerOptions): FlowTriggers {
  const { connection, ticketTimeZone } = database;
  const selectFlow = connection.prepare("SELECT * FROM flow_triggers WHERE flow = ? ORDER BY rowid");
  const deleteFlow = connection.prepare("DELETE FROM flow_triggers WHERE flow = ?");
  const insert = connection.prepare("INSERT INTO flow_triggers (flow, node, state, next_at, pending_at) VALUES (?, ?, ?, ?, NULL)");
  const due = connection.prepare("SELECT * FROM flow_triggers WHERE state = 'active' AND ((next_at IS NOT NULL AND next_at <= ?) OR pending_at IS NOT NULL) ORDER BY coalesce(next_at, pending_at), rowid");
  const advance = connection.prepare("UPDATE flow_triggers SET next_at = ?, state = ?, pending_at = NULL WHERE flow = ? AND node = ?");
  const keepPending = connection.prepare("UPDATE flow_triggers SET next_at = ?, state = ? WHERE flow = ? AND node = ?");
  const setState = connection.prepare("UPDATE flow_triggers SET state = ?, next_at = ?, pending_at = NULL WHERE flow = ? AND node = ?");
  const markPending = connection.prepare("UPDATE flow_triggers SET pending_at = coalesce(pending_at, ?) WHERE flow = ? AND node = ? AND state = 'active'");
  const activeFlows = connection.prepare("SELECT DISTINCT flow FROM flow_triggers WHERE state = 'active'");
  let stop: (() => void) | undefined;
  let closed = false;

  const nodesOf = (flow: string): TriggerNode[] => (definition(flow)?.graph.nodes ?? []).filter((node): node is TriggerNode => node.kind === "trigger");
  const nextOf = (node: TriggerNode, now: number): { readonly state: z.infer<typeof FlowTriggerState>; readonly next: number | null } => {
    const trigger = node.trigger;
    if (trigger.type === "cron") {
      try {
        return { state: "active", next: CronExpressionParser.parse(trigger.cron, { currentDate: new Date(now), tz: ticketTimeZone }).next().getTime() };
      } catch {
        throw new FlowRefused(`Trigger ${node.id} needs a valid five-field cron expression.`, "invalid", [{ rule: "schema", node: node.id, message: "The cron expression has no next time." }]);
      }
    }
    if (trigger.type === "once") return trigger.at > now ? { state: "active", next: trigger.at } : { state: "completed", next: null };
    return { state: "active", next: null };
  };
  const rowsOf = (flow: string) => selectFlow.all(flow).map((raw) => TriggerRow.parse(raw));

  const fire = (flow: string, reason: string): boolean => {
    const flowRuns = runs();
    if (flowRuns === undefined) return false;
    if (flowRuns.active(flow)) return false;
    try {
      flowRuns.start(flow, {});
    } catch (error) {
      if (!(error instanceof FlowRefused)) throw error;
      notice(flow, { kind: "refused", trigger: reason, reason: error.message });
    }
    return true;
  };

  const tick = () => {
    if (closed) return;
    const now = clock.now();
    const started = new Set<string>();
    for (const raw of due.all(now)) {
      const row = TriggerRow.parse(raw);
      const node = nodesOf(row.flow).find((item) => item.id === row.node);
      if (node === undefined) continue;
      const timed = row.next_at !== null && row.next_at <= now;
      const busy = started.has(row.flow) || runs()?.active(row.flow) === true;
      if (timed) {
        const next = node.trigger.type === "cron" ? nextOf(node, now) : { state: "completed" as const, next: null };
        if (busy) {
          keepPending.run(next.next, next.state, row.flow, row.node);
          notice(row.flow, { kind: "skipped", trigger: node.title });
          continue;
        }
        advance.run(next.next, next.state, row.flow, row.node);
      } else {
        if (busy) continue;
        advance.run(row.next_at, row.state, row.flow, row.node);
      }
      if (fire(row.flow, node.title)) started.add(row.flow);
      changed(row.flow);
    }
  };

  const poll = () => {
    try {
      tick();
    } catch (error) {
      report(`Flow triggers could not advance: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return {
    sync: (flow, given) => {
      const paused = rowsOf(flow).some((row) => row.state === "paused");
      deleteFlow.run(flow);
      const now = clock.now();
      for (const node of given.graph.nodes) {
        if (node.kind !== "trigger" || node.trigger.type === "manual") continue;
        const next = nextOf(node, now);
        insert.run(flow, node.id, paused && next.state === "active" ? "paused" : next.state, next.next);
      }
    },
    clear: (flow) => { deleteFlow.run(flow); },
    has: (flow) => rowsOf(flow).length > 0,
    info: (flow, given) => {
      const rows = new Map(rowsOf(flow).map((row) => [row.node, row]));
      return (given?.graph.nodes ?? []).flatMap((node) => {
        if (node.kind !== "trigger" || node.trigger.type === "manual") return [];
        const row = rows.get(node.id);
        return [{ node: node.id, trigger: node.trigger, state: row?.state ?? "paused", nextAt: row?.state === "active" ? row.next_at : null }];
      });
    },
    change: (flow, action) => {
      const now = clock.now();
      for (const row of rowsOf(flow)) {
        if (action === "pause" && row.state === "active") setState.run("paused", row.next_at, flow, row.node);
        if (action === "resume" && row.state === "paused") {
          const node = nodesOf(flow).find((item) => item.id === row.node);
          if (node === undefined) continue;
          const next = nextOf(node, now);
          setState.run(next.state, next.next, flow, row.node);
        }
      }
      changed(flow);
    },
    request: (source) => {
      let count = 0;
      const now = clock.now();
      for (const raw of activeFlows.all()) {
        const flow = z.object({ flow: z.string() }).parse(raw).flow;
        for (const node of nodesOf(flow)) {
          if (node.trigger.type !== "service" || node.trigger.source !== source) continue;
          if (markPending.run(now, flow, node.id).changes > 0) count += 1;
        }
      }
      if (count > 0) queueMicrotask(poll);
      return count;
    },
    tick,
    resume: () => {
      stop ??= (ticker ?? intervalTicker(5_000))(poll);
      poll();
    },
    close: () => {
      closed = true;
      stop?.();
    },
  };
}
