import { describe, expect, it } from "vitest";
import { checkFlowDefinition, type FlowNode } from "./flows.js";
import {
  draftModule,
  type ModuleManifest,
  moduleDiff,
  moduleDiffEmpty,
  moduleFolderProblems,
  moduleNode,
  moduleNodeProblems,
  moduleTag,
  moduleVersionsOf,
  parseModuleTag,
  promotionIssue,
  resolveModuleVersion,
  upgradeModuleNode,
} from "./modules.js";

const manifest = (extra: Partial<ModuleManifest> = {}): ModuleManifest => ({
  schema: 1, id: "sheet", version: "1.0.0", title: "Spreadsheet", description: "Builds a spreadsheet from a facts JSON.",
  node: { kind: "script", script: "scripts/run.mjs" },
  inputs: [{ name: "facts", kind: "json" }], outputs: [{ name: "sheet", kind: "file" }],
  parameters: [{ name: "sheet", kind: "string", default: "Facts" }, { name: "units", kind: "string", required: true }],
  ...extra,
});
const files = (value: ModuleManifest = manifest()) => ({ "module.json": JSON.stringify(value), "scripts/run.mjs": "process.exitCode = 0;\n", "README.md": "# Spreadsheet\n" });
const pin = (version: string, digit: string) => ({ library: "novan-xu/super-agent-modules", id: "sheet", version, commit: digit.repeat(40) });

describe("module folders", () => {
  it("accept a complete module and name each problem of a broken one", () => {
    expect(moduleFolderProblems("sheet", files())).toEqual([]);
    expect(moduleFolderProblems("sheet", { "module.json": "{" })).toEqual(["sheet/module.json: not valid JSON"]);
    expect(moduleFolderProblems("sheet", { "README.md": "x" })).toEqual(["sheet: no module.json"]);
    const { "README.md": _readme, ...unexplained } = files();
    expect(moduleFolderProblems("table", unexplained)).toEqual([
      "table/module.json: the id sheet differs from the folder name",
      "table: README.md is missing",
    ]);
    const broken = manifest({
      node: { kind: "check", script: "scripts/check.mjs", pass: { exitCode: 0 } },
      outputs: [{ name: "report", kind: "text" }], parameters: [{ name: "a", kind: "number", default: "x" }, { name: "a", kind: "string" }],
    });
    expect(moduleFolderProblems("sheet", { "module.json": JSON.stringify(broken) })).toEqual([
      "sheet/module.json: the check's output report must pass through an input of the same name and kind",
      "sheet/module.json: the default of a is not a number",
      "sheet/module.json: two parameters are named a",
      "sheet: README.md is missing",
      "sheet: scripts/check.mjs is missing",
    ]);
    expect(moduleFolderProblems("sheet", files(manifest({ version: "1.0" })))[0]).toContain("version");
    expect(moduleFolderProblems("sheet", files(manifest({ node: { kind: "script", script: "run.py" } })))[0]).toContain("Node script");
  });
});

describe("module versions", () => {
  const tags = [
    { name: "sheet/v1.2.0", commit: "c".repeat(40) },
    { name: "sheet/v1.10.0", commit: "d".repeat(40) },
    { name: "sheet/v1.0.0", commit: "a".repeat(40) },
    { name: "other/v9.0.0", commit: "e".repeat(40) },
    { name: "sheet/v2", commit: "f".repeat(40) },
    { name: "v1.0.0", commit: "f".repeat(40) },
  ];

  it("read versions from tags per module, newest first, and resolve a pinned version to its commit", () => {
    expect(moduleTag("sheet", "1.2.0")).toBe("sheet/v1.2.0");
    expect(parseModuleTag("sheet/v1.2.0")).toEqual({ id: "sheet", version: "1.2.0" });
    expect(parseModuleTag("sheet/v1.2")).toBeUndefined();
    expect(moduleVersionsOf(tags, "sheet").map((item) => item.version)).toEqual(["1.10.0", "1.2.0", "1.0.0"]);
    expect(resolveModuleVersion(tags, "sheet", "1.2.0")).toBe("c".repeat(40));
    expect(resolveModuleVersion(tags, "sheet", "3.0.0")).toBeUndefined();
  });
});

