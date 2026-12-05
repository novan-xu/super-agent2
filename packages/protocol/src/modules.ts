import { z } from "zod";
import {
  ConcretePortKind,
  FlowInputPort,
  type FlowNode,
  FlowOutputPort,
  type FlowPosition,
  FlowToolGroup,
  ModuleId,
  ModuleParameterName,
  type ModulePin,
  ModulePin as ModulePinSchema,
  ModuleVersion,
} from "./flows.js";
import { RepositoryName } from "./repositories.js";

export const moduleFolder = "modules";
export const moduleManifestFile = "module.json";
export const moduleReadme = "README.md";
export const moduleFileLimit = 60;
export const moduleFileBytes = 64 * 1024;
export const moduleBundleBytes = 256 * 1024;
export const defaultModuleLibrary = "novan-xu/super-agent-modules";
export const moduleCheckScriptPath = "tools/check-modules.mjs";

const ModuleFile = z.string().trim().min(1).max(200)
  .refine((path) => !/^(?:[A-Za-z]:|[\\/])/.test(path) && !path.split(/[\\/]/).some((part) => part === ".." || part === "" || part === "."), { message: "must be a relative path inside the module" });
const ScriptFile = ModuleFile.refine((path) => /\.(?:mjs|cjs|js)$/.test(path), { message: "must be a Node script ending in .mjs, .cjs or .js" });
const Note = z.string().trim().max(2000);

export const moduleParameterKinds = ["string", "number", "boolean", "json"] as const;
export const ModuleParameter = z.strictObject({
  name: ModuleParameterName,
  kind: z.enum(moduleParameterKinds),
  description: Note.optional(),
  required: z.boolean().optional(),
  default: z.json().optional(),
});
export type ModuleParameter = z.infer<typeof ModuleParameter>;

export const ModuleNodeTemplate = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("agent"), prompt: ModuleFile, separateSession: z.boolean().optional() }),
  z.strictObject({ kind: z.literal("script"), script: ScriptFile }),
  z.strictObject({ kind: z.literal("check"), script: ScriptFile, pass: z.strictObject({ exitCode: z.number().int().min(0).max(255) }) }),
]);
export type ModuleNodeTemplate = z.infer<typeof ModuleNodeTemplate>;

export const ModuleManifest = z.strictObject({
  schema: z.literal(1),
  id: ModuleId,
  version: ModuleVersion,
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(4000),
  node: ModuleNodeTemplate,
  inputs: z.array(FlowInputPort.extend({ kind: ConcretePortKind })).max(16),
  outputs: z.array(FlowOutputPort.extend({ kind: ConcretePortKind })).max(16),
  parameters: z.array(ModuleParameter).max(32).default([]),
  tools: z.array(FlowToolGroup).max(20).optional(),
  platform: z.enum(["windows", "macos", "any"]).optional(),
});
export type ModuleManifest = z.infer<typeof ModuleManifest>;

export const ModuleBundle = z.object({
  library: RepositoryName,
  id: ModuleId,
  version: ModuleVersion,
  commit: z.string().regex(/^[0-9a-f]{40,64}$/),
  manifest: ModuleManifest,
  files: z.record(z.string(), z.string().max(moduleFileBytes)),
});
export type ModuleBundle = z.infer<typeof ModuleBundle>;

function kindMatches(kind: ModuleParameter["kind"], value: unknown): boolean {
  if (kind === "string") return typeof value === "string";
  if (kind === "number") return typeof value === "number";
  if (kind === "boolean") return typeof value === "boolean";
  return true;
}

