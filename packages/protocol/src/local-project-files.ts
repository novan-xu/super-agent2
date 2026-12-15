import { z } from "zod";
import { checkCommand, checkFile } from "./check-file.js";
import { localRunLocksFolder } from "./local-project-runs.js";
import { LocalProjectName, LocalSources, type LocalWorkstream, LocalWorkstreams, printable, relativeWithSlashes } from "./local-workstreams.js";
import { LocalProjectId } from "./repositories.js";

export const localProjectFile = ".superagent2/project.json";
export const localCheckFile = checkFile;
export const localProjectSchemaVersion = 3;
export const workstreamPlaceholder = "{workstream}";

export const defaultAppendOnly: readonly string[] = [`${workstreamPlaceholder}/01_inputs/**`];

const onlyPlaceholderBraces = (pattern: string) => !/[{}]/.test(pattern.split(workstreamPlaceholder).join(""));

export const ProjectPathPattern = z.string().min(1).max(500)
  .refine(printable, { message: "has a control character" })
  .refine(relativeWithSlashes, { message: "is not relative to the project root with forward slashes" })
  .refine((pattern) => !pattern.split("/").includes(".."), { message: "leaves the project folder" })
  .refine(onlyPlaceholderBraces, { message: `uses braces other than the ${workstreamPlaceholder} placeholder` });

export const ProtectedPath = z.string().trim().min(1).max(4096).refine(printable, { message: "has a control character" });

export const LocalProjectFile = z.strictObject({
  schema: z.literal(localProjectSchemaVersion),
  id: LocalProjectId,
  name: LocalProjectName,
  workstreams: LocalWorkstreams,
  sources: LocalSources,
  writable: z.array(ProjectPathPattern).max(200),
  readOnly: z.array(ProjectPathPattern).max(200),
  appendOnly: z.array(ProjectPathPattern).max(200).default([...defaultAppendOnly]),
  protected: z.array(ProtectedPath).max(200),
});
export type LocalProjectFile = z.infer<typeof LocalProjectFile>;

export const checkPlatforms = ["windows", "macos", "any"] as const;

export const LocalVerifyName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);

export const LocalVerifyScript = z.strictObject({
  name: LocalVerifyName,
  command: checkCommand,
  platform: z.enum(checkPlatforms).optional(),
});
export type LocalVerifyScript = z.infer<typeof LocalVerifyScript>;

export const DeliveryChecks = z.array(LocalVerifyScript).max(20)
  .refine((scripts) => new Set(scripts.map((script) => script.name)).size === scripts.length, { message: "names a verification script twice" });

export const LocalCheckFile = z.strictObject({
  command: checkCommand,
  platform: z.enum(checkPlatforms).optional(),
  verify: DeliveryChecks.optional(),
});
export type LocalCheckFile = z.infer<typeof LocalCheckFile>;

