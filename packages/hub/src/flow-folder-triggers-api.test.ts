import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FlowDefinition, type FlowNode, type FlowTrigger, type FlowWatch, type HubToRunner, type MachineReport, protocolVersion, startingEngineTable } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hub } from "./hub.js";
import { keySet, signingKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { startTestHub } from "./testing/http.js";

let dataDir: string;
let clock: TestClock;
let hub: Hub;

const mac: MachineReport = {
  hostname: "mac", platform: "darwin", arch: "arm64", release: "1", user: "owner", slots: { total: 2, free: 2 },
  programs: [{ id: "codex", installed: true, path: "codex", version: "1", models: [{ id: startingEngineTable.codex.standard.model, efforts: [startingEngineTable.codex.standard.effort] }], source: "program", problem: null }],
  allowances: [],
};

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-flow-folder-triggers-"));
  clock = new TestClock();
  hub = await startTestHub({
    config: testConfig(dataDir), keySource: staticKeySource(keySet(await signingKey("key-1"))), clock,
    workTicker: () => () => undefined, scheduleTicker: () => () => undefined,
  });
  expect(hub.localProjects.create({ slug: "rhino", name: "Rhino", path: join(dataDir, "rhino") }).ok).toBe(true);
});

afterEach(async () => {
  await hub?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function definition(title: string, trigger: FlowTrigger, outputs: FlowNode[] = []): FlowDefinition {
  const port = trigger.type === "folder" ? { name: "item", kind: "folder" as const } : { name: "run", kind: "json" as const };
  return {
    title,
    graph: {
      nodes: [
        { id: "when", kind: "trigger", title: "When", trigger, outputs: [port, ...(trigger.type === "flow" ? [{ name: "plans", kind: "file" as const }, { name: "note", kind: "text" as const }] : [])] },
        { id: "work", kind: "agent", title: "Work", prompt: "Work.", inputs: [{ ...port, required: false }], outputs: [] },
        ...outputs,
      ],
      edges: [{ from: { node: "when", port: port.name }, to: { node: "work", port: port.name } }],
    },
  };
}

function confirmed(title: string, trigger: FlowTrigger, outputs: FlowNode[] = [], project = "local:rhino"): string {
  const flow = hub.flows.create(project, definition(title, trigger, outputs));
  hub.flows.confirm(flow.id, 1);
  return flow.id;
}

function connectRunner() {
  hub.machines.add({ name: "mac", accessClientId: "mac.access" });
  const sent: HubToRunner[] = [];
  const runner = hub.runners.attach(hub.machines.get("mac")!, { send: (message) => void sent.push(message), close: () => undefined });
  runner.receive({ type: "hello", protocol: protocolVersion, machine: { ...mac, localProjects: [{ id: "local:rhino", path: join(dataDir, "rhino"), reachable: true }] }, works: [] });
  const watches = () => sent.filter((message): message is Extract<HubToRunner, { type: "flow.watches" }> => message.type === "flow.watches").at(-1)?.watches ?? [];
  const arrive = (watch: FlowWatch, item: string, key = watch.key) => runner.receive({ type: "flow.arrival", key, flow: watch.flow, node: watch.node, item });
  return { watches, arrive };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const end = (ticket: number, state: "delivered" | "stopped", text: string | null = null) => {
  if (hub.tickets.get(ticket)?.state !== "working") hub.tickets.change((writes) => writes.move(ticket, "working"));
  if (state === "delivered") {
    hub.database.connection.prepare("INSERT INTO ticket_work_events (ticket_id, attempt, seq, at, event) VALUES (?, 1, 1, ?, ?)")
      .run(ticket, clock.now(), JSON.stringify({ kind: "delivered", text, files: [], report: { en: "Done.", zh: "完成。" } }));
  }
  hub.tickets.change((writes) => writes.move(ticket, state));
};
const folder = { type: "folder", path: "inputs", pattern: "????-??-??_*", items: "folders" } as const;

describe("folder triggers", () => {
  it("skips a broken completion and still processes the next completed run", () => {
    const source = confirmed("Source", { type: "manual" });
    const target = confirmed("Target", { type: "flow", flow: source, on: "end" });
    const first = hub.flowRuns.start(source, {});
    end(first.id, "stopped");
    clock.advance(1);
    const second = hub.flowRuns.start(source, {});
    end(second.id, "stopped");
    const outcome = vi.spyOn(hub.flowRuns, "outcome").mockImplementationOnce(() => { throw new Error("Broken completion"); });
    hub.flowTriggers.tick();
    expect(hub.flowRuns.list(target)).toHaveLength(1);
    hub.flowTriggers.tick();
    expect(outcome.mock.calls).toEqual([[first.id], [second.id]]);
    expect(hub.conversations.entries(hub.flows.topicOf(target)).filter((entry) => entry.kind === "notice" && entry.text.includes("Broken completion"))).toHaveLength(1);
  });

  it("reopens an archived topic and starts one folder-triggered run per item, one after another", async () => {
    const { watches, arrive } = connectRunner();
    const flow = confirmed("Drawings", folder);
    const topic = hub.flows.topicOf(flow);
    expect(hub.conversations.archive(topic).ok).toBe(true);
    expect(hub.conversations.get(topic)?.topicState).toBe("archived");
    await settle();
    const [watch] = watches();
    expect(watch).toMatchObject({ flow, node: "when", project: "local:rhino", root: join(dataDir, "rhino"), path: "inputs", pattern: "????-??-??_*", items: "folders" });
    expect(hub.flows.get(flow)?.triggers).toEqual([{ node: "when", trigger: folder, state: "active", nextAt: null }]);

    arrive(watch!, "inputs/2026-11-29_drawings");
    arrive(watch!, "inputs/2026-11-29_drawings");
    await settle();
    const first = hub.flowRuns.list(flow);
    expect(first).toHaveLength(1);
    expect(hub.tickets.get(first[0]!.ticket)?.conversation).toBe(topic);
    expect(hub.conversations.get(topic)?.topicState).toBe("active");
    expect(hub.flowRuns.plan(first[0]!.ticket)?.inputs).toEqual({ when: JSON.stringify({ item: { path: "inputs/2026-11-29_drawings" } }) });

    arrive(watch!, "inputs/2026-11-30_photos");
    await settle();
    hub.flowTriggers.tick();
    expect(hub.flowRuns.list(flow)).toHaveLength(1);
    end(first[0]!.ticket, "delivered");
    hub.flowTriggers.tick();
    const second = hub.flowRuns.list(flow);
    expect(second).toHaveLength(2);
    expect(hub.flowRuns.plan(second[0]!.ticket)?.inputs).toEqual({ when: JSON.stringify({ item: { path: "inputs/2026-11-30_photos" } }) });
    arrive(watch!, "inputs/2026-12-01_more", "stale");
    await settle();
    hub.flowTriggers.tick();
    expect(hub.flowRuns.list(flow)).toHaveLength(2);
  });

  it("starts nothing while paused, not even on resume, and stops watching a deleted flow", async () => {
    const { watches, arrive } = connectRunner();
    const flow = confirmed("Drawings", folder);
    await settle();
    const [watch] = watches();
    hub.flowAction(flow, "pause");
    await settle();
    expect(watches()).toEqual([]);
    arrive(watch!, "inputs/2026-11-29_drawings");
    hub.flowAction(flow, "resume");
    await settle();
    hub.flowTriggers.tick();
    expect(hub.flowRuns.list(flow)).toEqual([]);
    expect(watches()).toEqual([watch]);
    hub.flowAction(flow, "delete");
    await settle();
    expect(watches()).toEqual([]);
  });

  it("refuses a folder trigger outside a local project and a flow trigger that follows itself", () => {
    hub.repositories.link("novan-xu/garden", "novan-xu");
    const repository = hub.flows.create("novan-xu/garden", definition("Drawings", folder));
    expect(() => hub.flows.confirm(repository.id, 1)).toThrow(/only a local project has/);
    const itself = hub.flows.create("local:rhino", definition("Loop", { type: "flow", flow: "00000000-0000-4000-8000-000000000001", on: "success" }));
    expect(() => hub.flows.confirm(itself.id, 1)).toThrow(/another flow that exists/);
  });
});

describe("flow completion triggers", () => {
  const plans: FlowNode = { id: "plans", kind: "output", title: "Plans", destination: { type: "project-path", path: "deliverables/plans.pdf" }, inputs: [{ name: "plans", kind: "file", required: false }] };

  it("starts the following flow after the source succeeds and gives it the source's outputs", () => {
    const source = confirmed("Survey", { type: "cron", cron: "0 9 * * *" }, [plans]);
    const follower = confirmed("Report", { type: "flow", flow: source, on: "success" });
    const before = hub.flowRuns.start(source, {});
    end(before.id, "stopped");
    hub.flowTriggers.tick();
    expect(hub.flowRuns.list(follower)).toEqual([]);

    const run = hub.flowRuns.start(source, {});
    hub.flowTriggers.tick();
    expect(hub.flowRuns.list(follower)).toEqual([]);
    end(run.id, "delivered", "Surveyed three rooms.");
    hub.flowTriggers.tick();
    const started = hub.flowRuns.list(follower);
    expect(started).toHaveLength(1);
    const reference = hub.flowRuns.run(run.id)!.reference;
    expect(JSON.parse(hub.flowRuns.plan(started[0]!.ticket)!.inputs["when"]!)).toEqual({
      run: { json: { run: reference, state: "delivered", outputs: { plans: "deliverables/plans.pdf" } } },
      plans: { path: "deliverables/plans.pdf" },
      note: { text: "Surveyed three rooms." },
    });
    hub.flowTriggers.tick();
    expect(hub.flowRuns.list(follower)).toHaveLength(1);
  });

  it("follows any end when asked, and a paused follower does not start", () => {
    const source = confirmed("Survey", { type: "cron", cron: "0 9 * * *" });
    const follower = confirmed("Tidy", { type: "flow", flow: source, on: "end" });
    hub.flowAction(follower, "pause");
    const first = hub.flowRuns.start(source, {});
    end(first.id, "stopped");
    hub.flowTriggers.tick();
    expect(hub.flowRuns.list(follower)).toEqual([]);
    hub.flowAction(follower, "resume");
    const second = hub.flowRuns.start(source, {});
    end(second.id, "stopped");
    hub.flowTriggers.tick();
    expect(hub.flowRuns.list(follower)).toHaveLength(1);
  });
});
