import { z } from "zod";
import { GeneratedText } from "./generated.js";
import { defaultBinaryPatterns } from "./local-project-files.js";
import { LocalProjectName, LocalSources, LocalWorkstreams, printable, relativeWithSlashes } from "./local-workstreams.js";
import { LocalProjectId } from "./repositories.js";

export const adoptionFileLimit = 50_000;
export const adoptionHashLimit = 64 * 1024 * 1024;
export const adoptionReplaceLimit = 2 * 1024 * 1024;
export const adoptionPlanFile = "adoption-plan.json";
export const adoptionInventoryFile = "inventory.json";
export const adoptionStagingFolder = ".superagent2-adoption";

export const AdoptionPath = z.string().min(1).max(1000)
  .refine(printable, { message: "has a control character" })
  .refine(relativeWithSlashes, { message: "is not relative to the folder with forward slashes" })
  .refine((path) => path.split("/").every((part) => part !== "" && part !== "." && part !== ".."), { message: "has an empty, . or .. part" });
export type AdoptionPath = z.infer<typeof AdoptionPath>;

export const AdoptionFile = z.object({
  path: AdoptionPath,
  size: z.number().int().nonnegative(),
  modified: z.number(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
});
export type AdoptionFile = z.infer<typeof AdoptionFile>;

export const AdoptionInventory = z.object({
  takenAt: z.number().int(),
  git: z.object({ head: z.string().regex(/^[0-9a-f]{40,64}$/).nullable() }).nullable(),
  folders: z.array(AdoptionPath).max(adoptionFileLimit),
  files: z.array(AdoptionFile).max(adoptionFileLimit),
});
export type AdoptionInventory = z.infer<typeof AdoptionInventory>;

const Reason = z.string().trim().min(1).max(500);

export const AdoptionMove = z.strictObject({ from: AdoptionPath, to: AdoptionPath });
export type AdoptionMove = z.infer<typeof AdoptionMove>;

export const AdoptionReplacement = z.strictObject({ from: AdoptionPath, into: z.array(AdoptionPath).min(1).max(20), reason: Reason });
export type AdoptionReplacement = z.infer<typeof AdoptionReplacement>;

export const AdoptionDeletion = z.strictObject({ path: AdoptionPath, reason: Reason });
export type AdoptionDeletion = z.infer<typeof AdoptionDeletion>;

export const AdoptionDocument = z.strictObject({ path: AdoptionPath, from: z.array(AdoptionPath).max(50).default([]), content: Reason });
export type AdoptionDocument = z.infer<typeof AdoptionDocument>;

export const AdoptionAbsolutePath = z.strictObject({ file: AdoptionPath, found: z.string().min(1).max(1000), replacement: z.string().min(1).max(1000) });
export type AdoptionAbsolutePath = z.infer<typeof AdoptionAbsolutePath>;

export const AdoptionPlan = z.strictObject({
  summary: GeneratedText,
  workstreams: LocalWorkstreams.min(1),
  moves: z.array(AdoptionMove).max(adoptionFileLimit),
  replaced: z.array(AdoptionReplacement).max(2000).default([]),
  deletions: z.array(AdoptionDeletion).max(adoptionFileLimit).default([]),
  documents: z.array(AdoptionDocument).max(500).default([]),
  sources: LocalSources.default([]),
  absolutePaths: z.array(AdoptionAbsolutePath).max(2000).default([]),
});
export type AdoptionPlan = z.infer<typeof AdoptionPlan>;

export const AdoptionTarget = z.object({ id: LocalProjectId, name: LocalProjectName, path: z.string().min(1).max(4096) });
export type AdoptionTarget = z.infer<typeof AdoptionTarget>;

export const AdoptionCounts = z.object({
  files: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  moved: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  replaced: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
  deletedBytes: z.number().int().nonnegative(),
  documents: z.number().int().nonnegative(),
});
export type AdoptionCounts = z.infer<typeof AdoptionCounts>;

export const AdoptionPlanEvent = z.object({
  kind: z.literal("adoption.plan"),
  id: z.uuid(),
  project: LocalProjectId,
  counts: AdoptionCounts,
  plan: AdoptionPlan,
});
export type AdoptionPlanEvent = z.infer<typeof AdoptionPlanEvent>;

export const AdoptedEvent = z.object({
  kind: z.literal("adoption.adopted"),
  project: LocalProjectId,
  commit: z.string().regex(/^[0-9a-f]{40,64}$/),
});
export type AdoptedEvent = z.infer<typeof AdoptedEvent>;

export const AdoptionDecision = z.strictObject({
  approved: z.boolean(),
  comment: z.string().trim().max(4000).optional(),
});
export type AdoptionDecision = z.infer<typeof AdoptionDecision>;

export const adoptionDecisionStates = ["pending", "approved", "rejected"] as const;

export const AdoptionPlanCard = z.object({
  ticket: z.number().int().positive(),
  id: z.uuid(),
  state: z.enum(adoptionDecisionStates),
  comment: z.string().nullable(),
});
export type AdoptionPlanCard = z.infer<typeof AdoptionPlanCard>;

const decisionPattern = /^\[adoption-plan ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\] (approved|rejected)(?:: ([\s\S]*))?$/;

export function adoptionDecisionText(id: string, decision: AdoptionDecision): string {
  const comment = decision.comment?.trim() ?? "";
  return `[adoption-plan ${id}] ${decision.approved ? "approved" : "rejected"}${comment === "" ? "" : `: ${comment}`}`;
}

export function parseAdoptionDecision(text: string): { readonly id: string; readonly approved: boolean; readonly comment: string } | undefined {
  const match = decisionPattern.exec(text.trim());
  if (match === null) return undefined;
  return { id: match[1]!, approved: match[2] === "approved", comment: match[3]?.trim() ?? "" };
}

export const adoptionProjectLevel: readonly string[] = ["AGENTS.md", "docs", "inputs", "shared", ".gitattributes", ".gitignore"];

const lower = (path: string) => path.toLowerCase();

function looksBinary(path: string): boolean {
  const name = lower(path.split("/").at(-1) ?? path);
  return defaultBinaryPatterns.some((pattern) => name.endsWith(pattern.slice(1)));
}

export function adoptionCounts(plan: AdoptionPlan, inventory: AdoptionInventory): AdoptionCounts {
  const sizes = new Map(inventory.files.map((file) => [file.path, file.size]));
  return {
    files: inventory.files.length,
    bytes: inventory.files.reduce((sum, file) => sum + file.size, 0),
    moved: plan.moves.filter((move) => move.from !== move.to).length,
    unchanged: plan.moves.filter((move) => move.from === move.to).length,
    replaced: plan.replaced.length,
    deleted: plan.deletions.length,
    deletedBytes: plan.deletions.reduce((sum, deletion) => sum + (sizes.get(deletion.path) ?? 0), 0),
    documents: plan.documents.length,
  };
}

export function adoptionPlanProblems(plan: AdoptionPlan, inventory: AdoptionInventory, limit = 40): string[] {
  const problems: string[] = [];
  const add = (problem: string) => problems.push(problem);
  const files = new Map(inventory.files.map((file) => [file.path, file]));
  const covered = new Map<string, string>();
  const cover = (path: string, how: string) => {
    if (!files.has(path)) {
      add(`${how} names ${path}, which is not a file of the inventory.`);
      return;
    }
    const earlier = covered.get(path);
    if (earlier !== undefined) add(`${path} is listed twice, in ${earlier} and in ${how}.`);
    else covered.set(path, how);
  };
  for (const move of plan.moves) cover(move.from, "moves");
  for (const item of plan.replaced) cover(item.from, "replaced");
  for (const item of plan.deletions) cover(item.path, "deletions");
  for (const file of inventory.files) {
    if (!covered.has(file.path)) add(`${file.path} is not in the plan; list it in moves, replaced or deletions.`);
  }
  for (const item of plan.replaced) {
    const file = files.get(item.from);
    if (file === undefined) continue;
    if (looksBinary(item.from)) add(`${item.from} is a binary file and cannot be replaced by a rewritten document; move it or list it for deletion.`);
    else if (file.size > adoptionReplaceLimit) add(`${item.from} is larger than ${adoptionReplaceLimit} bytes and cannot be replaced by a rewritten document; move it instead.`);
  }
  const workstreams = new Set(plan.workstreams.map((workstream) => lower(workstream.path)));
  const placed = (path: string, how: string) => {
    const top = lower(path.split("/")[0]!);
    if (top === ".git" || top === ".superagent2") add(`${how} ${path} is inside ${top}, which the runner manages.`);
    else if (!workstreams.has(top) && !adoptionProjectLevel.some((name) => lower(name) === top)) {
      add(`${how} ${path} is neither in a declared workstream folder nor at a project-level place (${adoptionProjectLevel.join(", ")}).`);
    } else if (path.split("/").length === 1 && workstreams.has(top)) add(`${how} ${path} is a workstream folder, not a file in it.`);
  };
  const targets = new Map<string, string>();
  for (const move of plan.moves) {
    placed(move.to, "The new path");
    const key = lower(move.to);
    const earlier = targets.get(key);
    if (earlier !== undefined) add(`${move.from} and ${earlier} both move to ${move.to}.`);
    else targets.set(key, move.from);
  }
  for (const document of plan.documents) {
    placed(document.path, "The document");
    if (targets.has(lower(document.path))) add(`The document ${document.path} would overwrite ${targets.get(lower(document.path))}, which moves there.`);
    for (const source of document.from) if (!files.has(source)) add(`The document ${document.path} is drawn from ${source}, which is not a file of the inventory.`);
  }
  for (const item of plan.replaced) {
    for (const path of item.into) {
      placed(path, "The replacement");
      if (targets.has(lower(path))) add(`${item.from} is replaced by ${path}, where ${targets.get(lower(path))} moves.`);
    }
  }
  const all = new Map([...plan.moves.map((move) => move.to), ...plan.documents.map((document) => document.path), ...plan.replaced.flatMap((item) => item.into)].map((path) => [lower(path), path]));
  for (const [key, path] of all) {
    const parts = key.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      const folder = all.get(parts.slice(0, index).join("/"));
      if (folder !== undefined) add(`${folder} is both a file and the folder of ${path}.`);
    }
  }
  if (problems.length <= limit) return problems;
  return [...problems.slice(0, limit), `… and ${problems.length - limit} more problems.`];
}

export function adoptionTable(plan: AdoptionPlan): string {
  const cell = (value: string) => value.replaceAll("|", "\\|");
  return [
    "| Old path | New path | Action |",
    "| --- | --- | --- |",
    ...plan.moves.map((move) => `| ${cell(move.from)} | ${cell(move.to)} | ${move.from === move.to ? "keep" : "move"} |`),
    ...plan.replaced.map((item) => `| ${cell(item.from)} | ${cell(item.into.join(", "))} | rewrite: ${cell(item.reason)} |`),
    ...plan.deletions.map((item) => `| ${cell(item.path)} | | delete: ${cell(item.reason)} |`),
  ].join("\n");
}
