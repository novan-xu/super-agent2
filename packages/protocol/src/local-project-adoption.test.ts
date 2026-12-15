import { describe, expect, it } from "vitest";
import { adoptionCounts, adoptionDecisionText, type AdoptionInventory, AdoptionPlan, adoptionPlanProblems, adoptionTable, parseAdoptionDecision } from "./local-project-adoption.js";

const hash = "a".repeat(64);

const inventory: AdoptionInventory = {
  takenAt: 1,
  folders: ["scripts", "out"],
  files: [
    { path: "Plan.md", size: 120, modified: 1, sha256: hash },
    { path: "model.3dm", size: 9_000, modified: 1, sha256: hash },
    { path: "model.3dmbak", size: 9_000, modified: 1, sha256: hash },
    { path: "scripts/run.py", size: 30, modified: 1, sha256: hash },
    { path: "out/result.csv", size: 40, modified: 1, sha256: hash },
  ],
};

const plan = (overrides: Partial<Record<keyof AdoptionPlan, unknown>> = {}) => AdoptionPlan.parse({
  summary: { en: "One stone workstream.", zh: "一条石材工作线。" },
  workstreams: [{ id: "stone", name: "Stone surfaces", path: "02_Stone" }],
  moves: [
    { from: "model.3dm", to: "_archive/02_Stone/model.3dm" },
    { from: "scripts/run.py", to: "02_Stone/00_rules/tools/run.py" },
    { from: "out/result.csv", to: "_archive/02_Stone/out/result.csv" },
  ],
  replaced: [{ from: "Plan.md", into: ["02_Stone/00_rules/status.md", "02_Stone/00_rules/method.md"], reason: "The plan holds the status and the method." }],
  deletions: [{ path: "model.3dmbak", reason: "A stray Rhino backup of model.3dm." }],
  documents: [{ path: "02_Stone/00_rules/status.md", from: ["Plan.md"], content: "Where the stone work stands." }],
  ...overrides,
});

describe("an adoption plan", () => {
  it("passes when every inventoried file is placed once inside the structure", () => {
    expect(adoptionPlanProblems(plan(), inventory)).toEqual([]);
    expect(adoptionCounts(plan(), inventory)).toEqual({ files: 5, bytes: 18_190, moved: 3, unchanged: 0, replaced: 1, deleted: 1, deletedBytes: 9_000, documents: 1 });
  });

  it("names files the plan leaves out, lists twice or does not know", () => {
    const problems = adoptionPlanProblems(plan({
      moves: [
        { from: "model.3dm", to: "_archive/02_Stone/model.3dm" },
        { from: "scripts/run.py", to: "02_Stone/00_rules/tools/run.py" },
        { from: "model.3dmbak", to: "_archive/02_Stone/model.3dmbak" },
        { from: "ghost.txt", to: "_archive/02_Stone/ghost.txt" },
      ],
    }), inventory);
    expect(problems).toContain("out/result.csv is not in the plan; list it in moves, replaced or deletions.");
    expect(problems).toContain("model.3dmbak is listed twice, in moves and in deletions.");
    expect(problems).toContain("moves names ghost.txt, which is not a file of the inventory.");
  });

  it("keeps new paths inside declared workstreams or project-level places and apart from each other", () => {
    const problems = adoptionPlanProblems(plan({
      moves: [
        { from: "model.3dm", to: "Elsewhere/model.3dm" },
        { from: "scripts/run.py", to: ".superagent2/run.py" },
        { from: "out/result.csv", to: "inputs/2026-11-01_out/result.csv" },
      ],
      documents: [{ path: "inputs/2026-11-01_out/result.csv", from: [], content: "A clash." }],
    }), inventory);
    expect(problems).toContain("The new path Elsewhere/model.3dm is neither in a declared workstream folder nor at a project-level place (AGENTS.md, _archive).");
    expect(problems).toContain("The new path .superagent2/run.py is inside .superagent2, which the runner manages.");
    expect(problems).toContain("The document inputs/2026-11-01_out/result.csv would overwrite out/result.csv, which moves there.");
  });

  it("refuses to rewrite a binary file and a path that is both a file and a folder", () => {
    const problems = adoptionPlanProblems(plan({
      moves: [
        { from: "scripts/run.py", to: "02_Stone/00_rules/tools/run" },
        { from: "out/result.csv", to: "02_Stone/00_rules/tools/run/result.csv" },
      ],
      replaced: [
        { from: "Plan.md", into: ["02_Stone/00_rules/status.md"], reason: "The status." },
        { from: "model.3dm", into: ["00_rules/model.md"], reason: "Described instead." },
      ],
    }), inventory);
    expect(problems).toContain("model.3dm is a binary file and cannot be replaced by a rewritten document; move it or list it for deletion.");
    expect(problems).toContain("02_Stone/00_rules/tools/run is both a file and the folder of 02_Stone/00_rules/tools/run/result.csv.");
  });

  it("lists every file in the full table", () => {
    const table = adoptionTable(plan());
    expect(table.split("\n")).toHaveLength(7);
    expect(table).toContain("| model.3dmbak | | delete: A stray Rhino backup of model.3dm. |");
  });
});

describe("an adoption decision", () => {
  it("travels to the worker as a message the runner recognises", () => {
    const id = "3f2a8c1e-5b7d-4e2a-9c3b-1d2e3f4a5b6c";
    expect(parseAdoptionDecision(adoptionDecisionText(id, { approved: true }))).toEqual({ id, approved: true, comment: "" });
    expect(parseAdoptionDecision(adoptionDecisionText(id, { approved: false, comment: "Keep the backups." }))).toEqual({ id, approved: false, comment: "Keep the backups." });
    expect(parseAdoptionDecision("approved")).toBeUndefined();
  });
});