export function manifestProblems(manifest: ModuleManifest): string[] {
  const problems: string[] = [];
  for (const [side, ports] of [["input", manifest.inputs], ["output", manifest.outputs]] as const) {
    const seen = new Set<string>();
    for (const port of ports) {
      if (seen.has(port.name)) problems.push(`${moduleManifestFile}: two ${side} ports are named ${port.name}`);
      seen.add(port.name);
      if (port.schema !== undefined && port.kind !== "json") problems.push(`${moduleManifestFile}: port ${port.name} has a schema but is not a JSON port`);
    }
  }
  if (manifest.node.kind === "check") {
    for (const port of manifest.outputs) {
      if (manifest.inputs.find((input) => input.name === port.name)?.kind !== port.kind) problems.push(`${moduleManifestFile}: the check's output ${port.name} must pass through an input of the same name and kind`);
    }
  }
  const names = new Set<string>();
  for (const parameter of manifest.parameters) {
    if (names.has(parameter.name)) problems.push(`${moduleManifestFile}: two parameters are named ${parameter.name}`);
    names.add(parameter.name);
    if (parameter.default !== undefined && !kindMatches(parameter.kind, parameter.default)) problems.push(`${moduleManifestFile}: the default of ${parameter.name} is not a ${parameter.kind}`);
  }
  return problems;
}

export function moduleFolderProblems(folder: string, files: Readonly<Record<string, string>>): string[] {
  const problems: string[] = [];
  const text = files[moduleManifestFile];
  if (text === undefined) return [`${folder}: no ${moduleManifestFile}`];
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^﻿/u, ""));
  } catch {
    return [`${folder}/${moduleManifestFile}: not valid JSON`];
  }
  const parsed = ModuleManifest.safeParse(value);
  if (!parsed.success) return parsed.error.issues.slice(0, 20).map((issue) => `${folder}/${moduleManifestFile}: ${issue.path.map(String).join(".") || "(file)"}: ${issue.message}`);
  const manifest = parsed.data;
  if (manifest.id !== folder) problems.push(`${folder}/${moduleManifestFile}: the id ${manifest.id} differs from the folder name`);
  problems.push(...manifestProblems(manifest).map((problem) => `${folder}/${problem}`));
  const needed = [moduleReadme, manifest.node.kind === "agent" ? manifest.node.prompt : manifest.node.script];
  for (const path of needed) if (files[path] === undefined) problems.push(`${folder}: ${path} is missing`);
  const paths = Object.keys(files);
  if (paths.length > moduleFileLimit) problems.push(`${folder}: more than ${moduleFileLimit} files`);
  if (paths.reduce((total, path) => total + files[path]!.length, 0) > moduleBundleBytes) problems.push(`${folder}: larger than ${moduleBundleBytes / 1024} KiB`);
  return problems;
}

export function moduleTag(id: string, version: string): string {
  return `${id}/v${version}`;
}

export function parseModuleTag(tag: string): { readonly id: string; readonly version: string } | undefined {
  const match = /^([a-z][a-z0-9-]{1,47})\/v(.+)$/.exec(tag);
  if (match === null || !ModuleVersion.safeParse(match[2]).success) return undefined;
  return { id: match[1]!, version: match[2]! };
}

export function compareModuleVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let index = 0; index < 3; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export interface ModuleTagRef {
  readonly name: string;
  readonly commit: string;
}

export function moduleVersionsOf(tags: readonly ModuleTagRef[], id: string): { readonly version: string; readonly commit: string }[] {
  return tags.flatMap((tag) => {
    const parsed = parseModuleTag(tag.name);
    return parsed === undefined || parsed.id !== id ? [] : [{ version: parsed.version, commit: tag.commit }];
  }).sort((a, b) => compareModuleVersions(b.version, a.version));
}

export function resolveModuleVersion(tags: readonly ModuleTagRef[], id: string, version: string): string | undefined {
  return moduleVersionsOf(tags, id).find((item) => item.version === version)?.commit;
}

export interface ModuleChanges {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
}

export interface ModuleDiff {
  readonly kind: boolean;
  readonly inputs: ModuleChanges;
  readonly outputs: ModuleChanges;
  readonly parameters: ModuleChanges;
}

