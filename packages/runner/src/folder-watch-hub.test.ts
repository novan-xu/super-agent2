import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hub } from "@super-agent2/hub";
import { keySet, signingKey, type SigningKey, startTestHub, staticKeySource, TestClock, testConfig } from "@super-agent2/hub/testing";
import { type HubToRunner, type MachineReport, protocolVersion, type RunnerToHub, startingEngineTable } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFolderWatches, type FolderWatches } from "./folder-watch.js";

const report: MachineReport = {
  hostname: "mac", platform: "darwin", arch: "arm64", release: "1", user: "owner", slots: { total: 2, free: 2 },
  programs: [{ id: "codex", installed: true, path: "codex", version: "1", models: [{ id: startingEngineTable.codex.standard.model, efforts: [startingEngineTable.codex.standard.effort] }], source: "program", problem: null }],
  allowances: [],
};

let dataDir: string;
let project: string;
let inputs: string;
let key: SigningKey;
let hub: Hub;
let flow: string;

const startHubOnData = () => startTestHub({
  config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock: new TestClock(),
  workTicker: () => () => undefined, scheduleTicker: () => () => undefined,
});

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "runner-folder-watch-hub-"));
  project = join(dataDir, "met");
  inputs = join(project, "01_EPS", "inputs");
  mkdirSync(inputs, { recursive: true });
  key = await signingKey("key-1");
  hub = await startHubOnData();
  expect(hub.localProjects.create({ slug: "met", name: "MET", path: project }).ok).toBe(true);
  hub.machines.add({ name: "mac", accessClientId: "mac.access" });
});

afterEach(async () => {
  await hub.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const declarations = (): MachineReport => ({
  ...report,
  localProjects: [{ id: "local:met", path: project, reachable: true, declared: { workstreams: [{ id: "eps", name: "EPS", path: "01_EPS" }], sources: [] } }],
});

function startRunner() {
  const delivery = { reports: true, acknowledgements: true };
  const watched: string[][] = [];
  let tick = () => undefined as void;
  let connected = true;
  let folders: FolderWatches | undefined = undefined;
  const link = hub.runners.attach(hub.machines.get("mac")!, {
    close: () => undefined,
    send: (message: HubToRunner) => {
      if (message.type === "flow.watches") {
        watched.push(message.watches.map((watch) => watch.path));
        folders?.set(message.watches, message.unresolved);
      }
      if (message.type === "flow.arrival.ack" && delivery.acknowledgements) folders?.acknowledge(message);
    },
  });
  const receive = (message: RunnerToHub) => link.receive(message);
  folders = createFolderWatches({
    file: join(dataDir, "runner", "flow-watches.json"), connected: () => connected, log: () => undefined,
    send: (message) => { if (delivery.reports) receive(message); },
    ticker: (run) => { tick = run; return () => undefined; },
  });
  receive({ type: "hello", protocol: protocolVersion, machine: { ...report, localProjects: [] }, works: [] });
  return {
    delivery, watched,
    declare: () => receive({ type: "report", machine: declarations() }),
    poll: (times = 1) => { for (let index = 0; index < times; index += 1) tick(); },
    stop: () => {
      connected = false;
      folders.close();
      link.closed();
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function confirmFlow(): void {
  flow = hub.flows.create("local:met", {
    title: "Check drawings",
    workstream: "eps",
    graph: {
      nodes: [
        { id: "when", kind: "trigger", title: "When", trigger: { type: "folder", path: "inputs", pattern: "*.dwg", items: "files" }, outputs: [{ name: "item", kind: "file" }] },
        { id: "work", kind: "agent", title: "Work", prompt: "Check it.", inputs: [{ name: "item", kind: "file", required: false }], outputs: [] },
      ],
      edges: [{ from: { node: "when", port: "item" }, to: { node: "work", port: "item" } }],
    },
  }).id;
  hub.flows.confirm(flow, 1);
}

async function watching() {
  const runner = startRunner();
  runner.declare();
  confirmFlow();
  await settle();
  expect(runner.watched.at(-1)).toEqual(["01_EPS/inputs"]);
  return runner;
}

const runs = async () => {
  await settle();
  return hub.flowRuns.list(flow).map((run) => hub.flowRuns.plan(run.ticket)?.inputs["when"]);
};
const oneRun = [JSON.stringify({ item: { path: "01_EPS/inputs/new.dwg" } })];

describe("a folder watch between the runner and the hub", () => {
  it("picks up material added between the restarted runner's empty and complete reports", async () => {
    (await watching()).stop();
    const runner = startRunner();
    writeFileSync(join(inputs, "new.dwg"), "new");
    runner.declare();
    expect(runner.watched.at(-1)).toEqual(["01_EPS/inputs"]);
    runner.poll(3);
    expect(await runs()).toEqual(oneRun);
    runner.stop();
  });

  it("is active again after a restart of both, and material added meanwhile starts one run", async () => {
    writeFileSync(join(inputs, "old.dwg"), "old");
    (await watching()).stop();
    await hub.close();
    writeFileSync(join(inputs, "new.dwg"), "new");
    hub = await startHubOnData();

    const runner = startRunner();
    runner.declare();
    expect(runner.watched.at(-1)).toEqual(["01_EPS/inputs"]);
    runner.poll(4);
    expect(await runs()).toEqual(oneRun);
    runner.stop();
  });

  it.each(["reports", "acknowledgements"] as const)("starts one run after the link drops and loses the %s", async (lost) => {
    const first = await watching();
    first.delivery[lost] = false;
    writeFileSync(join(inputs, "new.dwg"), "new");
    first.poll(2);
    first.stop();
    expect(await runs()).toEqual(lost === "reports" ? [] : oneRun);

    const second = startRunner();
    second.declare();
    second.poll(2);
    expect(await runs()).toEqual(oneRun);
    second.stop();
  });
});
