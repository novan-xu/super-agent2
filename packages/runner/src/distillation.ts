import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  archiveIndexFile,
  type DeletionFile,
  deletionFileLimit,
  deletionGroups,
  distilArchiveDays,
  workstreamArchive,
  distilDeleteDays,
  type DistilProposal,
  neverDeleted,
  deliveryFile,
  DeliveryChecks,
  expandPatterns,
  distilCommands,
  DistilEvidence,
  DistilHistory,
  distilProblems,
  DistilProposals,
  type DistilRunSummary,
  distilStatusLimit,
  type LocalProjectFile,
  LocalRunFailure,
  LocalRunName,
  localRunRecordFile,
  localRunsFolder,
  type ProjectEdit,
  repeatedFailures,
  workstreamArchiveFolder,
} from "@super-agent2/protocol";
import { findSentenceLines } from "@super-agent2/sentence-lines";
import { checkText } from "@super-agent2/zero-comment";
import { sourceCopies } from "./local-project-sources.js";
import { recordRunnerWrites } from "./local-project-receipts.js";
import { z } from "zod";
import { type CommandOutcome, type CommandRunner, readDeliveryChecks, matchesPattern, readProjectDeclaration } from "./local-project-check.js";

const RunRecord = z.object({
  run: LocalRunName,
  title: z.string(),
  outcome: z.enum(["done", "failed"]),
  endedAt: z.string(),
  failures: z.array(LocalRunFailure).default([]),
});

const Lock = z.object({ run: z.string() });

const ArchiveIndex = z.object({ entries: z.array(z.object({ path: z.string().min(1), archivedAt: z.string() })).default([]) });
type ArchiveIndex = z.infer<typeof ArchiveIndex>;

const UsedSources = z.object({ endedAt: z.string(), sources: z.array(z.object({ copy: z.string() })).default([]) });

const fileOf = (root: string, path: string) => join(root, ...path.split("/"));

function readJson(path: string | undefined): unknown {
  if (path === undefined || !existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^﻿/u, ""));
  } catch {
    return undefined;
  }
}

function lengthOf(root: string, path: string): number {
  const file = fileOf(root, path);
  return existsSync(file) ? readFileSync(file, "utf8").length : 0;
}

const inside = (workstream: string | null, path: string) => workstream === null ? path : `${workstream}/${path}`;

export function workstreamOfEnvironment(root: string, env: Readonly<Record<string, string | undefined>>): string | null {
  const given = env["SUPERAGENT2_WORKSTREAM_ROOT"];
  if (given === undefined || given === "") return null;
  const path = relative(root, given).replace(/\\/g, "/");
  return path === "" || path.startsWith("..") ? null : path;
}

export function projectRuns(root: string, workstream: string | null = null): DistilRunSummary[] {
  const folder = fileOf(root, inside(workstream, localRunsFolder));
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory() && LocalRunName.safeParse(entry.name).success).flatMap((entry) => {
    const parsed = RunRecord.safeParse(readJson(join(folder, entry.name, localRunRecordFile)));
    return parsed.success && parsed.data.run === entry.name ? [parsed.data] : [];
  }).sort((a, b) => a.run.localeCompare(b.run));
}

export function collectEvidence(root: string, history: DistilHistory | undefined, workstream: string | null = null): DistilEvidence {
  const since = history?.since ?? null;
  const runs = projectRuns(root, workstream).filter((run) => since === null || Date.parse(run.endedAt) > since);
  const sources = [
    ...runs.map((run) => ({ run: run.run, failures: run.failures })),
    ...(history?.failures ?? []).map((item) => ({ run: item.run, failures: [item.failure] })),
  ];
  return {
    workstream,
    since,
    runs,
    repeated: repeatedFailures(sources),
    documents: { status: lengthOf(root, inside(workstream, "00_rules/status.md")), method: lengthOf(root, inside(workstream, "00_rules/method.md")) },
    statusLimit: distilStatusLimit,
    verifyNames: readDeliveryChecks(root, workstream ?? "").map((script) => script.name),
  };
}

const lineFindings = (label: string, text: string) => findSentenceLines(text).map((finding) => `${label}:${finding.line}: ${finding.message}`);

