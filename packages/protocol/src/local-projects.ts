import { z } from "zod";
import { TargetName } from "./commands.js";
import { LocalProjectId, LocalProjectSlug } from "./repositories.js";
import { LocalProjectName, LocalSources, LocalWorkstream, LocalWorkstreams, WorkstreamCreate } from "./local-workstreams.js";
import { FolderPath } from "./storage.js";

export const LocalProjectPath = FolderPath;

export const LocalProjectMachine = TargetName.max(63);

export const LocalProject = z.object({
  id: LocalProjectId,
  name: LocalProjectName,
  path: LocalProjectPath,
  machines: z.array(LocalProjectMachine).nullable(),
  active: z.boolean(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type LocalProject = z.infer<typeof LocalProject>;

export const LocalProjectCreate = z.strictObject({
  slug: LocalProjectSlug.optional(),
  name: LocalProjectName,
  path: LocalProjectPath,
  machines: z.array(LocalProjectMachine).min(1).max(50).optional(),
  scaffold: z.literal(true).optional(),
  adopt: z.literal(true).describe("Adopt the existing non-empty folder: a worker drafts a migration plan that the owner approves before anything changes").optional(),
  workstreams: z.array(WorkstreamCreate).max(50).optional(),
});
export type LocalProjectCreate = z.infer<typeof LocalProjectCreate>;

export const LocalProjectCreated = z.object({
  project: LocalProject,
  scaffold: z.discriminatedUnion("state", [
    z.object({ machine: LocalProjectMachine, state: z.literal("created"), commit: z.string() }),
    z.object({ machine: LocalProjectMachine, state: z.literal("existing") }),
  ]).optional(),
});
export type LocalProjectCreated = z.infer<typeof LocalProjectCreated>;

export const LocalProjectAdoptionStarted = z.object({
  adoption: z.object({ id: LocalProjectId, name: LocalProjectName, path: LocalProjectPath, ticket: z.number().int().positive(), reference: z.string(), topic: z.string() }),
});
export type LocalProjectAdoptionStarted = z.infer<typeof LocalProjectAdoptionStarted>;

export const LocalProjectCreateReply = z.union([LocalProjectCreated, LocalProjectAdoptionStarted]);
export type LocalProjectCreateReply = z.infer<typeof LocalProjectCreateReply>;

export const LocalProjectChange = z.strictObject({
  name: LocalProjectName.optional(),
  path: LocalProjectPath.optional(),
  machines: z.array(LocalProjectMachine).min(1).max(50).nullable().optional(),
  active: z.literal(true).optional(),
});
export type LocalProjectChange = z.infer<typeof LocalProjectChange>;

export const localProjectProblems = ["not-absolute", "not-found", "not-directory", "not-readable", "not-writable", "unreachable"] as const;
export const LocalProjectProblem = z.enum(localProjectProblems);
export type LocalProjectProblem = z.infer<typeof LocalProjectProblem>;

export const LocalProjectTarget = z.object({ id: LocalProjectId, path: LocalProjectPath });
export type LocalProjectTarget = z.infer<typeof LocalProjectTarget>;

export const LocalProjectDeclared = z.object({
  workstreams: z.array(LocalWorkstream).max(50),
  implicit: z.array(LocalWorkstream).max(50).optional(),
  sources: z.array(z.object({ name: z.string(), kind: z.enum(["file", "folder"]), path: z.string().optional() })).max(100),
});
export type LocalProjectDeclared = z.infer<typeof LocalProjectDeclared>;

export interface KnownWorkstream extends LocalWorkstream {
  readonly implicit?: true;
}

export function knownWorkstreams(declared: Pick<LocalProjectDeclared, "workstreams" | "implicit">): KnownWorkstream[] {
  return [...declared.workstreams, ...(declared.implicit ?? []).map((workstream) => ({ ...workstream, implicit: true as const }))];
}

export function workstreamList(declared: Pick<LocalProjectDeclared, "workstreams" | "implicit">): string {
  const all = knownWorkstreams(declared);
  return all.length === 0 ? "none" : all.map((item) => `${item.id} (${item.path}${item.implicit === true ? ", a folder not declared yet" : ""})`).join(", ");
}

export const LocalProjectReach = LocalProjectTarget.extend({
  reachable: z.boolean(),
  problem: LocalProjectProblem.optional(),
  declared: LocalProjectDeclared.optional(),
});
export type LocalProjectReach = z.infer<typeof LocalProjectReach>;

export const SetLocalProjects = z.object({ type: z.literal("projects.set"), projects: z.array(LocalProjectTarget).max(500) });
export type SetLocalProjects = z.infer<typeof SetLocalProjects>;

export const LocalProjectList = z.object({ projects: z.array(LocalProject) });
export type LocalProjectList = z.infer<typeof LocalProjectList>;

export function localProjectAllows(project: { readonly machines: readonly string[] | null }, machine: string): boolean {
  return project.machines === null || project.machines.includes(machine);
}

export function localProjectTargets(projects: readonly LocalProject[], machine: string): LocalProjectTarget[] {
  return projects.filter((project) => project.active && localProjectAllows(project, machine)).map(({ id, path }) => ({ id, path }));
}

export interface LocalProjectReporter {
  readonly name: string;
  readonly online: boolean;
  readonly report: { readonly localProjects?: readonly LocalProjectReach[] | undefined } | null;
}

export function reachesLocalProject(project: Pick<LocalProject, "id" | "path" | "machines" | "active">, machine: LocalProjectReporter): boolean {
  return project.active && machine.online && localProjectAllows(project, machine.name)
    && (machine.report?.localProjects ?? []).some((reach) => reach.id === project.id && reach.path === project.path && reach.reachable);
}

export function localProjectMachines(project: Pick<LocalProject, "id" | "path" | "machines" | "active">, machines: readonly LocalProjectReporter[]): string[] {
  return machines.filter((machine) => reachesLocalProject(project, machine)).map((machine) => machine.name);
}

export function localProjectSlug(name: string): string {
  const slug = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/, "");
  return slug === "" ? "project" : slug;
}

const ScaffoldReason = z.string().min(1).max(2000);

export const ScaffoldResult = z.discriminatedUnion("state", [
  z.object({ state: z.literal("created"), commit: z.string().regex(/^[0-9a-f]{40,64}$/) }),
  z.object({ state: z.literal("existing") }),
  z.object({ state: z.literal("refused"), reason: ScaffoldReason }),
  z.object({ state: z.literal("unavailable"), reason: ScaffoldReason }),
  z.object({ state: z.literal("failed"), reason: ScaffoldReason }),
]);
export type ScaffoldResult = z.infer<typeof ScaffoldResult>;

export const ScaffoldTarget = LocalProjectTarget.extend({ name: LocalProjectName, workstreams: LocalWorkstreams.optional() });
export type ScaffoldTarget = z.infer<typeof ScaffoldTarget>;

export const ScaffoldLocalProject = z.object({ type: z.literal("projects.scaffold"), id: z.uuid(), project: ScaffoldTarget });
export type ScaffoldLocalProject = z.infer<typeof ScaffoldLocalProject>;

export const ScaffoldReply = z.object({ type: z.literal("projects.scaffold.reply"), id: z.uuid(), result: ScaffoldResult });
export type ScaffoldReply = z.infer<typeof ScaffoldReply>;

export const LocalProjectChangeRequest = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("add-workstream"), workstream: LocalWorkstream }),
  z.strictObject({ kind: z.literal("set-sources"), sources: LocalSources }),
]);
export type LocalProjectChangeRequest = z.infer<typeof LocalProjectChangeRequest>;

