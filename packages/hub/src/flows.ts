import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { text } from "@super-agent2/catalog";
import {
  checkFlowDefinition,
  FlowDefinition,
  FlowSketch,
  flowDiff,
  flowEdgeKey,
  flowInputs,
  flowOutputs,
  type FlowEndpoint,
  FlowExport,
  flowExportFormat,
  type FlowPosition,
  type FlowDetail,
  FlowOrigin,
  type FlowProblem,
  type FlowRevision,
  type FlowRevisionSummary,
  type FlowSummary,
  type FlowTriggerInfo,
  type LocalProjectDeclared, isLocalProjectId, flowSources, knownWorkstreams, projectLevel, workstreamList,
} from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import { createTopicResolver } from "./topic-corrections.js";

export const conversationTitle = "流程对话";

export class FlowRefused extends Error {
  constructor(message: string, readonly code: "not_found" | "conflict" | "invalid", readonly problems: readonly FlowProblem[] = []) {
    super(message);
  }
}

const FlowRow = z.object({
  peer_paused: z.number().int(),
  id: z.string(), project: z.string().transform((value) => value === "" ? null : value), topic: z.string().nullable(), schedule_topic: z.string().nullable(), confirmed_revision: z.number().int().nullable(), created_at: z.number().int(), updated_at: z.number().int(),
});
const RevisionRow = z.object({
  source_name: z.string().nullable(), peer_conflict: z.number(), completion_entry: z.string().nullable(),
  flow: z.string(), revision: z.number().int(), definition: z.string(), based_on: z.number().int().nullable(), origin: FlowOrigin,
  proposed_at: z.number().int(), confirmed_at: z.number().int().nullable(), confirmed_by: z.string().nullable(), discarded_at: z.number().int().nullable(),
});
type RevisionRow = z.infer<typeof RevisionRow>;

interface FlowOptions {
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly owner: string;
  readonly project: (name: string) => string | undefined;
  readonly topic: (title: string, project: string | null) => string;
  readonly describe?: ((id: string, confirmed: FlowDefinition | undefined) => { readonly scheduled: boolean; readonly triggers: FlowTriggerInfo[] }) | undefined;
  readonly completion?: {
    write(entry: string, topic: string, title: string, revision: number, changes: string, prompt: string): void;
    publish(entry: string): void;
  };
  readonly confirmed?: ((flow: { readonly id: string; readonly project: string | null; readonly topic: string | null }, definition: FlowDefinition, previous: FlowDefinition | undefined) => void) | undefined;
  readonly unlink?: ((id: string) => void) | undefined;
  readonly deactivate?: ((id: string) => void) | undefined;
  readonly problems?: ((definition: FlowDefinition) => FlowProblem[]) | undefined;
  readonly declared?: ((project: string) => LocalProjectDeclared | undefined) | undefined;
}

export function bindingProblems(definition: FlowDefinition, project: string | null, declared: LocalProjectDeclared | undefined): FlowProblem[] {
  const problems: FlowProblem[] = [];
  const local = project !== null && isLocalProjectId(project);
  const sources = flowSources(definition);
  if (!local) {
    if (definition.workstream !== undefined) problems.push({ rule: "workstream", message: "Only a flow of a local project belongs to a workstream." });
    for (const name of sources) problems.push({ rule: "source", message: `Only a local project has registered sources, so the source ${name} cannot be used.` });
    return problems;
  }
  const workstream = definition.workstream;
  if (workstream === projectLevel) {
    const listed = declared === undefined ? "not known while no machine reports the folder" : workstreamList(declared);
    problems.push({ rule: "workstream", message: `Every run of a local project works in one workstream, and there is no project-level work; name the workstream of this flow instead of project. The workstreams of ${project} are ${listed}.` });
  }
  if (declared === undefined) return problems;
  if (workstream !== undefined && workstream !== projectLevel && !knownWorkstreams(declared).some((item) => item.id === workstream)) {
    problems.push({ rule: "workstream", message: `The local project ${project} has no workstream ${workstream}; its workstreams are ${workstreamList(declared)}.` });
  }
  for (const node of definition.graph.nodes) {
    const name = node.kind === "input" && node.source.type === "project-source" ? node.source.name
      : node.kind === "output" && node.destination.type === "source-write-back" ? node.destination.name
      : node.kind === "trigger" && node.trigger.type === "folder" ? node.trigger.source : undefined;
    if (name === undefined) continue;
    const found = declared.sources.find((item) => item.name === name);
    if (found === undefined) {
      const names = declared.sources.map((item) => item.name).join(", ");
      problems.push({ rule: "source", node: node.id, message: `Node ${node.id} uses the source ${name}, which ${project} does not register; its sources are ${names === "" ? "none" : names}.` });
    } else if (node.kind === "output" && found.kind === "folder" && node.inputs[0]?.kind === "file") {
      problems.push({ rule: "source", node: node.id, message: `Write-back ${node.id} needs a folder of source-relative files for the folder source ${name}.` });
    } else if (node.kind === "trigger" && found.kind !== "folder") {
      problems.push({ rule: "source", node: node.id, message: `Trigger ${node.id} watches the source ${name}, which is a file, not a folder.` });
    }
  }
  return problems;
}

