import {
  type AdoptionDecision,
  adoptionDecisionText,
  AdoptionPlanEvent,
  type AdoptionTarget,
  type GeneratedText,
  type LocalProject,
  type LocalProjectAdoptionStarted,
  type LocalProjectCreate,
  type LocalProjectTarget,
  localProjectAllows,
  openTicketStates,
  parseAdoptionDecision,
  type Ticket,
  ticketReference,
  type WorkSender,
} from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import type { LocalProjects } from "./local-projects.js";
import type { TicketTurn } from "./ticket-versions.js";
import type { TicketService } from "./tickets.js";

const Row = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  machines: z.string().nullable(),
  ticket: z.number().int(),
  adopted_at: z.number().int().nullable(),
  created_at: z.number().int(),
});
type Row = z.infer<typeof Row>;

const EventRow = z.object({ attempt: z.number().int(), event: z.string() });

export class AdoptionRefused extends Error {
  constructor(message: string, readonly status: 404 | 409) {
    super(message);
  }
}

export interface AdoptionOptions {
  readonly database: HubDatabase;
  readonly clock: Clock;
  readonly tickets: TicketService;
  readonly localProjects: LocalProjects;
  readonly topicFor: (project: string, name: string, turn: TicketTurn | undefined) => string;
  readonly message: (ticket: number, text: string, from: WorkSender, turn?: TicketTurn) => { readonly ok: boolean };
}

export interface LocalProjectAdoptions {
  start(input: LocalProjectCreate, turn?: TicketTurn): LocalProjectAdoptionStarted;
  project(id: string): LocalProject | undefined;
  forTicket(ticket: number): AdoptionTarget | undefined;
  targets(machine: string): LocalProjectTarget[];
  adopted(ticket: Ticket): LocalProject | undefined;
  decide(ticket: number, plan: string, decision: AdoptionDecision, turn?: TicketTurn): { readonly id: string; readonly approved: boolean };
  subscribe(listener: () => void): () => void;
}

