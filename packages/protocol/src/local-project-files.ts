import { z } from "zod";
import { checkCommand, checkFile } from "./check-file.js";
import { localRunLocksFolder } from "./local-project-runs.js";
import { LocalProjectName, LocalSources, type LocalWorkstream, LocalWorkstreams, printable, relativeWithSlashes } from "./local-workstreams.js";
import { LocalProjectId } from "./repositories.js";

export const localProjectFile = ".superagent2/project.json";
export const localCheckFile = checkFile;
export const localProjectSchemaVersion = 2;
export const workstreamPlaceholder = "{workstream}";

export const defaultBinaryPatterns: readonly string[] = ["*.3dm", "*.3dmbak", "*.dwg", "*.dxf", "*.pdf", "*.xlsx", "*.docx", "*.png", "*.jpg", "*.zip"];
export const defaultLargeFileBytes = 5 * 1024 * 1024;
export const defaultAppendOnly: readonly string[] = ["inputs/**", `${workstreamPlaceholder}/inputs/**`];

const onlyPlaceholderBraces = (pattern: string) => !/[{}]/.test(pattern.split(workstreamPlaceholder).join(""));

export const ProjectPathPattern = z.string().min(1).max(500)
  .refine(printable, { message: "has a control character" })
  .refine(relativeWithSlashes, { message: "is not relative to the project root with forward slashes" })
  .refine((pattern) => !pattern.split("/").includes(".."), { message: "leaves the project folder" })
  .refine(onlyPlaceholderBraces, { message: `uses braces other than the ${workstreamPlaceholder} placeholder` });

export const ProtectedPath = z.string().trim().min(1).max(4096).refine(printable, { message: "has a control character" });

export const BinaryPattern = z.string().min(1).max(200)
  .refine(printable, { message: "has a control character" })
  .refine((pattern) => !/\s/.test(pattern) && !pattern.startsWith("#") && !pattern.startsWith("!"), { message: "is not a plain file pattern" });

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
  binaryPatterns: z.array(BinaryPattern).max(200),
  largeFileBytes: z.number().int().positive(),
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

export const LocalCheckFile = z.strictObject({
  command: checkCommand,
  platform: z.enum(checkPlatforms).optional(),
  verify: z.array(LocalVerifyScript).max(20)
    .refine((scripts) => new Set(scripts.map((script) => script.name)).size === scripts.length, { message: "names a verification script twice" })
    .optional(),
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

export const projectRequiredPaths: readonly string[] = ["AGENTS.md", "docs/status.md", "docs/decisions.md", "inputs", "shared", localProjectFile, localCheckFile];

export const workstreamRequiredPaths: readonly string[] = ["docs/status.md", "docs/decisions.md", "docs/method.md", "docs/log.md", "inputs", "config", "tools", "runs", "deliverables", "archive"];

export const workstreamKeptFolders: readonly string[] = ["inputs", "config", "tools", "runs", "deliverables", "archive"];

export const projectKeptFolders: readonly string[] = ["inputs", "shared"];

export const localProjectFolders: readonly string[] = ["docs", "inputs", "shared", ".superagent2"];

export const sourceCopiesFolder = "inputs/_sources";

export interface TemplateFile {
  readonly path: string;
  readonly content: string;
}

const lines = (...text: string[]) => `${text.join("\n")}\n`;

const checkScript = lines(
  "import { existsSync, readdirSync, readFileSync } from \"node:fs\";",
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
  "  if (folder === join(\".superagent2\", \"backup\")) return name === process.env.SUPERAGENT2_RUN;",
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
  "for (const path of required) if (!existsSync(path)) problems.push(`${path}: missing`);",
  "for (const path of walk(\".superagent2\").filter((file) => file.endsWith(\".json\"))) readJson(path);",
  "const declared = [\"shared\", ...workstreams.map((workstream) => join(workstream.path, \"config\"))];",
  "for (const path of declared.flatMap(walk).filter((file) => file.endsWith(\".json\") && !file.endsWith(\".schema.json\"))) {",
  "  readJson(path);",
  "  const schema = path.replace(/\\.json$/, \".schema.json\");",
  "  if (!existsSync(schema)) problems.push(`${path}: no schema at ${schema}`);",
  "}",
  "for (const workstream of workstreams) {",
  "  const runs = join(workstream.path, \"runs\");",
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
    writable: [`${w}/docs/status.md`, `${w}/docs/log.md`, `${w}/tools/**`, `${w}/runs/**`, `${w}/deliverables/**`, `${w}/archive/**`],
    readOnly: ["AGENTS.md", "docs/**", "shared/**", ".superagent2/**", `${w}/docs/decisions.md`, `${w}/docs/method.md`, `${w}/config/**`],
    appendOnly: [...defaultAppendOnly],
    protected: [],
    binaryPatterns: [...defaultBinaryPatterns],
    largeFileBytes: defaultLargeFileBytes,
  });
}