describe("module nodes", () => {
  it("pin a version with the module's ports and defaults, and validate the parameters against it", () => {
    const node = moduleNode(pin("1.0.0", "a"), manifest(), "module-1", { x: 1, y: 2 });
    expect(node).toMatchObject({ id: "module-1", kind: "module", title: "Spreadsheet", inputs: manifest().inputs, outputs: manifest().outputs, parameters: { sheet: "Facts" }, position: { x: 1, y: 2 } });
    expect(checkFlowDefinition({ title: "F", graph: { nodes: [{ id: "start", kind: "trigger", title: "S", trigger: { type: "manual" } }, { ...node, inputs: [{ name: "facts", kind: "json", default: {} }] }], edges: [] } }, { runnable: true }).ok).toBe(true);
    expect(moduleNodeProblems(node, manifest())).toEqual(["Node module-1 needs the parameter units."]);
    expect(moduleNodeProblems({ ...node, parameters: { sheet: 3, units: "mm", extra: 1 } }, manifest())).toEqual([
      "Node module-1 sets sheet to something that is not a string.",
      "Node module-1 sets extra, which sheet 1.0.0 does not have.",
    ]);
    expect(moduleNodeProblems({ ...node, outputs: [] }, manifest())[0]).toContain("must keep the ports");
  });

  it("show the port and parameter differences of an upgrade and keep the owner's parameter values", () => {
    const next = manifest({
      version: "1.1.0", outputs: [{ name: "sheet", kind: "file" }, { name: "log", kind: "text" }],
      inputs: [{ name: "facts", kind: "json", schema: { type: "object" } }], parameters: [{ name: "units", kind: "string", required: true }, { name: "locale", kind: "string", default: "en" }],
    });
    const diff = moduleDiff(manifest(), next);
    expect(diff).toEqual({
      kind: false,
      inputs: { added: [], removed: [], changed: ["facts"] },
      outputs: { added: ["log"], removed: [], changed: [] },
      parameters: { added: ["locale"], removed: ["sheet"], changed: [] },
    });
    expect(moduleDiffEmpty(moduleDiff(manifest(), manifest({ version: "1.0.1" })))).toBe(true);
    const node: Extract<FlowNode, { kind: "module" }> = { ...moduleNode(pin("1.0.0", "a"), manifest(), "sheet"), parameters: { sheet: "Mine", units: "mm" } };
    const upgraded = upgradeModuleNode(node, pin("1.1.0", "b"), next);
    expect(upgraded).toMatchObject({ module: pin("1.1.0", "b"), outputs: next.outputs, inputs: next.inputs, parameters: { units: "mm", locale: "en" } });
    expect(moduleNodeProblems(upgraded, next)).toEqual([]);
  });
});

describe("promotion", () => {
  it("drafts a valid module from an agent, a script or a check step", () => {
    const steps: FlowNode[] = [
      { id: "draft", kind: "agent", title: "Write the log entry", prompt: "Write the entry.", inputs: [{ name: "notes", kind: "text" }], outputs: [{ name: "entry", kind: "text" }], tools: ["rhino"] },
      { id: "sheet", kind: "script", title: "Facts to sheet", command: "python tools/sheet.py", parameters: { name: "Facts" }, inputs: [{ name: "facts", kind: "json" }], outputs: [{ name: "sheet", kind: "file" }] },
      { id: "verify", kind: "check", title: "Check the sheet", command: "node tools/check-sheet.mjs", pass: { exitCode: 0 }, inputs: [{ name: "sheet", kind: "file" }] },
    ];
    for (const step of steps) {
      if (step.kind !== "agent" && step.kind !== "script" && step.kind !== "check") continue;
      const draft = draftModule(step);
      expect(moduleFolderProblems(draft.id, draft.files)).toEqual([]);
      expect(draft.manifest.version).toBe("0.1.0");
    }
    const agent = draftModule(steps[0] as Extract<FlowNode, { kind: "agent" }>);
    expect(agent.id).toBe("write-the-log-entry");
    expect(agent.files["prompt.md"]).toBe("Write the entry.\n");
    const script = draftModule(steps[1] as Extract<FlowNode, { kind: "script" }>, "facts-sheet");
    expect(script.manifest.parameters).toEqual([{ name: "name", kind: "string", default: "Facts" }]);
    expect(script.files["scripts/run.mjs"]).toContain(JSON.stringify("python tools/sheet.py"));
    expect(draftModule({ ...(steps[0] as Extract<FlowNode, { kind: "agent" }>), title: "日志" }).id).toBe("module-node");
    const issue = promotionIssue(script, { flow: "Weekly", node: "sheet", project: "local:rhino" });
    expect(issue.title).toBe("Add the module facts-sheet 0.1.0");
    expect(issue.body).toContain("### `modules/facts-sheet/module.json`");
    expect(issue.body).toContain("`facts-sheet/v0.1.0`");
  });
});
