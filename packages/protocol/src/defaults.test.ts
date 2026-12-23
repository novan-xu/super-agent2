import { describe, expect, it } from "vitest";
import {
  applyChange,
  chainDifficulty,
  defaultEngine,
  defaultMachine,
  EngineTable,
  isComplete,
  type MachineChoice,
  machineChoices,
  machinesFor,
  offers,
  ownerGivesUnoffered,
  resolveStart,
  type StartInput,
  startingEngineTable,
  tableChoice,
  ticketMachines,
} from "./defaults.js";
import { noEngineContext } from "./providers.js";
import type { MachineStatus, ProgramId } from "./runner.js";
import { noOwnerChoice } from "./tickets.js";

const pc: MachineChoice = {
  name: "pc",
  platform: "win32",
  free: 2,
  engines: [
    { engine: "codex", models: [{ id: "gpt-6.1-sol", efforts: ["medium", "high"] }] },
    { engine: "claude", models: [{ id: "claude-opus-5-5", efforts: ["high", "max"] }] },
    { engine: "dsh", models: [{ id: "deepseek-flash", efforts: ["low", "high", "max"] }] },
  ],
};

const mini: MachineChoice = {
  name: "mini",
  platform: "darwin",
  free: 1,
  engines: [
    { engine: "codex", models: [{ id: "gpt-6.1-sol", efforts: ["high"] }] },
    { engine: "claude", models: [{ id: "claude-opus-5-5", efforts: ["high"] }] },
  ],
};

const subscriptionsOut = { ...noEngineContext, out: new Set<ProgramId>(["codex", "claude"]) };

function input(overrides: Partial<StartInput> = {}): StartInput {
  return { kind: "feature", difficulty: "complex", platform: "macos", stated: true, owner: noOwnerChoice, ...overrides };
}

it("restricts Pen work to runners that reported the app", () => {
  const ticket = { form: "code", platform: "any", deploys: false } as const;
  const capable = { ...mini, pen: true as const };
  expect(ticketMachines({ ...ticket, pen: true }, [pc, capable])).toEqual([capable]);
  expect(ticketMachines(ticket, [pc, capable])).toEqual([pc, capable]);
});

describe("Android dispatch", () => {
  const phone: MachineChoice = { ...pc, name: "phone", platform: "android" };
  const task = { platform: "android", form: "task", deploys: false } as const;
  it.each(["any", "windows", "macos", "android"] as const)("excludes phones from every %s code ticket", (platform) => {
    expect(ticketMachines({ ...task, form: "code", platform }, [phone])).toEqual([]);
  });
  it.each(["any", "windows", "macos"] as const)("keeps %s tasks off the only free phone even with a machine pin", (platform) => {
    expect(ticketMachines({ ...task, platform }, [phone])).toEqual([]);
    expect(machinesFor(platform, [phone], phone.name)).toEqual([]);
  });
  it("keeps deployments off phones and applies engine order within the phone pool", () => {
    expect(ticketMachines({ ...task, deploys: true, deploymentTargets: ["phone", "pc"] }, [phone, pc])).toEqual([]);
    expect(ticketMachines(task, [pc, mini, phone])).toEqual([phone]);
    expect(resolveStart(input({ kind: "operation", platform: "android" }), startingEngineTable, [pc, phone], subscriptionsOut))
      .toMatchObject({ machine: "phone", engine: "dsh", missing: [] });
  });
});

describe("the starting table", () => {
  it("holds the design's values, Antigravity's included", () => {
    expect(EngineTable.parse(startingEngineTable)).toEqual(startingEngineTable);
    expect(tableChoice(startingEngineTable, "codex", "complex")).toEqual({ model: "gpt-6.1-sol", effort: "high" });
    expect(tableChoice(startingEngineTable, "claude", "mechanical")).toEqual({ model: "claude-haiku-5-5", effort: "medium" });
    expect(tableChoice(startingEngineTable, "dsh", "complex")).toEqual({ model: "deepseek-flash", effort: "max" });
    expect(tableChoice(startingEngineTable, "antigravity", null)).toEqual({ model: "gemini-4-hydrogen", effort: "high" });
    expect(tableChoice(startingEngineTable, "codex", null)).toBeNull();
  });

  it("refuses a model or effort with spaces", () => {
    expect(EngineTable.safeParse({ ...startingEngineTable, antigravity: { model: "a b", effort: "high" } }).success).toBe(false);
  });
});

