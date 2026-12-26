import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FlowDefinition, type FlowTrigger, type HubToRunner, type MachineReport, protocolVersion, startingEngineTable } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FlowRefused } from "./flows.js";
import type { Hub } from "./hub.js";
import { projectWatchPath } from "./local-projects.js";
import { keySet, signingKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { startTestHub } from "./testing/http.js";

let dataDir: string;
let clock: TestClock;
let hub: Hub;

const declared = {
  workstreams: [{ id: "eps", name: "EPS drawings", path: "01_EPS drawings" }, { id: "stn", name: "Stone", path: "02_STN" }],
  sources: [{ name: "shop-dwgs", kind: "folder" as const, path: "../Shop DWGs" }, { name: "wireframe", kind: "file" as const, path: "../MET - Wireframe.3dm" }],
};

const report: MachineReport = {
  hostname: "mac", platform: "darwin", arch: "arm64", release: "1", user: "owner", slots: { total: 2, free: 2 },
  programs: [{ id: "codex", installed: true, path: "codex", version: "1", models: [{ id: startingEngineTable.codex.standard.model, efforts: [startingEngineTable.codex.standard.effort] }], source: "program", problem: null }],
  allowances: [],
};

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-flow-workstreams-"));
  clock = new TestClock();
  hub = await startTestHub({
    config: testConfig(dataDir), keySource: staticKeySource(keySet(await signingKey("key-1"))), clock,
    workTicker: () => () => undefined, scheduleTicker: () => () => undefined,
  });
  expect(hub.localProjects.create({ slug: "met", name: "MET", path: join(dataDir, "met") }).ok).toBe(true);
});

