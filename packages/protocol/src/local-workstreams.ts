import { z } from "zod";

export const LocalProjectName = z.string().trim().min(1).max(80).regex(/^[^\r\n]*$/);

export const printable = (value: string) => !/[\x00-\x1f\x7f]/.test(value);

export const relativeWithSlashes = (path: string) => !path.startsWith("/") && !path.includes("\\") && !/^[A-Za-z]:/.test(path) && !path.startsWith("~");

export const projectLevel = "project";

export const WorkstreamId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).refine((id) => id !== projectLevel, { message: `is not a workstream: every run works in a workstream` });
export type WorkstreamId = z.infer<typeof WorkstreamId>;

export const TicketWorkstream = WorkstreamId;
export type TicketWorkstream = z.infer<typeof TicketWorkstream>;

export const StoredWorkstream = z.union([WorkstreamId, z.literal(projectLevel)]);

export const workstreamDescription = "For a local project, the workstream the work runs in: the id of a declared workstream, or of a first-level folder of the project, which counts as a workstream without registration and is declared on its first run. Every run works in one workstream, and there is no project-level task. May be left out when the project has exactly one workstream";
export type StoredWorkstream = z.infer<typeof StoredWorkstream>;

export const projectLevelFolders: readonly string[] = ["AGENTS.md", "docs", "inputs", "shared", ".superagent2", ".git", ".gitattributes", ".gitignore", "node_modules"];

export function reservedFolder(name: string): boolean {
  return name.startsWith(".") || projectLevelFolders.some((reserved) => reserved.toLowerCase() === name.toLowerCase());
}

export const WorkstreamPath = z.string().min(1).max(120)
  .refine(printable, { message: "has a control character" })
  .refine((path) => !/[\\/:*?"<>|]/.test(path), { message: "is not a first-level folder name of the project" })
  .refine((path) => path.trim() === path && !path.endsWith(".") && !path.startsWith("."), { message: "starts or ends with a space or a dot" })
  .refine((path) => !projectLevelFolders.some((name) => name.toLowerCase() === path.toLowerCase()), { message: "is a project-level name" });

export const LocalWorkstream = z.strictObject({
  id: WorkstreamId,
  name: LocalProjectName,
  path: WorkstreamPath,
});
export type LocalWorkstream = z.infer<typeof LocalWorkstream>;

export const LocalSourceName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);

export const LocalSourcePath = z.string().min(1).max(1000)
  .refine(printable, { message: "has a control character" })
  .refine(relativeWithSlashes, { message: "is not relative to the project root with forward slashes" })
  .refine((path) => path.split("/").every((part) => part !== "" && part !== "."), { message: "has an empty or . part" });

export const localSourceKinds = ["file", "folder"] as const;

export const LocalSourceInclude = z.string().min(1).max(200)
  .refine(printable, { message: "has a control character" })
  .refine((pattern) => !pattern.startsWith("/") && !pattern.includes("\\") && !pattern.split("/").includes(".."), { message: "is not a pattern inside the folder" });

export const LocalSource = z.strictObject({
  name: LocalSourceName,
  path: LocalSourcePath,
  kind: z.enum(localSourceKinds),
  include: LocalSourceInclude.optional(),
});
export type LocalSource = z.infer<typeof LocalSource>;

const unique = <T>(items: readonly T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length;

export const LocalWorkstreams = z.array(LocalWorkstream).max(50)
  .refine((items) => unique(items, (item) => item.id), { message: "names a workstream id twice" })
  .refine((items) => unique(items, (item) => item.path.toLowerCase()), { message: "names a workstream folder twice" });

export const LocalSources = z.array(LocalSource).max(100)
  .refine((items) => unique(items, (item) => item.name), { message: "names a source twice" });

export function workstreamSlug(name: string): string {
  const slug = name.normalize("NFKD").toLowerCase().replace(/^[0-9]+[_\s-]+/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return slug === "" ? "workstream" : slug;
}


export const WorkstreamCreate = z.strictObject({
  id: WorkstreamId.optional(),
  name: LocalProjectName,
  path: WorkstreamPath.optional(),
});
export type WorkstreamCreate = z.infer<typeof WorkstreamCreate>;

export function resolveWorkstream(existing: readonly LocalWorkstream[], given: WorkstreamCreate): { readonly ok: true; readonly workstream: LocalWorkstream } | { readonly ok: false; readonly reason: string } {
  const path = given.path ?? given.name;
  const checked = WorkstreamPath.safeParse(path);
  if (!checked.success) return { ok: false, reason: `The workstream folder "${path}" ${checked.error.issues[0]?.message ?? "is not valid"}.` };
  if (existing.some((workstream) => workstream.path.toLowerCase() === path.toLowerCase())) return { ok: false, reason: `The workstream folder "${path}" is already declared.` };
  const base = given.id ?? workstreamSlug(given.name);
  let id = base;
  for (let suffix = 2; existing.some((workstream) => workstream.id === id); suffix += 1) {
    if (given.id !== undefined) return { ok: false, reason: `The workstream id ${id} is already declared.` };
    id = `${base.slice(0, 36)}-${suffix}`;
  }
  if (id === projectLevel) id = `${projectLevel}-work`;
  return { ok: true, workstream: { id, name: given.name, path } };
}

export const implicitWorkstreamLimit = 50;

export function implicitWorkstreams(declared: readonly LocalWorkstream[], folders: readonly string[]): LocalWorkstream[] {
  const found: LocalWorkstream[] = [];
  const names = [...new Set(folders)].filter((folder) => !reservedFolder(folder)).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  for (const folder of names) {
    if (found.length >= implicitWorkstreamLimit) break;
    const name = LocalProjectName.safeParse(folder.slice(0, 80));
    if (!name.success) continue;
    const resolved = resolveWorkstream([...declared, ...found], { name: name.data, path: folder });
    if (resolved.ok) found.push(resolved.workstream);
  }
  return found;
}

export function resolveWorkstreams(given: readonly WorkstreamCreate[]): { readonly ok: true; readonly workstreams: LocalWorkstream[] } | { readonly ok: false; readonly reason: string } {
  const workstreams: LocalWorkstream[] = [];
  for (const item of given) {
    const resolved = resolveWorkstream(workstreams, item);
    if (!resolved.ok) return resolved;
    workstreams.push(resolved.workstream);
  }
  return { ok: true, workstreams };
}
