import {
  type FlowArrival,
  type FlowDefinition,
  type FlowNode,
  type FlowOutputPort,
  flowOutputs,
  FlowRunInputs,
  type FlowTriggerAction,
  type FlowTriggerInfo,
  FlowTriggerState,
  type FlowTriggerValue,
  type FlowWatch,
  type FlowWatchHold,
  flowPortNeededBy,
  flowWatchKey,
  isBrainFlow,
  isLocalProjectId,
  untrustedServiceData,
} from "@super-agent2/protocol";
import { isDeepStrictEqual } from "node:util";
import { CronExpressionParser } from "cron-parser";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import { FlowRefused } from "./flows.js";
import { type FlowRuns, listedRuns } from "./flow-runs.js";
import { intervalTicker, type Ticker } from "./verification.js";

const TriggerRow = z.object({ flow: z.string(), node: z.string(), state: FlowTriggerState, next_at: z.number().int().nullable(), pending_at: z.number().int().nullable(), armed_at: z.number().int().nullable() });
const ItemRow = z.object({ flow: z.string(), node: z.string(), item: z.string(), state: z.enum(["queued", "started", "skipped"]), inputs: z.string(), ticket: z.number().int().nullable() });
const RequestRow = z.object({ node: z.string(), inputs: z.string() });
const ServiceRequest = z.object({ id: z.string(), kind: z.string(), text: z.string(), link: z.string().optional() });
export type ServiceRequest = z.infer<typeof ServiceRequest>;
type TriggerRow = z.infer<typeof TriggerRow>;
type TriggerNode = Extract<FlowNode, { kind: "trigger" }>;

type Held = FlowWatchHold & { readonly project: string; readonly key?: never };
const held = (watch: FlowWatch | Held): watch is Held => !("key" in watch);
const maxPendingRequests = 60;
const maxInputLength = FlowRunInputs.valueType.maxLength!;

export interface FlowRequestTargets {
  readonly matched: number;
  readonly refused?: "queue_full" | "too_large" | undefined;
  queue(): void;
}

function serviceInput(node: TriggerNode, source: string, requests: readonly ServiceRequest[]): string {
  return JSON.stringify({ [flowOutputs(node)[0]!.name]: { json: {
    source,
    requests: requests.map(({ id, kind, text, link }) => ({ kind, text, link, id })),
    notice: untrustedServiceData(source),
  } } });
}

interface FlowTriggerOptions {
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly runs: () => FlowRuns | undefined;
  readonly definition: (flow: string) => FlowDefinition | undefined;
  readonly latest?: ((flow: string) => FlowDefinition | undefined) | undefined;
  readonly notice: (flow: string, notice: { readonly kind: "skipped" | "expired"; readonly trigger: string } | { readonly kind: "refused"; readonly trigger: string; readonly reason: string }) => void;
  readonly changed: (flow: string) => void;
  readonly ticker?: Ticker | undefined;
  readonly report: (line: string) => void;
  readonly projectOf?: ((flow: string) => string | null | undefined) | undefined;
  readonly projectPath?: ((project: string) => string | undefined) | undefined;
  readonly workstreamOf?: ((flow: string) => string | undefined) | undefined;
  readonly watchPath?: ((project: string, workstream: string | undefined, source: string | undefined, path: string) => string | undefined) | undefined;
  readonly watchesChanged?: (() => void) | undefined;
}

export interface FlowTriggers {
  sync(flow: string, definition: FlowDefinition, options?: { readonly previous?: FlowDefinition | undefined; readonly paused?: boolean }): void;
  paused(flow: string): boolean;
  followers(flow: string): string[];
  clear(flow: string): void;
  info(flow: string, definition: FlowDefinition | undefined): FlowTriggerInfo[];
  has(flow: string): boolean;
  change(flow: string, action: Exclude<FlowTriggerAction, "delete">): void;
  requestTargets(source: string, request: ServiceRequest): FlowRequestTargets;
  watches(allowed: ReadonlySet<string>): { watches: FlowWatch[]; unresolved: FlowWatchHold[] };
  arrive(arrival: Omit<FlowArrival, "type">): boolean;
  tick(): void;
  resume(): void;
  close(): void;
}