describe("a chain's difficulty", () => {
  it("is the highest of its issues", () => {
    expect(chainDifficulty(["mechanical", "complex", "standard"])).toBe("complex");
    expect(chainDifficulty(["mechanical", null])).toBe("mechanical");
    expect(chainDifficulty([])).toBeNull();
  });
});

describe("the default engine", () => {
  it("takes the first available worker provider for code and operations", () => {
    expect(defaultEngine("feature")).toBe("codex");
    const order = ["dsh", "codex", "claude"] as const;
    expect(defaultEngine("operation", { ...noEngineContext, order })).toBe("dsh");
    expect(defaultEngine("fix", { order, out: new Set(["dsh"]) })).toBe("codex");
    expect(defaultEngine("fix", subscriptionsOut)).toBe("dsh");
    expect(defaultEngine("fix", { order, out: new Set(order) })).toBeNull();
  });

  it("is Antigravity for writing", () => {
    expect(defaultEngine("writing", subscriptionsOut)).toBe("antigravity");
  });
});

describe("the default machine", () => {
  it("prefers a normal machine but can queue on a fitting loaded machine when needed", () => {
    const busy: MachineChoice = { ...pc, loaded: true };
    const base = input({ platform: "any" });
    expect(defaultMachine("any", "codex", [busy, mini])).toBe("mini");
    expect(defaultMachine("windows", "codex", [busy, mini])).toBeNull();
    expect(resolveStart(base, startingEngineTable, [busy, mini])).toMatchObject({ machine: "mini", missing: [] });
    expect(resolveStart(base, startingEngineTable, [busy])).toMatchObject({ machine: "pc", missing: [] });
    expect(resolveStart({ ...base, machinePinned: true, requiredMachine: "pc" }, startingEngineTable, [{ ...busy, free: 0 }, mini]))
      .toMatchObject({ machine: "pc", missing: [] });
  });

  it("takes the platform, the engines a runner has and its free slots", () => {
    expect(defaultMachine("macos", "codex", [pc, mini])).toBe("mini");
    expect(defaultMachine("windows", "codex", [pc, mini])).toBe("pc");
    expect(defaultMachine("any", "codex", [pc, mini])).toBe("pc");
    expect(defaultMachine("any", "codex", [{ ...pc, free: 0 }, mini])).toBe("mini");
    expect(defaultMachine("macos", "dsh", [pc, mini])).toBeNull();
  });

  it("is made only from runners online with a report", () => {
    const status = (name: string, online: boolean): MachineStatus => ({
      name,
      online,
      createdAt: 1,
      lastSeenAt: 1,
      report: {
        hostname: name,
        platform: "darwin",
        release: "1",
        arch: "arm64",
        user: "owner",
        slots: { total: 2, free: 1 },
        programs: [
          { id: "codex", installed: true, path: "codex", version: "1", models: [], source: "program", problem: null },
          { id: "dsh", installed: false, path: null, version: null, models: [], source: "none", problem: null },
        ],
        allowances: [],
      },
    });
    expect(machineChoices([status("mini", true), status("old", false)])).toEqual([{ name: "mini", platform: "darwin", free: 1, engines: [{ engine: "codex", models: [] }] }]);
    const broken = status("broken", true);
    broken.report!.programs[0]!.models = [{ id: "gpt-6.1-sol", efforts: ["high"] }];
    broken.report!.programs[0]!.problem = "probe failed";
    expect(machineChoices([broken])[0]!.engines[0]!.models).toEqual([]);
  });
});

