import { attachedPhone, needsPhone } from "./usb-phone.js";
import { z } from "zod";
import { type EngineContext, noEngineContext } from "./providers.js";
import { MachinePlatform, type MachineStatus, onBattery, ProgramId, ProgramModel, programIsConfigured } from "./runner.js";
import {
  ChosenBy,
  type Difficulty,
  difficulties,
  EffortName,
  ModelName,
  type OwnerChoice,
  type Platform,
  type ProviderGap,
  type Ticket,
  type TicketKind,
} from "./tickets.js";

export const ModelChoice = z.object({ model: ModelName, effort: EffortName });
export type ModelChoice = z.infer<typeof ModelChoice>;

export const DifficultyRow = z.object({ mechanical: ModelChoice, standard: ModelChoice, complex: ModelChoice });
export type DifficultyRow = z.infer<typeof DifficultyRow>;

export const AntigravityRow = z.array(ModelChoice).min(1);

export const EngineTable = z.object({
  codex: DifficultyRow,
  claude: DifficultyRow,
  dsh: DifficultyRow,
  antigravity: z.union([AntigravityRow, ModelChoice.transform((choice) => [choice])]),
});
export type EngineTable = z.infer<typeof EngineTable>;

export const startingEngineTable: EngineTable = {
  codex: {
    mechanical: { model: "gpt-6-luna", effort: "medium" },
    standard: { model: "gpt-6.1-terra", effort: "high" },
    complex: { model: "gpt-6.1-sol", effort: "high" },
  },
  claude: {
    mechanical: { model: "claude-haiku-5-5", effort: "medium" },
    standard: { model: "claude-sonnet-5-5", effort: "high" },
    complex: { model: "claude-opus-5-5", effort: "high" },
  },
  dsh: {
    mechanical: { model: "deepseek-flash", effort: "low" },
    standard: { model: "deepseek-flash", effort: "high" },
    complex: { model: "deepseek-flash", effort: "max" },
  },
  antigravity: [
    { model: "gemini-4-hydrogen", effort: "high" },
    { model: "gemini-3.8-flash", effort: "high" },
  ],
};

export const EngineTableBody = z.object({ table: EngineTable });
export type EngineTableBody = z.infer<typeof EngineTableBody>;

export function tableChoice(table: EngineTable, engine: ProgramId, difficulty: Difficulty | null): ModelChoice | null {
  if (engine === "antigravity") {
    return table.antigravity[0] ?? null;
  }
  return difficulty === null ? null : table[engine][difficulty];
}

export function chainDifficulty(values: readonly (Difficulty | null)[]): Difficulty | null {
  let best: Difficulty | null = null;
  for (const value of values) {
    if (value !== null && (best === null || difficulties.indexOf(value) > difficulties.indexOf(best))) {
      best = value;
    }
  }
  return best;
}

export const codeEngineChoices = ["codex", "claude"] as const;
export const CodeEngineChoice = z.enum(codeEngineChoices);
export type CodeEngineChoice = z.infer<typeof CodeEngineChoice>;

export function defaultEngine(kind: TicketKind, context: EngineContext = noEngineContext): ProgramId | null {
  if (kind === "writing" && !context.out.has("antigravity")) return "antigravity";
  const first = context.order.find((engine) => engine !== "antigravity" && !context.out.has(engine));
  return first ?? (kind === "writing" ? "antigravity" : null);
}

export const EngineOffer = z.object({ engine: ProgramId, models: z.array(ProgramModel) });
export type EngineOffer = z.infer<typeof EngineOffer>;

export const MachineChoice = z.object({
  pen: z.literal(true).optional(),
  phone: z.literal(true).optional(),
  name: z.string().min(1),
  platform: MachinePlatform,
  free: z.number().int().nonnegative(),
  engines: z.array(EngineOffer),
  signedOut: z.array(ProgramId).optional(),
  loaded: z.literal(true).optional(),
});
export type MachineChoice = z.infer<typeof MachineChoice>;

export function machineChoices(statuses: readonly MachineStatus[]): MachineChoice[] {
  return statuses.flatMap((status) => {
    const report = status.report;
    if (report === null || (!status.online && !onBattery(report))) {
      return [];
    }
    const signedOut = report.programs.filter((program) => program.installed && program.signedIn === false).map((program) => program.id);
    return [
      {
        name: status.name,
        platform: report.platform,
        ...(attachedPhone(report) ? { phone: true as const } : {}),
        ...(report.pen ? { pen: true as const } : {}),
        free: onBattery(report) ? 0 : report.slots.free,
        ...(report.load?.high === true ? { loaded: true as const } : {}),
        engines: report.programs.filter(programIsConfigured).map((program) => ({ engine: program.id, models: program.problem === null ? program.models : [] })),
        ...(signedOut.length === 0 ? {} : { signedOut }),
      },
    ];
  });
}