export interface Flows {
  list(project?: string | null): FlowSummary[];
  get(id: string): FlowDetail | undefined;
  revision(id: string, revision: number): FlowRevision | undefined;
  confirmed(id: string): FlowRevision | undefined;
  create(project: string | null, definition: unknown, origin?: FlowOrigin, topic?: string): FlowDetail;
  receiveCopy(id: string, project: string | null, definition: FlowDefinition, peer: string, conflict: boolean): number;
  resumePeerTriggers(id: string): boolean;
  remove(id: string): boolean;
  propose(id: string, definition: unknown, origin: FlowOrigin, basedOn?: number, turn?: string): { readonly flow: FlowDetail; readonly revision: number };
  layout(id: string, node: string, position: FlowPosition): void;
  confirm(id: string, revision: number): FlowDetail;
  discard(id: string, revision: number): FlowDetail;
  exportRevision(id: string, revision: number): FlowExport | undefined;
  importRevision(id: string, file: unknown): { readonly flow: FlowDetail; readonly revision: number };
  subscribe(listener: (flow: string, project: string | null) => void): () => void;
  forTopic(topic: string): FlowSummary | undefined;
  conversation(project: string | null): string;
  topicOf(id: string, accepts?: (topic: string) => boolean): string;
  completionTurnEnded(turn: string): void;
  announce(flow: string): void;
}

function relayRouting(definition: FlowDefinition, other: FlowDefinition) {
  const relays = new Map(definition.graph.nodes.filter((node) => node.kind === "relay").map(({ port, ...node }) =>
    [node.id, { ...node, port: port.name, label: port.description }]));
  const peers = new Map(other.graph.nodes.map((node) => [node.id, node]));
  const endpoint = (end: FlowEndpoint, side: "input" | "output") => {
    const peer = peers.get(end.node);
    const ports = peer && (side === "input" ? flowInputs(peer) : flowOutputs(peer));
    return ports?.some((port) => port.name === end.port) ? `${end.node}.${end.port}` : end.node;
  };
  const connections = definition.graph.edges.filter(({ from, to }) => relays.has(from.node) || relays.has(to.node))
    .map(({ from, to }) => `${endpoint(from, "output")}>${endpoint(to, "input")}`).sort();
  return { relays, connections };
}

