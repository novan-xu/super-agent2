import { z } from "zod";
import { checkCommand, checkFile } from "./check-file.js";
import { LocalProjectName } from "./local-projects.js";
import { LocalProjectId } from "./repositories.js";

export const localProjectFile = ".superagent2/project.json";
export const localCheckFile = checkFile;
export const localProjectSchemaVersion = 1;

export const defaultBinaryPatterns: readonly string[] = ["*.3dm", "*.3dmbak", "*.dwg", "*.dxf", "*.pdf", "*.xlsx", "*.docx", "*.png", "*.jpg", "*.zip"];
export const defaultLargeFileBytes = 5 * 1024 * 1024;
export const defaultAppendOnly: readonly string[] = ["inputs/**"];

const printable = (value: string) => !/[\x00-\x1f\x7f]/.test(value);

export const ProjectPathPattern = z.string().min(1).max(500)
  .refine(printable, { message: "has a control character" })
  .refine((pattern) => !pattern.startsWith("/") && !pattern.includes("\\") && !/^[A-Za-z]:/.test(pattern), { message: "is not relative to the project root with forward slashes" })
  .refine((pattern) => !pattern.split("/").includes(".."), { message: "leaves the project folder" });

export const ProtectedPath = z.string().trim().min(1).max(4096).refine(printable, { message: "has a control character" });

export const BinaryPattern = z.string().min(1).max(200)
  .refine(printable, { message: "has a control character" })
  .refine((pattern) => !/\s/.test(pattern) && !pattern.startsWith("#") && !pattern.startsWith("!"), { message: "is not a plain file pattern" });