describe("resolving a chain's start", () => {
  it("chooses a fitting machine before ranking free slots and respects an explicit machine", () => {
    const broken = { ...pc, engines: [{ engine: "codex" as const, models: [] }] };
    const base = input({ platform: "any" });
    expect(resolveStart(base, startingEngineTable, [broken, mini])).toMatchObject({ machine: "mini", missing: [] });
    expect(resolveStart({ ...base, owner: { ...noOwnerChoice, machine: "pc" } }, startingEngineTable, [broken, mini])).toMatchObject({ machine: "pc", missing: ["model"] });
    expect(resolveStart(base, startingEngineTable, [broken])).toMatchObject({ machine: null, engine: "codex", model: "gpt-6.1-sol", effort: "high", missing: ["model"] });
    const wrongEffort = { ...mini, engines: [{ engine: "codex" as const, models: [{ id: "gpt-6.1-sol", efforts: ["medium"] }] }] };
    expect(resolveStart(base, startingEngineTable, [wrongEffort])).toMatchObject({ machine: null, missing: ["effort"] });
  });

  it("offers a complex macOS chain on the Mac with the complex row of the default engine", () => {
    const choice = resolveStart(input(), startingEngineTable, [pc, mini]);
    expect(choice).toEqual({
      machine: "mini",
      engine: "codex",
      model: "gpt-6.1-sol",
      effort: "high",
      by: { machine: "default", engine: "default", model: "default", effort: "default" },
      missing: [],
    });
    expect(isComplete(choice)).toBe(true);
  });

  it("lets the owner's choice win", () => {
    const owner = { machine: "pc", engine: "claude" as const, model: "claude-opus-5-5", effort: "max" };
    const choice = resolveStart(input({ owner }), startingEngineTable, [pc, mini]);
    expect(choice).toMatchObject({ machine: "pc", engine: "claude", model: "claude-opus-5-5", effort: "max", missing: [] });
    expect(choice.by).toEqual({ machine: "owner", engine: "owner", model: "owner", effort: "owner" });
  });

  it("says an effort the machine does not offer for the model is missing, instead of taking a neighbour", () => {
    const owner = { ...noOwnerChoice, model: "gpt-6.1-sol", effort: "max" };
    const choice = resolveStart(input({ platform: "windows", owner }), startingEngineTable, [pc]);
    expect(choice).toMatchObject({ model: "gpt-6.1-sol", effort: "max", missing: ["effort"] });
    expect(isComplete(choice)).toBe(false);
    expect(ownerGivesUnoffered(owner, choice, [pc])).toBe(true);
  });

  it("says a model the machine does not offer is missing", () => {
    const owner = { ...noOwnerChoice, model: "gpt-99", effort: "high" };
    const choice = resolveStart(input({ platform: "windows", owner }), startingEngineTable, [pc]);
    expect(choice).toMatchObject({ model: "gpt-99", effort: "high", missing: ["model"] });
  });

  it("says what is missing when nothing is stated, no runner fits, or the engine is nowhere", () => {
    expect(resolveStart(input({ stated: false, difficulty: null, platform: null }), startingEngineTable, [pc, mini]).missing).toEqual(["defaults"]);
    expect(resolveStart(input({ platform: "macos" }), startingEngineTable, [pc]).missing).toEqual(["machine"]);
    expect(resolveStart(input({ platform: "macos" }), startingEngineTable, [pc, mini], subscriptionsOut)).toMatchObject({ engine: "dsh", machine: null, missing: ["engine"] });
    expect(resolveStart(input({ owner: { ...noOwnerChoice, machine: "gone" } }), startingEngineTable, [pc, mini]).missing).toEqual(["machine"]);
    expect(resolveStart(input({ owner: { ...noOwnerChoice, machine: "mini", engine: "dsh" } }), startingEngineTable, [pc, mini]).missing).toEqual(["engine"]);
  });

  it("uses dsh's row when both subscriptions are used up", () => {
    const choice = resolveStart(input({ platform: "windows" }), startingEngineTable, [pc], subscriptionsOut);
    expect(choice).toMatchObject({ machine: "pc", engine: "dsh", model: "deepseek-flash", effort: "max", missing: [] });
  });

  it("does not refuse a default the owner did not give, and refuses what the owner gives that is not offered", () => {
    const engineOnly = { ...noOwnerChoice, engine: "dsh" as const };
    const choice = resolveStart(input({ platform: "windows" }), startingEngineTable, [pc]);
    expect(ownerGivesUnoffered(noOwnerChoice, choice, [pc])).toBe(false);
    expect(ownerGivesUnoffered(engineOnly, resolveStart(input({ platform: "windows", owner: engineOnly }), startingEngineTable, [pc]), [pc])).toBe(false);
    expect(ownerGivesUnoffered({ ...noOwnerChoice, machine: "elsewhere" }, choice, [pc])).toBe(true);
    expect(ownerGivesUnoffered({ ...noOwnerChoice, engine: "antigravity" }, choice, [pc])).toBe(true);
  });

  it("checks what a machine offers by model and effort together", () => {
    expect(offers(pc, "codex", "gpt-6.1-sol", "high")).toBe(true);
    expect(offers(pc, "codex", "gpt-6.1-sol", "max")).toBe(false);
    expect(offers(pc, "antigravity", "gemini-3.8-flash", "high")).toBe(false);
    expect(offers(undefined, "codex", "gpt-6.1-sol", "high")).toBe(false);
  });
});