function changesOf<T extends { readonly name: string }>(before: readonly T[], after: readonly T[]): ModuleChanges {
  const old = new Map(before.map((item) => [item.name, JSON.stringify(item)]));
  const next = new Map(after.map((item) => [item.name, JSON.stringify(item)]));
  return {
    added: after.filter((item) => !old.has(item.name)).map((item) => item.name),
    removed: before.filter((item) => !next.has(item.name)).map((item) => item.name),
    changed: after.filter((item) => old.has(item.name) && old.get(item.name) !== next.get(item.name)).map((item) => item.name),
  };
}

export function moduleDiff(before: ModuleManifest, after: ModuleManifest): ModuleDiff {
  return {
    kind: before.node.kind !== after.node.kind,
    inputs: changesOf(before.inputs, after.inputs),
    outputs: changesOf(before.outputs, after.outputs),
    parameters: changesOf(before.parameters, after.parameters),
  };
}

export function moduleDiffEmpty(diff: ModuleDiff): boolean {
  return !diff.kind && [diff.inputs, diff.outputs, diff.parameters].every((changes) => changes.added.length + changes.removed.length + changes.changed.length === 0);
}

export function moduleNode(pin: ModulePin, manifest: ModuleManifest, id: string, position?: FlowPosition): Extract<FlowNode, { kind: "module" }> {
  const parameters = Object.fromEntries(manifest.parameters.flatMap((parameter) => parameter.default === undefined ? [] : [[parameter.name, parameter.default]]));
  return {
    id, kind: "module", title: manifest.title, module: ModulePinSchema.parse(pin), inputs: [...manifest.inputs], outputs: [...manifest.outputs],
    ...(Object.keys(parameters).length === 0 ? {} : { parameters }),
    ...(position === undefined ? {} : { position }),
  };
}

export function upgradeModuleNode(node: Extract<FlowNode, { kind: "module" }>, pin: ModulePin, manifest: ModuleManifest): Extract<FlowNode, { kind: "module" }> {
  const given = node.parameters ?? {};
  const parameters = Object.fromEntries(manifest.parameters.flatMap((parameter) => {
    if (Object.hasOwn(given, parameter.name)) return [[parameter.name, given[parameter.name]!]];
    return parameter.default === undefined ? [] : [[parameter.name, parameter.default]];
  }));
  const { parameters: _old, ...rest } = node;
  return { ...rest, module: ModulePinSchema.parse(pin), inputs: [...manifest.inputs], outputs: [...manifest.outputs], ...(Object.keys(parameters).length === 0 ? {} : { parameters }) };
}

export function moduleNodeProblems(node: Extract<FlowNode, { kind: "module" }>, manifest: ModuleManifest): string[] {
  const problems: string[] = [];
  if (JSON.stringify(node.inputs) !== JSON.stringify(manifest.inputs) || JSON.stringify(node.outputs) !== JSON.stringify(manifest.outputs)) {
    problems.push(`Node ${node.id} must keep the ports of ${node.module.id} ${node.module.version}.`);
  }
  for (const [name, value] of Object.entries(node.parameters ?? {})) {
    const parameter = manifest.parameters.find((item) => item.name === name);
    if (parameter === undefined) problems.push(`Node ${node.id} sets ${name}, which ${node.module.id} ${node.module.version} does not have.`);
    else if (!kindMatches(parameter.kind, value)) problems.push(`Node ${node.id} sets ${name} to something that is not a ${parameter.kind}.`);
  }
  for (const parameter of manifest.parameters) {
    if (parameter.required === true && parameter.default === undefined && !Object.hasOwn(node.parameters ?? {}, parameter.name)) problems.push(`Node ${node.id} needs the parameter ${parameter.name}.`);
  }
  return problems;
}

export type PromotableNode = Extract<FlowNode, { kind: "agent" | "script" | "check" }>;

export function isPromotable(node: FlowNode): node is PromotableNode {
  return node.kind === "agent" || node.kind === "script" || node.kind === "check";
}

