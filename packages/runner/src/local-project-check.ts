import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { shellInvocation, windowsPowerShell } from "@super-agent2/programs";
import {
  expandPatterns,
  type LocalCheckFile as LocalCheckFileType,
  LocalCheckFile,
  type LocalCheckResult,
  localCheckFile,
  localProjectFile,
  LocalProjectFile,
  type LocalProjectFile as LocalProjectFileType,
  localRunBackupFolder,
  type LocalRunChanges,
  LocalRunExpected,
  localRunLockFile,
  localRunManifestFolder,
  localRunExpectedFile,
  LocalRunRecord,
  localRunRecordFile,
  type LocalVerifyScript,
  type LocalWorkstream,
  type SourceWriteBack,
  projectRequiredPaths,
  runFolderPath,
  type RunWorkstream,
  workstreamArchiveFolder,
  workstreamRequiredPaths,
} from "@super-agent2/protocol";
import { findSentenceLines } from "@super-agent2/sentence-lines";
import { checkText } from "@super-agent2/zero-comment";
import { Ajv, type ErrorObject } from "ajv";
import { Ajv2019 } from "ajv/dist/2019.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import { withoutCredentials } from "./identity.js";
import type { LocalRunManifest, ManifestEntry, ProtectedEntry } from "./local-project-run.js";

type Environment = Readonly<Record<string, string | undefined>>;

export interface CommandOutcome {
  readonly code: number | null;
  readonly output: string;
}

export type CommandRunner = (command: string, cwd: string, env: Readonly<Record<string, string>>) => Promise<CommandOutcome>;

export interface CheckOptions {
  readonly environment: Environment;
  readonly platform: NodeJS.Platform;
  readonly runCommand?: CommandRunner;
}

const outputLimit = 12_000;
const outputLines = 40;

export const defaultCommandRunner: CommandRunner = (command, cwd, env) =>
  new Promise((resolve) => {
    const { file, args, shell } = shellInvocation(command, process.platform === "win32" ? windowsPowerShell(env) : undefined);
    let output = "";
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-outputLimit);
    };
    let child;
    try {
      child = spawn(file, args, { cwd, env: { ...env }, shell, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ code: null, output: error instanceof Error ? error.message : String(error) });
      return;
    }
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.once("error", (error) => resolve({ code: null, output: `${output}${error.message}` }));
    child.once("close", (code) => resolve({ code, output }));
  });


const skippedFolders = new Set([".git", "node_modules"]);

