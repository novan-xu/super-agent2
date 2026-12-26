import {
  isLocalProjectId,
  LocalProject,
  type LocalProjectChange,
  type LocalProjectCreate,
  LocalProjectId,
  localProjectMachines,
  localProjectPrefix,
  type LocalProjectChangeRequest,
  LocalProjectDeclared,
  type LocalProjectReporter,
  type LocalProjectTarget,
  type ProjectChangeResult,
  reachesLocalProject,
  knownWorkstreams,
  projectLevel,
  localProjectAllows,
  type MachineStatus,
  type ScaffoldResult,
  type ScaffoldTarget,
  localProjectSlug,
  openTicketStates,
} from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";

export type LocalProjectOutcome =
  | { readonly ok: true; readonly project: LocalProject }
  | { readonly ok: false; readonly status: 404 | 409; readonly reason: string };

export interface LocalProjects {
  list(all?: boolean): LocalProject[];
  get(id: string): LocalProject | undefined;
  active(id: string): LocalProject | undefined;
  idFor(input: Pick<LocalProjectCreate, "slug" | "name">): { readonly ok: true; readonly id: string } | { readonly ok: false; readonly status: 409; readonly reason: string };
  create(input: LocalProjectCreate): LocalProjectOutcome;
  change(id: string, change: LocalProjectChange): LocalProjectOutcome;
  deactivate(id: string): LocalProjectOutcome;
  machinesFor(id: string, machines: readonly LocalProjectReporter[]): string[];
  lastDeclared(project: LocalProject, statuses: readonly MachineStatus[]): LocalProjectDeclared | undefined;
  subscribe(listener: () => void): () => void;
}

const Row = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  machines: z.string().nullable(),
  active: z.number().int(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});

function projectOf(row: unknown): LocalProject | undefined {
  const value = Row.parse(row);
  let machines: unknown = null;
  try {
    machines = value.machines === null ? null : JSON.parse(value.machines);
  } catch {
    machines = null;
  }
  const parsed = LocalProject.safeParse({
    id: value.id, name: value.name, path: value.path, machines, active: value.active === 1, createdAt: value.created_at, updatedAt: value.updated_at,
  });
  return parsed.success ? parsed.data : undefined;
}

function machineList(machines: readonly string[] | null | undefined): string | null {
  return machines === null || machines === undefined ? null : JSON.stringify([...new Set(machines)].sort());
}