export const ProjectChangeResult = z.discriminatedUnion("state", [
  z.object({ state: z.literal("changed"), commit: z.string().regex(/^[0-9a-f]{40,64}$/), declared: LocalProjectDeclared }),
  z.object({ state: z.literal("refused"), reason: ScaffoldReason }),
  z.object({ state: z.literal("unavailable"), reason: ScaffoldReason }),
  z.object({ state: z.literal("failed"), reason: ScaffoldReason }),
]);
export type ProjectChangeResult = z.infer<typeof ProjectChangeResult>;

export const ChangeLocalProject = z.object({ type: z.literal("projects.change"), id: z.uuid(), project: LocalProjectTarget, change: LocalProjectChangeRequest });
export type ChangeLocalProject = z.infer<typeof ChangeLocalProject>;

export const ChangeLocalProjectReply = z.object({ type: z.literal("projects.change.reply"), id: z.uuid(), result: ProjectChangeResult });
export type ChangeLocalProjectReply = z.infer<typeof ChangeLocalProjectReply>;

export const WorkstreamAdd = WorkstreamCreate;
export type WorkstreamAdd = WorkstreamCreate;

export const LocalSourcesChange = z.strictObject({ sources: LocalSources });
export type LocalSourcesChange = z.infer<typeof LocalSourcesChange>;

export const LocalProjectDeclaration = z.object({ project: LocalProject, machine: LocalProjectMachine, commit: z.string(), declared: LocalProjectDeclared });
export type LocalProjectDeclaration = z.infer<typeof LocalProjectDeclaration>;