describe("falling through the worker order", () => {
  const claudeFirst = { ...noEngineContext, order: ["claude", "codex", "dsh"] as readonly ProgramId[] };
  const without = (machine: MachineChoice, engine: ProgramId): MachineChoice => ({ ...machine, engines: machine.engines.filter((offer) => offer.engine !== engine) });
  const offering = (id: string, efforts: string[]): MachineChoice => ({ ...pc, engines: pc.engines.map((offer) => offer.engine === "claude" ? { ...offer, models: [{ id, efforts }] } : offer) });
  const at = { platform: "any", machinePinned: true, requiredMachine: "pc" } as const;
  const soft = { name: "pc", reason: { en: "Near the files", zh: "靠近文件" }, constraint: "soft" } as const;

  it.each([
    ["signIn", { ...without(pc, "claude"), signedOut: ["claude" as const] }],
    ["engine", without(pc, "claude")],
    ["model", offering("claude-opus-4", ["high"])],
    ["effort", offering("claude-opus-5-5", ["low"])],
  ])("takes the next provider on a pinned machine for a missing %s", (missing, machine) => {
    const choice = resolveStart(input(at), startingEngineTable, [machine, mini], claudeFirst);
    expect(choice).toMatchObject({ machine: "pc", engine: "codex", model: "gpt-6.1-sol", effort: "high", missing: [], by: { machine: "owner", engine: "default" } });
    expect(choice.by.skipped).toEqual([{ engine: "claude", missing, machine: "pc", model: "claude-opus-5-5", effort: "high" }]);
  });

  it("names a provider that is out with its reason", () => {
    const context = { ...claudeFirst, out: new Set<ProgramId>(["claude"]), reasons: new Map<ProgramId, string>([["claude", "Used up"]]) };
    expect(resolveStart(input(at), startingEngineTable, [pc], context)).toMatchObject({ engine: "codex", by: { skipped: [{ engine: "claude", missing: "out", reason: "Used up" }] } });
  });

  it("keeps the preferred provider wherever an unassigned ticket can run it", () => {
    const choice = resolveStart(input({ platform: "any" }), startingEngineTable, [without(pc, "claude"), mini], claudeFirst);
    expect(choice).toMatchObject({ machine: "mini", engine: "claude", missing: [] });
    expect(choice.by.skipped).toBeUndefined();
  });

  it("moves a soft machine before changing the provider, and keeps a hard or required one", () => {
    const machines = [without(pc, "claude"), mini];
    const start = (brainMachine: StartInput["brainMachine"], more: Partial<StartInput> = {}) =>
      resolveStart(input({ platform: "any", brainMachine, ...more }), startingEngineTable, machines, claudeFirst);
    expect(start(soft)).toMatchObject({ machine: "mini", engine: "claude", missing: [], by: { machine: "default", movedFrom: "pc", skipped: [{ engine: "claude", machine: "pc" }] } });
    expect(start({ ...soft, constraint: "hard" })).toMatchObject({ machine: "pc", engine: "codex", missing: [], by: { machine: "brain" } });
    expect(start(soft, { requiredMachine: "pc", machineRequired: true })).toMatchObject({ machine: "pc", engine: "codex", missing: [] });
  });

  it("falls through on the soft machine when no other machine can run the preferred provider", () => {
    const choice = resolveStart(input({ platform: "any", brainMachine: soft }), startingEngineTable, [without(pc, "claude"), without(mini, "claude")], claudeFirst);
    expect(choice).toMatchObject({ machine: "pc", engine: "codex", missing: [], by: { machine: "brain" } });
  });

  it("waits for a chosen machine that is away or full instead of moving", () => {
    expect(resolveStart(input({ platform: "any", brainMachine: soft }), startingEngineTable, [mini], claudeFirst)).toMatchObject({ machine: "pc", engine: "claude", missing: ["machine"] });
    expect(resolveStart(input({ platform: "any", brainMachine: soft }), startingEngineTable, [{ ...without(pc, "claude"), free: 0 }, without(mini, "claude")], claudeFirst))
      .toMatchObject({ machine: "pc", engine: "codex", missing: ["slot"] });
  });

  it("keeps what the owner chose", () => {
    const machines = [without(pc, "claude")];
    expect(resolveStart(input({ ...at, enginePin: "claude" }), startingEngineTable, machines, claudeFirst)).toMatchObject({ engine: "claude", missing: ["engine"] });
    expect(resolveStart(input({ ...at, owner: { ...noOwnerChoice, engine: "claude" } }), startingEngineTable, machines, claudeFirst)).toMatchObject({ engine: "claude", missing: ["engine"] });
    expect(resolveStart(input({ ...at, owner: { ...noOwnerChoice, model: "claude-opus-5-5" } }), startingEngineTable, machines, claudeFirst)).toMatchObject({ model: "claude-opus-5-5", missing: ["engine"] });
    expect(resolveStart(input({ ...at, owner: { ...noOwnerChoice, effort: "max" } }), startingEngineTable, machines, claudeFirst)).toMatchObject({ effort: "max", missing: ["engine"] });
  });

  it("uses dsh only when every provider before it is out, and lists each gap while waiting", () => {
    const machine = without(without(pc, "claude"), "codex");
    const waiting = resolveStart(input(at), startingEngineTable, [machine], claudeFirst);
    expect(waiting).toMatchObject({ engine: "claude", missing: ["engine"] });
    expect(waiting.by.skipped?.map(({ engine, missing }) => [engine, missing])).toEqual([["claude", "engine"], ["codex", "engine"], ["dsh", "reserved"]]);
    expect(resolveStart(input(at), startingEngineTable, [machine], { ...claudeFirst, out: subscriptionsOut.out })).toMatchObject({ engine: "dsh", missing: [] });
    expect(resolveStart(input(at), startingEngineTable, [machine], { ...claudeFirst, order: ["dsh", "claude", "codex"] })).toMatchObject({ engine: "dsh", missing: [] });
  });
});

