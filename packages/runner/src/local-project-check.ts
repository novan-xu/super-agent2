import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { endProcess, limitedEnvironment, lowerPriority, shellInvocation, windowsPowerShell } from "@super-agent2/programs";
import {
  expandPatterns,
  type LocalCheckFile as LocalCheckFileType,
  LocalCheckFile,
  type LocalCheckResult,
  localCheckFile,
  localProjectFile,
  type LocalProjectFile as LocalProjectFileType,
  DeliveryChecks,
  deliveryFile,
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
  workstreamFolders,
  workstreamRequiredPaths,
} from "@super-agent2/protocol";
import { findSentenceLines } from "@super-agent2/sentence-lines";
import { checkText } from "@super-agent2/zero-comment";
import { Ajv, type ErrorObject } from "ajv";
import { Ajv2019 } from "ajv/dist/2019.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import { runnerWrites } from "./local-project-receipts.js";
import { withoutCredentials } from "./identity.js";
import type { LocalRunManifest } from "./local-project-run.js";
import { implicitIn, projectFromText } from "./local-project-scaffold.js";

type Environment = Readonly<Record<string, string | undefined>>;

export interface CommandOutcome {
  readonly code: number | null;
  readonly output: string;
}

export type CommandRunner = (command: string, cwd: string, env: Readonly<Record<string, string>>, signal?: AbortSignal) => Promise<CommandOutcome>;

export interface CheckOptions {
  readonly environment: Environment;
  readonly platform: NodeJS.Platform;
  readonly runCommand?: CommandRunner;
  readonly signal?: AbortSignal;
}

const outputLimit = 12_000;
const outputLines = 40;

export const defaultCommandRunner: CommandRunner = (command, cwd, env, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ code: null, output: "The command was stopped before it started" });
      return;
    }
    const { file, args, shell } = shellInvocation(command, process.platform === "win32" ? windowsPowerShell(env) : undefined);
    let output = "";
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-outputLimit);
    };
    let child;
    try {
      child = spawn(file, args, { cwd, env: limitedEnvironment({ ...env }), shell, detached: signal !== undefined && process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ code: null, output: error instanceof Error ? error.message : String(error) });
      return;
    }
    lowerPriority(child.pid);
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    let ended: () => void = () => undefined;
    const gone = new Promise<void>((done) => {
      ended = done;
    });
    const finish = (code: number | null, extra = "") => {
      ended();
      signal?.removeEventListener("abort", abort);
      resolve({ code, output: `${output}${extra}` });
    };
    const abort = () => {
      if (child.pid === undefined) return;
      void endProcess(child.pid, gone).then((killed) => {
        finish(null, killed ? "\nThe command was stopped" : `\nThe command was stopped, and process ${child.pid} survived`);
      });
    };
    signal?.addEventListener("abort", abort, { once: true });
    child.once("error", (error) => finish(null, error.message));
    child.once("close", (code) => {
      if (signal?.aborted && child.pid !== undefined) ended();
      else finish(code);
    });
  });


const skippedFolders = new Set([".git", "node_modules"]);