export const LocalProjectFile = z.strictObject({
  schema: z.literal(localProjectSchemaVersion),
  id: LocalProjectId,
  name: LocalProjectName,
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
    const parsed = LocalProjectFile.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export const localProjectFolders: readonly string[] = ["docs", "inputs", "config", "tools", "runs", "deliverables", ".superagent2"];

export const localProjectKeptFolders: readonly string[] = ["inputs", "config", "runs", "deliverables"];

export interface TemplateFile {
  readonly path: string;
  readonly content: string;
}

const lines = (...text: string[]) => `${text.join("\n")}\n`;

const checkScript = lines(
  "import { existsSync, readdirSync, readFileSync } from \"node:fs\";",
  "import { join } from \"node:path\";",
  "",
  "const required = [\"AGENTS.md\", \"docs/status.md\", \"docs/decisions.md\", \"docs/method.md\", \"inputs\", \"config\", \"tools\", \"runs\", \"deliverables\", \".superagent2/project.json\", \".superagent2/check.json\"];",
  "const problems = required.filter((path) => !existsSync(path)).map((path) => `${path}: missing`);",
  "const walk = (folder) => existsSync(folder)",
  "  ? readdirSync(folder, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(folder, entry.name)) : [join(folder, entry.name)])",
  "  : [];",
  "const readJson = (path) => {",
  "  try {",
  "    return JSON.parse(readFileSync(path, \"utf8\"));",
  "  } catch {",
  "    problems.push(`${path}: not valid JSON`);",
  "    return undefined;",
  "  }",
  "};",
  "for (const path of [...walk(\".superagent2\"), ...walk(\"config\")].filter((file) => file.endsWith(\".json\"))) readJson(path);",
  "for (const path of walk(\"config\").filter((file) => file.endsWith(\".json\") && !file.endsWith(\".schema.json\"))) {",
  "  const schema = path.replace(/\\.json$/, \".schema.json\");",
  "  if (!existsSync(schema)) problems.push(`${path}: no schema at ${schema}`);",
  "}",
  "const runs = existsSync(\"runs\") ? readdirSync(\"runs\", { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== \"_archive\") : [];",
  "for (const run of runs) {",
  "  const record = join(\"runs\", run.name, \"run.json\");",
  "  if (existsSync(record)) readJson(record);",
  "  else problems.push(`${join(\"runs\", run.name)}: no run.json`);",
  "}",
  "for (const problem of problems) console.error(problem);",
  "if (problems.length === 0) console.log(\"The project structure is complete.\");",
  "process.exitCode = problems.length === 0 ? 0 : 1;",
);

export const localCheckCommand = "node tools/check.mjs";
export const localCheckScriptPath = "tools/check.mjs";
export const localCheckScript = checkScript;
export const legacyLocalCheckScripts: readonly string[] = [checkScript.replace(" && entry.name !== \"_archive\")", ")")];

export function localProjectFileFor(project: { readonly id: string; readonly name: string }): LocalProjectFile {
  return LocalProjectFile.parse({
    schema: localProjectSchemaVersion,
    id: project.id,
    name: project.name,
    writable: ["docs/status.md", "tools/**", "runs/**", "deliverables/**"],
    readOnly: ["AGENTS.md", "docs/decisions.md", "docs/method.md", "config/**", ".superagent2/**"],
    appendOnly: [...defaultAppendOnly],
    protected: [],
    binaryPatterns: [...defaultBinaryPatterns],
    largeFileBytes: defaultLargeFileBytes,
  });
}

export function localProjectTemplate(project: { readonly id: string; readonly name: string }): TemplateFile[] {
  const file = localProjectFileFor(project);
  const check: LocalCheckFile = { command: localCheckCommand };
  return [
    {
      path: "AGENTS.md",
      content: lines(
        `# ${file.name}`,
        "",
        "This folder is a Super Agent local project.",
        "Read [the status](docs/status.md) first to see where the work stands and where to resume.",
        "The way the work is done is in [the method](docs/method.md), and the decisions are in [the decision records](docs/decisions.md).",
        "Prefer adding received material in a new folder under `inputs` named with the date and a label, and leave it unchanged afterwards.",
        "Prefer one folder per run under `runs`, holding everything the run used and produced and its `run.json`.",
        "Copy results to `deliverables` only from runs whose checks passed.",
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
      path: "docs/decisions.md",
      content: lines(
        "# Decisions",
        "",
        "Each record is a section headed `## <yyyy-mm-dd> — <title>`.",
        "A section holds one or more choices, each as three bullets in this order: `- **Chosen:** ...`, `- **Why:** ...` and `- **Other options:** ...`.",
        "Records are added with the newest last.",
      ),
    },
    {
      path: "docs/method.md",
      content: lines(
        "# Method",
        "",
        "This document describes how the work in this project is done.",
        "",
        "## Steps",
        "",
        "- Describe the steps of the work here.",
        "",
        "## Enforced rules",
        "",
        "The rules below are declared in `.superagent2/project.json` and enforced by Super Agent, and this list is closed.",
        "",
        "- A run changes only the writable paths.",
        "- A run never changes the read-only paths.",
        "- A run may add files under the append-only paths, such as `inputs`, but never changes or deletes a file that was there before.",
        "- The content of the protected paths never changes.",
        "- A run backs up a binary file outside Git under `.superagent2/backup/<run>/` before it changes or deletes it.",
        "- A run records `runs/<run>/run.json` and updates `docs/status.md`.",
        "- Files matching the binary patterns, and files larger than the size limit, stay out of Git.",
        `- The project check, the generic checks and the check command \`${localCheckCommand}\`, passes before a run is committed and before results are promoted.`,
      ),
    },
    { path: ".superagent2/project.json", content: `${JSON.stringify(file, null, 2)}\n` },
    { path: ".superagent2/check.json", content: `${JSON.stringify(check, null, 2)}\n` },
    { path: ".gitattributes", content: lines("* text=auto eol=lf", ...file.binaryPatterns.map((pattern) => `${pattern} binary`)) },
    { path: ".gitignore", content: lines(...file.binaryPatterns) },
    { path: localCheckScriptPath, content: checkScript },
    ...localProjectKeptFolders.map((folder) => ({ path: `${folder}/.gitkeep`, content: "" })),
  ];
}