describe("a change on the card", () => {
  it("keeps what it does not name and clears what it names as null", () => {
    const owner = { machine: "pc", engine: "codex" as const, model: "m", effort: "e" };
    expect(applyChange(owner, { engine: "claude", model: null, effort: null })).toEqual({ machine: "pc", engine: "claude", model: null, effort: null });
    expect(applyChange(noOwnerChoice, { machine: "mini" })).toEqual({ ...noOwnerChoice, machine: "mini" });
  });
});

describe("a ticket that must run on one machine", () => {
  it("defaults to that machine whatever the platform says, and lists no other", () => {
    const choice = resolveStart(input({ kind: "operation", platform: "any", requiredMachine: "mini" }), startingEngineTable, [pc, mini]);
    expect(choice.machine).toBe("mini");
    expect(choice.missing).toEqual([]);
    expect(machinesFor("any", [pc, mini], "mini").map((machine) => machine.name)).toEqual(["mini"]);
  });

  it("is missing its machine while that machine is away, rather than taking another", () => {
    const choice = resolveStart(input({ kind: "operation", platform: "any", requiredMachine: "mini" }), startingEngineTable, [pc]);
    expect(choice.machine).toBe("mini");
    expect(choice.missing).toEqual(["machine"]);
  });

  it("refuses the owner's choice of another machine instead of running there", () => {
    const owner = { ...noOwnerChoice, machine: "pc" };
    const choice = resolveStart(input({ kind: "operation", platform: "any", requiredMachine: "mini", owner }), startingEngineTable, [pc, mini]);
    expect(choice.missing).toContain("machine");
    expect(ownerGivesUnoffered(owner, choice, [pc, mini], "mini")).toBe(true);
    expect(ownerGivesUnoffered({ ...noOwnerChoice, machine: "mini" }, choice, [pc, mini], "mini")).toBe(false);
  });

  it("gives an operation a code engine by difficulty, and prose Antigravity", () => {
    expect(defaultEngine("operation")).toBe("codex");
    expect(defaultEngine("writing")).toBe("antigravity");
  });
});
