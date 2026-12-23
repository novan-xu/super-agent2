import type { MachineChoice } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { fixtureChoice, fixtureMachines, ticket } from "./fixtures.js";
import { draftOptions, draftUnavailable, draftWithEffort, draftWithEngine, draftWithMachine, draftWithModel, initialDraft, reassignChange, reassignMachines } from "./reassign.js";

const withAntigravity: MachineChoice[] = [
  ...fixtureMachines,
  { name: "studio", platform: "win32", free: 1, engines: [{ engine: "antigravity", models: [{ id: "gemini-3.8-flash", efforts: ["high"] }] }, { engine: "claude", models: [{ id: "claude-haiku-5-5", efforts: ["medium"] }] }] },
];

describe("改派", () => {
  const working = ticket(1, { state: "working", machine: "pc", engine: "codex", model: "gpt-6.1-sol", effort: "high", platform: "any" });

  it("starts from the ticket's current choice", () => {
    expect(initialDraft(working)).toEqual({ machine: "pc", engine: "codex", model: "gpt-6.1-sol", effort: "high" });
  });

  it("offers the machines fitting the platform, and no Antigravity for code", () => {
    expect(reassignMachines({ ...working, platform: "windows" }, withAntigravity).map((machine) => machine.name)).toEqual(["pc", "studio"]);
    const studio = reassignMachines(working, withAntigravity).find((machine) => machine.name === "studio");
    expect(studio?.engines.map((offer) => offer.engine)).toEqual(["claude"]);
    const writing = reassignMachines({ ...working, kind: "writing" }, withAntigravity).find((machine) => machine.name === "studio");
    expect(writing?.engines.map((offer) => offer.engine)).toEqual(["antigravity", "claude"]);
  });

  it("offers only listed deployment machines", () => {
    const deployment = { ...working, kind: "operation" as const, deploys: true, deploymentTargets: ["pc", "mini"] };
    expect(reassignMachines(deployment, withAntigravity).map((machine) => machine.name)).toEqual(["pc", "mini"]);
  });

  it("lists the same choices a start card does", () => {
    const options = draftOptions(initialDraft(working), fixtureMachines);
    expect(options.machines).toEqual(["pc", "mini"]);
    expect(options.engines).toEqual(["codex", "claude"]);
    expect(options.models).toEqual(["gpt-6.1-sol", "gpt-6-luna"]);
    expect(options.efforts).toEqual(["medium", "high"]);
  });

  it("keeps the engine and model on a machine that offers them, and drops what it does not", () => {
    expect(draftWithMachine(initialDraft(working), "mini", fixtureMachines)).toEqual({ machine: "mini", engine: "codex", model: "gpt-6.1-sol", effort: "high" });
    const claude = draftWithEngine(initialDraft(working), "claude");
    expect(claude).toEqual({ machine: "pc", engine: "claude", model: null, effort: null });
    expect(draftWithMachine(claude, "mini", fixtureMachines)).toEqual({ machine: "mini", engine: "codex", model: null, effort: null });
  });

  it("sends the machine and engine, and no model unless one is picked, so the default table fills it", () => {
    expect(reassignChange(draftWithEngine(initialDraft(working), "claude"), fixtureMachines)).toEqual({ machine: "pc", engine: "claude", model: null, effort: null });
    const model = draftWithModel(draftWithEngine(initialDraft(working), "claude"), "claude-opus-5-5", fixtureMachines);
    expect(model).toEqual({ machine: "pc", engine: "claude", model: "claude-opus-5-5", effort: null });
    expect(reassignChange(model, fixtureMachines)).toBeUndefined();
    const picked = draftWithEffort(model, "max");
    expect(reassignChange(picked, fixtureMachines)).toEqual({ machine: "pc", engine: "claude", model: "claude-opus-5-5", effort: "max" });
    expect(reassignChange(draftWithModel(picked, "", fixtureMachines), fixtureMachines)).toEqual({ machine: "pc", engine: "claude", model: null, effort: null });
    expect(reassignChange({ machine: null, engine: null, model: null, effort: null }, fixtureMachines)).toBeUndefined();
  });

  const unbegun = ticket(2, { state: "waiting", platform: "any" });

  it("starts a ticket that has not begun from the choice it would run with", () => {
    const choice = fixtureChoice({ machine: "mini", engine: "claude", model: "claude-opus-5-5", effort: "high", missing: ["engine"] });
    const draft = initialDraft(unbegun, choice, fixtureMachines);
    expect(draft).toEqual({ machine: "mini", engine: "claude", model: "claude-opus-5-5", effort: "high" });
    expect(draftUnavailable(draft, fixtureMachines)).toEqual({ machine: false, engine: true, model: true, effort: false });
    expect(reassignChange(draft, fixtureMachines)).toBeUndefined();
    expect(draftOptions(draft, fixtureMachines).engines).toEqual(["claude", "codex"]);
    expect(reassignChange(draftWithEngine(draft, "codex"), fixtureMachines)).toEqual({ machine: "mini", engine: "codex", model: null, effort: null });
  });

  it("picks a machine when the choice names none, preferring one that offers the engine", () => {
    const none = fixtureChoice({ machine: null, engine: "claude", model: "claude-opus-5-5", effort: "high", missing: ["slot"] });
    expect(initialDraft(unbegun, none, [...fixtureMachines].reverse())).toEqual({ machine: "pc", engine: "claude", model: "claude-opus-5-5", effort: "high" });
    const unknown = fixtureChoice({ machine: null, engine: null, model: null, effort: null, missing: ["defaults"] });
    expect(initialDraft(unbegun, unknown, fixtureMachines)).toEqual({ machine: "pc", engine: "codex", model: null, effort: null });
    expect(initialDraft(unbegun, unknown, [])).toEqual({ machine: null, engine: null, model: null, effort: null });
  });

  it("marks a machine or effort that is not on offer and does not send it", () => {
    const gone = initialDraft({ ...working, machine: "studio" });
    expect(draftUnavailable(gone, fixtureMachines)).toMatchObject({ machine: true, engine: true });
    expect(reassignChange(gone, fixtureMachines)).toBeUndefined();
    const max = initialDraft({ ...working, effort: "max" });
    expect(draftUnavailable(max, fixtureMachines)).toEqual({ machine: false, engine: false, model: false, effort: true });
    expect(reassignChange(max, fixtureMachines)).toBeUndefined();
  });

  it("keeps the effort when the new model offers it", () => {
    expect(draftWithModel(initialDraft({ ...working, effort: "medium" }), "gpt-6-luna", fixtureMachines)).toMatchObject({ model: "gpt-6-luna", effort: "medium" });
    expect(draftWithModel(initialDraft(working), "gpt-6-luna", fixtureMachines)).toMatchObject({ model: "gpt-6-luna", effort: null });
  });
});
