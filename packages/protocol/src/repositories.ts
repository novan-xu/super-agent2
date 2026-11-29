import { z } from "zod";

export const RepositoryName = z
  .string()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/)
  .refine((name) => !name.endsWith("/.") && !name.endsWith("/.."), { message: "is not a repository name" });
export type RepositoryName = z.infer<typeof RepositoryName>;

export const localProjectPrefix = "local:";

export const LocalProjectSlug = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62})$/);
export type LocalProjectSlug = z.infer<typeof LocalProjectSlug>;

export const LocalProjectId = z.string().regex(/^local:[a-z0-9](?:[a-z0-9-]{0,62})$/);
export type LocalProjectId = z.infer<typeof LocalProjectId>;

export const ProjectName = z.union([RepositoryName, LocalProjectId]);
export type ProjectName = z.infer<typeof ProjectName>;

export const projectKinds = ["github", "local"] as const;
export type ProjectKind = (typeof projectKinds)[number];

export type Project =
  | { readonly kind: "github"; readonly repository: RepositoryName }
  | { readonly kind: "local"; readonly id: LocalProjectId };

export function isLocalProjectId(name: string | null | undefined): boolean {
  return typeof name === "string" && LocalProjectId.safeParse(name).success;
}

export function projectOf(name: string): Project | undefined {
  if (LocalProjectId.safeParse(name).success) return { kind: "local", id: name };
  return RepositoryName.safeParse(name).success ? { kind: "github", repository: name } : undefined;
}

export function localProjectRefusal(name: string, tool: string): string | undefined {
  return isLocalProjectId(name)
    ? `${name} is a local folder project, which has no GitHub issues or pull requests, so ${tool} cannot use it. Use start_light_task or open_task_ticket with project ${name} for work in it.`
    : undefined;
}