export function createLocalProjects(database: HubDatabase, clock: Clock): LocalProjects {
  const { connection } = database;
  const listeners = new Set<() => void>();
  const selectAll = connection.prepare("SELECT * FROM local_projects ORDER BY name COLLATE NOCASE, id");
  const selectActive = connection.prepare("SELECT * FROM local_projects WHERE active = 1 ORDER BY name COLLATE NOCASE, id");
  const selectOne = connection.prepare("SELECT * FROM local_projects WHERE id = ?");
  const insert = connection.prepare("INSERT INTO local_projects (id, name, path, machines, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)");
  const update = connection.prepare("UPDATE local_projects SET name = ?, path = ?, machines = ?, active = ?, updated_at = ? WHERE id = ?");
  const keepDeclared = connection.prepare(`INSERT INTO local_project_declarations (project, path, declared) VALUES (?, ?, ?)
    ON CONFLICT (project) DO UPDATE SET path = excluded.path, declared = excluded.declared WHERE path <> excluded.path OR declared <> excluded.declared`);
  const keptDeclared = connection.prepare("SELECT declared FROM local_project_declarations WHERE project = ? AND path = ?");
  const openTickets = connection.prepare(
    `SELECT count(*) AS count FROM tickets WHERE project = ? COLLATE NOCASE AND state IN (${openTicketStates.map(() => "?").join(", ")})`,
  );

  const changed = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        continue;
      }
    }
  };
  const get = (id: string): LocalProject | undefined => {
    if (!isLocalProjectId(id)) return undefined;
    const row = selectOne.get(id);
    return row === undefined ? undefined : projectOf(row);
  };
  const notFound = (id: string): LocalProjectOutcome => ({ ok: false, status: 404, reason: `There is no local project ${id}.` });
  const save = (project: LocalProject): LocalProjectOutcome => {
    const now = clock.now();
    update.run(project.name, project.path, machineList(project.machines), Number(project.active), now, project.id);
    changed();
    const saved = get(project.id);
    return saved === undefined ? notFound(project.id) : { ok: true, project: saved };
  };

  const idFor = (input: Pick<LocalProjectCreate, "slug" | "name">): { readonly ok: true; readonly id: string } | { readonly ok: false; readonly status: 409; readonly reason: string } => {
    const base = input.slug ?? localProjectSlug(input.name);
    const explicit = input.slug !== undefined;
    let id = `${localProjectPrefix}${base}`;
    for (let suffix = 2; get(id) !== undefined; suffix += 1) {
      if (explicit) return { ok: false, status: 409, reason: `The local project ${id} already exists.` };
      id = `${localProjectPrefix}${base.slice(0, 56)}-${suffix}`;
    }
    return LocalProjectId.safeParse(id).success ? { ok: true, id } : { ok: false, status: 409, reason: `${id} is not a local project identifier.` };
  };

  return {
    list: (all = false) => (all ? selectAll : selectActive).all().flatMap((row) => projectOf(row) ?? []),
    get,
    active: (id) => {
      const project = get(id);
      return project?.active === true ? project : undefined;
    },
    idFor,
    create: (input) => {
      const chosen = idFor(input);
      if (!chosen.ok) return chosen;
      const { id } = chosen;
      const now = clock.now();
      insert.run(id, input.name, input.path, machineList(input.machines), now, now);
      changed();
      const created = get(id);
      return created === undefined ? notFound(id) : { ok: true, project: created };
    },
    change: (id, change) => {
      const project = get(id);
      if (project === undefined) return notFound(id);
      return save({
        ...project,
        ...(change.name === undefined ? {} : { name: change.name }),
        ...(change.path === undefined ? {} : { path: change.path }),
        ...(change.machines === undefined ? {} : { machines: change.machines }),
        ...(change.active === true ? { active: true } : {}),
      });
    },
    deactivate: (id) => {
      const project = get(id);
      if (project === undefined) return notFound(id);
      if (!project.active) return { ok: true, project };
      const open = z.object({ count: z.number().int() }).parse(openTickets.get(id, ...openTicketStates)).count;
      if (open > 0) {
        return { ok: false, status: 409, reason: `The local project ${id} still has ${open} open ticket${open === 1 ? "" : "s"}; finish or stop them first.` };
      }
      return save({ ...project, active: false });
    },
    machinesFor: (id, machines) => {
      const project = get(id);
      return project === undefined ? [] : localProjectMachines(project, machines);
    },
    lastDeclared: (project, statuses) => {
      const declared = declaredOn(project, statuses);
      if (declared !== undefined) {
        keepDeclared.run(project.id, project.path, JSON.stringify(declared));
        return declared;
      }
      const kept = keptDeclared.get(project.id, project.path);
      return kept === undefined ? undefined : LocalProjectDeclared.parse(JSON.parse(z.object({ declared: z.string() }).parse(kept).declared));
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type ProjectChangeOutcome =
  | { readonly ok: true; readonly machine: string; readonly declared: LocalProjectDeclared }
  | { readonly ok: false; readonly status: 409 | 503; readonly reason: string; readonly machine?: string };

export function declaredOn(project: Pick<LocalProject, "id" | "path" | "machines" | "active">, statuses: readonly MachineStatus[]): LocalProjectDeclared | undefined {
  for (const status of statuses) {
    if (!reachesLocalProject(project, status)) continue;
    const declared = status.report?.localProjects?.find((reach) => reach.id === project.id && reach.path === project.path)?.declared;
    if (declared !== undefined) return declared;
  }
  return undefined;
}

export function lastDeclared(project: Pick<LocalProject, "id" | "path" | "machines" | "active">, statuses: readonly MachineStatus[]): LocalProjectDeclared | undefined {
  const current = declaredOn(project, statuses);
  if (current !== undefined) return current;
  for (const status of statuses) {
    const declared = status.report?.localProjects?.find((reach) => reach.id === project.id && reach.path === project.path)?.declared;
    if (declared !== undefined) return declared;
  }
  return undefined;
}

export function projectOutputPath(declared: LocalProjectDeclared | undefined, workstream: string | undefined, path: string): string | undefined {
  const known = declared === undefined ? [] : knownWorkstreams(declared);
  const named = workstream === projectLevel ? undefined : workstream;
  return projectWatchPath(declared, named ?? (known.length === 1 ? known[0]!.id : undefined), undefined, path);
}

export function projectWatchPath(declared: LocalProjectDeclared | undefined, workstream: string | undefined, source: string | undefined, path: string): string | undefined {
  const inner = path.replace(/^\/+/, "");
  const join = (base: string) => [base, inner].filter((part) => part !== "" && part !== ".").join("/").replace(/\/\.(?=\/|$)/g, "");
  if (source !== undefined) {
    const found = declared?.sources.find((item) => item.name === source);
    return found?.path === undefined || found.kind !== "folder" ? undefined : join(found.path);
  }
  if (path.startsWith("/") || workstream === undefined || workstream === projectLevel) return join("");
  const folder = declared === undefined ? undefined : knownWorkstreams(declared).find((item) => item.id === workstream)?.path;
  return folder === undefined ? undefined : join(folder);
}

export async function changeOnMachine(
  project: Pick<LocalProject, "id" | "path" | "machines" | "active">,
  statuses: readonly MachineStatus[],
  change: (declared: LocalProjectDeclared | undefined) => LocalProjectChangeRequest | string,
  send: (machine: string, project: LocalProjectTarget, change: LocalProjectChangeRequest) => Promise<ProjectChangeResult | undefined>,
): Promise<ProjectChangeOutcome> {
  const candidates = statuses.filter((status) => status.report?.localProjectChanges === true && reachesLocalProject(project, status)).sort((a, b) => a.name.localeCompare(b.name));
  const reasons: string[] = [];
  for (const status of candidates) {
    const declared = status.report?.localProjects?.find((reach) => reach.id === project.id && reach.path === project.path)?.declared;
    const request = change(declared);
    if (typeof request === "string") return { ok: false, status: 409, reason: request, machine: status.name };
    const result = await send(status.name, { id: project.id, path: project.path }, request);
    if (result === undefined) {
      reasons.push(`${status.name} did not answer`);
      continue;
    }
    if (result.state === "changed") return { ok: true, machine: status.name, declared: result.declared };
    if (result.state === "unavailable") {
      reasons.push(`${status.name}: ${result.reason}`);
      continue;
    }
    return { ok: false, status: 409, reason: result.reason, machine: status.name };
  }
  return {
    ok: false,
    status: 503,
    reason: candidates.length === 0 ? "No online machine that reaches this local project can change it." : `No machine could change the project: ${reasons.join("; ")}.`,
  };
}

export interface ScaffoldPlace {
  readonly machine: string;
  readonly result: ScaffoldResult;
}

export type ScaffoldOutcome =
  | { readonly ok: true; readonly machine: string; readonly result: Extract<ScaffoldResult, { state: "created" | "existing" }> }
  | { readonly ok: false; readonly status: 409 | 503; readonly reason: string; readonly machine?: string };

export async function scaffoldOnMachine(
  target: ScaffoldTarget & { readonly machines: readonly string[] | null },
  statuses: readonly MachineStatus[],
  send: (machine: string, project: ScaffoldTarget) => Promise<ScaffoldResult | undefined>,
): Promise<ScaffoldOutcome> {
  const reachOf = (status: MachineStatus) => status.report?.localProjects?.find((reach) => reach.id === target.id && reach.path === target.path);
  const candidates = statuses
    .filter((status) => status.online && status.report?.localProjectScaffold === true && localProjectAllows(target, status.name))
    .filter((status) => reachOf(status)?.problem !== "not-absolute")
    .sort((a, b) => Number(reachOf(b)?.reachable === true) - Number(reachOf(a)?.reachable === true) || a.name.localeCompare(b.name));
  const reasons: string[] = [];
  const project = { id: target.id, name: target.name, path: target.path, ...(target.workstreams === undefined || target.workstreams.length === 0 ? {} : { workstreams: target.workstreams }) };
  for (const status of candidates) {
    const result = await send(status.name, project);
    if (result === undefined) {
      reasons.push(`${status.name} did not answer`);
      continue;
    }
    if (result.state === "created" || result.state === "existing") return { ok: true, machine: status.name, result };
    if (result.state === "unavailable") {
      reasons.push(`${status.name}: ${result.reason}`);
      continue;
    }
    return { ok: false, status: 409, reason: result.reason, machine: status.name };
  }
  return {
    ok: false,
    status: 503,
    reason: candidates.length === 0
      ? "No online machine that may work in this project can create its folder structure."
      : `No machine could reach the folder: ${reasons.join("; ")}.`,
  };
}