function machinesOf(row: Row): string[] | null {
  try {
    const parsed = z.array(z.string()).nullable().safeParse(row.machines === null ? null : JSON.parse(row.machines));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const sameFolder = (a: string, b: string) => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

export function adoptionTaskText(name: string, path: string, workstreams: readonly string[]): string {
  return [
    `Adopt the existing folder ${path} as the local project ${name}.`,
    "The owner wants the real work already in this folder to become a structure 3 local project without being recreated by hand.",
    "First take stock of the folder and write a migration plan as the adoption section below describes; the owner approves it before anything in the folder changes.",
    "After approval, write the documents of the structure from the old ones so that the project check passes.",
    ...(workstreams.length === 0 ? [] : [`The owner named these workstreams: ${workstreams.join(", ")}.`]),
  ].join("\n");
}

export function createLocalProjectAdoptions(options: AdoptionOptions): LocalProjectAdoptions {
  const { connection } = options.database;
  const listeners = new Set<() => void>();
  const insert = connection.prepare("INSERT INTO local_project_adoptions (id, name, path, machines, ticket, adopted_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)");
  const selectAll = connection.prepare("SELECT * FROM local_project_adoptions WHERE adopted_at IS NULL ORDER BY created_at");
  const selectTicket = connection.prepare("SELECT * FROM local_project_adoptions WHERE ticket = ?");
  const markAdopted = connection.prepare("UPDATE local_project_adoptions SET adopted_at = ? WHERE ticket = ? AND adopted_at IS NULL");
  const selectEvents = connection.prepare("SELECT attempt, event FROM ticket_work_events WHERE ticket_id = ? AND json_extract(event, '$.kind') IN ('adoption.plan', 'message') ORDER BY attempt, seq");

  const changed = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        continue;
      }
    }
  };
  const open = (row: Row): boolean => {
    if (row.adopted_at !== null) return false;
    const ticket = options.tickets.get(row.ticket);
    return ticket !== undefined && (openTicketStates as readonly string[]).includes(ticket.state);
  };
  const pending = (): Row[] => selectAll.all().map((raw) => Row.parse(raw)).filter(open);
  const projectOf = (row: Row): LocalProject => ({ id: row.id, name: row.name, path: row.path, machines: machinesOf(row), active: true, createdAt: row.created_at, updatedAt: row.created_at });

  const start = (input: LocalProjectCreate, turn?: TicketTurn): LocalProjectAdoptionStarted => {
    const chosen = options.localProjects.idFor(input);
    if (!chosen.ok) throw new AdoptionRefused(chosen.reason, 409);
    const busy = pending().find((row) => row.id === chosen.id || sameFolder(row.path, input.path));
    if (busy !== undefined) {
      const ticket = options.tickets.get(busy.ticket);
      throw new AdoptionRefused(`The folder ${busy.path} is already being adopted as ${busy.id}${ticket === undefined ? "" : ` by ticket ${ticketReference(ticket)}`}; finish or stop that ticket first.`, 409);
    }
    const registered = options.localProjects.list(true).find((project) => sameFolder(project.path, input.path));
    if (registered !== undefined) throw new AdoptionRefused(`The folder ${input.path} is already registered as the local project ${registered.id}.`, 409);
    const topic = options.topicFor(chosen.id, input.name, turn);
    const title: GeneratedText = { en: `Adopt ${input.name} as a local project`.slice(0, 200), zh: `接管文件夹为本地项目：${input.name}`.slice(0, 200) };
    const now = options.clock.now();
    const ticket = options.tickets.change((writes) => {
      const id = writes.open({
        form: "task", directDelivery: "transfer", repository: null, project: chosen.id, issues: [], title,
        summary: { en: `Inventory, migration plan, owner approval and verified move of ${input.path}`.slice(0, 200), zh: `清点、迁移计划、主人批准并校验移动：${input.path}`.slice(0, 200) },
        kind: "operation", conversation: topic,
        task: { task: adoptionTaskText(input.name, input.path, (input.workstreams ?? []).map((workstream) => workstream.name)), materials: [] },
      });
      writes.state(id, { kind: "operation", difficulty: "standard", difficultyReason: { en: "Mapping an existing folder to the standard structure needs judgement.", zh: "把已有文件夹对应到标准结构需要判断。" }, platform: "any" });
      insert.run(chosen.id, input.name, input.path, input.machines === undefined ? null : JSON.stringify([...new Set(input.machines)].sort()), id, now);
      writes.move(id, "waiting");
      const stored = writes.get(id);
      if (stored === undefined) throw new AdoptionRefused("The adoption ticket could not be read after opening.", 409);
      return stored;
    }, turn);
    changed();
    return { adoption: { id: chosen.id, name: input.name, path: input.path, ticket: ticket.id, reference: ticketReference(ticket), topic } };
  };

  const rowOfTicket = (ticket: number): Row | undefined => {
    const raw = selectTicket.get(ticket);
    return raw === undefined ? undefined : Row.parse(raw);
  };

  return {
    start,
    project: (id) => {
      const row = pending().find((item) => item.id === id);
      return row === undefined ? undefined : projectOf(row);
    },
    forTicket: (ticket) => {
      const row = rowOfTicket(ticket);
      return row === undefined || row.adopted_at !== null ? undefined : { id: row.id, name: row.name, path: row.path };
    },
    targets: (machine) => pending().filter((row) => localProjectAllows({ machines: machinesOf(row) }, machine)).map((row) => ({ id: row.id, path: row.path })),
    adopted: (ticket) => {
      const row = rowOfTicket(ticket.id);
      if (row === undefined || row.adopted_at !== null) return undefined;
      const machines = machinesOf(row);
      const created = options.localProjects.create({ slug: row.id.slice("local:".length), name: row.name, path: row.path, ...(machines === null ? {} : { machines }) });
      markAdopted.run(options.clock.now(), ticket.id);
      changed();
      if (!created.ok) throw new AdoptionRefused(`The folder was adopted, but the project could not be registered: ${created.reason}`, 409);
      return created.project;
    },
    decide: (ticket, plan, decision, turn) => {
      const row = rowOfTicket(ticket);
      const found = options.tickets.get(ticket);
      if (row === undefined || found === undefined) throw new AdoptionRefused("There is no adoption with this ticket.", 404);
      if (found.state !== "working") throw new AdoptionRefused("The adoption ticket is not working, so no plan waits for a decision.", 409);
      let latest: { readonly attempt: number; readonly id: string } | undefined;
      const decided = new Set<string>();
      for (const raw of selectEvents.all(ticket)) {
        const { attempt, event } = EventRow.parse(raw);
        const parsed: unknown = JSON.parse(event);
        const proposal = AdoptionPlanEvent.safeParse(parsed);
        if (proposal.success) {
          latest = { attempt, id: proposal.data.id };
          continue;
        }
        const text = typeof parsed === "object" && parsed !== null && Reflect.get(parsed, "from") === "owner" ? Reflect.get(parsed, "text") : undefined;
        const answer = typeof text === "string" ? parseAdoptionDecision(text) : undefined;
        if (answer !== undefined) decided.add(answer.id);
      }
      if (latest === undefined || latest.id !== plan) throw new AdoptionRefused("This plan is not the latest plan of the adoption.", 404);
      if (decided.has(plan)) throw new AdoptionRefused("This plan was decided already.", 409);
      const sent = options.message(ticket, adoptionDecisionText(plan, decision), "owner", turn);
      if (!sent.ok) throw new AdoptionRefused("The decision could not be sent to the worker.", 409);
      return { id: plan, approved: decision.approved };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