export function projectFiles(root: string, folder: string): string[] {
  const start = join(root, ...folder.split("/"));
  if (!lstatSync(start, { throwIfNoEntry: false })?.isDirectory()) return [];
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
    try {
      project = projectFromText(root, readFileSync(join(root, localProjectFile), "utf8"));
    } catch (error) {
      problems.push(String(error));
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

export function readDeliveryChecks(root: string, folder: string): LocalVerifyScript[] {
  const file = join(root, folder, deliveryFile);
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim();
  return text === "" ? [] : DeliveryChecks.parse(JSON.parse(text));
}

function deliveryProblems(root: string, folder: string): string[] {
  const problems: string[] = [];
  try {
    for (const script of readDeliveryChecks(root, folder)) {
      const words = script.command.match(/"[^"]*"|'[^']*'|[^\s;&|]+/g) ?? [];
      for (const word of words) {
        const path = word.replace(/^["']|["']$/g, "").replaceAll("\\", "/");
        if (!/^(?:\.\/)?00_rules\/checks\//i.test(path) && !/^[^\s=]+\.(?:[cm]?js|ts|py|ps1|sh|cmd|bat|rb)$/i.test(path)) continue;
        if (!lstatSync(resolve(root, folder, path), { throwIfNoEntry: false })?.isFile()) {
          problems.push(`${folder}/${deliveryFile}: ${script.name} names a missing script at ${path}`);
        }
      }
    }
  } catch (error) {
    problems.push(`${folder}/${deliveryFile}: ${String(error)}`);
  }
  return problems;
}

export function checkStructure(root: string, scope?: RunWorkstream | null): LocalCheckResult {
  const declaration = readProjectDeclaration(root);
  const valid = (path: string, directory: boolean) => {
    const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
    return directory ? stat?.isDirectory() : stat?.isFile();
  };
  const problems = projectRequiredPaths.filter((path) => !valid(path, path === "_archive")).map((path) => `${path}: missing or wrong type`);
  const warnings: string[] = [];
  for (const workstream of scope ? [scope] : declaration.project?.workstreams ?? []) {
    if (!valid(workstream.path, true)) {
      problems.push(`${workstream.path}: missing, but ${localProjectFile} declares it as the folder of the workstream ${workstream.id}`);
      continue;
    }
    problems.push(...workstreamRequiredPaths.filter((path) => !valid(at(workstream, path), workstreamFolders.includes(path))).map((path) => `${at(workstream, path)}: missing in the workstream ${workstream.id}`));
    problems.push(...deliveryProblems(root, workstream.path));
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

export function documentFiles(root: string, workstreams: readonly RunWorkstream[] = declaredWorkstreams(root)): string[] {
  const top = existsSync(join(root, "AGENTS.md")) ? ["AGENTS.md"] : [];
  const folders = workstreams.map((workstream) => at(workstream, "00_rules"));
  return [...top, ...folders.flatMap((folder) => projectFiles(root, folder))].filter((path) => path.toLowerCase().endsWith(".md"));
}

export function checkSentences(root: string, workstreams: readonly RunWorkstream[] = declaredWorkstreams(root)): LocalCheckResult {
  const problems = documentFiles(root, workstreams).flatMap((path) =>
    findSentenceLines(readFileSync(join(root, ...path.split("/")), "utf8")).map((finding) => `${path}:${finding.line}: ${finding.message}`));
  return result("sentences", problems);
}

export function checkToolComments(root: string, workstreams: readonly RunWorkstream[] = declaredWorkstreams(root)): LocalCheckResult {
  const problems = workstreams.flatMap((workstream) => ["00_rules/tools", "00_rules/checks"].flatMap((folder) => projectFiles(root, at(workstream, folder)))).flatMap((path) => {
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

export function checkConfigSchemas(root: string, workstreams: readonly RunWorkstream[] = declaredWorkstreams(root)): LocalCheckResult {
  const problems: string[] = [];
  const folders = workstreams.map((workstream) => at(workstream, "00_rules/config"));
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

const platformNames: Readonly<Record<string, NodeJS.Platform>> = { windows: "win32", macos: "darwin" };

function commandEnvironment(options: CheckOptions, extra: Readonly<Record<string, string>>): Record<string, string> {
  const base = Object.fromEntries(Object.entries(withoutCredentials(options.environment)).filter((entry): entry is [string, string] => entry[1] !== undefined));
  for (const key of ["SUPERAGENT2_RUN", "SUPERAGENT2_RUN_FOLDER", "SUPERAGENT2_WORKSTREAM", "SUPERAGENT2_WORKSTREAM_ROOT"]) delete base[key];
  return { ...base, ...extra };
}

async function commandResult(name: string, command: string, platform: string | undefined, root: string, options: CheckOptions, extra: Readonly<Record<string, string>>): Promise<LocalCheckResult> {
  const wanted = platform === undefined || platform === "any" ? undefined : platformNames[platform];
  if (wanted !== undefined && wanted !== options.platform) return result(name, [], `Skipped: it runs on ${platform} only.`);
  const outcome = await (options.runCommand ?? defaultCommandRunner)(command, root, commandEnvironment(options, { SUPERAGENT2_PROJECT_ROOT: root, ...extra }), options.signal);
  if (outcome.code === 0) return result(name, []);
  const tail = outcome.output.trimEnd().split(/\r?\n/).slice(-outputLines).filter((line) => line.trim() !== "");
  return result(name, [`${command} exited with ${outcome.code ?? "no exit code"}`, ...tail]);
}

export async function checkProjectCommand(root: string, options: CheckOptions, extra: Readonly<Record<string, string>> = {}): Promise<LocalCheckResult> {
  const { check } = readProjectDeclaration(root);
  if (check === undefined) return result("project-command", [`${localCheckFile}: no valid check command is declared`]);
  return commandResult("project-command", check.command, check.platform, root, options, extra);
}

export async function projectCheck(root: string, options: CheckOptions, scope?: { workstream: RunWorkstream | null; run: string }): Promise<LocalCheckResult[]> {
  const workstreams = scope?.workstream ? [scope.workstream] : declaredWorkstreams(root);
  return [
    checkStructure(root, scope?.workstream),
    checkSentences(root, workstreams),
    checkToolComments(root, workstreams),
    checkConfigSchemas(root, workstreams),
    await checkProjectCommand(root, options, scope ? runEnvironment(root, scope.run, scope.workstream) : {}),
  ];
}

export interface RunCheckInput {
  readonly root: string;
  readonly run: string;
  readonly manifest: LocalRunManifest;
  readonly changes: LocalRunChanges;
  readonly writeBacks?: readonly SourceWriteBack[];
  readonly options: CheckOptions;
}

export function runnerOwned(path: string, run: string, workstream: RunWorkstream | null): boolean {
  return path === `${runFolderPath(workstream, run)}/${localRunRecordFile}` || path === `${localRunManifestFolder}/${run}.json` || path === localRunLockFile;
}

export function runPatterns(project: LocalProjectFileType, workstream: RunWorkstream | null): { readonly writable: string[]; readonly readOnly: string[]; readonly appendOnly: string[] } {
  const path = workstream?.path ?? null;
  return { writable: expandPatterns(project.writable, path), readOnly: expandPatterns(project.readOnly, path), appendOnly: expandPatterns(project.appendOnly, path) };
}

export function insideFolder(path: string, folder: string): boolean {
  return path.toLowerCase().startsWith(`${folder.toLowerCase()}/`);
}

function deliveryPath(path: string, workstream: RunWorkstream | null): boolean {
  if (!workstream) return false;
  const folder = `${workstream.path}/00_rules/checks`;
  return path.toLowerCase() === folder.toLowerCase() || insideFolder(path, folder);
}

export function checkRunPaths(project: LocalProjectFileType, run: string, changes: LocalRunChanges, workstream: RunWorkstream | null, implicit: readonly LocalWorkstream[] = []): LocalCheckResult {
  const problems: string[] = [];
  const patterns = runPatterns(project, workstream);
  const others = [...project.workstreams, ...implicit].filter((other) => other.id !== workstream?.id);
  for (const key of ["added", "changed", "deleted"] as const) {
    for (const path of changes[key]) {
      const word = key;
      if (runnerOwned(path, run, workstream)) continue;
      const other = others.find((item) => insideFolder(path, item.path));
      if (other !== undefined) {
        problems.push(`${path}: ${word}, but it belongs to the workstream ${other.id}, and a run changes only its own workstream`);
        continue;
      }
      if (deliveryPath(path, workstream) || insideFolder(path, ".superagent2")) {
        problems.push(`${path}: ${word}, but it is read-only`);
        continue;
      }
      const appendOnly = patterns.appendOnly.find((pattern) => matchesPattern(path, pattern));
      if (appendOnly !== undefined) {
        if (key !== "added") problems.push(`${path}: ${word}, but ${appendOnly} is append-only: a run may add new files there and never changes or deletes one that was there before`);
        continue;
      }
      const readOnly = patterns.readOnly.find((pattern) => matchesPattern(path, pattern));
      const own = workstream !== null && insideFolder(path, workstream.path);
      if (readOnly !== undefined) {
        problems.push(`${path}: ${word}, but it is read-only (${readOnly})${own ? "" : "; the project level is shared material that only the owner changes, so restore it and describe the change it needs in the report"}`);
        continue;
      }
      if (own && key === "added") continue;
      if (!patterns.writable.some((pattern) => matchesPattern(path, pattern))) {
        problems.push(`${path}: ${word} outside the writable paths${own ? "; a run may add new files in its workstream, but it changes or deletes a file that was there before only under the writable paths" : ""}`);
      }
    }
  }
  return result("writable-paths", problems);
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

const updatedIn = (changes: LocalRunChanges, path: string) => changes.added.includes(path) || changes.changed.includes(path);

export function checkStatusUpdated(changes: LocalRunChanges, workstream: RunWorkstream | null): LocalCheckResult {
  if (workstream === null) return result("status-updated", [], "A run without a workstream has no status to update.");
  const status = `${workstream.path}/00_rules/status.md`;
  return result("status-updated", updatedIn(changes, status) ? [] : [`${status}: not updated in the run`]);
}

export function checkLogUpdated(root: string, changes: LocalRunChanges, manifest: LocalRunManifest): LocalCheckResult {
  const { workstream } = manifest;
  if (workstream === null) return result("log-updated", [], "A run without a workstream has no log.");
  const path = `${workstream.path}/00_rules/log.md`;
  if (!updatedIn(changes, path)) return result("log-updated", [`${path}: no entry was appended in the run`]);
  const before = manifest.files.find((entry) => entry.path === path);
  const after = readFileSync(join(root, path));
  if (before && (!before.hash || createHash("sha256").update(after.subarray(0, before.size)).digest("hex") !== before.hash)) {
    return result("log-updated", [`${path}: an earlier entry was changed or removed. Append new entries at the end only.`]);
  }
  return result("log-updated", after.subarray(before?.size ?? 0).toString().trim() ? [] : [`${path}: no entry was appended in the run`]);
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

function runEnvironment(root: string, run: string, workstream: RunWorkstream | null): Record<string, string> {
  return {
    SUPERAGENT2_RUN: run,
    SUPERAGENT2_RUN_FOLDER: join(root, ...runFolderPath(workstream, run).split("/")),
    ...(workstream === null ? {} : { SUPERAGENT2_WORKSTREAM: workstream.id, SUPERAGENT2_WORKSTREAM_ROOT: join(root, workstream.path) }),
  };
}

export async function checkVerifyScripts(root: string, run: string, workstream: RunWorkstream | null, scripts: readonly LocalVerifyScript[], options: CheckOptions): Promise<LocalCheckResult[]> {
  const results: LocalCheckResult[] = [];
  for (const script of scripts) {
    results.push(await commandResult(`verify:${script.name}`, script.command, script.platform, root, options, runEnvironment(root, run, workstream)));
  }
  return results;
}

export async function runCheck(input: RunCheckInput): Promise<LocalCheckResult[]> {
  const { root, run, manifest, changes, options } = input;
  const workstream = manifest.workstream;
  const declaration = readProjectDeclaration(root);
  const project = declaration.project;
  const writes = new Map(input.writeBacks?.map((file) => [file.target, file]));
  const approved = runnerWrites(root, run);
  const attributed = (path: string) => !approved.has(path);
  const other = {
    added: changes.added.filter(attributed),
    changed: changes.changed.filter((path) => attributed(path) && (deliveryPath(path, workstream) || !writes.has(resolve(root, path)))),
    deleted: changes.deleted.filter(attributed),
  };
  const built: LocalCheckResult[] = project === undefined
    ? [result("writable-paths", [`${localProjectFile}: missing or not valid, so the run's paths cannot be checked`])]
    : [checkRunPaths(project, run, other, workstream, implicitIn(root, project))];
  built.push(checkRunRecord(root, run, workstream), checkStatusUpdated(changes, workstream), checkLogUpdated(root, changes, manifest), checkExpectedOutputs(root, run, workstream));
  const paths = [...changes.added, ...changes.changed, ...changes.deleted];
  if (paths.some((path) => insideFolder(path, ".superagent2") && attributed(path))) return built;
  built.push(...await projectCheck(root, options, { workstream, run }));
  built.push(...await checkVerifyScripts(root, run, workstream, declaration.check?.verify ?? [], options));
  if (workstream && !paths.some((path) => deliveryPath(path, workstream))) {
    const env = { ...runEnvironment(root, run, workstream), SUPERAGENT2_PROJECT_ROOT: root };
    let checks;
    try {
      checks = readDeliveryChecks(root, workstream.path);
    } catch {
      return built;
    }
    for (const script of checks) {
      built.push(await commandResult(`deliver:${script.name}`, script.command, script.platform, join(root, workstream.path), options, env));
    }
  }
  return built;
}