export function proposalFileProblems(given: unknown, evidence: DistilEvidence, history: DistilHistory | undefined): string[] {
  const parsed = DistilProposals.safeParse(given);
  if (!parsed.success) return parsed.error.issues.slice(0, 20).map((issue) => `proposals.${issue.path.map(String).join(".")}: ${issue.message}`);
  const problems = distilProblems(parsed.data.proposals, evidence, history);
  parsed.data.proposals.forEach((proposal, index) => {
    const label = `Proposal ${index + 1} (${proposal.kind})`;
    if (proposal.kind === "status") problems.push(...lineFindings(`${label} 00_rules/status.md`, proposal.content));
    if (proposal.kind === "decision") {
      problems.push(...lineFindings(`${label} record`, proposal.record));
    }
    if (proposal.kind === "check") {
      problems.push(...lineFindings(`${label} rule`, `- ${proposal.rule}\n`));
      problems.push(...checkText(proposal.script.path, proposal.script.content).map((finding) => `${label} ${proposal.script.path}:${finding.line}: ${finding.message}`));
    }
    if (proposal.kind === "script") {
      problems.push(...checkText(proposal.path, proposal.content).map((finding) => `${label} ${proposal.path}:${finding.line}: ${finding.message}`));
    }
  });
  return problems;
}

export interface Archived {
  readonly run: string;
  readonly to: string;
}

export function archiveRuns(root: string, now: Date, days: number = distilArchiveDays, workstream: string | null = null): { readonly archived: Archived[]; readonly upgradedCheck: boolean } {
  if (workstream === null) return { archived: [], upgradedCheck: false };
  const archive = workstreamArchiveFolder(workstream);
  const limit = now.getTime() - days * 86_400_000;
  const locks = [join(root, ".superagent2", "run.lock"), ...(existsSync(join(root, ".superagent2", "locks")) ? readdirSync(join(root, ".superagent2", "locks")).filter((name) => name.endsWith(".lock")).map((name) => join(root, ".superagent2", "locks", name)) : [])];
  const heldRuns = new Set(locks.flatMap((file) => {
    const held = Lock.safeParse(readJson(file));
    return held.success ? [held.data.run] : [];
  }));
  const archived: Archived[] = [];
  const lines = new Map<string, string[]>();
  for (const run of projectRuns(root, workstream)) {
    const ended = Date.parse(run.endedAt);
    if (Number.isNaN(ended) || ended >= limit || heldRuns.has(run.run)) continue;
    const month = `${run.run.slice(0, 4)}-${run.run.slice(4, 6)}`;
    const to = `${archive}/${month}/${run.run}`;
    mkdirSync(dirname(fileOf(root, to)), { recursive: true });
    renameSync(fileOf(root, inside(workstream, `${localRunsFolder}/${run.run}`)), fileOf(root, to));
    archived.push({ run: run.run, to });
    const failures = run.failures.length === 0 ? "" : ` Failed checks: ${run.failures.map((failure) => `\`${failure.key.replaceAll("`", "'")}\``).join(", ")}.`;
    lines.set(month, [...(lines.get(month) ?? []), `- \`${run.run}\` ${run.outcome === "done" ? "finished" : "failed"}: ${run.title.replace(/\s+/g, " ").trim()}.${failures}`]);
  }
  if (archived.length > 0) {
    const indexPath = fileOf(root, archiveIndexFile(workstream));
    const index = readArchiveIndex(indexPath);
    writeFileSync(indexPath, `${JSON.stringify({ entries: [...index.entries, ...archived.map((item) => ({ path: item.to, archivedAt: now.toISOString() }))] }, null, 2)}\n`, "utf8");
  }
  for (const [month, added] of lines) {
    const summary = fileOf(root, `${archive}/${month}/summary.md`);
    const before = existsSync(summary) ? readFileSync(summary, "utf8") : `# Runs of ${month}\n\nThe runs of this month were archived here, and each line summarises one of them.\n\n`;
    writeFileSync(summary, `${before}${before.endsWith("\n") ? "" : "\n"}${added.join("\n")}\n`, "utf8");
  }
  if (archived.length) recordRunnerWrites(root, [
    archiveIndexFile(workstream),
    ...[...lines.keys()].map((month) => `${archive}/${month}/summary.md`),
    ...archived.flatMap(({ to }) => filesUnder(root, to)),
  ]);
  return { archived, upgradedCheck: false };
}

function readArchiveIndex(path: string): ArchiveIndex {
  const parsed = ArchiveIndex.safeParse(readJson(path));
  return parsed.success ? parsed.data : { entries: [] };
}

function filesUnder(root: string, folder: string): string[] {
  const start = fileOf(root, folder);
  if (!existsSync(start)) return [];
  const found: string[] = [];
  const visit = (relative: string) => {
    for (const entry of readdirSync(fileOf(root, relative), { withFileTypes: true })) {
      const path = `${relative}/${entry.name}`;
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) found.push(path);
    }
  };
  visit(folder);
  return found.sort();
}

function sizeOf(root: string, path: string): number {
  try {
    return lstatSync(fileOf(root, path)).size;
  } catch {
    return 0;
  }
}

