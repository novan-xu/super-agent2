import { randomUUID } from "node:crypto";
import { type Conversation, type HubToBrain, openTicketStates, type TopicMove } from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";

export const defaultTopicArchiveMilliseconds = 2 * 60 * 60 * 1_000;

export type TopicEdit<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: "not_found" | "conflict" };
export type HandoverDestination = string | { readonly title: string };
export type MoveNoticeTarget = { id: string; title: string; repository: string };

const missing = { ok: false, error: "not_found" } as const;
const conflict = { ok: false, error: "conflict" } as const;
const success = <T>(value: T): TopicEdit<T> => ({ ok: true, value });

const Id = z.object({ id: z.string() });
const HandoverInput = Id.extend({ handed_over: z.number() });
const Transfer = z.object({ entry: z.string(), source: z.string(), input: z.string(), reset_session: z.number() });
const Alias = z.object({ source: z.string(), destination: z.string() });
const Merge = Alias.extend({ id: z.string(), operation: z.enum(["merge", "undo"]) });
type Merge = z.infer<typeof Merge>;
const MergeSource = Id.extend({ title: z.string() });
const Movable = z.object({
  id: z.string(), conversation_id: z.string(), turn_id: z.string().nullable(), delivery_id: z.string().nullable(),
});

interface TopicCorrectionsOptions {
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly archiveMilliseconds: number;
  readonly ready: () => boolean;
  readonly send: (message: HubToBrain) => boolean;
  readonly topic: (id: string) => Conversation | undefined;
  readonly isRouted: (entry: string) => boolean;
  readonly createMoveDestination: (entry: string, at: number, title?: string) => { target: string; repositoryCap?: true };
  readonly writeMoveNotice: (source: string, target: MoveNoticeTarget) => string;
  readonly announceEntry: (id: string) => void;
  readonly announce: (id: string) => void;
  readonly historyChanged: (topics: string[]) => void;
  readonly ticketsChanged: (ids: number[]) => void;
  readonly deliverTopic: (id: string) => void;
  readonly saveSummary: (id: string) => void;
}

export function createTopicResolver(database: HubDatabase): (id: string) => string | undefined {
  const canonical = database.connection.prepare(`
    WITH RECURSIVE chain(id, target) AS (
      SELECT id, merged_into FROM conversations WHERE id = ?
      UNION SELECT c.id, c.merged_into FROM conversations c JOIN chain ON c.id = chain.target
    ) SELECT id FROM chain WHERE target IS NULL
  `);
  return (id) => Id.safeParse(canonical.get(id)).data?.id;
}

