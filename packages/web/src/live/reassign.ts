import { type ChoiceChange, type HiddenLevels, ticketMachines, engineOn, type MachineChoice, machinesFor, offers, type ProgramId, type StartChoice, type Ticket } from "@super-agent2/protocol";
import { type ChoiceOptions, choiceOptions, offersModel } from "./choice.js";

export interface ReassignDraft {
  readonly machine: string | null;
  readonly engine: ProgramId | null;
  readonly model: string | null;
  readonly effort: string | null;
}

export interface Unavailable {
  readonly machine: boolean;
  readonly engine: boolean;
  readonly model: boolean;
  readonly effort: boolean;
}

export function initialDraft(ticket: Ticket, choice: StartChoice | null = null, machines: readonly MachineChoice[] = []): ReassignDraft {
  const { machine, engine, model, effort } = choice ?? ticket;
  const draft = { machine, engine, model, effort };
  if (machine !== null) {
    return draft;
  }
  const target = (engine === null || model === null || effort === null ? undefined : machines.find((entry) => offers(entry, engine, model, effort)))
    ?? (engine === null ? undefined : machines.find((entry) => engineOn(entry, engine) !== undefined))
    ?? machines[0];
  return target === undefined ? draft : draftWithMachine(draft, target.name, machines);
}

export function draftUnavailable(draft: ReassignDraft, machines: readonly MachineChoice[]): Unavailable {
  const target = machines.find((machine) => machine.name === draft.machine);
  const { engine, model, effort } = draft;
  const listed = offersModel(target, engine, model);
  return {
    machine: draft.machine !== null && target === undefined,
    engine: engine !== null && engineOn(target, engine) === undefined,
    model: model !== null && !listed,
    effort: listed && engine !== null && model !== null && effort !== null && !offers(target, engine, model, effort),
  };
}

export function reassignMachines(ticket: Ticket, machines: readonly MachineChoice[]): MachineChoice[] {
  return machinesFor(ticket.platform, ticketMachines(ticket, machines)).map((machine) => ({
    ...machine,
    engines: ticket.kind === "writing" ? machine.engines : machine.engines.filter((offer) => offer.engine !== "antigravity"),
  }));
}

export function draftOptions(draft: ReassignDraft, machines: readonly MachineChoice[], hidden?: HiddenLevels): ChoiceOptions {
  return choiceOptions({ machines, choice: draft }, hidden);
}

export function draftWithMachine(draft: ReassignDraft, name: string, machines: readonly MachineChoice[]): ReassignDraft {
  const target = machines.find((machine) => machine.name === name);
  const engine = draft.engine !== null && engineOn(target, draft.engine) !== undefined ? draft.engine : (target?.engines[0]?.engine ?? null);
  const keepModel = engine !== null && engine === draft.engine && draft.model !== null && draft.effort !== null && offers(target, engine, draft.model, draft.effort);
  return { machine: name, engine, model: keepModel ? draft.model : null, effort: keepModel ? draft.effort : null };
}

export function draftWithEngine(draft: ReassignDraft, engine: ProgramId): ReassignDraft {
  return engine === draft.engine ? draft : { ...draft, engine, model: null, effort: null };
}

export function draftWithModel(draft: ReassignDraft, model: string, machines: readonly MachineChoice[]): ReassignDraft {
  if (model === "") {
    return { ...draft, model: null, effort: null };
  }
  const target = machines.find((machine) => machine.name === draft.machine);
  const keeps = draft.engine !== null && draft.effort !== null && offers(target, draft.engine, model, draft.effort);
  return { ...draft, model, effort: keeps ? draft.effort : null };
}

export function draftWithEffort(draft: ReassignDraft, effort: string): ReassignDraft {
  return draft.model === null ? draft : { ...draft, effort: effort === "" ? null : effort };
}

export function reassignChange(draft: ReassignDraft, machines: readonly MachineChoice[]): ChoiceChange | undefined {
  if (draft.machine === null || draft.engine === null || (draft.model !== null && draft.effort === null) || Object.values(draftUnavailable(draft, machines)).some(Boolean)) {
    return undefined;
  }
  const picked = draft.model !== null && draft.effort !== null;
  return { machine: draft.machine, engine: draft.engine, model: picked ? draft.model : null, effort: picked ? draft.effort : null };
}