afterEach(async () => {
  await hub?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function connectRunner() {
  hub.machines.add({ name: "mac", accessClientId: "mac.access" });
  const sent: HubToRunner[] = [];
  const runner = hub.runners.attach(hub.machines.get("mac")!, { send: (message) => void sent.push(message), close: () => undefined });
  runner.receive({ type: "hello", protocol: protocolVersion, machine: { ...report, localProjects: [{ id: "local:met", path: join(dataDir, "met"), reachable: true, declared }], localProjectChanges: true }, works: [] });
  const watches = () => sent.filter((message): message is Extract<HubToRunner, { type: "flow.watches" }> => message.type === "flow.watches").at(-1)?.watches ?? [];
  return { runner, watches };
}

function flow(trigger: FlowTrigger, workstream?: string, extra: FlowDefinition["graph"]["nodes"] = []): FlowDefinition {
  return {
    title: "Check new drawings",
    ...(workstream === undefined ? {} : { workstream }),
    graph: {
      nodes: [
        { id: "when", kind: "trigger", title: "When", trigger, outputs: [{ name: "item", kind: "file" }] },
        { id: "work", kind: "agent", title: "Work", prompt: "Check it.", inputs: [{ name: "item", kind: "file", required: false }], outputs: [] },
        ...extra,
      ],
      edges: [{ from: { node: "when", port: "item" }, to: { node: "work", port: "item" } }],
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("flows bound to workstreams", () => {
  it("resolves watched folders inside the workstream, at the project root or in a registered folder source", () => {
    expect(projectWatchPath(declared, "eps", undefined, "inputs")).toBe("01_EPS drawings/inputs");
    expect(projectWatchPath(declared, "eps", undefined, "/inputs")).toBe("inputs");
    expect(projectWatchPath(declared, "project", undefined, "shared")).toBe("shared");
    expect(projectWatchPath(declared, undefined, undefined, "inputs")).toBe("inputs");
    expect(projectWatchPath(declared, "eps", "shop-dwgs", ".")).toBe("../Shop DWGs");
    expect(projectWatchPath(declared, "eps", "shop-dwgs", "sheets")).toBe("../Shop DWGs/sheets");
    expect(projectWatchPath(declared, "eps", "wireframe", ".")).toBeUndefined();
    expect(projectWatchPath(declared, "nope", undefined, "inputs")).toBeUndefined();
    expect(projectWatchPath(undefined, "eps", undefined, "inputs")).toBeUndefined();
  });

  it("starts a run in the flow's workstream when a new drawing arrives in a registered folder source", async () => {
    const { runner, watches } = connectRunner();
    const created = hub.flows.create("local:met", flow({ type: "folder", path: ".", source: "shop-dwgs", pattern: "*.dwg", items: "files" }, "eps"));
    hub.flows.confirm(created.id, 1);
    await settle();
    expect(hub.flows.get(created.id)?.workstream).toBe("eps");
    const watch = watches().find((item) => item.flow === created.id);
    expect(watch).toMatchObject({ project: "local:met", root: join(dataDir, "met"), path: "../Shop DWGs", pattern: "*.dwg", items: "files" });
    runner.receive({ type: "flow.arrival", key: watch!.key, flow: watch!.flow, node: watch!.node, item: "../Shop DWGs/A-102.dwg" });
    await settle();
    hub.flowTriggers.tick();
    await settle();
    const run = hub.flowRuns.list(created.id)[0];
    expect(run).toBeDefined();
    expect(hub.tickets.get(run!.ticket)).toMatchObject({ project: "local:met", workstream: "eps" });
    expect(hub.flowRuns.plan(run!.ticket)?.inputs["when"]).toBe(JSON.stringify({ item: { path: "../Shop DWGs/A-102.dwg" } }));
  });

  it("sends a new list when a declared path changes, and holds a watch whose source is gone", async () => {
    const { runner, watches } = connectRunner();
    const inside = hub.flows.create("local:met", flow({ type: "folder", path: "inputs", pattern: "*", items: "files" }, "eps"));
    hub.flows.confirm(inside.id, 1);
    const outside = hub.flows.create("local:met", flow({ type: "folder", path: ".", source: "shop-dwgs", pattern: "*", items: "files" }, "eps"));
    hub.flows.confirm(outside.id, 1);
    await settle();
    expect(watches().map((watch) => watch.path).sort()).toEqual(["../Shop DWGs", "01_EPS drawings/inputs"]);
    const moved = { workstreams: [{ id: "eps", name: "EPS drawings", path: "03_EPS" }], sources: [] };
    runner.receive({ type: "report", machine: { ...report, localProjects: [{ id: "local:met", path: join(dataDir, "met"), reachable: true, declared: moved }] } });
    expect(watches().map((watch) => watch.path)).toEqual(["03_EPS/inputs"]);
    expect(hub.flowTriggers.unresolved()).toEqual([{ flow: outside.id, node: "when", project: "local:met" }]);
    runner.receive({ type: "report", machine: { ...report, localProjects: [] } });
    expect(watches().map((watch) => watch.path)).toEqual(["03_EPS/inputs"]);
  });

  it("refuses an unknown workstream or source, and a workstream outside a local project", () => {
    connectRunner();
    const refusal = (action: () => unknown): FlowRefused => {
      try {
        action();
      } catch (error) {
        if (error instanceof FlowRefused) return error;
        throw error;
      }
      throw new Error("The flow was accepted.");
    };
    const manual = { type: "manual" } as const;
    expect(refusal(() => hub.flows.create("local:met", flow(manual, "embeds"))).problems).toEqual([expect.objectContaining({ rule: "workstream", message: expect.stringContaining("has no workstream embeds; its workstreams are eps (") })]);
    const port = { name: "item", kind: "file" } as const;
    const writeBack = (name: string) => {
      const definition = flow(manual, undefined, [
        { id: "review", kind: "approval", title: "Review", summary: "Review the update.", inputs: [port], outputs: [port] },
        { id: "replace", kind: "output", title: "Replace", destination: { type: "source-write-back", name }, inputs: [port] },
      ]);
      definition.graph.edges.push({ from: { node: "when", port: "item" }, to: { node: "review", port: "item" } }, { from: { node: "review", port: "item" }, to: { node: "replace", port: "item" } });
      return definition;
    };
    expect(refusal(() => hub.flows.create("local:met", writeBack("unknown"))).problems).toMatchObject([{ rule: "source", node: "replace" }]);
    expect(refusal(() => hub.flows.create("local:met", writeBack("shop-dwgs"))).problems).toMatchObject([{ rule: "source", node: "replace" }]);
    expect(refusal(() => hub.flows.create(null, writeBack("wireframe"))).problems).toMatchObject([{ rule: "source" }]);
    expect(hub.flows.create("local:met", writeBack("wireframe")).id).toBeTruthy();
    const sourceInput = [{ id: "model", kind: "input" as const, title: "Model", source: { type: "project-source" as const, name: "survey" }, outputs: [{ name: "model", kind: "file" as const }] }];
    expect(refusal(() => hub.flows.create("local:met", flow(manual, "eps", sourceInput))).problems).toEqual([expect.objectContaining({ rule: "source", node: "model" })]);
    expect(refusal(() => hub.flows.create("local:met", flow({ type: "folder", path: ".", source: "wireframe", pattern: "*", items: "files" }, "eps"))).problems).toEqual([expect.objectContaining({ rule: "source", message: expect.stringContaining("is a file, not a folder") })]);
    expect(refusal(() => hub.flows.create(null, flow(manual, "eps"))).problems).toEqual([expect.objectContaining({ rule: "workstream" })]);
    expect(refusal(() => hub.flows.create("local:met", flow(manual, "project"))).problems).toEqual([expect.objectContaining({ rule: "workstream", message: expect.stringContaining("there is no project-level work; name the workstream of this flow instead of project. The workstreams of local:met are eps (") })]);
  });
});