export interface ModuleDraft {
  readonly id: string;
  readonly manifest: ModuleManifest;
  readonly files: Readonly<Record<string, string>>;
}

export function moduleIdOf(title: string): string {
  const slug = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return /^[a-z][a-z0-9-]{1,47}$/.test(slug) ? slug : `module-${slug.replace(/^[^a-z]+/, "") || "node"}`.slice(0, 48).replace(/-+$/, "");
}

const runner = (command: string) => [
  "import { spawnSync } from \"node:child_process\";",
  "",
  `const result = spawnSync(${JSON.stringify(command)}, { shell: true, stdio: "inherit", cwd: process.cwd(), env: process.env });`,
  "process.exitCode = result.status ?? 1;",
  "",
].join("\n");

export function draftModule(node: PromotableNode, id: string = moduleIdOf(node.title)): ModuleDraft {
  const base = { schema: 1 as const, id, version: "0.1.0", title: node.title, description: node.description?.trim() || `${node.title}, promoted from a flow step.` };
  const readme = (lines: readonly string[]) => [`# ${node.title}`, "", ...lines, ""].join("\n");
  if (node.kind === "agent") {
    const manifest = ModuleManifest.parse({
      ...base, node: { kind: "agent", prompt: "prompt.md", ...(node.separateSession === true ? { separateSession: true } : {}) }, inputs: node.inputs, outputs: node.outputs,
      parameters: [], ...(node.tools === undefined ? {} : { tools: node.tools }),
    });
    return { id, manifest, files: { [moduleManifestFile]: `${JSON.stringify(manifest, null, 2)}\n`, "prompt.md": `${node.prompt.trim()}\n`, [moduleReadme]: readme(["This module is an agent step whose prompt is in `prompt.md`.", "Its parameters arrive with the prompt as JSON."]) } };
  }
  const parameters = Object.entries(node.kind === "script" ? node.parameters ?? {} : {}).map(([name, value]) => ({ name, kind: "string" as const, default: value }));
  const manifest = ModuleManifest.parse({
    ...base, node: node.kind === "check" ? { kind: "check", script: "scripts/run.mjs", pass: node.pass } : { kind: "script", script: "scripts/run.mjs" },
    inputs: node.inputs, outputs: node.outputs ?? [], parameters,
  });
  return {
    id, manifest,
    files: {
      [moduleManifestFile]: `${JSON.stringify(manifest, null, 2)}\n`,
      "scripts/run.mjs": runner(node.command),
      [moduleReadme]: readme(["This module runs `scripts/run.mjs` from the project root.", "Inputs, outputs and parameters arrive in `FLOW_INPUT_<PORT>`, `FLOW_OUTPUT_<PORT>` and `FLOW_PARAM_<NAME>`."]),
    },
  };
}

export function promotionIssue(draft: ModuleDraft, source: { readonly flow: string; readonly node: string; readonly project: string | null }): { readonly title: string; readonly body: string } {
  const fence = (path: string, text: string) => {
    const ticks = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1)));
    return [`### \`${moduleFolder}/${draft.id}/${path}\``, "", `${ticks}${path.endsWith(".json") ? "json" : path.endsWith(".md") ? "markdown" : "js"}`, text.replace(/\n$/, ""), ticks, ""];
  };
  return {
    title: `Add the module ${draft.id} ${draft.manifest.version}`,
    body: [
      `Promoted from the step \`${source.node}\` of the flow \`${source.flow}\`${source.project === null ? "" : ` in ${source.project}`}.`,
      "",
      `Add these files under \`${moduleFolder}/${draft.id}/\`, run the library check, and tag the merge as \`${moduleTag(draft.id, draft.manifest.version)}\` to publish it.`,
      "",
      ...Object.entries(draft.files).flatMap(([path, text]) => fence(path, text)),
    ].join("\n"),
  };
}

