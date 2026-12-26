import { text } from "@super-agent2/catalog";
import { checkFlowDefinition, type FlowPeers, largestMessageBytes } from "@super-agent2/protocol";
import type { Clock } from "./clock.js";
import { holdsCredential } from "./credentials.js";
import type { HubDatabase } from "./database.js";
import { FlowRefused, type Flows } from "./flows.js";
import type { PeerOutcome, PeerPayload, PeerQueue, PeerSource } from "./peer-exchange.js";

type FlowPayload = Extract<PeerPayload, { kind: "flow-copy" | "flow-unlink" | "flow-pull" }>;

function containsCredential(value: unknown, secrets: readonly string[]): boolean {
  if (typeof value === "string") return holdsCredential(value, secrets);
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(([key, item]) =>
    (typeof item === "string" && holdsCredential(`${key}=${item}`, secrets)) || containsCredential(item, secrets));
}

export function createPeerFlows(database: HubDatabase, clock: Clock, flows: Flows, queue: PeerQueue | undefined,
  targets: () => readonly PeerSource[], secrets: () => readonly string[]) {
  const db = database.connection;
  const linkOf = db.prepare("SELECT * FROM flow_sync WHERE flow = ?");
  const insert = db.prepare("INSERT INTO flow_sync (flow, target, peer_name, received_copy, state, generation) VALUES (?, ?, ?, ?, 'on', ?)");
  const live = db.prepare("SELECT s.* FROM flow_sync s JOIN flows f ON f.id = s.flow WHERE s.state = 'on' AND s.target = ? AND f.deleted = 0");
  const exists = db.prepare("SELECT deleted FROM flows WHERE id = ?");
  const setState = db.prepare("UPDATE flow_sync SET state = ?, generation = ? WHERE flow = ?");
  const received = db.prepare("UPDATE flow_sync SET seen = ?, peer_seen = ?, applied = ?, synced_at = ?, refusal = CASE WHEN ? THEN NULL ELSE refusal END WHERE flow = ?");
  const delivered = db.prepare("UPDATE flow_sync SET synced_at = ?, refusal = NULL WHERE flow = ? AND target = ? AND generation = ? AND state = 'on'");
  const refused = db.prepare("UPDATE flow_sync SET refusal = ? WHERE flow = ? AND target = ? AND generation = ? AND state = 'on'");
  const firstUnlink = db.prepare(`INSERT INTO peer_flow_unlinks (source, flow, generation) VALUES (?, ?, ?)
    ON CONFLICT (source, flow) DO UPDATE SET generation = max(generation, excluded.generation)`);
  const withdrawn = db.prepare("SELECT 1 FROM peer_flow_unlinks WHERE source = ? AND flow = ? AND generation >= ?");
  const cancel = db.prepare("DELETE FROM peer_outbox WHERE target = ? AND item = ?");
  const peers = (): FlowPeers => targets().map(({ id, name }) => ({ name, status: queue?.status(id) ?? "offline" }));
  const atomic = <T>(work: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };

  const send = (target: string) => {
    let blocked = 0;
    for (const row of live.all(target)) {
      const flow = String(row.flow);
      const current = flows.confirmed(flow);
      const detail = flows.get(flow);
      if (!current || current.revision === row.applied || !detail || detail.revisions.some((item) => item.conflict && item.state === "pending")) continue;
      const project = detail.project;
      const payload = { kind: "flow-copy", flow, revision: current.revision, seen: Number(row.seen),
        generation: Number(row.generation), definition: current.definition, project } as const;
      const encoded = JSON.stringify(payload);
      if (containsCredential(payload.definition, secrets()) || Buffer.byteLength(encoded) > largestMessageBytes) {
        cancel.run(target, `flow:${flow}`);
        blocked++;
      } else queue?.enqueue(payload, target);
    }
    return blocked;
  };

  const unlink = (flow: string) => {
    const row = linkOf.get(flow);
    if (!row || row.state !== "on") return;
    const generation = Number(row.generation);
    setState.run("off", generation, flow);
    cancel.run(String(row.target), `flow:${flow}`);
    queue?.enqueue({ kind: "flow-unlink", flow, generation }, String(row.target));
  };

  const receive = (source: PeerSource, payload: FlowPayload): PeerOutcome => {
    if (payload.kind === "flow-pull") {
      send(source.id);
      return;
    }
    const { flow, generation } = payload;
    const row = linkOf.get(flow);
    if (row && (row.target !== source.id || Number(row.generation) > generation)) {
      if (payload.kind === "flow-unlink") return;
      return { refused: text(row.target !== source.id ? "flows.sync.refused.otherPeer" : "flows.sync.refused.restarted") };
    }
    if (payload.kind === "flow-unlink") {
      if (!row) {
        if (!exists.get(flow)) firstUnlink.run(source.id, flow, generation);
        return;
      }
      cancel.run(source.id, `flow:${flow}`);
      setState.run(row.state === "off" ? "off" : "peer-off", generation, flow);
      return () => flows.announce(flow);
    }
    if (!row && withdrawn.get(source.id, flow, generation)) return { refused: text("flows.sync.refused.off") };
    if (row?.state === "off" || (row?.state === "peer-off" && row.generation === generation)) {
      queue?.enqueue({ kind: "flow-unlink", flow, generation }, source.id);
      return { refused: text("flows.sync.refused.off") };
    }
    const existing = exists.get(flow);
    if (existing?.deleted === 1) return { refused: text("flows.sync.refused.deleted") };
    if (existing && !row) return { refused: text("flows.sync.refused.unlinked") };
    const detail = flows.get(flow);
    if (detail && (detail.project ?? "").toLowerCase() !== (payload.project ?? "").toLowerCase()) {
      return { refused: text("flows.sync.refused.project", { project: detail.project ?? text("flows.sync.refused.noProject") }) };
    }
    const checked = checkFlowDefinition(payload.definition, { runnable: true });
    if (!checked.ok) return { refused: text("flows.sync.refused.invalid", { detail: checked.problems.map((problem) => problem.message).slice(0, 3).join("; ") }) };
    if (containsCredential(payload.definition, secrets())) return { refused: text("flows.sync.refused.credential") };
    if (row) setState.run("on", generation, flow);
    if (row && (Number(row.seen) > payload.revision || (row.seen === payload.revision && Number(row.peer_seen) >= payload.seen))) return () => flows.announce(flow);
    const current = detail?.confirmedRevision;
    const conflict = !!detail && (detail.revisions.some((item) => item.state === "pending" && item.origin !== "peer")
      || (current != null && current > payload.seen && current !== row?.applied));
    const revision = flows.receiveCopy(flow, payload.project, payload.definition, source.name, conflict);
    const applied = !conflict || revision === current ? revision : row?.applied ?? null;
    if (!row) insert.run(flow, source.id, source.name, 1, generation);
    cancel.run(source.id, `flow:${flow}`);
    received.run(payload.revision, payload.seen, applied, clock.now(), conflict ? 0 : 1, flow);
    return () => flows.announce(flow);
  };

  return {
    peers, receive, unlink,
    set: (flow: string, enabled: boolean, peer?: string) => {
      if (!flows.get(flow)) throw new FlowRefused("This flow does not exist.", "not_found");
      atomic(() => {
        if (!enabled) return unlink(flow);
        const row = linkOf.get(flow);
        const choices = targets();
        const name = peer ?? (choices.length === 1 ? choices[0]?.name : undefined);
        const target = choices.find((item) => row ? item.id === row.target : item.name === name);
        if (!target) throw new FlowRefused("Choose a paired installation for this flow.", "conflict");
        if (!row) insert.run(flow, target.id, target.name, 0, 1);
        else if (row.state !== "on") {
          setState.run("on", Number(row.generation) + 1, flow);
          db.prepare("UPDATE flow_sync SET applied = NULL, refusal = NULL WHERE flow = ?").run(flow);
        }
      });
      flows.announce(flow);
      return flows.get(flow)!;
    },
    sync: (peer?: string) => atomic(() => {
      const paired = targets();
      if (!paired.length) throw new FlowRefused("There is no paired installation.", "conflict");
      const name = peer ?? (paired.length === 1 ? paired[0]?.name : undefined);
      const target = paired.find((item) => item.name === name);
      if (!target) throw new FlowRefused("Choose a paired installation to sync.", "conflict");
      const blocked = send(target.id);
      queue?.enqueue({ kind: "flow-pull" }, target.id);
      return { peers: peers(), blocked };
    }),
    delivered: (target: string, payload: PeerPayload) => {
      if (payload.kind !== "flow-copy") return;
      const changed = delivered.run(clock.now(), payload.flow, target, payload.generation).changes;
      return changed ? () => flows.announce(payload.flow) : undefined;
    },
    refused: (target: string, payload: PeerPayload, reason: string) => {
      if (payload.kind !== "flow-copy") return;
      const changed = refused.run(reason, payload.flow, target, payload.generation).changes;
      return changed ? () => flows.announce(payload.flow) : undefined;
    },
  };
}

export type PeerFlows = ReturnType<typeof createPeerFlows>;