export function workstreamTemplate(workstream: Pick<LocalWorkstream, "name" | "path">): TemplateFile[] {
  const at = (path: string) => `${workstream.path}/${path}`;
  return [
    {
      path: at("docs/status.md"),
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
      path: at("docs/decisions.md"),
      content: lines(
        "# Decisions",
        "",
        "Each record is a section headed `## <yyyy-mm-dd> — <title>`.",
        "A section holds one or more choices, each as three bullets in this order: `- **Chosen:** ...`, `- **Why:** ...` and `- **Other options:** ...`.",
        "Records are added with the newest last.",
      ),
    },
    {
      path: at("docs/method.md"),
      content: lines(
        "# Method",
        "",
        `This document describes how the work of ${workstream.name} is done.`,
        "",
        "## Steps",
        "",
        "- Describe the steps of the work here.",
        "",
        "## Enforced rules",
        "",
        "The rules below are declared in `.superagent2/project.json` and enforced by Super Agent, and this list is closed.",
        "",
        "- A run changes only the writable paths of its workstream, and may add new files anywhere in its workstream folder outside the read-only paths.",
        "- A run never changes the read-only paths, the project level, other workstreams or the registered sources.",
        "- A run may add files under the append-only paths, such as `inputs`, but never changes or deletes a file that was there before.",
        "- Leave protected originals untouched during offline work.",
        "- A run backs up a binary file outside Git under `.superagent2/backup/<run>/` before it changes or deletes it.",
        "- A run records `runs/<run>/run.json`, updates `docs/status.md` and appends an entry to `docs/log.md`.",
        "- Files matching the binary patterns, and files larger than the size limit, stay out of Git.",
        `- The project check, the generic checks and the check command \`${localCheckCommand}\`, passes before a run is committed and before results are promoted.`,
        "",
        "The run record lists observed changes to protected files and registered originals.",
      ),
    },
    {
      path: at("docs/log.md"),
      content: lines(
        "# Log",
        "",
        "Each run appends one entry at the end, headed `## <yyyy-mm-dd hh:mm> — <run>`, saying what was done and what came out.",
        "Entries are never changed or removed.",
      ),
    },
    ...workstreamKeptFolders.map((folder) => ({ path: at(`${folder}/.gitkeep`), content: "" })),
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
        "This folder is a Super Agent local project: one job, with one folder per workstream.",
        "Read [the project status](docs/status.md) first, then the status, method and log in the workstream's own `docs` folder.",
        "The workstreams are declared in `.superagent2/project.json`, with the external sources the project reads in place.",
        "Material received for the whole project goes in a new folder under `inputs` named with the date and a label, and definitions every workstream reads go in `shared`.",
        "Material for one workstream goes under that workstream's `inputs`, and inputs are never changed after they arrive.",
        "Prefer one folder per run under the workstream's `runs`, holding everything the run used and produced and its `run.json`.",
        "Copy results to the workstream's `deliverables` only from runs whose checks passed.",
        `Run \`${localCheckCommand}\` from the project root before finishing.`,
        "The rules that must hold are in `.superagent2/project.json`, and this file is advice only.",
      ),
    },
    {
      path: "docs/status.md",
      content: lines(
        "# Status",
        "",
        "The project was created and holds no work yet.",
        "",
        "## Workstreams",
        "",
        "- Add a workstream for each kind of work in this job.",
      ),
    },
    {
      path: "docs/decisions.md",
      content: lines(
        "# Decisions",
        "",
        "Each record is a section headed `## <yyyy-mm-dd> — <title>`.",
        "A section holds one or more choices, each as three bullets in this order: `- **Chosen:** ...`, `- **Why:** ...` and `- **Other options:** ...`.",
        "Records are added with the newest last.",
      ),
    },
    { path: localProjectFile, content: `${JSON.stringify(file, null, 2)}\n` },
    { path: localCheckFile, content: `${JSON.stringify(check, null, 2)}\n` },
    { path: localCheckScriptPath, content: checkScript },
    { path: ".gitattributes", content: lines("* text=auto eol=lf", ...file.binaryPatterns.map((pattern) => `${pattern} binary`)) },
    { path: ".gitignore", content: lines(...file.binaryPatterns) },
    ...projectKeptFolders.map((folder) => ({ path: `${folder}/.gitkeep`, content: "" })),
    ...file.workstreams.flatMap(workstreamTemplate),
  ];
}