const checkLines = [
  "import { existsSync, readdirSync, readFileSync, statSync } from \"node:fs\";",
  "import { join } from \"node:path\";",
  "",
  "const problems = [];",
  "const portKinds = [\"file\", \"folder\", \"json\", \"text\", \"images\"];",
  "const parameterKinds = [\"string\", \"number\", \"boolean\", \"json\"];",
  "const nodeKinds = [\"agent\", \"script\", \"check\"];",
  "const isPath = (value) => typeof value === \"string\" && value.length > 0 && !/^(?:[A-Za-z]:|[\\\\/])/.test(value) && !value.split(/[\\\\/]/).some((part) => part === \"..\" || part === \"\" || part === \".\");",
  "const walk = (folder) => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(folder, entry.name)).map((path) => `${entry.name}/${path}`) : [entry.name]);",
  "const ports = (label, list) => {",
  "  if (!Array.isArray(list)) return problems.push(`${label}: must be a list`);",
  "  const seen = new Set();",
  "  for (const port of list) {",
  "    if (!/^[a-z][a-z0-9_]{0,47}$/.test(port?.name ?? \"\")) problems.push(`${label}: ${JSON.stringify(port?.name)} is not a port name`);",
  "    if (!portKinds.includes(port?.kind)) problems.push(`${label}: ${port?.name} has an unknown kind`);",
  "    if (seen.has(port?.name)) problems.push(`${label}: two ports are named ${port?.name}`);",
  "    seen.add(port?.name);",
  "  }",
  "};",
  "const root = \"modules\";",
  "const folders = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name) : [];",
  "for (const folder of folders) {",
  "  const base = join(root, folder);",
  "  const file = join(base, \"module.json\");",
  "  if (!existsSync(file)) { problems.push(`${folder}: no module.json`); continue; }",
  "  let manifest;",
  "  try { manifest = JSON.parse(readFileSync(file, \"utf8\").replace(/^\\uFEFF/u, \"\")); } catch { problems.push(`${folder}/module.json: not valid JSON`); continue; }",
  "  const label = `${folder}/module.json`;",
  "  if (manifest.schema !== 1) problems.push(`${label}: schema must be 1`);",
  "  if (manifest.id !== folder) problems.push(`${label}: the id ${manifest.id} differs from the folder name`);",
  "  if (!/^[a-z][a-z0-9-]{1,47}$/.test(manifest.id ?? \"\")) problems.push(`${label}: the id is not valid`);",
  "  if (!/^(?:0|[1-9][0-9]{0,5})\\.(?:0|[1-9][0-9]{0,5})\\.(?:0|[1-9][0-9]{0,5})$/.test(manifest.version ?? \"\")) problems.push(`${label}: the version is not x.y.z`);",
  "  for (const key of [\"title\", \"description\"]) if (typeof manifest[key] !== \"string\" || manifest[key].trim() === \"\") problems.push(`${label}: ${key} is missing`);",
  "  const node = manifest.node ?? {};",
  "  if (!nodeKinds.includes(node.kind)) problems.push(`${label}: node.kind must be agent, script or check`);",
  "  const entry = node.kind === \"agent\" ? node.prompt : node.script;",
  "  if (!isPath(entry)) problems.push(`${label}: the node names no file in the module`);",
  "  else if (!existsSync(join(base, entry))) problems.push(`${folder}: ${entry} is missing`);",
  "  if (node.kind !== \"agent\" && isPath(entry) && !/\\.(?:mjs|cjs|js)$/.test(entry)) problems.push(`${label}: the script must end in .mjs, .cjs or .js`);",
  "  if (node.kind === \"check\" && !Number.isInteger(node.pass?.exitCode)) problems.push(`${label}: a check needs pass.exitCode`);",
  "  ports(`${label} inputs`, manifest.inputs);",
  "  ports(`${label} outputs`, manifest.outputs);",
  "  if (node.kind === \"check\" && Array.isArray(manifest.outputs) && Array.isArray(manifest.inputs)) {",
  "    for (const port of manifest.outputs) if (!manifest.inputs.some((input) => input.name === port.name && input.kind === port.kind)) problems.push(`${label}: the check's output ${port.name} must pass through an input of the same name and kind`);",
  "  }",
  "  const parameters = manifest.parameters ?? [];",
  "  const names = new Set();",
  "  for (const parameter of Array.isArray(parameters) ? parameters : []) {",
  "    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(parameter?.name ?? \"\")) problems.push(`${label}: ${JSON.stringify(parameter?.name)} is not a parameter name`);",
  "    if (!parameterKinds.includes(parameter?.kind)) problems.push(`${label}: ${parameter?.name} has an unknown kind`);",
  "    if (names.has(parameter?.name)) problems.push(`${label}: two parameters are named ${parameter?.name}`);",
  "    names.add(parameter?.name);",
  "  }",
  "  if (!existsSync(join(base, \"README.md\"))) problems.push(`${folder}: README.md is missing`);",
  "  const files = walk(base);",
  "  if (files.length > 60) problems.push(`${folder}: more than 60 files`);",
  "  if (files.reduce((total, path) => total + statSync(join(base, path)).size, 0) > 262144) problems.push(`${folder}: larger than 256 KiB`);",
  "}",
  "for (const problem of problems) console.error(problem);",
  "if (problems.length === 0) console.log(`${folders.length} modules are valid.`);",
  "process.exitCode = problems.length === 0 ? 0 : 1;",
];

