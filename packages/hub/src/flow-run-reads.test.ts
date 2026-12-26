import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import type { FlowDefinition, FlowTrigger, WorkEvent } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "./database.js";
import { flowWorkEvents } from "./flow-runs.js";
import type { Hub } from "./hub.js";
import { migrations } from "./migrations.js";
import { keySet, signingKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { startTestHub } from "./testing/http.js";

let dataDir: string;
let clock: TestClock;
let hub: Hub | undefined;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-flow-run-reads-"));
  clock = new TestClock();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await hub?.close();
  hub = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

function definition(title: string, trigger: FlowTrigger): FlowDefinition {
  return {
    title,
    graph: {
      nodes: [
        { id: "when", kind: "trigger", title: "When", trigger },
        { id: "work", kind: "agent", title: "Work", prompt: "Work.", inputs: [], outputs: [] },
      ],
      edges: [],
    },
  };
}

// Every statement that runs against the work events, with the indexes SQLite searches them by.
function watchWorkEventReads(running: Hub): () => string[] {
  const all = vi.spyOn(StatementSync.prototype, "all");
  const get = vi.spyOn(StatementSync.prototype, "get");
  return () => {
    const statements = [...all.mock.contexts, ...get.mock.contexts].map((statement) => (statement as StatementSync).sourceSQL);
    const searches = [...new Set(statements.filter((sql) => sql.includes("ticket_work_events")))].flatMap((sql) => {
      const parameters = Array.from({ length: sql.split("?").length - 1 }, () => 1);
      return running.database.connection.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...parameters)
        .map((step) => String(step["detail"])).filter((detail) => detail.includes("ticket_work_events"));
    });
    all.mockClear();
    get.mockClear();
    return searches;
  };
}

describe("flow run reads", () => {
  it("lists runs from their flow events alone, and an idle completion pass reads none", async () => {
    const key = await signingKey("key-1");
    hub = await startTestHub({ config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock, workTicker: () => () => undefined, scheduleTicker: () => () => undefined });
    const running = hub;
    expect(running.localProjects.create({ slug: "rhino", name: "Rhino", path: join(dataDir, "rhino") }).ok).toBe(true);
    const confirmed = (title: string, trigger: FlowTrigger) => {
      const flow = running.flows.create("local:rhino", definition(title, trigger));
      running.flows.confirm(flow.id, 1);
      return flow.id;
    };
    const source = confirmed("Survey", { type: "cron", cron: "0 9 * * *" });
    const follower = confirmed("Report", { type: "flow", flow: source, on: "success" });
    const run = running.flowRuns.start(source, {});
    const insert = running.database.connection.prepare("INSERT INTO ticket_work_events (ticket_id, attempt, seq, at, event) VALUES (?, 1, ?, ?, ?)");
    const events: WorkEvent[] = [
      { kind: "text", block: "1", delta: "Working." },
      { kind: "flow.node", node: "work", state: "running" },
      { kind: "text", block: "2", delta: "Still working." },
      { kind: "flow.node", node: "work", state: "done", note: "Surveyed." },
      { kind: "delivered", text: "Done.", files: [], report: { en: "Done.", zh: "完成。" } },
    ];
    events.forEach((event, index) => insert.run(run.id, index + 1, clock.now(), JSON.stringify(event)));
    running.tickets.change((writes) => writes.move(run.id, "working"));
    running.tickets.change((writes) => writes.move(run.id, "delivered"));
    running.flowTriggers.tick();
    expect(running.flowRuns.list(follower)).toHaveLength(1);

    const reads = watchWorkEventReads(running);
    expect(running.flowRuns.list(source)).toMatchObject([{ ticket: run.id, nodes: { work: "done" }, notes: { work: "Surveyed." } }]);
    const listed = reads();
    expect(listed).not.toEqual([]);
    expect(listed.filter((detail) => !detail.includes("INDEX ticket_work_events_for_flows "))).toEqual([]);
    running.flowTriggers.tick();
    expect(reads()).toEqual([]);
    expect(running.flowRuns.list(follower)).toHaveLength(1);
  });

  it("finds the flow events of runs recorded before their index existed", () => {
    const prior = openDatabase({ dataDir, clock, migrations: migrations.filter(({ version }) => version < 120) });
    prior.connection.exec(`PRAGMA foreign_keys = OFF;
      INSERT INTO ticket_work_events (ticket_id, attempt, seq, at, event) VALUES
        (1, 1, 1, 0, '{"kind":"text","delta":"a"}'),
        (1, 1, 2, 0, '{"kind":"flow.node","node":"work","state":"done"}'),
        (1, 1, 3, 0, '{"kind":"tool.started"}');`);
    prior.close();
    const upgraded = openDatabase({ dataDir, clock, migrations });
    try {
      expect(upgraded.connection.prepare(`SELECT seq ${flowWorkEvents} ORDER BY attempt, seq`).all(1).map((row) => row["seq"])).toEqual([2]);
    } finally {
      upgraded.close();
    }
  });
});