export function projectFiles(root: string, folder: string): string[] {
  const start = join(root, ...folder.split("/"));
  if (!existsSync(start)) return [];
  const found: string[] = [];
  const visit = (relative: string) => {
    for (const entry of readdirSync(join(root, ...relative.split("/")), { withFileTypes: true })) {
      const path = `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!skippedFolders.has(entry.name)) visit(path);
      } else if (entry.isFile()) {
        found.push(path);
      }
    }
  };
  visit(folder);
  return found.sort();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

export function globPattern(pattern: string): RegExp {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*" && pattern[index + 1] === "*") {
      const before = index === 0 || pattern[index - 1] === "/";
      if (before && pattern[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += escapeRegExp(char);
    }
  }
  return new RegExp(`^${source}$`);
}

export function matchesPattern(path: string, pattern: string): boolean {
  return globPattern(pattern).test(path);
}

export function isBinaryPath(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => pattern.includes("/") ? matchesPattern(path, pattern) : matchesPattern(basename(path), pattern));
}

function readJson(root: string, path: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly problem: string } {
  try {
    return { ok: true, value: JSON.parse(readFileSync(join(root, ...path.split("/")), "utf8").replace(/^﻿/, "")) };
  } catch (error) {
    return { ok: false, problem: `${path}: not valid JSON (${error instanceof Error ? error.message : String(error)})` };
  }
}

function issuesOf(error: { readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[] }): string {
  return error.issues.map((issue) => `${issue.path.map(String).join(".") || "(file)"}: ${issue.message}`).join("; ");
}

export function readProjectDeclaration(root: string): { readonly project?: LocalProjectFileType; readonly check?: LocalCheckFileType; readonly problems: string[] } {
  const problems: string[] = [];
  let project: LocalProjectFileType | undefined;
  let check: LocalCheckFileType | undefined;
  if (existsSync(join(root, ...localProjectFile.split("/")))) {
    const read = readJson(root, localProjectFile);
    if (!read.ok) problems.push(read.problem);
    else {
      const parsed = LocalProjectFile.safeParse(read.value);
      if (parsed.success) project = parsed.data;
      else problems.push(`${localProjectFile}: ${issuesOf(parsed.error)}`);
    }
  }
  if (existsSync(join(root, ...localCheckFile.split("/")))) {
    const read = readJson(root, localCheckFile);
    if (!read.ok) problems.push(read.problem);
    else {
      const parsed = LocalCheckFile.safeParse(read.value);
      if (parsed.success) check = parsed.data;
      else problems.push(`${localCheckFile}: ${issuesOf(parsed.error)}`);
    }
  }
  return { ...(project === undefined ? {} : { project }), ...(check === undefined ? {} : { check }), problems };
}

const result = (name: string, problems: readonly string[], note?: string): LocalCheckResult => ({ name, ok: problems.length === 0, problems: [...problems], ...(note === undefined ? {} : { note }) });

export function declaredWorkstreams(root: string): readonly LocalWorkstream[] {
  return readProjectDeclaration(root).project?.workstreams ?? [];
}

const at = (workstream: Pick<LocalWorkstream, "path">, path: string) => `${workstream.path}/${path}`;

export function sourcePlace(root: string, path: string): string {
  return resolve(root, ...path.split("/"));
}

export function checkStructure(root: string): LocalCheckResult {
  const declaration = readProjectDeclaration(root);
  const exists = (path: string) => existsSync(join(root, ...path.split("/")));
  const problems = projectRequiredPaths.filter((path) => !exists(path)).map((path) => `${path}: missing`);
  const warnings: string[] = [];
  for (const workstream of declaration.project?.workstreams ?? []) {
    if (!exists(workstream.path)) {
      problems.push(`${workstream.path}: missing, but ${localProjectFile} declares it as the folder of the workstream ${workstream.id}`);
      continue;
    }
    problems.push(...workstreamRequiredPaths.filter((path) => !exists(at(workstream, path))).map((path) => `${at(workstream, path)}: missing in the workstream ${workstream.id}`));
  }
  for (const source of declaration.project?.sources ?? []) {
    let kind: "file" | "folder" | "other" | undefined;
    try {
      const stat = statSync(sourcePlace(root, source.path));
      kind = stat.isFile() ? "file" : stat.isDirectory() ? "folder" : "other";
    } catch {
      kind = undefined;
    }
    if (kind === undefined) warnings.push(`the source ${source.name} at ${source.path} cannot be found on this machine`);
    else if (kind !== source.kind) problems.push(`${localProjectFile}: the source ${source.name} at ${source.path} is declared as a ${source.kind} but is ${kind === "other" ? "neither a file nor a folder" : `a ${kind}`}`);
  }
  return result("structure", [...problems, ...declaration.problems], warnings.length === 0 ? undefined : `Warning: ${warnings.join("; ")}.`);
}

export function documentFiles(root: string): string[] {
  const top = existsSync(join(root, "AGENTS.md")) ? ["AGENTS.md"] : [];
  const folders = ["docs", "shared", ...declaredWorkstreams(root).flatMap((workstream) => ["docs", "tools", "config"].map((folder) => at(workstream, folder)))];
  return [...top, ...folders.flatMap((folder) => projectFiles(root, folder))].filter((path) => path.toLowerCase().endsWith(".md"));
}

export function checkSentences(root: string): LocalCheckResult {
  const problems = documentFiles(root).flatMap((path) =>
    findSentenceLines(readFileSync(join(root, ...path.split("/")), "utf8")).map((finding) => `${path}:${finding.line}: ${finding.message}`));
  return result("sentences", problems);
}

export function checkToolComments(root: string): LocalCheckResult {
  const problems = declaredWorkstreams(root).flatMap((workstream) => projectFiles(root, at(workstream, "tools"))).flatMap((path) => {
    let text: string;
    try {
      text = readFileSync(join(root, ...path.split("/")), "utf8");
    } catch {
      return [];
    }
    return checkText(path, text).map((finding) => `${path}:${finding.line}: ${finding.message}`);
  });
  return result("tool-comments", problems);
}

function validatorFor(schema: unknown): Ajv | Ajv2019 | Ajv2020 {
  const declared = typeof schema === "object" && schema !== null && "$schema" in schema ? String((schema as { $schema: unknown }).$schema) : "";
  const options = { allErrors: true, strict: false } as const;
  if (declared.includes("2020-12")) return new Ajv2020(options);
  if (declared.includes("2019-09")) return new Ajv2019(options);
  return new Ajv(options);
}

function errorLine(path: string, error: ErrorObject): string {
  return `${path}: ${error.instancePath === "" ? "(root)" : error.instancePath} ${error.message ?? "is not valid"}`;
}

export function validateAgainst(path: string, value: unknown, schemaPath: string, schema: unknown): string[] {
  let validate;
  try {
    validate = validatorFor(schema).compile(schema as object);
  } catch (error) {
    return [`${schemaPath}: not a valid JSON Schema (${error instanceof Error ? error.message : String(error)})`];
  }
  return validate(value) ? [] : (validate.errors ?? []).map((error) => errorLine(path, error));
}

export function checkConfigSchemas(root: string): LocalCheckResult {
  const problems: string[] = [];
  const folders = ["shared", ...declaredWorkstreams(root).map((workstream) => at(workstream, "config"))];
  for (const path of folders.flatMap((folder) => projectFiles(root, folder)).filter((file) => file.endsWith(".json") && !file.endsWith(".schema.json"))) {
    const schemaPath = path.replace(/\.json$/, ".schema.json");
    if (!existsSync(join(root, ...schemaPath.split("/")))) {
      problems.push(`${path}: no schema at ${schemaPath}`);
      continue;
    }
    const value = readJson(root, path);
    const schema = readJson(root, schemaPath);
    if (!value.ok) problems.push(value.problem);
    if (!schema.ok) problems.push(schema.problem);
    if (value.ok && schema.ok) problems.push(...validateAgainst(path, value.value, schemaPath, schema.value));
  }
  return result("config-schemas", problems);
}

const decisionHeading = /^## (\d{4})-(\d{2})-(\d{2}) [—–-] \S.*$/;
const decisionLabels = ["Chosen", "Why", "Other options"] as const;

function validDate(year: string, month: string, day: string): boolean {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return date.getUTCFullYear() === Number(year) && date.getUTCMonth() === Number(month) - 1 && date.getUTCDate() === Number(day);
}

export function decisionProblems(text: string, path = "docs/decisions.md"): string[] {
  const problems: string[] = [];
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  let section: { line: number; expected: number; choices: number } | undefined;
  const close = () => {
    if (section === undefined) return;
    if (section.choices === 0 && section.expected === 0) problems.push(`${path}:${section.line}: the record has no "- **Chosen:**" bullet`);
    if (section.expected !== 0) problems.push(`${path}:${section.line}: the record's last choice has no "- **${decisionLabels[section.expected]}:**" bullet`);
  };
  lines.forEach((line, index) => {
    const number = index + 1;
    if (line.startsWith("# ") || line.startsWith("## ")) {
      close();
      section = undefined;
      if (line.startsWith("## ")) {
        const match = decisionHeading.exec(line.trimEnd());
        if (match === null || !validDate(match[1]!, match[2]!, match[3]!)) problems.push(`${path}:${number}: a record heading needs a date and a title as "## yyyy-mm-dd — title"`);
        section = { line: number, expected: 0, choices: 0 };
      }
      return;
    }
    if (section === undefined) return;
    const bullet = /^- \*\*(Chosen|Why|Other options):\*\*(.*)$/.exec(line);
    if (bullet === null) return;
    const label = bullet[1] as (typeof decisionLabels)[number];
    const wanted = decisionLabels[section.expected]!;
    if (label !== wanted) {
      problems.push(`${path}:${number}: expected "- **${wanted}:**" here, found "- **${label}:**"`);
      section.expected = (decisionLabels.indexOf(label) + 1) % decisionLabels.length;
    } else {
      section.expected = (section.expected + 1) % decisionLabels.length;
    }
    if (bullet[2]!.trim() === "") problems.push(`${path}:${number}: "- **${label}:**" says nothing`);
    if (section.expected === 0) section.choices += 1;
  });
  close();
  return problems;
}

export function checkDecisions(root: string): LocalCheckResult {
  const paths = ["docs/decisions.md", ...declaredWorkstreams(root).map((workstream) => at(workstream, "docs/decisions.md"))];
  return result("decisions", paths.flatMap((path) => {
    const file = join(root, ...path.split("/"));
    return existsSync(file) ? decisionProblems(readFileSync(file, "utf8"), path) : [];
  }));
}

const platformNames: Readonly<Record<string, NodeJS.Platform>> = { windows: "win32", macos: "darwin" };

function commandEnvironment(options: CheckOptions, extra: Readonly<Record<string, string>>): Record<string, string> {
  const base = Object.fromEntries(Object.entries(withoutCredentials(options.environment)).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return { ...base, ...extra };
}

async function commandResult(name: string, command: string, platform: string | undefined, root: string, options: CheckOptions, extra: Readonly<Record<string, string>>): Promise<LocalCheckResult> {
  const wanted = platform === undefined || platform === "any" ? undefined : platformNames[platform];
  if (wanted !== undefined && wanted !== options.platform) return result(name, [], `Skipped: it runs on ${platform} only.`);
  const outcome = await (options.runCommand ?? defaultCommandRunner)(command, root, commandEnvironment(options, { SUPERAGENT2_PROJECT_ROOT: root, ...extra }));
  if (outcome.code === 0) return result(name, []);
  const tail = outcome.output.trimEnd().split(/\r?\n/).slice(-outputLines).filter((line) => line.trim() !== "");
  return result(name, [`${command} exited with ${outcome.code ?? "no exit code"}`, ...tail]);
}

export async function checkProjectCommand(root: string, options: CheckOptions): Promise<LocalCheckResult> {
  const { check } = readProjectDeclaration(root);
  if (check === undefined) return result("project-command", [`${localCheckFile}: no valid check command is declared`]);
  return commandResult("project-command", check.command, check.platform, root, options, {});
}

export async function projectCheck(root: string, options: CheckOptions): Promise<LocalCheckResult[]> {
  return [
    checkStructure(root),
    checkSentences(root),
    checkToolComments(root),
    checkConfigSchemas(root),
    checkDecisions(root),
    await checkProjectCommand(root, options),
  ];
}

export interface RunChanges {
  readonly tracked: LocalRunChanges;
  readonly untracked: LocalRunChanges;
}

export interface RunCheckInput {
  readonly root: string;
  readonly run: string;
  readonly manifest: LocalRunManifest;
  readonly changes: RunChanges;
  readonly writeBacks?: readonly SourceWriteBack[];
  readonly protectedNow: readonly ProtectedEntry[];
  readonly options: CheckOptions;
  readonly log?: LogTexts;
}

export interface LogTexts {
  readonly before: string | null;
  readonly after: string | null;
}

export function runnerOwned(path: string, run: string, workstream: RunWorkstream | null): boolean {
  return path === `${runFolderPath(workstream, run)}/${localRunRecordFile}` || path === `${localRunManifestFolder}/${run}.json` || path === localRunLockFile
    || path.startsWith(`${localRunBackupFolder}/${run}/`);
}

export const projectLevelWritable: readonly string[] = ["AGENTS.md", "docs/**", "shared/**", ".superagent2/**", ".gitattributes", ".gitignore"];

export function runPatterns(project: LocalProjectFileType, workstream: RunWorkstream | null): { readonly writable: string[]; readonly readOnly: string[]; readonly appendOnly: string[] } {
  if (workstream === null) return { writable: [...projectLevelWritable], readOnly: [], appendOnly: expandPatterns(project.appendOnly, null) };
  const path = workstream?.path ?? null;
  return { writable: expandPatterns(project.writable, path), readOnly: expandPatterns(project.readOnly, path), appendOnly: expandPatterns(project.appendOnly, path) };
}

export function insideFolder(path: string, folder: string): boolean {
  return path.toLowerCase().startsWith(`${folder.toLowerCase()}/`);
}

export function checkRunPaths(project: LocalProjectFileType, run: string, changes: RunChanges, workstream: RunWorkstream | null): LocalCheckResult {
  const problems: string[] = [];
  const patterns = runPatterns(project, workstream);
  const others = project.workstreams.filter((other) => other.id !== workstream?.id);
  const kinds = [["added", "added"], ["changed", "changed"], ["deleted", "deleted"]] as const;
  for (const list of [changes.tracked, changes.untracked]) {
    for (const [key, word] of kinds) {
      for (const path of list[key]) {
        if (runnerOwned(path, run, workstream)) continue;
        const other = others.find((item) => insideFolder(path, item.path));
        if (other !== undefined) {
          problems.push(`${path}: ${word}, but it belongs to the workstream ${other.id}, and a run changes only its own workstream`);
          continue;
        }
        const appendOnly = patterns.appendOnly.find((pattern) => matchesPattern(path, pattern));
        if (appendOnly !== undefined) {
          if (key !== "added") problems.push(`${path}: ${word}, but ${appendOnly} is append-only: a run may add new files there and never changes or deletes one that was there before`);
          continue;
        }
        const readOnly = patterns.readOnly.find((pattern) => matchesPattern(path, pattern));
        if (readOnly !== undefined) {
          const projectPart = workstream !== null && !insideFolder(path, workstream.path);
          problems.push(`${path}: ${word}, but it is read-only (${readOnly})${projectPart ? "; the project level changes only in a project-level task, so restore it and ask for one in the report" : ""}`);
          continue;
        }
        if (!patterns.writable.some((pattern) => matchesPattern(path, pattern))) problems.push(`${path}: ${word} outside the writable paths`);
      }
    }
  }
  return result("writable-paths", problems);
}

export function checkProtected(before: readonly ProtectedEntry[], now: readonly ProtectedEntry[]): LocalCheckResult {
  const current = new Map(now.map((entry) => [entry.path, entry]));
  const problems = before.flatMap((entry) => {
    const later = current.get(entry.path);
    if (later === undefined) return [];
    if (entry.state !== later.state) {
      return [`${entry.path}: protected, and it ${later.state === "missing" ? "was deleted" : entry.state === "missing" ? "appeared" : "changed its kind"} during the run`];
    }
    if (entry.state !== "file") return [];
    const differs = entry.hash !== null && later.hash !== null ? entry.hash !== later.hash : entry.size !== later.size || entry.modified !== later.modified;
    return differs ? [`${entry.path}: protected, and its content changed during the run`] : [];
  });
  return result("protected", problems);
}

async function hashOf(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function matchesHash(path: string, hash: string): Promise<boolean> {
  try {
    return lstatSync(path).isFile() && await hashOf(path) === hash;
  } catch {
    return false;
  }
}

export function archivedPath(path: string, workstream: Pick<RunWorkstream, "path">): string | undefined {
  const prefix = `${workstream.path}/runs/`;
  if (!path.startsWith(prefix)) return undefined;
  const match = /^(([0-9]{4})([0-9]{2})[0-9]{2}-[0-9]{4}_[a-z0-9][a-z0-9-]*)\/(.+)$/.exec(path.slice(prefix.length));
  return match === null ? undefined : `${workstream.path}/${workstreamArchiveFolder}/${match[2]}-${match[3]}/${match[1]}/${match[4]}`;
}

async function sameFile(file: string, entry: ManifestEntry): Promise<boolean> {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile()) return false;
    return entry.hash !== null ? (await hashOf(file)) === entry.hash : stat.size === entry.size;
  } catch {
    return false;
  }
}

export async function checkBackups(root: string, run: string, project: LocalProjectFileType, manifest: LocalRunManifest, untracked: LocalRunChanges): Promise<LocalCheckResult> {
  const before = new Map<string, ManifestEntry>(manifest.files.map((entry) => [entry.path, entry]));
  const workstream = manifest.workstream;
  const problems: string[] = [];
  for (const path of [...untracked.changed, ...untracked.deleted]) {
    const entry = before.get(path);
    if (entry === undefined || runnerOwned(path, run, workstream)) continue;
    if (!isBinaryPath(path, project.binaryPatterns) && entry.size <= project.largeFileBytes) continue;
    const moved = workstream === null ? undefined : archivedPath(path, workstream);
    if (moved !== undefined && untracked.deleted.includes(path) && await sameFile(join(root, ...moved.split("/")), entry)) continue;
    const backup = `${localRunBackupFolder}/${run}/${path}`;
    const file = join(root, ...backup.split("/"));
    let size: number;
    try {
      const stat = lstatSync(file);
      if (!stat.isFile()) throw new Error("not a file");
      size = stat.size;
    } catch {
      problems.push(`${path}: changed or deleted without a backup at ${backup}`);
      continue;
    }
    const same = entry.hash !== null ? (await hashOf(file)) === entry.hash : size === entry.size;
    if (!same) problems.push(`${backup}: not a copy of ${path} as it was before the run`);
  }
  return result("binary-backups", problems);
}

export function checkRunRecord(root: string, run: string, workstream: RunWorkstream | null): LocalCheckResult {
  const path = `${runFolderPath(workstream, run)}/${localRunRecordFile}`;
  if (!existsSync(join(root, ...path.split("/")))) return result("run-record", [`${path}: missing`]);
  const read = readJson(root, path);
  if (!read.ok) return result("run-record", [read.problem]);
  const parsed = LocalRunRecord.safeParse(read.value);
  if (!parsed.success) return result("run-record", [`${path}: ${issuesOf(parsed.error)}`]);
  if (parsed.data.run !== run) return result("run-record", [`${path}: names the run ${parsed.data.run}`]);
  return result("run-record", parsed.data.workstream === (workstream?.id ?? null) ? [] : [`${path}: names the workstream ${parsed.data.workstream ?? "of the project level"}`]);
}

const updatedIn = (changes: RunChanges, path: string) => changes.tracked.added.includes(path) || changes.tracked.changed.includes(path);

export function checkStatusUpdated(changes: RunChanges, workstream: RunWorkstream | null): LocalCheckResult {
  const status = workstream === null ? "docs/status.md" : `${workstream.path}/docs/status.md`;
  return result("status-updated", updatedIn(changes, status) ? [] : [`${status}: not updated in the run`]);
}

export function checkLogUpdated(changes: RunChanges, workstream: RunWorkstream | null, log: LogTexts | undefined): LocalCheckResult {
  if (workstream === null) return result("log-updated", [], "A project-level run has no workstream log.");
  const path = `${workstream.path}/docs/log.md`;
  if (!updatedIn(changes, path)) return result("log-updated", [`${path}: no entry was appended in the run`]);
  const normal = (text: string) => text.replace(/\r\n/g, "\n").trimEnd();
  if (log !== undefined && log.before !== null && log.after !== null && !normal(log.after).startsWith(normal(log.before))) {
    return result("log-updated", [`${path}: an earlier entry was changed or removed; append new entries at the end only`]);
  }
  return result("log-updated", []);
}

export function checkExpectedOutputs(root: string, run: string, workstream: RunWorkstream | null): LocalCheckResult {
  const folder = runFolderPath(workstream, run);
  const declared = `${folder}/${localRunExpectedFile}`;
  if (!existsSync(join(root, ...declared.split("/")))) return result("expected-outputs", [], "The run declares no expected outputs.");
  const read = readJson(root, declared);
  if (!read.ok) return result("expected-outputs", [read.problem]);
  const parsed = LocalRunExpected.safeParse(read.value);
  if (!parsed.success) return result("expected-outputs", [`${declared}: ${issuesOf(parsed.error)}`]);
  const problems: string[] = [];
  for (const output of parsed.data.outputs) {
    const path = `${folder}/${output.path}`;
    let isFile = false;
    try {
      isFile = lstatSync(join(root, ...path.split("/"))).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) {
      problems.push(`${path}: expected output is missing`);
      continue;
    }
    if (output.schema === undefined) continue;
    if (!existsSync(join(root, ...output.schema.split("/")))) {
      problems.push(`${output.schema}: the schema of ${path} is missing`);
      continue;
    }
    const value = readJson(root, path);
    const schema = readJson(root, output.schema);
    if (!value.ok) problems.push(value.problem);
    if (!schema.ok) problems.push(schema.problem);
    if (value.ok && schema.ok) problems.push(...validateAgainst(path, value.value, output.schema, schema.value));
  }
  return result("expected-outputs", problems);
}

export async function checkVerifyScripts(root: string, run: string, workstream: RunWorkstream | null, scripts: readonly LocalVerifyScript[], options: CheckOptions): Promise<LocalCheckResult[]> {
  const results: LocalCheckResult[] = [];
  for (const script of scripts) {
    results.push(await commandResult(`verify:${script.name}`, script.command, script.platform, root, options, {
      SUPERAGENT2_RUN: run,
      SUPERAGENT2_RUN_FOLDER: join(root, ...runFolderPath(workstream, run).split("/")),
      ...(workstream === null ? {} : { SUPERAGENT2_WORKSTREAM: workstream.id, SUPERAGENT2_WORKSTREAM_ROOT: join(root, workstream.path) }),
    }));
  }
  return results;
}

export async function runCheck(input: RunCheckInput): Promise<LocalCheckResult[]> {
  const { root, run, manifest, changes, options } = input;
  const workstream = manifest.workstream;
  const declaration = readProjectDeclaration(root);
  const project = declaration.project;
  const writes = new Map(input.writeBacks?.map((file) => [file.target, file]));
  const otherChanges = (list: LocalRunChanges): LocalRunChanges => ({
    ...list, changed: list.changed.filter((path) => !writes.has(resolve(root, path))),
  });
  const other = writes.size ? { tracked: otherChanges(changes.tracked), untracked: otherChanges(changes.untracked) } : changes;
  const built: LocalCheckResult[] = project === undefined
    ? [result("writable-paths", [`${localProjectFile}: missing or not valid, so the run's paths cannot be checked`])]
    : [checkRunPaths(project, run, other, workstream)];
  const unchanged = manifest.protected.filter((entry) => !writes.has(resolve(root, entry.path)));
  const problems = checkProtected(unchanged, input.protectedNow).problems;
  const backups: string[] = [];
  for (const { target, before, after, backup } of writes.values()) {
    if (!await matchesHash(target, after)) problems.push(`${target}: protected, and its content differs from the approved write-back`);
    if (!await matchesHash(join(root, backup), before)) backups.push(`${backup}: the backup of ${target} is missing or differs from its original hash`);
  }
  built.push(result("protected", problems));
  if (project !== undefined) {
    const binaries = await checkBackups(root, run, project, manifest, other.untracked);
    built.push(result(binaries.name, [...binaries.problems, ...backups]));
  }
  built.push(checkRunRecord(root, run, workstream), checkStatusUpdated(changes, workstream), checkLogUpdated(changes, workstream, input.log), checkExpectedOutputs(root, run, workstream));
  built.push(...await checkVerifyScripts(root, run, workstream, declaration.check?.verify ?? [], options));
  return [...built, ...await projectCheck(root, options)];
}