export const moduleCheckScript = `${checkLines.join("\n")}\n`;

export function moduleLibraryTemplate(): { readonly path: string; readonly content: string }[] {
  return [
    {
      path: "README.md",
      content: [
        "# Super Agent modules",
        "",
        "Each folder under `modules` is one reusable flow step with its `module.json`, its prompt or script, its tests and a short README.",
        "A version is published by tagging a commit as `<module-id>/v<x.y.z>`, and flows pin that version until the owner upgrades them.",
        "Run `node tools/check-modules.mjs` before merging; it validates every module folder.",
        "",
      ].join("\n"),
    },
    { path: moduleCheckScriptPath, content: moduleCheckScript },
    { path: ".superagent2/check.json", content: `${JSON.stringify({ command: `node ${moduleCheckScriptPath}` }, null, 2)}\n` },
    { path: `${moduleFolder}/.gitkeep`, content: "" },
  ];
}

export const ModuleVersionInfo = z.object({ version: ModuleVersion, commit: z.string(), manifest: ModuleManifest });
export type ModuleVersionInfo = z.infer<typeof ModuleVersionInfo>;

export const ModuleSummary = z.object({ library: RepositoryName, id: ModuleId, versions: z.array(ModuleVersionInfo) });
export type ModuleSummary = z.infer<typeof ModuleSummary>;

export const ModuleLibraryState = z.object({
  library: RepositoryName.nullable(),
  suggested: RepositoryName,
  modules: z.array(ModuleSummary),
  problems: z.array(z.string()),
  refreshedAt: z.number().int().nullable(),
});
export type ModuleLibraryState = z.infer<typeof ModuleLibraryState>;

export const ModuleLibraryChange = z.strictObject({ library: RepositoryName });
export const ModulePromote = z.strictObject({ flow: z.uuid(), node: z.string().min(1).max(48), id: ModuleId.optional() });

export const ModulePromotion = z.object({
  flow: z.uuid(),
  node: z.string(),
  library: RepositoryName,
  id: ModuleId,
  version: ModuleVersion,
  issue: z.number().int().positive(),
  url: z.string(),
  createdAt: z.number().int(),
});
export type ModulePromotion = z.infer<typeof ModulePromotion>;

export function modulePinOf(bundle: Pick<ModuleBundle, "library" | "id" | "version" | "commit">): ModulePin {
  return { library: bundle.library, id: bundle.id, version: bundle.version, commit: bundle.commit };
}