function runRecords(root: string): string[] {
  const workstreams = readProjectDeclaration(root).project?.workstreams ?? [];
  return workstreams.flatMap((item) => [
    ...filesUnder(root, `${item.path}/${localRunsFolder}`),
    ...filesUnder(root, workstreamArchiveFolder(item.path)),
  ]).filter((path) => path.endsWith(`/${localRunRecordFile}`));
}

export function deletionCandidates(root: string, workstream: string, now: Date, days: number = distilDeleteDays): DeletionFile[] {
  const limit = now.getTime() - days * 86_400_000;
  const index = readArchiveIndex(fileOf(root, archiveIndexFile(workstream)));
  const archivedAt = (path: string): number => {
    const entry = index.entries.filter((item) => path === item.path || path.startsWith(`${item.path}/`)).sort((a, b) => b.path.length - a.path.length)[0];
    if (entry !== undefined) return Date.parse(entry.archivedAt);
    try {
      return lstatSync(fileOf(root, path)).mtimeMs;
    } catch {
      return now.getTime();
    }
  };
  const files: DeletionFile[] = [];
  for (const path of filesUnder(root, workstreamArchive(workstream))) {
    if (neverDeleted(path) !== undefined || path.endsWith("/.gitkeep")) continue;
    const at = archivedAt(path);
    if (Number.isNaN(at) || at >= limit) continue;
    files.push({ path, size: sizeOf(root, path), reason: `archived ${new Date(at).toISOString().slice(0, 10)}` });
  }
  const used = new Set<string>();
  for (const record of runRecords(root)) {
    const parsed = UsedSources.safeParse(readJson(fileOf(root, record)));
    if (!parsed.success || Date.parse(parsed.data.endedAt) < limit) continue;
    for (const source of parsed.data.sources) used.add(source.copy);
  }
  const latest = new Set<string>();
  for (const { copy, name, copiedAt } of sourceCopies(root, workstream)) {
    if (!latest.has(name)) {
      latest.add(name);
      continue;
    }
    if (used.has(copy) || Date.parse(copiedAt) >= limit) continue;
    for (const path of filesUnder(root, copy)) {
      if (neverDeleted(path) !== undefined) continue;
      files.push({ path, size: sizeOf(root, path), reason: `source copy unused for ${days} days and not the latest` });
    }
  }
  return files.slice(0, deletionFileLimit);
}

export function deletionProposal(root: string, workstream: string, now: Date, days: number = distilDeleteDays): DistilProposal | undefined {
  const files = deletionCandidates(root, workstream, now, days);
  if (files.length === 0) return undefined;
  return { kind: "deletion", title: `Delete ${files.length} old archived files and unused source copies`, olderThanDays: days, groups: deletionGroups(files), files };
}

function outcome(code: number, lines: readonly string[]): CommandOutcome {
  return { code, output: `${lines.join("\n")}\n` };
}

