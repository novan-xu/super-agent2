import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type FlowGraph,
  FlowRunPlan,
  type ModuleBundle,
  moduleFolderProblems,
  moduleLibraryTemplate,
  type ModuleManifest,
  moduleNode,
  modulePinOf,
} from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { advanceFlow, type FlowPlace, initialFlowState, nodeFolder } from "./flow-engine.js";
import { defaultCommandRunner } from "./local-project-check.js";
import { expandModules, moduleFolderOf } from "./modules.js";

let root: string;
let place: FlowPlace;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "runner-modules-"));
  place = { root, artifacts: join(root, "runs", "r1", "flow"), output: join(root, "runs", "r1", "output"), local: true };
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const sheetManifest: ModuleManifest = {
  schema: 1, id: "sheet", version: "1.2.0", title: "Spreadsheet", description: "Writes the facts as a sheet.",
  node: { kind: "script", script: "scripts/run.mjs" },
  inputs: [{ name: "facts", kind: "json" }], outputs: [{ name: "sheet", kind: "text" }],
  parameters: [{ name: "title", kind: "string", default: "Facts" }, { name: "columns", kind: "number", default: 2 }],
};
const sheetScript = [
  "import { readFileSync, writeFileSync } from \"node:fs\";",
  "const facts = JSON.parse(readFileSync(process.env.FLOW_INPUT_FACTS, \"utf8\"));",
  "writeFileSync(process.env.FLOW_OUTPUT_SHEET, `${process.env.FLOW_PARAM_TITLE} ${process.env.FLOW_PARAM_COLUMNS} ${facts.rooms}`);",
  "",
].join("\n");
const noteManifest: ModuleManifest = {
  schema: 1, id: "log-entry", version: "0.1.0", title: "Log entry", description: "Writes a log entry.",
  node: { kind: "agent", prompt: "prompt.md" }, inputs: [{ name: "sheet", kind: "text" }], outputs: [{ name: "entry", kind: "text" }], parameters: [],
};
const bundle = (manifest: ModuleManifest, files: Record<string, string>, digit: string): ModuleBundle => ({
  library: "novan-xu/super-agent-modules", id: manifest.id, version: manifest.version, commit: digit.repeat(40), manifest,
  files: { "module.json": JSON.stringify(manifest), "README.md": `# ${manifest.title}\n`, ...files },
});
const sheet = bundle(sheetManifest, { "scripts/run.mjs": sheetScript }, "a");
const note = bundle(noteManifest, { "prompt.md": "Write the log entry in the project's format.\n" }, "b");

function planOf(modules: ModuleBundle[]): FlowRunPlan {
  const graph: FlowGraph = {
    nodes: [
      { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } },
      { id: "facts", kind: "input", title: "Facts", source: { type: "parameters", schema: { type: "object" }, value: { rooms: 7 } }, outputs: [{ name: "facts", kind: "json" }] },
      { ...moduleNode(modulePinOf(sheet), sheetManifest, "table"), parameters: { title: "Rooms", columns: 2 } },
      moduleNode(modulePinOf(note), noteManifest, "log"),
    ],
    edges: [
      { from: { node: "facts", port: "facts" }, to: { node: "table", port: "facts" } },
      { from: { node: "table", port: "sheet" }, to: { node: "log", port: "sheet" } },
    ],
  };
  return FlowRunPlan.parse({ flow: "00000000-0000-4000-8000-000000000001", revision: 1, project: "local:rhino", definition: { title: "Rooms", graph }, modules });
}

describe("module steps at run time", () => {
  it("run a pinned script module from its read-only files and give an agent module its prompt and parameters", async () => {
    const expanded = expandModules(planOf([sheet, note]), place);
    if (!expanded.ok) throw new Error(expanded.reason);
    expect(expanded.plan.definition.graph.nodes.map((node) => `${node.id}:${node.kind}`)).toEqual(["start:trigger", "facts:input", "table:script", "log:agent"]);
    const script = join(moduleFolderOf(place, sheet), "scripts", "run.mjs");
    expect(readFileSync(script, "utf8")).toBe(sheetScript);
    expect(statSync(script).mode & 0o222).toBe(0);
    expect(expandModules(planOf([sheet, note]), place).ok).toBe(true);

    const step = await advanceFlow(expanded.plan, initialFlowState(expanded.plan, place), place, defaultCommandRunner, { ...process.env } as Record<string, string>, () => "00000000-0000-4000-8000-000000000009");
    expect(readFileSync(join(nodeFolder(place, "table"), "sheet.txt"), "utf8")).toBe("Rooms 2 7");
    expect(step.step).toMatchObject({ kind: "agent", node: "log" });
    const prompt = step.step.kind === "agent" ? step.step.prompt : "";
    expect(prompt).toContain("Write the log entry in the project's format.");
    expect(prompt).toContain("module log-entry 0.1.0 from novan-xu/super-agent-modules");
    expect(prompt).toContain(join(nodeFolder(place, "table"), "sheet.txt"));
  });

  it("refuses a run whose pinned module did not come with it", () => {
    const expanded = expandModules(planOf([sheet]), place);
    expect(expanded).toEqual({ ok: false, reason: "The module log-entry 0.1.0 of step log did not come with the run." });
  });
});

describe("the library's check command", () => {
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const check = () => spawnSync(process.execPath, ["tools/check-modules.mjs"], { cwd: root, encoding: "utf8" });

  it("validates every module folder as the hub does", () => {
    for (const file of moduleLibraryTemplate()) write(file.path, file.content);
    expect(check()).toMatchObject({ status: 0, stdout: "0 modules are valid.\n" });
    for (const [path, text] of Object.entries(sheet.files)) write(`modules/sheet/${path}`, text);
    const broken = { ...noteManifest, id: "notes", outputs: [{ name: "entry", kind: "words" }] };
    write("modules/log-entry/module.json", JSON.stringify(broken));
    const result = check();
    expect(result.status).toBe(1);
    expect(result.stderr.trim().split("\n")).toEqual([
      "log-entry/module.json: the id notes differs from the folder name",
      "log-entry: prompt.md is missing",
      "log-entry/module.json outputs: entry has an unknown kind",
      "log-entry: README.md is missing",
    ]);
    expect(moduleFolderProblems("log-entry", { "module.json": JSON.stringify(broken) }).length).toBeGreaterThan(0);
    rmSync(join(root, "modules", "log-entry"), { recursive: true });
    expect(check()).toMatchObject({ status: 0, stdout: "1 modules are valid.\n" });
  });
});