export function readLocalProjectFile(text: string): LocalProjectFile | undefined {
  if (text.length > 65_536) return undefined;
  try {
    const parsed = LocalProjectFile.safeParse(JSON.parse(text.replace(/^﻿/, "")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function expandPatterns(patterns: readonly string[], workstream: string | null): string[] {
  return patterns.flatMap((pattern) => {
    if (!pattern.includes(workstreamPlaceholder)) return [pattern];
    return workstream === null ? [] : [pattern.split(workstreamPlaceholder).join(workstream)];
  });
}

export function workstreamOf(file: Pick<LocalProjectFile, "workstreams">, id: string): LocalWorkstream | undefined {
  return file.workstreams.find((workstream) => workstream.id === id);
}

export const localProjectFolders = ["_archive", ".superagent2"];
export const projectRequiredPaths = ["AGENTS.md", "_archive", localProjectFile, localCheckFile];
export const workstreamFolders = ["00_rules/config", "00_rules/tools", "00_rules/checks", "01_inputs", "02_outputs"];
export const workstreamRequiredPaths = ["00_rules/status.md", "00_rules/method.md", "00_rules/log.md", ...workstreamFolders];
export const deliveryFile = "00_rules/checks/checks.json";

export function templateFolders(workstreams: readonly Pick<LocalWorkstream, "path">[]): string[] {
  return [...localProjectFolders, ...workstreams.flatMap((item) => workstreamFolders.map((folder) => `${item.path}/${folder}`))];
}

export interface TemplateFile {
  readonly path: string;
  readonly content: string;
}

const lines = (...text: string[]) => `${text.join("\n")}\n`;

const checkScript = lines(
  "import { existsSync, readdirSync, readFileSync, lstatSync } from \"node:fs\";",
  "import { join } from \"node:path\";",
  "",
  "const problems = [];",
  "const readJson = (path) => {",
  "  try {",
  "    return JSON.parse(readFileSync(path, \"utf8\").replace(/^\\uFEFF/, \"\"));",
  "  } catch {",
  "    problems.push(`${path}: not valid JSON`);",
  "    return undefined;",
  "  }",
  "};",
  "const activeRun = (workstream, run) => {",
  "  if (typeof workstream !== \"string\" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(workstream)) return false;",
  "  try {",
  `    const lock = JSON.parse(readFileSync(join(${JSON.stringify(localRunLocksFolder)}, workstream + ".lock"), "utf8"));`,
  "    return lock?.workstream === workstream && lock.run === run && Number.isSafeInteger(lock.ticket) && lock.ticket > 0;",
  "  } catch {",
  "    return false;",
  "  }",
  "};",
  "const scope = process.env.SUPERAGENT2_RUN && process.env.SUPERAGENT2_WORKSTREAM;",
  "const relevant = (folder, name) => {",
  "  if (!scope) return true;",
  "  if (folder === join(\".superagent2\", \"manifests\")) return name === process.env.SUPERAGENT2_RUN + \".json\";",
  "  return true;",
  "};",
  "const walk = (folder) => existsSync(folder)",
  "  ? readdirSync(folder, { withFileTypes: true }).filter((entry) => relevant(folder, entry.name)).flatMap((entry) => entry.isDirectory() ? walk(join(folder, entry.name)) : [join(folder, entry.name)])",
  "  : [];",
  "const project = readJson(\".superagent2/project.json\") ?? {};",
  "const workstreams = Array.isArray(project.workstreams) ? project.workstreams.filter((workstream) => typeof workstream?.path === \"string\" && (!scope || workstream.id === scope)) : [];",
  `const projectPaths = ${JSON.stringify(projectRequiredPaths)};`,
  `const workstreamPaths = ${JSON.stringify(workstreamRequiredPaths)};`,
  "const required = [...projectPaths, ...workstreams.flatMap((workstream) => workstreamPaths.map((path) => `${workstream.path}/${path}`))];",
  `const folders = new Set(["_archive", ...workstreams.flatMap((item) => ${JSON.stringify(workstreamFolders)}.map((path) => item.path + "/" + path))]);`,
  "for (const path of required) {",
  "  const stat = lstatSync(path, { throwIfNoEntry: false });",
  "  if (folders.has(path) ? !stat?.isDirectory() : !stat?.isFile()) problems.push(`${path}: missing or wrong type`);",
  "}",
  "for (const path of walk(\".superagent2\").filter((file) => file.endsWith(\".json\"))) readJson(path);",
  "const declared = workstreams.map((workstream) => join(workstream.path, \"00_rules\", \"config\"));",
  "for (const path of declared.flatMap(walk).filter((file) => file.endsWith(\".json\") && !file.endsWith(\".schema.json\"))) {",
  "  readJson(path);",
  "  const schema = path.replace(/\\.json$/, \".schema.json\");",
  "  if (!existsSync(schema)) problems.push(`${path}: no schema at ${schema}`);",
  "}",
  "for (const workstream of workstreams) {",
  "  const runs = join(workstream.path, \"02_outputs\", \"runs\");",
  "  const folders = existsSync(runs) ? readdirSync(runs, { withFileTypes: true }).filter((entry) => entry.isDirectory()) : [];",
  "  for (const run of folders) {",
  "    const folder = join(runs, run.name);",
  "    const record = join(folder, \"run.json\");",
  "    if (!existsSync(record)) {",
  "      if (activeRun(workstream.id, run.name)) continue;",
  "      if (!existsSync(record)) {",
  "        if (existsSync(folder)) problems.push(`${folder}: no run.json`);",
  "        continue;",
  "      }",
  "    }",
  "    readJson(record);",
  "  }",
  "}",
  "for (const problem of problems) console.error(problem);",
  "if (problems.length === 0) console.log(\"The project structure is complete.\");",
  "process.exitCode = problems.length === 0 ? 0 : 1;",
);

export const localCheckScriptPath = ".superagent2/check.mjs";
export const localCheckCommand = `node ${localCheckScriptPath}`;
export const localCheckScript = checkScript;

export interface LocalProjectIdentity {
  readonly id: string;
  readonly name: string;
  readonly workstreams?: readonly LocalWorkstream[] | undefined;
}

export function localProjectFileFor(project: LocalProjectIdentity): LocalProjectFile {
  const w = workstreamPlaceholder;
  return LocalProjectFile.parse({
    schema: localProjectSchemaVersion,
    id: project.id,
    name: project.name,
    workstreams: [...(project.workstreams ?? [])],
    sources: [],
    writable: [`${w}/00_rules/status.md`, `${w}/00_rules/log.md`, `${w}/00_rules/config/**`, `${w}/00_rules/tools/**`, `${w}/02_outputs/**`],
    readOnly: ["AGENTS.md", ".superagent2/**", `${w}/00_rules/method.md`, `${w}/00_rules/checks/**`, "_archive/**"],
    appendOnly: [...defaultAppendOnly],
    protected: [],
  });
}

export function workstreamTemplate(workstream: Pick<LocalWorkstream, "name" | "path">): TemplateFile[] {
  const at = (path: string) => `${workstream.path}/${path}`;
  return [
    {
      path: at("00_rules/status.md"),
      content: lines(
        `# Status of ${workstream.name}`,
        "",
        "The workstream was created and holds no work yet.",
        "",
        "## Where to resume",
        "",
        "Describe the work in the method document first.",
        "",
        "## Open items",
        "",
        "- Describe the work and its steps.",
      ),
    },
    {
      path: at("00_rules/method.md"),
      content: lines(
        `# Method for ${workstream.name}`,
        "",
        "## Purpose",
        "",
        "Describe the result and the standing rules in the present tense.",
        "",
        "## Inputs",
        "",
        "Read the dated folders in 01_inputs without changing their files.",
        "",
        "## Tools",
        "",
        "Keep scripts without comments in 00_rules/tools and parameters with their schemas in 00_rules/config.",
        "",
        "## What to check",
        "",
        "Confirm the inputs and output requirements before starting.",
        "",
        "## What to consider",
        "",
        "Keep only current deliverables at the top of 02_outputs.",
        "",
        "## Delivery checks",
        "",
        "List the delivery standards enforced by 00_rules/checks/checks.json here.",
      ),
    },
    {
      path: at("00_rules/log.md"),
      content: lines(
        "# Log",
        "",
        "Each run appends one entry at the end, headed `## <yyyy-mm-dd hh:mm> — <run>`, saying what was done and what came out.",
        "Entries are never changed or removed.",
      ),
    },
  ];
}

export function localProjectTemplate(project: LocalProjectIdentity): TemplateFile[] {
  const file = localProjectFileFor(project);
  const check: LocalCheckFile = { command: localCheckCommand };
  return [
    {
      path: "AGENTS.md",
      content: lines(
        `# ${file.name}`,
        "",
        "Read the status, method and log in your workstream's 00_rules folder.",
        "The project declaration in .superagent2/project.json lists workstreams, sources and path rules.",
        "Keep shared definitions in the owning workstream's 00_rules/config.",
        "Add received material in 01_inputs/YYYY-MM-DD_topic and leave existing inputs unchanged.",
        "Keep current results at the top of 02_outputs and run records in 02_outputs/runs.",
        "Update status.md and append one entry to log.md after each run.",
        `Run \`${localCheckCommand}\` from the project root before finishing.`,
      ),
    },
    { path: localProjectFile, content: `${JSON.stringify(file, null, 2)}\n` },
    { path: localCheckFile, content: `${JSON.stringify(check, null, 2)}\n` },
    { path: localCheckScriptPath, content: checkScript },
    ...file.workstreams.flatMap(workstreamTemplate),
  ];
}