export function runFlowBuiltin(command: string, root: string, env: Readonly<Record<string, string>>, now: Date): CommandOutcome | undefined {
  const name = command.trim();
  const history = DistilHistory.safeParse(readJson(env["FLOW_INPUT_HISTORY"]));
  const workstream = workstreamOfEnvironment(root, env);
  if (name === distilCommands.collect) {
    const output = env["FLOW_OUTPUT_EVIDENCE"];
    if (output === undefined) return outcome(2, ["The collect step needs an output port named evidence."]);
    const evidence = collectEvidence(root, history.success ? history.data : undefined, workstream);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
    return outcome(0, [`Collected ${evidence.runs.length} runs and ${evidence.repeated.length} repeated failure classes.`]);
  }
  if (name === distilCommands.verify) {
    const evidence = DistilEvidence.safeParse(readJson(env["FLOW_INPUT_EVIDENCE"]));
    if (!evidence.success) return outcome(2, ["The evidence input is missing or not valid."]);
    const problems = proposalFileProblems(readJson(env["FLOW_INPUT_PROPOSALS"]), evidence.data, history.success ? history.data : undefined);
    return problems.length === 0 ? outcome(0, ["The proposals are valid."]) : outcome(1, problems);
  }
  if (name === distilCommands.archive) {
    const days = Number(env["FLOW_PARAM_DAYS"] ?? distilArchiveDays);
    if (!Number.isInteger(days) || days < 1) return outcome(2, ["The days parameter must be a whole number of at least 1."]);
    const deleteDays = Number(env["FLOW_PARAM_DELETEDAYS"] ?? distilDeleteDays);
    if (!Number.isInteger(deleteDays) || deleteDays < 1) return outcome(2, ["The deleteDays parameter must be a whole number of at least 1."]);
    const result = archiveRuns(root, now, days, workstream);
    const output = env["FLOW_OUTPUT_ARCHIVED"];
    if (output !== undefined) {
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`, "utf8");
    }
    const deletion = workstream === null ? undefined : deletionProposal(root, workstream, now, deleteDays);
    const proposals = env["FLOW_OUTPUT_PROPOSALS"];
    if (proposals !== undefined) {
      const given = DistilProposals.safeParse(readJson(env["FLOW_INPUT_PROPOSALS"]));
      const kept = given.success ? given.data.proposals : [];
      mkdirSync(dirname(proposals), { recursive: true });
      writeFileSync(proposals, `${JSON.stringify({ proposals: deletion === undefined ? kept : [...kept, deletion] }, null, 2)}\n`, "utf8");
    }
    return outcome(0, [`Archived ${result.archived.length} runs older than ${days} days.`, deletion === undefined ? "Nothing is old enough to propose for deletion." : `Proposed deleting ${deletion.kind === "deletion" ? deletion.files.length : 0} files older than ${deleteDays} days.`]);
  }
  return undefined;
}

export function withFlowBuiltins(run: CommandRunner, now: () => Date): CommandRunner {
  return async (command, cwd, env, signal) => runFlowBuiltin(command, cwd, env, now()) ?? run(command, cwd, env, signal);
}

export function runMayChange(project: LocalProjectFile | undefined, path: string, exists: boolean, workstream: string | null = null): boolean {
  if (project === undefined) return false;
  const other = project.workstreams.find((item) => item.path !== workstream && path.toLowerCase().startsWith(`${item.path.toLowerCase()}/`));
  if (other !== undefined) return false;
  if (expandPatterns(project.appendOnly, workstream).some((pattern) => matchesPattern(path, pattern))) return !exists;
  if (expandPatterns(project.readOnly, workstream).some((pattern) => matchesPattern(path, pattern))) return false;
  return expandPatterns(project.writable, workstream).some((pattern) => matchesPattern(path, pattern));
}

export function editStage(root: string, edit: ProjectEdit, workstream: string | null = null): "owner" | "run" {
  if (edit.mode === "verify" || edit.mode === "delete") return "owner";
  return runMayChange(readProjectDeclaration(root).project, edit.path, existsSync(fileOf(root, edit.path)), workstream) ? "run" : "owner";
}

export function applyProjectEdits(root: string, edits: readonly ProjectEdit[], stage: "owner" | "run", workstream: string | null = null): string[] {
  const applied: string[] = [];
  const checks = edits.filter((edit) => edit.mode === "verify");
  const delivery = stage === "owner" && checks.length ? (() => {
    if (!workstream) throw new Error("A delivery check needs a workstream.");
    const scripts = new Map(readDeliveryChecks(root, workstream).map((script) => [script.name, script]));
    for (const { name, command } of checks) scripts.set(name, { ...scripts.get(name), name, command });
    return { path: inside(workstream, deliveryFile), scripts: DeliveryChecks.parse([...scripts.values()]) };
  })() : undefined;
  for (const edit of edits) {
    if (edit.mode === "verify" || editStage(root, edit, workstream) !== stage) continue;
    if (edit.mode === "delete") {
      const kept = neverDeleted(edit.path);
      if (kept !== undefined) throw new Error(`${edit.path} is ${kept}, which is never deleted.`);
      const target = fileOf(root, edit.path);
      if (existsSync(target)) rmSync(target, { force: true });
      applied.push(edit.path);
      continue;
    }
    const file = fileOf(root, edit.path);
    mkdirSync(dirname(file), { recursive: true });
    if (edit.mode === "replace") {
      writeFileSync(file, edit.text, "utf8");
    } else {
      const before = existsSync(file) && statSync(file).isFile() ? readFileSync(file, "utf8") : "";
      if (before.replace(/\r\n/g, "\n").split("\n").includes(edit.text.trim())) continue;
      if (edit.path.endsWith("/00_rules/method.md")) {
        const check = checks.find((item) => edit.text.startsWith(`- ${item.name}: `));
        const heading = "## Delivery checks";
        const index = before.indexOf(heading);
        const advice = index < 0 ? before : before.slice(0, index);
        const rules = index < 0 ? heading : before.slice(index);
        const updated = check
          ? `${advice}${rules.split("\n").filter((line) => !line.startsWith(`- ${check.name}: `)).join("\n").trimEnd()}\n${edit.text}`
          : `${advice.trimEnd()}\n\n${edit.text}\n${rules}`;
        writeFileSync(file, updated);
        applied.push(edit.path);
        continue;
      }
      writeFileSync(file, `${before}${before === "" || before.endsWith("\n") ? "" : "\n"}${edit.text}`, "utf8");
    }
    applied.push(edit.path);
  }
  if (delivery) {
    writeFileSync(fileOf(root, delivery.path), `${JSON.stringify(delivery.scripts, null, 2)}\n`, "utf8");
    applied.push(delivery.path);
  }
  return applied;
}
