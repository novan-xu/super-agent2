import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type FlowArrival, type FlowGraph, FlowRunPlan, type FlowWatch, flowWatchKey } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { advanceFlow, type FlowPlace, initialFlowState } from "./flow-engine.js";
import { createFolderWatches, type FolderWatchOptions, listWatchItems, observeFolder } from "./folder-watch.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "runner-folder-watch-"));
  mkdirSync(join(root, "inputs"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("arrival detection", () => {
  const item = (name: string, size: number, modified = 1) => ({ name, size, modified });

  it("takes the items present at the first observation as seen and reports an item once it stops changing", () => {
    let observed = observeFolder(undefined, [item("2026-11-01_survey", 10)]);
    expect(observed).toEqual({ state: { seen: ["2026-11-01_survey"], pending: {} }, arrived: [] });
    observed = observeFolder(observed.state, [item("2026-11-01_survey", 10), item("2026-11-29_drawings", 100, 5)]);
    expect(observed.arrived).toEqual([]);
    observed = observeFolder(observed.state, [item("2026-11-01_survey", 10), item("2026-11-29_drawings", 250, 7)]);
    expect(observed.arrived).toEqual([]);
    observed = observeFolder(observed.state, [item("2026-11-01_survey", 10), item("2026-11-29_drawings", 250, 7)]);
    expect(observed.arrived).toEqual(["2026-11-29_drawings"]);
    observed = observeFolder(observed.state, [item("2026-11-01_survey", 10), item("2026-11-29_drawings", 250, 7)]);
    expect(observed.arrived).toEqual([]);
    expect(observeFolder({ seen: [], pending: { gone: { size: 1, modified: 1 } } }, []).state.pending).toEqual({});
  });

  it("lists the direct children that match the pattern and kind, measuring folders by their contents", () => {
    mkdirSync(join(root, "inputs", "2026-11-29_drawings", "sheets"), { recursive: true });
    writeFileSync(join(root, "inputs", "2026-11-29_drawings", "sheets", "a.pdf"), "12345");
    writeFileSync(join(root, "inputs", "2026-11-29_note.txt"), "x");
    mkdirSync(join(root, "inputs", "misc"));
    const folders = listWatchItems(join(root, "inputs"), "????-??-??_*", "folders", "linux");
    expect(folders.map((entry) => [entry.name, entry.size])).toEqual([["2026-11-29_drawings", 5]]);
    expect(listWatchItems(join(root, "inputs"), "????-??-??_*", "files", "linux").map((entry) => entry.name)).toEqual(["2026-11-29_note.txt"]);
    expect(listWatchItems(join(root, "inputs"), "2026-11-29_*", "both", "linux").map((entry) => entry.name).sort()).toEqual(["2026-11-29_drawings", "2026-11-29_note.txt"]);
    expect(listWatchItems(join(root, "inputs"), "MISC", "both", "win32").map((entry) => entry.name)).toEqual(["misc"]);
  });
});

describe("folder watches", () => {
  const base = { flow: "00000000-0000-4000-8000-000000000001", node: "arrived", project: "local:rhino", path: "inputs", pattern: "????-??-??_*", items: "folders" } as const;
  const watchOf = (): FlowWatch => ({ ...base, root, key: flowWatchKey({ ...base, root }) });
  let tick: () => void;
  let online: boolean;
  let acknowledging: boolean;
  const sent: FlowArrival[] = [];
  const start = (measure?: FolderWatchOptions["measure"]) => {
    const watches = createFolderWatches({
      file: join(root, ".runner", "flow-watches.json"), connected: () => online, log: () => undefined, platform: "linux",
      send: (message) => {
        sent.push(message);
        if (acknowledging) watches.acknowledge(message);
      },
      measure,
      ticker: (run) => { tick = run; return () => undefined; },
    });
    return watches;
  };

  beforeEach(() => {
    online = true;
    acknowledging = true;
    sent.length = 0;
  });

  it("reports a copied dated folder exactly once after it stops changing, never the folders already there, and keeps that across restarts", () => {
    mkdirSync(join(root, "inputs", "2026-11-01_survey"));
    const watches = start();
    watches.set([watchOf()]);
    const folder = join(root, "inputs", "2026-11-29_drawings");
    mkdirSync(folder);
    writeFileSync(join(folder, "a.pdf"), "part");
    tick();
    appendFileSync(join(folder, "a.pdf"), " more");
    tick();
    expect(sent).toEqual([]);
    tick();
    expect(sent).toEqual([{ type: "flow.arrival", key: watchOf().key, flow: base.flow, node: base.node, item: "inputs/2026-11-29_drawings" }]);
    tick();
    watches.close();

    const restarted = start();
    restarted.set([watchOf()]);
    tick();
    tick();
    expect(sent).toHaveLength(1);
    online = false;
    mkdirSync(join(root, "inputs", "2026-11-30_photos"));
    tick();
    tick();
    expect(sent).toHaveLength(1);
    online = true;
    tick();
    tick();
    expect(sent.map((message) => message.item)).toEqual(["inputs/2026-11-29_drawings", "inputs/2026-11-30_photos"]);
  });

  it("forgets a watch that is no longer sent, so watching again starts from the folder as it is", () => {
    const watches = start();
    watches.set([watchOf()]);
    watches.set([]);
    mkdirSync(join(root, "inputs", "2026-11-29_drawings"));
    tick();
    watches.set([watchOf()]);
    tick();
    tick();
    expect(sent).toEqual([]);
  });

  it("keeps what it has seen while the hub cannot resolve the folder, and reports what arrived meanwhile", () => {
    const hold = { flow: base.flow, node: base.node };
    const before = start();
    before.set([watchOf()]);
    before.close();
    const watches = start();
    watches.set([], [hold]);
    mkdirSync(join(root, "inputs", "2026-11-29_drawings"));
    tick();
    expect(sent).toEqual([]);
    watches.set([watchOf()]);
    tick();
    tick();
    tick();
    expect(sent.map((message) => message.item)).toEqual(["inputs/2026-11-29_drawings"]);
  });

  it("sends a report again until the hub acknowledges it, also after a restart", () => {
    acknowledging = false;
    const watches = start();
    watches.set([watchOf()]);
    mkdirSync(join(root, "inputs", "2026-11-29_drawings"));
    tick();
    tick();
    rmSync(join(root, "inputs", "2026-11-29_drawings"), { recursive: true });
    tick();
    expect(sent.map((message) => message.item)).toEqual(["inputs/2026-11-29_drawings", "inputs/2026-11-29_drawings"]);
    watches.close();

    sent.length = 0;
    const restarted = start();
    restarted.set([watchOf()]);
    expect(sent.map((message) => message.item)).toEqual(["inputs/2026-11-29_drawings"]);
    restarted.acknowledge(sent[0]!);
    tick();
    restarted.set([watchOf()]);
    expect(sent).toHaveLength(1);
  });

  it("does not walk the contents of entries it has already seen or reported", () => {
    mkdirSync(join(root, "inputs", "2026-11-01_survey"));
    acknowledging = false;
    const measured: string[] = [];
    const watches = start((path) => {
      measured.push(basename(path));
      return { size: 1, modified: 1 };
    });
    watches.set([watchOf()]);
    tick();
    expect(measured).toEqual([]);
    mkdirSync(join(root, "inputs", "2026-11-29_drawings"));
    tick();
    tick();
    expect(measured).toEqual(["2026-11-29_drawings", "2026-11-29_drawings"]);
    tick();
    watches.acknowledge(sent[0]!);
    tick();
    expect(measured).toHaveLength(2);
  });
});

describe("a folder trigger's value in a run", () => {
  it("gives the arrived folder to the steps that follow the trigger", async () => {
    mkdirSync(join(root, "inputs", "2026-11-29_drawings"));
    const graph: FlowGraph = {
      nodes: [
        { id: "arrived", kind: "trigger", title: "New drawings", trigger: { type: "folder", path: "inputs", pattern: "????-??-??_*", items: "folders" }, outputs: [{ name: "item", kind: "folder" }] },
        { id: "read", kind: "agent", title: "Read", prompt: "Read the drawings.", inputs: [{ name: "drawings", kind: "folder" }], outputs: [] },
      ],
      edges: [{ from: { node: "arrived", port: "item" }, to: { node: "read", port: "drawings" } }],
    };
    const plan = FlowRunPlan.parse({
      flow: "00000000-0000-4000-8000-000000000001", revision: 1, project: "local:rhino", definition: { title: "Drawings", graph },
      inputs: { arrived: JSON.stringify({ item: { path: "inputs/2026-11-29_drawings" } }) },
    });
    const place: FlowPlace = { root, artifacts: join(root, "runs", "r1", "flow"), output: join(root, "runs", "r1", "output"), local: true };
    const step = await advanceFlow(plan, initialFlowState(plan, place), place, async () => ({ code: 0, output: "" }), {}, () => "00000000-0000-4000-8000-000000000009");
    expect(step.step.kind === "agent" ? step.step.prompt : "").toContain(`- drawings (folder): ${join(root, "inputs", "2026-11-29_drawings")}`);
    const missing = FlowRunPlan.parse({ ...plan, inputs: { arrived: JSON.stringify({ item: { path: "inputs/2026-12-01_gone" } }) } });
    expect((await advanceFlow(missing, initialFlowState(missing, place), place, async () => ({ code: 0, output: "" }), {}, () => "x")).step).toMatchObject({ kind: "failed" });
  });
});