export function createFlowTriggers({ database, clock, runs, definition, latest = definition, notice, changed, ticker, report, projectOf, projectPath, workstreamOf, watchPath = (_project, _workstream, _source, path) => path.replace(/^\//, ""), watchesChanged }: FlowTriggerOptions): FlowTriggers {
  const { connection, ticketTimeZone } = database;
  const selectFlow = connection.prepare("SELECT * FROM flow_triggers WHERE flow = ? ORDER BY rowid");
  const deleteFlow = connection.prepare("DELETE FROM flow_triggers WHERE flow = ?");
  const insert = connection.prepare("INSERT INTO flow_triggers (flow, node, state, next_at, pending_at, armed_at) VALUES (?, ?, ?, ?, NULL, ?)");
  const insertItem = connection.prepare("INSERT OR IGNORE INTO flow_trigger_items (flow, node, item, state, inputs, ticket, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)");
  const queuedItems = connection.prepare("SELECT * FROM flow_trigger_items WHERE state = 'queued' AND item NOT LIKE '/request/%' ORDER BY created_at, rowid");
  const queuedRequests = connection.prepare("SELECT node, inputs FROM flow_trigger_items WHERE flow = ? AND state = 'queued' AND item LIKE '/request/%' ORDER BY created_at, rowid");
  const dropRequests = connection.prepare("DELETE FROM flow_trigger_items WHERE flow = ? AND state = 'queued' AND item LIKE '/request/%'");
  const clearPending = connection.prepare("UPDATE flow_triggers SET pending_at = NULL WHERE flow = ?");
  const markItem = connection.prepare("UPDATE flow_trigger_items SET state = ?, ticket = ? WHERE flow = ? AND node = ? AND item = ?");
  const activeRows = connection.prepare("SELECT * FROM flow_triggers WHERE state = 'active' ORDER BY rowid");
  const due = connection.prepare("SELECT * FROM flow_triggers WHERE state = 'active' AND ((next_at IS NOT NULL AND next_at <= ?) OR pending_at IS NOT NULL) ORDER BY coalesce(next_at, pending_at), rowid");
  const advance = connection.prepare("UPDATE flow_triggers SET next_at = ?, state = ?, pending_at = NULL WHERE flow = ? AND node = ?");
  const keepPending = connection.prepare("UPDATE flow_triggers SET next_at = ?, state = ? WHERE flow = ? AND node = ?");
  const setState = connection.prepare("UPDATE flow_triggers SET state = ?, next_at = ?, pending_at = NULL WHERE flow = ? AND node = ?");
  const rearm = connection.prepare("UPDATE flow_triggers SET armed_at = ? WHERE flow = ? AND node = ?");
  const dropQueued = connection.prepare("UPDATE flow_trigger_items SET state = 'skipped' WHERE flow = ? AND node = ? AND state = 'queued'");
  const triggeredFlows = connection.prepare("SELECT DISTINCT flow FROM flow_triggers");
  const markPending = connection.prepare("UPDATE flow_triggers SET pending_at = coalesce(pending_at, ?) WHERE flow = ? AND node = ? AND state = 'active'");
  const activeFlows = connection.prepare("SELECT DISTINCT flow FROM flow_triggers WHERE state = 'active'");
  const newRuns = connection.prepare(`SELECT r.ticket FROM (SELECT ticket, created_at FROM flow_runs WHERE flow = ? ORDER BY created_at DESC, ticket DESC LIMIT ${listedRuns}) r
    JOIN tickets t ON t.id = r.ticket
    WHERE t.ended_at >= ? AND t.state IN ('delivered', ?)
      AND NOT EXISTS (SELECT 1 FROM flow_trigger_items i WHERE i.flow = ? AND i.node = ? AND i.item = 'run:' || r.ticket)
    ORDER BY r.created_at, r.ticket`);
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

  const pendingRequests = (flow: string, node: string) => queuedRequests.all(flow).map((raw) => RequestRow.parse(raw))
    .filter((row) => row.node === node).map((row) => ServiceRequest.parse(JSON.parse(row.inputs)));
  const requestInputs = (flow: string): Record<string, string> => Object.fromEntries(nodesOf(flow).flatMap((node) => {
    if (node.trigger.type !== "service") return [];
    const requests = pendingRequests(flow, node.id);
    return requests.length === 0 ? [] : [[node.id, serviceInput(node, node.trigger.source, requests)]];
  }));

  const refused = (flow: string, trigger: string, error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    if (!(error instanceof FlowRefused)) report(`Flow trigger ${flow}/${trigger} failed: ${reason}`);
    try {
      notice(flow, { kind: "refused", trigger, reason });
    } catch (failure) {
      report(`Could not post a trigger notice for ${flow}: ${String(failure)}`);
    }
  };

  const faults = new Map<string, string>();
  const guard = (phase: string, raw: Record<string, unknown>, action: () => void) => {
    const flow = String(raw.flow);
    const node = String(raw.node ?? flow);
    const key = `${phase}:${flow}:${node}`;
    try {
      action();
      faults.delete(key);
    } catch (error) {
      const item = JSON.stringify([raw.item, raw.next_at, raw.pending_at]);
      if (faults.get(key) !== item) refused(flow, node, error);
      faults.set(key, item);
    }
  };

  const portsOf = (node: TriggerNode, value: (port: FlowOutputPort) => FlowTriggerValue[string] | undefined): string => {
    const ports: FlowTriggerValue = {};
    for (const port of flowOutputs(node)) {
      const given = value(port);
      if (given !== undefined) ports[port.name] = given;
    }
    return JSON.stringify(ports);
  };

  const armedNow = (flow: string, node: TriggerNode, now: number) => {
    if (node.trigger.type !== "flow") return;
    const flowRuns = runs();
    for (const run of flowRuns?.list(node.trigger.flow) ?? []) {
      const endedAt = flowRuns?.outcome(run.ticket)?.endedAt ?? null;
      if (endedAt !== null && endedAt >= now) insertItem.run(flow, node.id, `run:${run.ticket}`, "skipped", "{}", now);
    }
  };

  const sameProject = (one: string, other: string) => (projectOf?.(one) ?? "").toLowerCase() === (projectOf?.(other) ?? "").toLowerCase();

  const checkSource = (flow: string, given: FlowDefinition, node: TriggerNode) => {
    if (node.trigger.type !== "flow") return;
    const refuse = (reason: string, message: string) => {
      throw new FlowRefused(reason, "invalid", [{ rule: "schema", node: node.id, message }]);
    };
    const source = node.trigger.flow;
    if (source === flow || projectOf?.(source) === undefined) refuse(`Trigger ${node.id} must follow another flow that exists.`, "The source flow must be another existing flow.");
    const followed = latest(source);
    const name = JSON.stringify(followed?.title ?? source);
    if (followed !== undefined && isBrainFlow(followed.graph)) {
      refuse(`Trigger ${node.id} cannot follow the flow ${name}, because the brain runs it. A flow can only follow a flow whose steps workers run.`, "The brain runs the source flow, and a flow cannot follow it.");
    }
    if (!sameProject(flow, source)) {
      refuse(`Trigger ${node.id} cannot follow the flow ${name}, because it belongs to another project.`, "The source flow must be in the same project.");
    }
    const project = projectOf?.(flow);
    const files = (node.outputs ?? []).filter((port) => port.kind === "file" || port.kind === "folder" || port.kind === "images");
    for (const port of files) {
      const needed = flowPortNeededBy(given.graph, { node: node.id, port: port.name });
      if (needed === undefined) continue;
      if (project === null || project === undefined || !isLocalProjectId(project)) {
        refuse(`Trigger ${node.id} cannot give ${needed} the ${port.kind} ${port.name}, because only a local project keeps the files of one flow for the next.`, "Passing files between flows needs a local project.");
      }
      const kept = followed?.graph.nodes.some((item) => item.id === port.name && item.kind === "output" && item.destination.type === "project-path");
      if (!kept) {
        refuse(`Trigger ${node.id} cannot give ${needed} the ${port.kind} ${port.name}, because the flow ${name} has no output ${port.name} to a project path.`, `The source flow has no project path output named ${port.name}.`);
      }
    }
  };

  const completions = (now: number) => {
    const flowRuns = runs();
    if (flowRuns === undefined) return;
    for (const raw of activeRows.all()) guard("completion", raw, () => {
      const row = TriggerRow.parse(raw);
      const node = nodesOf(row.flow).find((item) => item.id === row.node);
      if (node === undefined || node.trigger.type !== "flow" || row.armed_at === null) return;
      const project = projectOf?.(row.flow);
      const keepsFiles = project !== null && project !== undefined && isLocalProjectId(project) && sameProject(row.flow, node.trigger.flow);
      const alsoOn = node.trigger.on === "success" ? "delivered" : "stopped";
      for (const found of newRuns.all(node.trigger.flow, row.armed_at, alsoOn, row.flow, row.node)) {
        const { ticket } = z.object({ ticket: z.number().int() }).parse(found);
        const key = `run:${ticket}`;
        try {
          const outcome = flowRuns.outcome(ticket);
          if (outcome === undefined || outcome.endedAt === null || outcome.endedAt < row.armed_at) continue;
          const inputs = portsOf(node, (port) => {
            const path = keepsFiles ? outcome.outputs[port.name] : undefined;
            if (path !== undefined && (port.kind === "file" || port.kind === "folder" || port.kind === "images")) return { path };
            if (port.kind === "text") return { text: (outcome.text ?? "").slice(0, 8000) };
            if (port.kind === "json") return { json: { run: outcome.reference, state: outcome.state, outputs: outcome.outputs } };
            return undefined;
          });
          insertItem.run(row.flow, row.node, key, "queued", inputs, now);
        } catch (error) {
          insertItem.run(row.flow, row.node, key, "skipped", "{}", now);
          refused(row.flow, node.title, error);
        }
      }
    });
  };

  const startQueued = (started: Set<string>) => {
    const flowRuns = runs();
    if (flowRuns === undefined) return;
    for (const raw of queuedItems.all()) guard("queued", raw, () => {
      const item = ItemRow.parse(raw);
      let title = item.node;
      try {
        const row = rowsOf(item.flow).find((candidate) => candidate.node === item.node);
        if (row === undefined) {
          markItem.run("skipped", null, item.flow, item.node, item.item);
          return;
        }
        if (row.state !== "active" || started.has(item.flow) || flowRuns.active(item.flow)) return;
        title = nodesOf(item.flow).find((candidate) => candidate.id === item.node)?.title ?? item.node;
        started.add(item.flow);
        const ticket = flowRuns.start(item.flow, { [item.node]: item.inputs });
        markItem.run("started", ticket.id, item.flow, item.node, item.item);
      } catch (error) {
        markItem.run("skipped", null, item.flow, item.node, item.item);
        refused(item.flow, title, error);
      }
      changed(item.flow);
    });
  };

  const resolve = (row: TriggerRow): FlowWatch | Held | undefined => {
    const node = nodesOf(row.flow).find((item) => item.id === row.node);
    if (node === undefined || node.trigger.type !== "folder") return undefined;
    const project = projectOf?.(row.flow);
    const root = project === null || project === undefined ? undefined : projectPath?.(project);
    if (project === null || project === undefined || root === undefined) return undefined;
    const path = watchPath(project, workstreamOf?.(row.flow), node.trigger.source, node.trigger.path);
    if (path === undefined) return { flow: row.flow, node: row.node, project };
    const watch = { flow: row.flow, node: row.node, project, root, path, pattern: node.trigger.pattern, items: node.trigger.items };
    return { ...watch, key: flowWatchKey(watch) };
  };
  const watches = (allowed: ReadonlySet<string>) => {
    const watches: FlowWatch[] = [];
    const unresolved: FlowWatchHold[] = [];
    for (const raw of activeRows.all()) guard("watch", raw, () => {
      const watch = resolve(TriggerRow.parse(raw));
      if (watch === undefined || !allowed.has(watch.project)) return;
      if (held(watch)) unresolved.push({ flow: watch.flow, node: watch.node });
      else watches.push(watch);
    });
    return { watches, unresolved };
  };

  const tick = () => {
    if (closed) return;
    const now = clock.now();
    const started = new Set<string>();
    completions(now);
    startQueued(started);
    for (const raw of due.all(now)) guard("due", raw, () => {
      const row = TriggerRow.parse(raw);
      const node = nodesOf(row.flow).find((item) => item.id === row.node);
      if (node === undefined) return;
      const timed = row.next_at !== null && row.next_at <= now;
      const busy = started.has(row.flow) || runs()?.active(row.flow) === true;
      if (timed) {
        const next = node.trigger.type === "cron" ? nextOf(node, now) : { state: "completed" as const, next: null };
        if (busy) {
          keepPending.run(next.next, next.state, row.flow, row.node);
          notice(row.flow, { kind: "skipped", trigger: node.title });
          return;
        }
        advance.run(next.next, next.state, row.flow, row.node);
      } else {
        if (busy) return;
        advance.run(row.next_at, row.state, row.flow, row.node);
      }
      const flowRuns = runs();
      if (flowRuns !== undefined) {
        started.add(row.flow);
        try {
          flowRuns.start(row.flow, timed ? {} : requestInputs(row.flow));
        } catch (error) {
          refused(row.flow, node.title, error);
        }
        if (!timed) {
          dropRequests.run(row.flow);
          clearPending.run(row.flow);
        }
      }
      changed(row.flow);
    });
  };

  const poll = () => {
    try {
      tick();
    } catch (error) {
      report(`Flow triggers could not advance: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return {
    sync: (flow, given, { previous, paused: wasPaused = false } = {}) => {
      const before = rowsOf(flow);
      const paused = wasPaused || before.some((row) => row.state === "paused");
      for (const node of given.graph.nodes) {
        if (node.kind !== "trigger") continue;
        if (node.trigger.type === "folder") {
          const project = projectOf?.(flow);
          if (project === null || project === undefined || !isLocalProjectId(project)) {
            throw new FlowRefused(`Trigger ${node.id} watches a folder, which only a local project has.`, "invalid", [{ rule: "schema", node: node.id, message: "A folder trigger needs a local project." }]);
          }
        }
        checkSource(flow, given, node);
      }
      deleteFlow.run(flow);
      dropRequests.run(flow);
      const now = clock.now();
      for (const node of given.graph.nodes) {
        if (node.kind !== "trigger" || (node.trigger.type === "manual" && !paused)) continue;
        const next = nextOf(node, now);
        const row = before.find((item) => item.node === node.id);
        const followed = previous?.graph.nodes.find((item) => item.id === node.id);
        const old = followed?.kind === "trigger" ? followed.trigger : undefined;
        const follows = node.trigger.type === "flow" || old?.type === "flow";
        const kept = row !== undefined && !(follows && !isDeepStrictEqual(old, node.trigger));
        const alreadyFired = row !== undefined && row.next_at === null && isDeepStrictEqual(old, node.trigger);
        const at = paused && node.trigger.type === "once" && !alreadyFired ? node.trigger.at : next.next;
        insert.run(flow, node.id, paused ? "paused" : next.state, at, kept ? row.armed_at ?? now : now);
        if (kept) continue;
        dropQueued.run(flow, node.id);
        armedNow(flow, node, now);
      }
      queueMicrotask(() => watchesChanged?.());
    },
    clear: (flow) => {
      deleteFlow.run(flow);
      dropRequests.run(flow);
      queueMicrotask(() => watchesChanged?.());
    },
    watches,
    arrive: ({ key, flow, node, item }) => {
      const row = rowsOf(flow).find((candidate) => candidate.node === node);
      const trigger = nodesOf(flow).find((candidate) => candidate.id === node);
      if (row === undefined || trigger === undefined || trigger.trigger.type !== "folder") return true;
      const watch = row.state === "active" ? resolve(row) : undefined;
      if (watch !== undefined && held(watch)) return false;
      if (watch?.key !== key) {
        insertItem.run(flow, node, item, "skipped", "{}", clock.now());
        return true;
      }
      const inputs = portsOf(trigger, (port) => port.kind === "text" ? { text: item } : port.kind === "json" ? { json: { path: item } } : { path: item });
      const added = insertItem.run(flow, node, item, "queued", inputs, clock.now()).changes > 0;
      if (added) queueMicrotask(poll);
      return true;
    },
    has: (flow) => rowsOf(flow).length > 0,
    paused: (flow) => rowsOf(flow).some((row) => row.state === "paused"),
    followers: (source) => triggeredFlows.all().flatMap((raw) => {
      const { flow } = z.object({ flow: z.string() }).parse(raw);
      return nodesOf(flow).some((node) => node.trigger.type === "flow" && node.trigger.flow === source) ? [definition(flow)?.title ?? flow] : [];
    }),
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
      const expired: string[] = [];
      if (action === "pause") dropRequests.run(flow);
      for (const row of rowsOf(flow)) {
        if (action === "pause" && row.state === "active") setState.run("paused", row.next_at, flow, row.node);
        if (action === "resume" && row.state === "paused") {
          const node = nodesOf(flow).find((item) => item.id === row.node);
          if (node === undefined) continue;
          const next = nextOf(node, now);
          setState.run(next.state, next.next, flow, row.node);
          rearm.run(now, flow, row.node);
          armedNow(flow, node, now);
          if (next.state === "completed" && row.next_at !== null) expired.push(node.title);
        }
      }
      for (const trigger of expired) notice(flow, { kind: "expired", trigger });
      changed(flow);
      watchesChanged?.();
    },
    requestTargets: (source, request) => {
      const targets: { readonly flow: string; readonly node: TriggerNode }[] = [];
      let refused: FlowRequestTargets["refused"];
      for (const raw of activeFlows.all()) guard("request", raw, () => {
        const flow = z.object({ flow: z.string() }).parse(raw).flow;
        const active = new Set(rowsOf(flow).filter((row) => row.state === "active").map((row) => row.node));
        for (const node of nodesOf(flow)) {
          if (node.trigger.type !== "service" || node.trigger.source !== source || !active.has(node.id)) continue;
          const earlier = pendingRequests(flow, node.id);
          if (serviceInput(node, source, [request]).length > maxInputLength) refused = "too_large";
          else if (earlier.length >= maxPendingRequests || serviceInput(node, source, [...earlier, request]).length > maxInputLength) refused ??= "queue_full";
          targets.push({ flow, node });
        }
      });
      return {
        matched: targets.length,
        refused,
        queue: () => {
          const now = clock.now();
          for (const { flow, node } of targets) {
            insertItem.run(flow, node.id, `/request/${request.id}`, "queued", JSON.stringify(request), now);
            markPending.run(now, flow, node.id);
          }
          if (targets.length > 0) queueMicrotask(poll);
        },
      };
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