export function createFlows({ database, clock, owner, project, topic, describe, completion, confirmed: onConfirmed, deactivate, unlink, problems: problemsOf, declared }: FlowOptions): Flows {
  const { connection } = database;
  const selectFlow = connection.prepare("SELECT * FROM flows WHERE id = ? AND deleted = 0");
  const selectSync = connection.prepare("SELECT peer_name, received_copy, state, synced_at, refusal FROM flow_sync WHERE flow = ?");
  const selectFlows = connection.prepare("SELECT * FROM flows WHERE deleted = 0 ORDER BY created_at, rowid");
  const selectProjectFlows = connection.prepare("SELECT * FROM flows WHERE deleted = 0 AND project = ? COLLATE NOCASE ORDER BY created_at, rowid");
  const deleteFlow = connection.prepare("UPDATE flows SET deleted = 1, updated_at = ? WHERE id = ? AND deleted = 0");
  const selectRevisions = connection.prepare("SELECT * FROM flow_revisions WHERE flow = ? ORDER BY revision");
  const selectRevision = connection.prepare("SELECT * FROM flow_revisions WHERE flow = ? AND revision = ?");
  const insertFlow = connection.prepare("INSERT INTO flows (id, project, schedule_topic, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
  const insertRevision = connection.prepare(`INSERT INTO flow_revisions (flow, revision, definition, based_on, origin, proposed_at, completion_entry, source_name, peer_conflict)
    VALUES (?, (SELECT coalesce(max(revision), 0) + 1 FROM flow_revisions WHERE flow = ?), ?, ?, ?, ?, ?, ?, ?) RETURNING revision`);
  const completionTurn = connection.prepare("SELECT t.state FROM conversation_entries e JOIN turns t ON t.id = e.turn_id WHERE e.id = ?");
  const turnSketches = connection.prepare("SELECT r.flow, r.revision FROM conversation_entries e JOIN flow_revisions r ON r.completion_entry = e.id WHERE e.turn_id = ? ORDER BY r.revision");
  const retireNotice = connection.prepare("UPDATE conversation_entries SET prompt = NULL, taken = NULL WHERE id = ? AND taken = 0");
  const confirmRevision = connection.prepare("UPDATE flow_revisions SET confirmed_at = ?, confirmed_by = ? WHERE flow = ? AND revision = ?");
  const discardRevision = connection.prepare("UPDATE flow_revisions SET discarded_at = ? WHERE flow = ? AND revision = ?");
  const selectByTopic = connection.prepare("SELECT * FROM flows WHERE topic = ? AND deleted = 0 ORDER BY created_at DESC, rowid DESC LIMIT 1");
  const selectConversation = connection.prepare("SELECT topic FROM flow_conversations WHERE project = ?");
  const saveConversation = connection.prepare("INSERT INTO flow_conversations (project, topic) VALUES (?, ?) ON CONFLICT (project) DO UPDATE SET topic = excluded.topic");
  const resolveTopic = createTopicResolver(database);
  const touch = connection.prepare("UPDATE flows SET updated_at = ? WHERE id = ?");
  const setConfirmed = connection.prepare("UPDATE flows SET confirmed_revision = ?, updated_at = ? WHERE id = ?");
  const selectLayout = connection.prepare("SELECT node, x, y FROM flow_layouts WHERE flow = ?");
  const saveLayout = connection.prepare("INSERT INTO flow_layouts (flow, node, x, y) VALUES (?, ?, ?, ?) ON CONFLICT (flow, node) DO UPDATE SET x = excluded.x, y = excluded.y");
  const listeners = new Set<(flow: string, project: string | null) => void>();

  const transaction = <T>(write: () => T): T => {
    connection.exec("BEGIN IMMEDIATE");
    try {
      const result = write();
      connection.exec("COMMIT");
      return result;
    } catch (error) {
      connection.exec("ROLLBACK");
      throw error;
    }
  };
  const atomic = <T>(write: () => T): T => connection.isTransaction ? write() : transaction(write);
  const announce = (flow: string, name: string | null) => {
    for (const listener of listeners) listener(flow, name);
  };

  const definitionOf = (row: RevisionRow): FlowDefinition => FlowSketch.parse(JSON.parse(row.definition));
  const withLayout = (id: string, definition: FlowDefinition): FlowDefinition => {
    const rows = z.array(z.object({ node: z.string(), x: z.number(), y: z.number() })).parse(selectLayout.all(id));
    const positions = new Map(rows.map(({ node, x, y }) => [node, { x, y }]));
    return { ...definition, graph: { ...definition.graph, nodes: definition.graph.nodes.map((node) => positions.has(node.id) ? { ...node, position: positions.get(node.id)! } : node) } };
  };
  const stateOf = (row: RevisionRow, confirmed: number | null): FlowRevisionSummary["state"] => {
    if (row.confirmed_at !== null) return "confirmed";
    if (row.discarded_at !== null) return "discarded";
    return confirmed !== null && row.revision < confirmed ? "superseded" : "pending";
  };
  const summaryOf = (row: RevisionRow, confirmed: number | null): FlowRevisionSummary => ({
    revision: row.revision,
    title: definitionOf(row).title,
    origin: row.origin,
    ...(row.source_name === null ? {} : { peer: row.source_name, conflict: row.peer_conflict === 1 }),
    basedOn: row.based_on,
    proposedAt: row.proposed_at,
    confirmedAt: row.confirmed_at,
    confirmedBy: row.confirmed_by,
    discardedAt: row.discarded_at,
    state: stateOf(row, confirmed),
  });
  const revisionsOf = (id: string) => selectRevisions.all(id).map((raw) => RevisionRow.parse(raw));
  const flowRow = (id: string) => {
    const row = FlowRow.optional().parse(selectFlow.get(id));
    if (row === undefined) throw new FlowRefused("This flow does not exist.", "not_found");
    return row;
  };
  const revisionRow = (id: string, revision: number) => {
    const row = RevisionRow.optional().parse(selectRevision.get(id, revision));
    if (row === undefined) throw new FlowRefused(`Revision ${revision} of this flow does not exist.`, "not_found");
    return row;
  };

  const summary = (row: z.infer<typeof FlowRow>, revisions: readonly RevisionRow[]): FlowSummary => {
    const live = revisions.filter((revision) => revision.discarded_at === null);
    const shown = live.at(-1) ?? revisions.at(-1)!;
    const definition = definitionOf(shown);
    const current = row.confirmed_revision === null ? undefined : revisions.find((revision) => revision.revision === row.confirmed_revision);
    const described = describe?.(row.id, current === undefined ? undefined : definitionOf(current)) ?? { scheduled: false, triggers: [] };
    const link = selectSync.get(row.id);
    return {
      ...(link && { sync: { peer: String(link.peer_name), enabled: link.state === "on", lastSynced: link.synced_at === null ? null : Number(link.synced_at),
        unknownProject: link.received_copy === 1 && row.project !== null && project(row.project) === undefined,
        ...(link.state === "on" && link.refusal !== null && { refusal: String(link.refusal) }) } }),
      id: row.id,
      project: row.project,
      workstream: definition.workstream ?? null,
      title: definition.title,
      description: definition.description ?? "",
      latestRevision: revisions.at(-1)!.revision,
      confirmedRevision: row.confirmed_revision,
      pending: revisions.filter((revision) => stateOf(revision, row.confirmed_revision) === "pending").length,
      topic: row.topic,
      scheduled: described.scheduled,
      triggers: described.triggers,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  };
  const detail = (id: string): FlowDetail => {
    const row = flowRow(id);
    const revisions = revisionsOf(id);
    const latest = revisions.at(-1)!;
    let completion: FlowDetail["completion"];
    if (latest.completion_entry !== null && stateOf(latest, row.confirmed_revision) === "pending") {
      const turn = completionTurn.get(latest.completion_entry);
      completion = turn === undefined || turn["state"] === "running" ? "pending" : "needs-review";
    }
    return { ...summary(row, revisions), ...(completion && { completion }), revisions: revisions.map((revision) => summaryOf(revision, row.confirmed_revision)) };
  };
  const valid = (value: unknown, runnable = false, owner: string | null | undefined = undefined, sketch = false): FlowDefinition => {
    const checked = checkFlowDefinition(value, { runnable, sketch });
    const bound = !checked.ok || owner === undefined ? [] : bindingProblems(checked.definition, owner, owner === null ? undefined : declared?.(owner));
    const problems = !checked.ok ? checked.problems : [...bound, ...(runnable ? problemsOf?.(checked.definition) ?? [] : [])];
    if (!checked.ok || problems.length > 0) throw new FlowRefused(`The flow is not valid: ${problems.map((problem) => `${problem.rule}: ${problem.message}`).join(" ")}`, "invalid", problems);
    return checked.definition;
  };
  const addRevision = (id: string, definition: FlowDefinition, origin: FlowOrigin, basedOn: number | null, entry: string | null = null, peer: string | null = null, conflict = false): number =>
    z.object({ revision: z.number().int() }).parse(insertRevision.get(id, id, JSON.stringify(definition), basedOn, origin, clock.now(), entry, peer, conflict ? 1 : 0)).revision;

  const conversationOf = (resolved: string | null, accepts?: (topic: string) => boolean): string => {
    const key = resolved ?? "";
    const stored = z.object({ topic: z.string() }).optional().parse(selectConversation.get(key))?.topic;
    const current = stored === undefined ? undefined : resolveTopic(stored);
    const found = current !== undefined && (accepts === undefined || accepts(current)) ? current : topic(conversationTitle, resolved);
    if (found !== stored) saveConversation.run(key, found);
    return found;
  };

  const setPeerPaused = connection.prepare("UPDATE flows SET peer_paused = ? WHERE id = ?");
  const pauseReceived = (id: string) => {
    setPeerPaused.run(1, id);
    deactivate?.(id);
  };
  const activate = (id: string, definition: FlowDefinition, previous?: FlowDefinition) => {
    const row = flowRow(id);
    onConfirmed?.({ id, project: row.project, topic: row.schedule_topic ?? row.topic ?? conversationOf(row.project) }, definition, previous);
  };

  const propose = (id: string, value: unknown, origin: FlowOrigin, basedOn?: number, turn?: string) => {
    const result = transaction(() => {
      const row = flowRow(id);
      const revisions = revisionsOf(id);
      const last = revisions.at(-1)!;
      const latest = last.revision;
      const request = turn === undefined ? undefined : turnSketches.all(turn).findLast((item) => item["flow"] === id);
      if (request && (request["revision"] !== latest || basedOn !== latest || stateOf(last, row.confirmed_revision) !== "pending")) {
        throw new FlowRefused("This completion request has been superseded or decided. Leave the newer revision to its own request.", "conflict");
      }
      if (basedOn !== undefined && basedOn !== latest) throw new FlowRefused(`The flow changed since revision ${basedOn}; read revision ${latest} and propose again.`, "conflict");
      const definition = valid(value, request !== undefined, row.project, origin === "editor" || origin === "import");
      const discarded = last.discarded_at !== null;
      const before = definitionOf(last);
      if (request) {
        const sketch = withLayout(id, before);
        if (!isDeepStrictEqual(relayRouting(sketch, definition), relayRouting(definition, sketch))) {
          const message = "Keep the saved relay nodes, their positions and their connections when completing a sketch. Only correct their port types.";
          throw new FlowRefused(message, "invalid", [{ rule: "schema", message }]);
        }
      }
      const withoutPositions = (item: FlowDefinition) => ({ ...item, graph: { ...item.graph, nodes: item.graph.nodes.map(({ position: _position, ...node }) => node) } });
      const completesSketch = origin === "brain" && last.completion_entry !== null && stateOf(last, row.confirmed_revision) === "pending";
      if (!completesSketch && !discarded && isDeepStrictEqual(withoutPositions(before), withoutPositions(definition))) {
        for (const node of definition.graph.nodes) if (node.position !== undefined) saveLayout.run(id, node.id, node.position.x, node.position.y);
        return { project: row.project, revision: latest };
      }
      retireNotice.run(last.completion_entry);
      const entry = origin === "editor" && completion ? randomUUID() : null;
      const revision = addRevision(id, definition, origin, basedOn ?? latest, entry);
      if (entry && completion) {
        const base = discarded ? revisions.findLast((item) => item.discarded_at === null) ?? last : last;
        const compared = definitionOf(base);
        const diff = flowDiff(compared.graph, definition.graph);
        const fields = (["title", "description", "workstream"] as const).filter((field) => compared[field] !== definition[field]);
        const changes = { fields, ...diff, addedEdges: diff.addedEdges.map(flowEdgeKey), removedEdges: diff.removedEdges.map(flowEdgeKey) };
        const prompt = [
          `[hub] Complete the owner's saved sketch for flow ${JSON.stringify(definition.title)} (ID ${id}), revision ${revision}.`,
          `Changes since revision ${base.revision}: ${JSON.stringify(changes).slice(0, 2000)}`,
          `Read this flow by ID. If revision ${revision} is still latest and pending, use propose_flow_revision with flow ${id} and basedOn ${revision}.`,
          "Follow the flow completion guidance. Preserve owner content and choices. Explain assumptions in Chinese in this topic, or ask here if intent is ambiguous. Never confirm the revision or retry against a newer base.",
        ].join("\n");
        const counts = text("flows.diff", { added: diff.added.length, removed: diff.removed.length, changed: diff.changed.length, edgesAdded: diff.addedEdges.length, edgesRemoved: diff.removedEdges.length });
        const summary = [...fields.map((field) => text(`flows.field.${field}`)), counts].join(" · ");
        completion.write(entry, conversationOf(row.project), definition.title, revision, summary, prompt);
      }
      touch.run(clock.now(), id);
      return { project: row.project, revision, entry };
    });
    if (result.entry) completion?.publish(result.entry);
    announce(id, result.project);
    return { flow: detail(id), revision: result.revision };
  };

  return {
    list: (name) => {
      const rows = name === undefined ? selectFlows.all() : selectProjectFlows.all(name === null ? "" : project(name) ?? name);
      return rows.map((raw) => {
        const row = FlowRow.parse(raw);
        return summary(row, revisionsOf(row.id));
      });
    },
    get: (id) => {
      try {
        return detail(id);
      } catch (error) {
        if (error instanceof FlowRefused) return undefined;
        throw error;
      }
    },
    revision: (id, revision) => {
      const row = FlowRow.optional().parse(selectFlow.get(id));
      const found = row === undefined ? undefined : RevisionRow.optional().parse(selectRevision.get(id, revision));
      if (row === undefined || found === undefined) return undefined;
      const definition = withLayout(id, definitionOf(found));
      const bindings = found.origin === "peer" ? bindingProblems(definition, row.project, row.project === null ? undefined : declared?.(row.project)) : [];
      return { ...summaryOf(found, row.confirmed_revision), definition, problems: [...checkFlowDefinition(definition, { runnable: true }).problems, ...bindings, ...(problemsOf?.(definition) ?? [])] };
    },
    confirmed: (id) => {
      const row = FlowRow.optional().parse(selectFlow.get(id));
      if (row?.confirmed_revision === null || row === undefined) return undefined;
      const found = revisionRow(id, row.confirmed_revision);
      const definition = definitionOf(found);
      return { ...summaryOf(found, row.confirmed_revision), definition, problems: [] };
    },
    create: (name, value, origin = "editor", given) => {
      const resolved = name === null ? null : project(name);
      if (resolved === undefined) throw new FlowRefused(`Project ${name} is not registered.`, "not_found");
      const definition = valid(value, false, resolved, origin === "import");
      const id = randomUUID();
      transaction(() => {
        const now = clock.now();
        insertFlow.run(id, resolved ?? "", given ?? null, now, now);
        addRevision(id, definition, origin, null);
      });
      announce(id, resolved);
      return detail(id);
    },
    propose,
    layout: (id, node, position) => {
      flowRow(id);
      saveLayout.run(id, node, position.x, position.y);
    },
    confirm: (id, revision) => {
      const name = transaction(() => {
        const row = flowRow(id);
        const found = revisionRow(id, revision);
        const state = stateOf(found, row.confirmed_revision);
        if (state !== "pending") throw new FlowRefused(`Revision ${revision} is ${state} and cannot be confirmed.`, "conflict");
        const definition = valid(definitionOf(found), true, row.project);
        const now = clock.now();
        retireNotice.run(found.completion_entry);
        confirmRevision.run(now, owner, id, revision);
        setConfirmed.run(revision, now, id);
        if (found.origin === "peer") pauseReceived(id);
        else if (!row.peer_paused) activate(id, definition, row.confirmed_revision === null ? undefined : definitionOf(revisionRow(id, row.confirmed_revision)));
        return row.project;
      });
      announce(id, name);
      return detail(id);
    },
    discard: (id, revision) => {
      const name = transaction(() => {
        const row = flowRow(id);
        const found = revisionRow(id, revision);
        const state = stateOf(found, row.confirmed_revision);
        if (state !== "pending") throw new FlowRefused(`Revision ${revision} is ${state} and cannot be discarded.`, "conflict");
        retireNotice.run(found.completion_entry);
        discardRevision.run(clock.now(), id, revision);
        if (found.peer_conflict) connection.prepare("UPDATE flow_sync SET applied = NULL WHERE flow = ?").run(id);
        touch.run(clock.now(), id);
        return row.project;
      });
      announce(id, name);
      return detail(id);
    },
    exportRevision: (id, revision) => {
      const row = FlowRow.optional().parse(selectFlow.get(id));
      const found = row === undefined ? undefined : RevisionRow.optional().parse(selectRevision.get(id, revision));
      if (row === undefined || found === undefined) return undefined;
      return { format: flowExportFormat, version: 1, flow: definitionOf(found), source: { flow: id, revision, project: row.project } };
    },
    importRevision: (id, file) => {
      const parsed = z.object({ format: z.literal(flowExportFormat), version: z.literal(1), flow: z.unknown() }).safeParse(file);
      if (!parsed.success) {
        throw new FlowRefused("The file is not a Super Agent flow export.", "invalid", [{ rule: "schema", message: "The file must be a flow export with format super-agent2/flow and version 1." }]);
      }
      valid(parsed.data.flow, false, undefined, true);
      const checked = FlowExport.safeParse(file);
      if (!checked.success) throw new FlowRefused("The flow export has unexpected fields.", "invalid", [{ rule: "schema", message: checked.error.issues[0]?.message ?? "Unexpected fields." }]);
      return propose(id, checked.data.flow, "import");
    },
    receiveCopy: (id, name, definition, peer, conflict) => atomic(() => {
      const now = clock.now();
      const prior = selectFlow.get(id);
      if (!prior) insertFlow.run(id, name === null ? "" : project(name) ?? name, null, now, now);
      const row = flowRow(id);
      if (prior) {
        for (const pending of revisionsOf(id)) {
          if (pending.peer_conflict && stateOf(pending, row.confirmed_revision) === "pending") discardRevision.run(now, id, pending.revision);
        }
      }
      if (row.confirmed_revision !== null && isDeepStrictEqual(definitionOf(revisionRow(id, row.confirmed_revision)), definition)) return row.confirmed_revision;
      const revision = addRevision(id, definition, "peer", row.confirmed_revision, null, peer, conflict);
      if (!conflict) {
        confirmRevision.run(now, peer, id, revision);
        setConfirmed.run(revision, now, id);
        pauseReceived(id);
      } else touch.run(now, id);
      return revision;
    }),
    resumePeerTriggers: (id) => {
      const row = flowRow(id);
      if (!row.peer_paused || row.confirmed_revision === null) return false;
      if (row.project !== null && project(row.project) === undefined) throw new FlowRefused(`Project ${row.project} is not registered on this installation.`, "conflict");
      const definition = valid(definitionOf(revisionRow(id, row.confirmed_revision)), true, row.project);
      transaction(() => {
        activate(id, definition);
        setPeerPaused.run(0, id);
      });
      announce(id, row.project);
      return true;
    },
    remove: (id) => {
      const row = FlowRow.optional().parse(selectFlow.get(id));
      if (row === undefined) return false;
      transaction(() => {
        retireNotice.run(revisionsOf(id).at(-1)?.completion_entry ?? null);
        unlink?.(id);
        deleteFlow.run(clock.now(), id);
        deactivate?.(id);
      });
      announce(id, row.project);
      return true;
    },
    completionTurnEnded: (turn) => {
      for (const item of turnSketches.all(turn)) {
        const id = z.string().parse(item["flow"]);
        const row = FlowRow.optional().parse(selectFlow.get(id));
        if (row) announce(id, row.project);
      }
    },
    announce: (id) => {
      const row = FlowRow.optional().parse(selectFlow.get(id));
      if (row !== undefined) announce(id, row.project);
    },
    forTopic: (id) => {
      const row = FlowRow.optional().parse(selectByTopic.get(id));
      return row === undefined ? undefined : summary(row, revisionsOf(row.id));
    },
    conversation: (name) => {
      const resolved = name === null ? null : project(name);
      if (resolved === undefined) throw new FlowRefused(`Project ${name} is not registered.`, "not_found");
      return atomic(() => conversationOf(resolved));
    },
    topicOf: (id, accepts) => atomic(() => {
      const row = flowRow(id);
      const destination = row.topic === null ? undefined : resolveTopic(row.topic);
      return destination !== undefined && (accepts === undefined || accepts(destination)) ? destination : conversationOf(row.project, accepts);
    }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