export function createTopicCorrections(options: TopicCorrectionsOptions) {
  const { connection } = options.database;
  const { clock } = options;
  const resolve = createTopicResolver(options.database);
  const listAliases = connection.prepare("SELECT id AS source, merged_into AS destination FROM conversations WHERE merged_into IS NOT NULL");
  const selectOwner = connection.prepare("SELECT id, conversation_id, turn_id, delivery_id FROM conversation_entries WHERE id = ? AND kind = 'owner'");
  const selectInput = connection.prepare(`
    SELECT e.id, e.handed_over FROM conversation_entries e JOIN turns t ON t.id = e.turn_id
    WHERE t.id = ? AND t.conversation_id = ? AND t.state = 'running' AND t.ticket_writes_revoked = 0
      AND e.conversation_id = t.conversation_id AND e.kind = 'owner' AND e.taken = 1 AND (? IS NULL OR e.id = ?)
    ORDER BY e.seq DESC LIMIT 1
  `);
  const running = connection.prepare("SELECT 1 FROM turns WHERE conversation_id = ? AND state = 'running' LIMIT 1");
  const queued = connection.prepare("SELECT 1 FROM conversation_entries WHERE conversation_id = ? AND taken = 0 LIMIT 1");
  const renameTopic = connection.prepare("UPDATE conversations SET title = ?, title_origin = 'owner', updated_at = ? WHERE id = ?");
  const archiveTopic = connection.prepare("UPDATE conversations SET topic_state = 'archived', updated_at = ? WHERE id = ? AND topic_state = 'active'");
  const archivable = `
    c.topic_state = 'active' AND c.machine_name IS NULL AND c.system = 0 AND c.code_system = 0 AND c.merged_into IS NULL
      AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.conversation_id = c.id AND t.state = 'running')
      AND NOT EXISTS (SELECT 1 FROM conversation_entries e WHERE e.conversation_id = c.id AND e.taken = 0)
      AND NOT EXISTS (SELECT 1 FROM topic_merges m WHERE m.source = c.id OR m.destination = c.id)
  `;
  const archiveCandidates = connection.prepare(`
    SELECT c.id FROM conversations c WHERE max(c.activity_at, c.created_at) <= ? AND ${archivable}
  `);
  const emptyMoveSource = connection.prepare(`
    SELECT 1 FROM conversations c WHERE c.id = ? AND ${archivable}
      AND NOT EXISTS (SELECT 1 FROM conversation_entries e WHERE e.conversation_id = c.id AND e.kind = 'owner')
      AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.conversation_id = c.id AND t.state IN (${openTicketStates.map(() => "?").join(", ")}))
  `);
  const saveTransfer = connection.prepare("INSERT INTO topic_transfers (entry, source, input, reset_session) VALUES (?, ?, ?, ?) ON CONFLICT(entry) DO NOTHING");
  const blockedByTransfer = connection.prepare(`
    SELECT 1 FROM conversation_entries e JOIN topic_transfers t ON t.entry = e.id
    WHERE e.conversation_id = ? AND e.seq <= ? LIMIT 1
  `);
  const entryTopic = connection.prepare("SELECT conversation_id FROM conversation_entries WHERE id = ?");
  const clearSummary = connection.prepare("UPDATE turns SET topic_summary = NULL WHERE id = ? AND state <> 'running'");
  const transferOf = connection.prepare("SELECT * FROM topic_transfers WHERE entry = ?");
  const listTransfers = connection.prepare("SELECT * FROM topic_transfers ORDER BY rowid");
  const transferFrom = connection.prepare("SELECT 1 FROM topic_transfers WHERE source = ? LIMIT 1");
  const findTransfer = connection.prepare("SELECT entry FROM topic_transfers WHERE source = ? AND input = ?");
  const releaseTransfer = connection.prepare("DELETE FROM topic_transfers WHERE source = ? AND input = ? RETURNING *");
  const markSessionReset = connection.prepare("UPDATE topic_transfers SET reset_session = 1 WHERE source = ? AND input = ?");
  const forgetSessions = connection.prepare("DELETE FROM program_sessions WHERE conversation_id = ?");
  const incrementRevision = connection.prepare("UPDATE topic_history_revision SET revision = revision + 1");
  const stampRevision = connection.prepare("UPDATE conversations SET history_revision = (SELECT revision FROM topic_history_revision) WHERE id = ?");
  const selectRevision = connection.prepare("SELECT revision FROM topic_history_revision");
  const changeHistory = (topics: readonly string[]) => {
    incrementRevision.run();
    topics.forEach((topic) => stampRevision.run(topic));
  };
  const revoke = connection.prepare("UPDATE turns SET ticket_writes_revoked = 1 WHERE id = ? AND conversation_id = ? AND state = 'running'");
  const moveEntry = connection.prepare(`
    UPDATE conversation_entries SET conversation_id = ?,
      seq = (SELECT coalesce(max(seq), 0) + 1 FROM conversation_entries WHERE conversation_id = ?),
      turn_id = NULL, taken = 0, delivery_id = ?, handed_over = max(handed_over, ?), prompt = coalesce(prompt, json_extract(body, '$.text'), ''),
      body = json_remove(body, '$.possibleMatch') WHERE id = ?
  `);
  const correctRouting = connection.prepare("UPDATE routing_decisions SET moved_to = ?, moved_at = ?, brain_overridden = (brain_moved_at IS NOT NULL) WHERE entry = ?");
  const correctBrainRouting = connection.prepare(`
    INSERT INTO routing_decisions (entry, decided_at, scope, candidates, placed_in, owner_placed, brain_moved_to, brain_moved_at, brain_repository_cap)
    SELECT e.id, e.created_at, CASE WHEN c.repository IS NOT NULL THEN 'repository' WHEN c.needs_repository THEN 'code' ELSE 'daily' END,
      0, c.id, 1, ?, ?, ? FROM conversation_entries e JOIN conversations c ON c.id = e.conversation_id WHERE e.id = ?
    ON CONFLICT(entry) DO UPDATE SET brain_moved_to = excluded.brain_moved_to, brain_moved_at = excluded.brain_moved_at,
      brain_repository_cap = excluded.brain_repository_cap
  `);
  const activate = connection.prepare("UPDATE conversations SET topic_state = 'active', activity_at = max(activity_at, ?), updated_at = ? WHERE id = ?");
  const saveMerge = connection.prepare("INSERT INTO topic_merges (id, source, destination, operation) VALUES (?, ?, ?, ?)");
  const selectMerge = connection.prepare("SELECT * FROM topic_merges WHERE id = ? ORDER BY rowid");
  const mergeOf = connection.prepare("SELECT 1 FROM topic_merges WHERE source = ? OR destination = ? LIMIT 1");
  const listMerges = connection.prepare("SELECT * FROM topic_merges ORDER BY rowid");
  const mergeIds = connection.prepare("SELECT DISTINCT id FROM topic_merges");
  const deleteMerge = connection.prepare("DELETE FROM topic_merges WHERE id = ?");
  const saveMergeHistory = connection.prepare(`
    INSERT INTO topic_merge_history (source, destination, topic_state, archived_at, entries, turns, tickets, commands)
    SELECT c.id, ?, c.topic_state, c.archived_at,
      (SELECT json_group_array(json_array(id, seq, delivery_id)) FROM conversation_entries WHERE conversation_id = c.id),
      (SELECT json_group_array(id) FROM turns WHERE conversation_id = c.id),
      (SELECT json_group_array(id) FROM tickets WHERE conversation_id = c.id),
      (SELECT json_group_array(command_id) FROM brain_commands WHERE conversation_id = c.id)
    FROM conversations c WHERE c.id = ?
  `);
  const undoableSources = connection.prepare(`
    SELECT c.id, c.title FROM topic_merge_history h JOIN conversations c ON c.id = h.source
    WHERE h.destination = ? AND c.merged_into = h.destination ORDER BY c.updated_at DESC, c.id
  `);
  const undoable = connection.prepare("SELECT 1 FROM topic_merge_history WHERE source = ? AND destination = ?");
  const deleteMergeHistory = connection.prepare("DELETE FROM topic_merge_history WHERE source = ?");
  const restoreEntries = connection.prepare(`
    UPDATE conversation_entries AS e SET conversation_id = ?, seq = json_extract(origin.value, '$[1]')
    FROM json_each((SELECT entries FROM topic_merge_history WHERE source = ?)) origin
    WHERE e.conversation_id = ? AND e.id = json_extract(origin.value, '$[0]') AND e.delivery_id IS json_extract(origin.value, '$[2]')
  `);
  const restoreTurns = connection.prepare(`
    UPDATE turns SET conversation_id = ? WHERE conversation_id = ?
    AND id IN (SELECT value FROM json_each((SELECT turns FROM topic_merge_history WHERE source = ?)))
  `);
  const restoreTickets = connection.prepare(`
    UPDATE tickets SET conversation_id = ? WHERE conversation_id = ?
    AND id IN (SELECT value FROM json_each((SELECT tickets FROM topic_merge_history WHERE source = ?))) RETURNING id
  `);
  const restoreCommands = connection.prepare(`
    UPDATE brain_commands SET conversation_id = ? WHERE conversation_id = ?
    AND command_id IN (SELECT value FROM json_each((SELECT commands FROM topic_merge_history WHERE source = ?)))
  `);
  const restoreSource = connection.prepare(`
    UPDATE conversations AS c SET merged_into = NULL, topic_state = h.topic_state, archived_at = h.archived_at, updated_at = ?
    FROM topic_merge_history h WHERE c.id = ? AND h.source = c.id
  `);
  const touchTopic = connection.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?");
  const foreignOpenTicket = connection.prepare(`
    SELECT 1 FROM tickets WHERE conversation_id = ? AND coalesce(repository, project) IS NOT ? COLLATE NOCASE
    AND state IN (${openTicketStates.map(() => "?").join(", ")}) LIMIT 1
  `);
  const beginSequences = connection.prepare("UPDATE conversation_entries SET seq = -stream_seq WHERE conversation_id IN (?, ?)");
  const mergeEntries = connection.prepare(`
    WITH combined AS MATERIALIZED (
      SELECT id, row_number() OVER (ORDER BY stream_seq) AS new_seq
      FROM conversation_entries WHERE conversation_id IN (?, ?)
    )
    UPDATE conversation_entries AS e SET conversation_id = ?, seq = combined.new_seq FROM combined WHERE e.id = combined.id
  `);
  const mergeTurns = connection.prepare("UPDATE turns SET conversation_id = ? WHERE conversation_id = ?");
  const mergeTickets = connection.prepare("UPDATE tickets SET conversation_id = ? WHERE conversation_id = ? RETURNING id");
  const mergeCommands = connection.prepare("UPDATE brain_commands SET conversation_id = ? WHERE conversation_id = ?");
  const discardVersions = connection.prepare("DELETE FROM topic_ticket_versions WHERE conversation_id IN (?, ?)");
  const mergeSource = connection.prepare("UPDATE conversations SET merged_into = ?, topic_state = 'archived', archived_at = ?, updated_at = ? WHERE id = ?");
  const mergeDestination = connection.prepare(`
    UPDATE conversations AS c SET updated_at = ?,
      activity_at = max(activity_at, (SELECT activity_at FROM conversations WHERE id = ?)),
      topic_state = CASE WHEN EXISTS (SELECT 1 FROM conversation_entries WHERE conversation_id = c.id AND taken = 0)
        THEN 'active' ELSE topic_state END
    WHERE c.id = ?
  `);
  const acknowledgements = new Map<string, Set<string>>();

  function transaction<T>(apply: () => T): T {
    connection.exec("BEGIN IMMEDIATE");
    try {
      const result = apply();
      connection.exec("COMMIT");
      return result;
    } catch (error) {
      connection.exec("ROLLBACK");
      throw error;
    }
  }

  const pending = (topic: string) => mergeOf.get(topic, topic) !== undefined;
  const withdraw = ({ source, input }: z.infer<typeof Transfer>) => options.send({ type: "input.withdraw", conversation: source, input });
  const gates = (force = false) => {
    const pending = listMerges.all().map((row) => {
      const { id, source, destination } = Merge.parse(row);
      return { merge: id, source, destination };
    });
    const merged = listAliases.all().map((row) => Alias.parse(row));
    if (force || pending.length > 0 || merged.length > 0) {
      options.send({ type: "topic.gates", pending, merged });
    }
  };

  const mergePair = ({ source, destination }: Merge, now: number) => {
    saveMergeHistory.run(destination, source);
    beginSequences.run(source, destination);
    mergeEntries.run(source, destination, destination);
    mergeTurns.run(destination, source);
    mergeCommands.run(destination, source);
    const tickets = mergeTickets.all(destination, source);
    discardVersions.run(source, destination);
    mergeSource.run(destination, now, now, source);
    mergeDestination.run(now, source, destination);
    return tickets;
  };

  const undoPair = ({ source, destination }: Merge, now: number) => {
    restoreEntries.run(source, source, destination);
    restoreTurns.run(source, destination, source);
    restoreCommands.run(source, destination, source);
    const tickets = restoreTickets.all(source, destination, source);
    discardVersions.run(source, destination);
    forgetSessions.run(source);
    forgetSessions.run(destination);
    restoreSource.run(now, source);
    touchTopic.run(now, destination);
    deleteMergeHistory.run(source);
    return tickets;
  };

  const mergeGroup = (id: string) => selectMerge.all(id).map((row) => Merge.parse(row));

  const affectedTopics = (merges: readonly Merge[]) => [...new Set(merges.flatMap(({ source, destination }) => [source, destination]))];

  const finishMerge = (first: Merge, merges: readonly Merge[]) => {
    const now = clock.now();
    const { id, destination, operation } = first;
    const topics = affectedTopics(merges);
    const undo = operation === "undo";
    const ticketIds = transaction(() => {
      const tickets = merges.flatMap((merge) => (undo ? undoPair : mergePair)(merge, now));
      deleteMerge.run(id);
      changeHistory(topics);
      return tickets.map((row) => z.number().parse(row["id"]));
    });
    acknowledgements.delete(id);
    gates(undo);
    topics.forEach(options.announce);
    options.ticketsChanged(ticketIds);
    options.historyChanged(topics);
    if (undo) topics.forEach(options.deliverTopic);
    else options.deliverTopic(destination);
  };

  const finishOfflineMerges = () => {
    if (options.ready()) {
      return;
    }
    for (const row of mergeIds.all()) {
      const merges = mergeGroup(Id.parse(row).id);
      const first = merges[0];
      if (first !== undefined && affectedTopics(merges).every((id) => running.get(id) === undefined && queued.get(id) === undefined)) {
        finishMerge(first, merges);
      }
    }
  };

  const queueMerge = (sources: readonly string[], destination: string, operation: Merge["operation"]) => {
    const id = randomUUID();
    transaction(() => sources.forEach((source) => saveMerge.run(id, source, destination, operation)));
    sources.forEach(options.announce);
    options.announce(destination);
    gates();
    finishOfflineMerges();
  };

  const mergeGuard = (id: string, topic: Conversation | undefined): string | undefined => {
    if (topic === undefined) return "not found";
    if (topic.mergedInto !== undefined) return "already merged";
    if (topic.system || topic.machine) return "system topic";
    if (topic.needsRepository === true) return "repository unresolved";
    if (pending(id)) return "merge pending";
    if (running.get(id) !== undefined) return "turn running";
    if (queued.get(id) !== undefined) return "untaken entries";
    return undefined;
  };

  const mergeForBrain = (current: string, destination: string, sources: readonly string[]) => {
    const target = options.topic(destination);
    const targetProblem = mergeGuard(destination, target);
    if (target === undefined || targetProblem !== undefined) {
      return sources.map((topic) => ({ topic, result: `destination ${targetProblem ?? "not found"}` }));
    }
    const accepted = new Set<string>();
    const results = sources.map((topic) => {
      const result = () => {
        if (topic === current) return "current topic";
        if (topic === destination) return "destination topic";
        if (accepted.has(topic)) return "duplicate source";
        const source = options.topic(topic);
        const problem = mergeGuard(topic, source);
        if (problem !== undefined) return problem;
        if (source?.repository?.toLowerCase() !== target.repository?.toLowerCase()) return "different repository";
        if (foreignOpenTicket.get(topic, target.repository, ...openTicketStates) !== undefined) return "open ticket in a different repository";
        accepted.add(topic);
        return "merge queued";
      };
      return { topic, result: result() };
    });
    if (accepted.size > 0) queueMerge([...accepted], destination, "merge");
    return results;
  };

  const archive = (id: string) => {
    options.saveSummary(id);
    return archiveTopic.run(clock.now(), id).changes > 0;
  };

  const archiveMovedSource = (id: string) => emptyMoveSource.get(id, ...openTicketStates) !== undefined && archive(id);

  const move = (
    id: string, destinationId: TopicMove["destination"],
    { expectedSource, title, byBrain = false, crossProject }: {
      expectedSource?: string | undefined; title?: string; byBrain?: boolean; crossProject?: MoveNoticeTarget | undefined;
    } = {},
  ): TopicEdit<string> => {
    const row = selectOwner.get(id);
    const destination = destinationId === null ? null : resolve(destinationId);
    if (row === undefined || destination === undefined) {
      return missing;
    }
    const owner = Movable.parse(row);
    const source = owner.conversation_id;
    if (options.topic(source)?.machine || (destination && options.topic(destination)?.machine)) return conflict;
    if (source === destination) {
      return success(destination);
    }
    if (expectedSource !== undefined && resolve(expectedSource) !== source) {
      return conflict;
    }
    const now = clock.now();
    const moved = transaction(() => {
      const { target, repositoryCap } = destination === null ? options.createMoveDestination(id, now, title) : { target: destination };
      saveTransfer.run(id, source, owner.delivery_id ?? id, Number(owner.turn_id !== null));
      if (byBrain) correctBrainRouting.run(target, now, Number(repositoryCap === true), id);
      else correctRouting.run(target, now, id);
      moveEntry.run(target, target, randomUUID(), Number(byBrain), id);
      const notice = crossProject && options.writeMoveNotice(source, crossProject);
      if (owner.turn_id !== null) {
        revoke.run(owner.turn_id, source);
        if (clearSummary.run(owner.turn_id).changes > 0) {
          options.saveSummary(source);
        }
      }
      activate.run(now, now, target);
      changeHistory([source, target]);
      return { target, transfer: Transfer.parse(transferOf.get(id)), archived: archiveMovedSource(source), notice };
    });
    if (moved.archived) {
      options.announce(source);
    }
    options.announce(moved.target);
    options.historyChanged([source, moved.target]);
    if (moved.notice !== undefined) options.announceEntry(moved.notice);
    withdraw(moved.transfer);
    options.deliverTopic(source);
    return success(moved.target);
  };

  const archiveAndAnnounce = (id: string) => {
    const changed = transaction(() => archive(id));
    if (changed) {
      options.announce(id);
    }
  };
  const archiveIdle = () => archiveCandidates.all(clock.now() - options.archiveMilliseconds).map((row) => Id.parse(row).id).forEach(archiveAndAnnounce);
  const timer = setInterval(archiveIdle, Math.min(options.archiveMilliseconds, 60_000));
  timer.unref();

  return {
    resolve,
    pending,
    archiveIdle,
    archiveAfterTurn: (id: string) => {
      if (transferFrom.get(id) !== undefined) {
        archiveMovedSource(id);
      }
    },
    revision: () => z.number().parse(selectRevision.get()?.["revision"]),
    close: () => clearInterval(timer),
    blocked: (conversation: string, seq: number) => pending(conversation) || blockedByTransfer.get(conversation, seq) !== undefined,
    sync: () => {
      acknowledgements.clear();
      gates(true);
      for (const row of listTransfers.all()) {
        withdraw(Transfer.parse(row));
      }
    },
    finishOfflineMerges,
    mergeForBrain,
    mergedSources: (id: string) => undoableSources.all(id).map((row) => MergeSource.parse(row)),
    move: (id: string, destination: TopicMove["destination"], expectedSource?: string) => move(id, destination, { expectedSource }),
    withdrawing: (source: string, turn: string, input: string) => {
      if (findTransfer.get(source, input) !== undefined) {
        revoke.run(turn, source);
        markSessionReset.run(source, input);
      }
    },
    withdrawn: (source: string, input: string) => {
      const transfer = transaction(() => {
        const row = releaseTransfer.get(source, input);
        if (row === undefined) {
          return undefined;
        }
        const found = Transfer.parse(row);
        if (found.reset_session === 1) {
          forgetSessions.run(found.source);
        }
        return found;
      });
      if (transfer !== undefined) {
        const target = entryTopic.get(transfer.entry);
        if (target !== undefined) {
          options.deliverTopic(z.string().parse(target["conversation_id"]));
        }
      }
    },
    handover: (source: string, turn: string, destination: HandoverDestination, message?: string, ownerRequested = false): TopicEdit<string> => {
      const targetId = typeof destination === "string" ? resolve(destination) : undefined;
      if (targetId === source) {
        return conflict;
      }
      const latest = selectInput.get(turn, source, null, null);
      const input = message === undefined || message === latest?.id ? latest : selectInput.get(turn, source, message, message);
      if (input === undefined) {
        return conflict;
      }
      const { id, handed_over } = HandoverInput.parse(input);
      const target = targetId === undefined ? undefined : options.topic(targetId);
      const from = options.topic(source)?.repository;
      const crossProject = from != null && target?.repository != null && from.toLowerCase() !== target.repository.toLowerCase()
        ? { id: target.id, title: target.title, repository: target.repository } : undefined;
      const latestCrossProject = crossProject !== undefined && id === latest?.id;
      if (handed_over === 1 || (!ownerRequested && !latestCrossProject && !options.isRouted(id))) {
        return conflict;
      }
      const moved = typeof destination === "string" ? move(id, destination, { byBrain: true, crossProject })
        : move(id, null, { byBrain: true, title: destination.title });
      return moved.ok ? success(id) : moved;
    },
    rename: (id: string, title: string): TopicEdit<string> => {
      const topic = resolve(id);
      if (topic === undefined) {
        return missing;
      }
      if (options.topic(topic)?.machine) return conflict;
      renameTopic.run(title, clock.now(), topic);
      options.announce(topic);
      return success(topic);
    },
    archive: (id: string): TopicEdit<string> => {
      const topic = resolve(id);
      if (topic === undefined) {
        return missing;
      }
      if (options.topic(topic)?.machine) return conflict;
      archiveAndAnnounce(topic);
      return success(topic);
    },
    archiveForBrain: (id: string, current: string): string => {
      const topic = options.topic(id);
      if (topic === undefined) return "not found";
      if (topic.mergedInto !== undefined) return "merged";
      if (topic.system || topic.machine) return "system topic";
      if (id === current) return "current topic";
      if (topic.topicState === "archived") return "already archived";
      if (pending(id)) return "merge pending";
      if (running.get(id) !== undefined) return "turn running";
      if (queued.get(id) !== undefined) return "untaken entries";
      archiveAndAnnounce(id);
      return "archived";
    },
    merge: (sourceId: string, destinationId: string): TopicEdit<string> => {
      const source = resolve(sourceId);
      const destination = resolve(destinationId);
      if (source === undefined || destination === undefined) {
        return missing;
      }
      if (source === destination) {
        return sourceId === source ? conflict : success(destination);
      }
      if (options.topic(source)?.system || options.topic(source)?.machine || options.topic(destination)?.machine || pending(source) || pending(destination)) {
        return conflict;
      }
      queueMerge([source], destination, "merge");
      return success(destination);
    },
    undoMerge: (source: string, destination: string): TopicEdit<string> => {
      const from = options.topic(source);
      const target = options.topic(destination);
      if (from === undefined || target === undefined) return missing;
      if (from.mergedInto !== destination || target.mergedInto !== undefined || undoable.get(source, destination) === undefined
        || pending(source) || pending(destination)) return conflict;
      queueMerge([source], destination, "undo");
      return success(source);
    },
    paused: (id: string, topic: string) => {
      const merges = mergeGroup(id);
      const first = merges[0];
      const topics = affectedTopics(merges);
      if (first === undefined || !topics.includes(topic) || running.get(topic) !== undefined) {
        return;
      }
      const ready = acknowledgements.get(id) ?? new Set<string>();
      ready.add(topic);
      acknowledgements.set(id, ready);
      if (topics.every((topic) => ready.has(topic))) {
        finishMerge(first, merges);
      }
    },
  };
}