export function fitsPlatform(platform: Platform, system: MachinePlatform): boolean {
  if (platform === "android" || system === "android") return platform === system;
  if (platform === "any") {
    return true;
  }
  return platform === "macos" ? system === "darwin" : system === "win32";
}

export function machinesFor(platform: Platform | null, machines: readonly MachineChoice[], required: string | null = null): MachineChoice[] {
  if (required !== null) {
    return machines.filter((machine) => machine.name === required && (platform === "android") === (machine.platform === "android"));
  }
  return machines.filter((machine) => fitsPlatform(platform ?? "any", machine.platform));
}

type RoutingTicket = Pick<Ticket, "form" | "platform" | "deploys" | "localBuild" | "deploymentTargets" | "pen" | "phone">;

export function acceptsTicket(ticket: RoutingTicket, system: MachinePlatform): boolean {
  if (system !== "android") return ticket.platform !== "android";
  return ticket.platform === "android" && ticket.form === "task" && !ticket.deploys && !ticket.localBuild && ticket.deploymentTargets === undefined;
}

export function ticketMachines(ticket: RoutingTicket, machines: readonly MachineChoice[]): MachineChoice[] {
  const targets = ticket.deploymentTargets;
  return machines.filter((machine) => (!needsPhone(ticket) || machine.phone) && (!ticket.pen || machine.pen) && acceptsTicket(ticket, machine.platform) && (targets === undefined || targets.includes(machine.name)));
}

export function engineOn(machine: MachineChoice | undefined, engine: ProgramId): EngineOffer | undefined {
  return machine?.engines.find((offer) => offer.engine === engine);
}

export function offers(machine: MachineChoice | undefined, engine: ProgramId, model: string, effort: string): boolean {
  return engineOn(machine, engine)?.models.some((offered) => offered.id === model && offered.efforts.includes(effort)) ?? false;
}

