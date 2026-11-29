import { z } from "zod";
import { TargetName } from "./commands.js";
import { LocalProjectId, LocalProjectSlug } from "./repositories.js";
import { FolderPath } from "./storage.js";

export const LocalProjectPath = FolderPath;

export const LocalProjectName = z.string().trim().min(1).max(80).regex(/^[^\r\n]*$/);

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
});
export type LocalProjectCreate = z.infer<typeof LocalProjectCreate>;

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

export const LocalProjectReach = LocalProjectTarget.extend({
  reachable: z.boolean(),
  problem: LocalProjectProblem.optional(),
});
export type LocalProjectReach = z.infer<typeof LocalProjectReach>;

export const SetLocalProjects = z.object({ type: z.literal("projects.set"), projects: z.array(LocalProjectTarget).max(500) });
export type SetLocalProjects = z.infer<typeof SetLocalProjects>;

export const LocalProjectList = z.object({ projects: z.array(LocalProject) });
export type LocalProjectList = z.infer<typeof LocalProjectList>;

export function localProjectAllows(project: Pick<LocalProject, "machines">, machine: string): boolean {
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