function rankedMachines(platform: Platform, engine: ProgramId, machines: readonly MachineChoice[], model: string | null, effort: string | null): MachineChoice[] {
  return machinesFor(platform, machines)
    .filter((machine) => model !== null && effort !== null ? offers(machine, engine, model, effort) : engineOn(machine, engine) !== undefined)
    .sort((a, b) => Number(a.loaded === true) - Number(b.loaded === true)
      || b.free - a.free || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function defaultMachine(platform: Platform, engine: ProgramId, machines: readonly MachineChoice[], model: string | null = null, effort: string | null = null): string | null {
  const first = rankedMachines(platform, engine, machines, model, effort)[0];
  return first?.loaded ? null : first?.name ?? null;
}

export const missingParts = ["defaults", "provider", "machine", "slot", "engine", "model", "effort"] as const;
export const MissingPart = z.enum(missingParts);
export type MissingPart = z.infer<typeof MissingPart>;

export const StartChoice = z.object({
  machine: z.string().nullable(),
  engine: ProgramId.nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  by: ChosenBy,
  missing: z.array(MissingPart),
});
export type StartChoice = z.infer<typeof StartChoice>;

export const ReassignOptions = z.object({ machines: z.array(MachineChoice), choice: StartChoice.nullable() });
export type ReassignOptions = z.infer<typeof ReassignOptions>;

export interface StartInput {
  readonly kind: TicketKind;
  readonly difficulty: Difficulty | null;
  readonly platform: Platform | null;
  readonly requiredMachine?: string | null;
  readonly brainMachine?: Ticket["brainMachine"];
  readonly machinePinned?: boolean | undefined;
  readonly machineRequired?: boolean;
  readonly waitForSlot?: boolean;
  readonly enginePin?: ProgramId | undefined;
  readonly stated: boolean;
  readonly owner: OwnerChoice;
}

function brainMachineOf(input: StartInput): Ticket["brainMachine"] {
  return input.owner.machine === null && input.machinePinned !== true ? input.brainMachine : undefined;
}

function settleStart(input: StartInput, table: EngineTable, machines: readonly MachineChoice[], context: EngineContext, provider: ProgramId | null = null): StartChoice {
  const { owner } = input;
  const brain = brainMachineOf(input);
  const required = input.requiredMachine ?? brain?.name ?? null;
  const available = table.antigravity.filter((choice) => !context.antigravityOut?.has(choice.model));
  const startContext = input.kind === "writing" && available.length === 0
    ? { ...context, out: new Set([...context.out, "antigravity" as const]) }
    : context;
  const automatic = input.stated || input.kind === "writing" ? defaultEngine(input.kind, startContext) : null;
  const explicitAntigravity = input.kind === "writing" && table.antigravity.some((choice) => choice.model === owner.model);
  const engine = owner.engine ?? input.enginePin ?? (explicitAntigravity ? "antigravity" : provider ?? automatic);
  let fromTable = engine === null ? null : tableChoice(table, engine, input.difficulty);
  if (engine === "antigravity") {
    const candidates = machinesFor(input.platform, machines, owner.machine ?? required);
    if (owner.model === null) {
      const choices = available.length === 0 ? table.antigravity : available;
      const offered = (choice: ModelChoice, machine: MachineChoice) => offers(machine, engine, choice.model, owner.effort ?? choice.effort);
      fromTable = choices.find((choice) => candidates.some((machine) => !machine.loaded && offered(choice, machine)))
        ?? choices.find((choice) => candidates.some((machine) => offered(choice, machine)))
        ?? choices[0] ?? null;
    } else {
      fromTable = table.antigravity.find((choice) => choice.model === owner.model) ?? fromTable;
    }
  }
  const model = owner.model ?? fromTable?.model ?? null;
  const effort = owner.effort ?? fromTable?.effort ?? null;
  const candidates = input.platform !== null && engine !== null ? rankedMachines(input.platform, engine, machines, model, effort) : [];
  const machine = owner.machine ?? required ?? candidates[0]?.name ?? null;
  const missing = new Set<MissingPart>();
  const providerUnavailable = engine === null || (input.enginePin !== undefined &&
    (context.out.has(engine) || (engine === "antigravity" && model !== null && context.antigravityOut?.has(model))));
  if (!input.stated) {
    missing.add("defaults");
  } else if (providerUnavailable) {
    missing.add("provider");
  }
  const chosen = machine === null ? undefined : machines.find((entry) => entry.name === machine);
  if (machine === null) {
    if (engine !== null && input.platform !== null) {
      const candidates = machinesFor(input.platform, machines);
      if (candidates.length === 0) missing.add("machine");
      else if (!candidates.some((entry) => engineOn(entry, engine) !== undefined)) missing.add("engine");
      else if (model !== null && !candidates.some((entry) => engineOn(entry, engine)?.models.some((offered) => offered.id === model))) missing.add("model");
      else missing.add("effort");
    }
  } else if (required !== null && machine !== required) {
    missing.add("machine");
  } else if (chosen === undefined || (input.platform === "android") !== (chosen.platform === "android")) {
    missing.add("machine");
  } else if ((brain && (chosen.loaded || chosen.free === 0)) || ((input.machinePinned === true || input.waitForSlot === true) && chosen.free === 0 && !chosen.loaded)) {
    missing.add("slot");
  } else if (engine !== null && engineOn(chosen, engine) === undefined) {
    missing.add("engine");
  } else if (engine !== null && model !== null && effort !== null && !offers(chosen, engine, model, effort)) {
    missing.add(engineOn(chosen, engine)?.models.some((offered) => offered.id === model) === true ? "effort" : "model");
  }
  if ((machine === null || engine === null || model === null || effort === null) && missing.size === 0) {
    missing.add("defaults");
  }
  return {
    machine,
    engine,
    model,
    effort,
    by: {
      machine: brain ? "brain" : owner.machine === null && input.machinePinned !== true ? "default" : "owner",
      engine: owner.engine === null && input.enginePin === undefined ? "default" : "owner",
      model: owner.model === null ? "default" : "owner",
      effort: owner.effort === null ? "default" : "owner",
    },
    missing: missingParts.filter((part) => missing.has(part)),
  };
}

function offerGap(machines: readonly MachineChoice[], engine: ProgramId, model: string, effort: string): ProviderGap["missing"] | null {
  if (machines.some((machine) => offers(machine, engine, model, effort))) return null;
  const offered = machines.flatMap((machine) => engineOn(machine, engine) ?? []);
  if (offered.length === 0) return machines.some((machine) => machine.signedOut?.includes(engine)) ? "signIn" : "engine";
  return offered.some((offer) => offer.models.some(({ id }) => id === model)) ? "effort" : "model";
}

export function resolveStart(input: StartInput, table: EngineTable, machines: readonly MachineChoice[], context: EngineContext = noEngineContext): StartChoice {
  const preferred = settleStart(input, table, machines, context);
  const { owner } = input;
  if (!input.stated || input.kind === "writing" || owner.engine !== null || input.enginePin !== undefined || preferred.missing.includes("machine")) return preferred;
  const brain = brainMachineOf(input);
  const named = owner.machine ?? input.requiredMachine ?? brain?.name ?? null;
  const places = machinesFor(input.platform, machines, named);
  const elsewhere = brain?.constraint === "soft" && input.machineRequired !== true ? machinesFor(input.platform, machines) : [];
  const skipped: ProviderGap[] = [];
  const explained = (choice: StartChoice, movedFrom?: string): StartChoice => skipped.length === 0 ? choice
    : { ...choice, by: { ...choice.by, skipped, ...(movedFrom === undefined ? {} : { movedFrom }) } };
  for (const engine of context.order) {
    const row = tableChoice(table, engine, input.difficulty);
    if (engine === "antigravity" || row === null) continue;
    const model = owner.model ?? row.model;
    const effort = owner.effort ?? row.effort;
    if (context.out.has(engine)) {
      const reason = context.reasons?.get(engine);
      skipped.push({ engine, missing: "out", machine: null, model, effort, ...(reason === undefined ? {} : { reason }) });
      continue;
    }
    if (engine === "dsh" && skipped.some((gap) => gap.missing !== "out")) {
      skipped.push({ engine, missing: "reserved", machine: null, model, effort });
      continue;
    }
    const missing = offerGap(places, engine, model, effort);
    if (missing === null) return explained(settleStart(input, table, machines, context, engine));
    skipped.push({ engine, missing, machine: named ?? (places.length === 1 ? places[0]?.name ?? null : null), model, effort });
    if (brain !== undefined && elsewhere.some((machine) => offers(machine, engine, model, effort))) {
      return explained(settleStart({ ...input, requiredMachine: null, brainMachine: undefined }, table, machines, context, engine), brain.name);
    }
  }
  return explained(preferred);
}

export function providerSettled(choice: StartChoice): boolean {
  return choice.engine !== null && !choice.missing.some((part) => part === "defaults" || part === "provider" || part === "engine" || part === "model" || part === "effort");
}

export function isComplete(choice: StartChoice): boolean {
  return choice.missing.length === 0 && choice.machine !== null && choice.engine !== null && choice.model !== null && choice.effort !== null;
}

export function waitsForProvider(choice: StartChoice): boolean {
  return choice.missing.length === 1 && choice.missing[0] === "provider";
}

export function hasStartPins(ticket: Pick<Ticket, "brainMachine" | "machinePinned" | "enginePin">): boolean {
  return ticket.brainMachine !== undefined || ticket.machinePinned === true || ticket.enginePin !== undefined;
}

export function requiredMachineFor(ticket: Pick<Ticket, "brainMachine" | "machinePinned" | "requiredMachine" | "ownerChoice">, owner = ticket.ownerChoice): string | null {
  if (ticket.machinePinned === true) return owner.machine ?? ticket.requiredMachine;
  return ticket.requiredMachine ?? (ticket.brainMachine ? owner.machine ?? ticket.brainMachine.name : null);
}

export function canQueueStart(ticket: Pick<Ticket, "brainMachine" | "machinePinned" | "enginePin" | "platform" | "phone">, choice: StartChoice): boolean {
  if ((ticket.platform === "android" || needsPhone(ticket)) && choice.missing.length === 1 && choice.missing[0] === "machine") return true;
  return isComplete(choice) || waitsForProvider(choice) || (hasStartPins(ticket) && !choice.missing.includes("defaults"));
}

export const ChoiceChange = z.object({
  machine: z.string().min(1).max(63).nullable().optional(),
  engine: ProgramId.nullable().optional(),
  model: ModelName.nullable().optional(),
  effort: EffortName.nullable().optional(),
});
export type ChoiceChange = z.infer<typeof ChoiceChange>;

export const ChainChoice = ChoiceChange.extend({ ticket: z.number().int().positive() });
export type ChainChoice = z.infer<typeof ChainChoice>;

export function applyChange(owner: OwnerChoice, change: ChoiceChange): OwnerChoice {
  return {
    machine: change.machine === undefined ? owner.machine : change.machine,
    engine: change.engine === undefined ? owner.engine : change.engine,
    model: change.model === undefined ? owner.model : change.model,
    effort: change.effort === undefined ? owner.effort : change.effort,
  };
}

export function ownerGivesUnoffered(owner: OwnerChoice, choice: StartChoice, machines: readonly MachineChoice[], required: string | null = null): boolean {
  if (owner.machine !== null && !machines.some((machine) => machine.name === owner.machine)) {
    return true;
  }
  if (owner.machine !== null && required !== null && owner.machine !== required) {
    return true;
  }
  const machine = machines.find((entry) => entry.name === choice.machine);
  if (owner.engine !== null && machine !== undefined && engineOn(machine, owner.engine) === undefined) {
    return true;
  }
  if ((owner.model !== null || owner.effort !== null) && choice.engine !== null && choice.model !== null && choice.effort !== null) {
    return machine === undefined || !offers(machine, choice.engine, choice.model, choice.effort);
  }
  return false;
}
