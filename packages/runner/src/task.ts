import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import {
  type Decision,
  type DeliveredFile,
  DeliveryFileName,
  deploymentCommitPlaceholder,
  type DeploymentFile,
  type DeploymentFileReading,
  deploymentFile,
  type GeneratedText,
  largestMessageBytes,
  readDeploymentFile,
  type TaskAssignment,
  TaskHandback,
  type TaskMaterial,
  type TaskOutcome,
} from "@super-agent2/protocol";
import { z } from "zod";
import { flowOverview } from "./flow-engine.js";
import type { Git } from "./git.js";
import { checkWorktreePath, discardWorktree, prepareRepository, trackingRemote, type RemoteUrl, withClone, type WorkPaths } from "./workplace.js";
import type { ArtifactFolder } from "./storage.js";

export function taskPaths(home: string, ticket: number, repository: string | null = null, folderOf: number = ticket): WorkPaths {
  const folder = join(home, "work", `t${ticket}`);
  const scratch = join(home, "work", `t${folderOf}`, "scratch");
  if (repository === null || repository === "") {
    return { clone: join(home, "repos", "none"), worktree: scratch, folder, handback: join(folder, "handback.json"), scratch };
  }
  const [owner = "unknown", name = "unknown"] = repository.split("/");
  return { clone: join(home, "repos", owner, name), worktree: join(home, "worktrees", `${name}-t${folderOf}`), folder, handback: join(folder, "handback.json"), scratch };
}

export function localTaskPaths(paths: WorkPaths, root: string, folder: string): WorkPaths {
  return { ...paths, worktree: root, scratch: join(root, ...folder.split("/")) };
}

export function antigravityTaskPaths(paths: WorkPaths, ticket: number): WorkPaths {
  return { ...paths, handback: join(scratchFolder(paths), `.superagent2-t${ticket}`, "handback.json") };
}

export function scratchFolder(paths: WorkPaths): string {
  return paths.scratch ?? join(paths.folder, "scratch");
}

export function inputFolder(paths: WorkPaths): string {
  return join(scratchFolder(paths), "input");
}

export function outputFolder(paths: WorkPaths): string {
  return join(scratchFolder(paths), "output");
}

export interface Checkout {
  readonly commit: string;
  readonly base: string;
  readonly created: boolean;
}

async function verified(git: Git, ref: string, cwd: string): Promise<string | undefined> {
  const found = await git.run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd);
  return found.code === 0 ? found.stdout.trim() : undefined;
}

export async function prepareCheckout(git: Git, remote: RemoteUrl, checkout: NonNullable<TaskAssignment["checkout"]>, paths: WorkPaths): Promise<Checkout> {
  return withClone(paths.clone, async () => {
    const url = remote(checkout.repository);
    const base = await prepareRepository(git, url, checkout.repository, paths);
    await checkWorktreePath(git, paths);
    const tracking = trackingRemote(paths);
    const wanted = checkout.commit ?? checkout.ref;
    let commit: string | undefined;
    if (wanted === null) {
      commit = await verified(git, `${tracking}/${base}`, paths.clone);
    } else {
      commit = (checkout.commit === null ? await verified(git, `${tracking}/${wanted}`, paths.clone) : undefined) ?? (await verified(git, wanted, paths.clone));
      if (commit === undefined) {
        await git.run(paths.shared ? ["fetch", "--no-write-fetch-head", "--no-recurse-submodules", "--", url, wanted] : ["fetch", "origin", wanted], paths.clone);
        commit = await verified(git, wanted, paths.clone);
      }
    }
    if (commit === undefined) {
      throw new Error(`${checkout.repository} has no commit or branch ${wanted ?? base} to check out`);
    }
    if (existsSync(paths.worktree)) {
      if ((await verified(git, "HEAD", paths.worktree)) === commit) {
        return { commit, base, created: false };
      }
      await discardWorktree(git, paths);
    }
    mkdirSync(join(paths.worktree, ".."), { recursive: true });
    await git.must(["worktree", "add", "--detach", paths.worktree, commit], paths.clone);
    return { commit, base, created: true };
  });
}

export function deploymentProblem(reading: DeploymentFileReading | undefined, machine: string | undefined, commit: string): string | undefined {
  if (reading === undefined) {
    return `There is no ${deploymentFile} at ${commit}, so there is no deployment to follow on this machine`;
  }
  if (!reading.ok) {
    return `${deploymentFile} at ${commit} is not a valid deployment file: ${reading.reason}`;
  }
  const targets = reading.file.target;
  if (machine !== undefined && !targets.includes(machine)) {
    const named = targets.length === 1 ? `the machine ${targets[0]}` : `these machines: ${targets.join(", ")}`;
    return `${deploymentFile} at ${commit} names ${named}, and this machine is ${machine}; the deployment runs only where the file says`;
  }
  return undefined;
}

export function readDeploymentAt(checkout: string): DeploymentFileReading | undefined {
  const path = join(checkout, deploymentFile);
  if (!existsSync(path)) {
    return undefined;
  }
  return readDeploymentFile(readFileSync(path, "utf8"));
}

export function deploymentCommand(command: string, commit: string): string {
  return command.replaceAll(deploymentCommitPlaceholder, commit);
}

export function prepareScratch(paths: WorkPaths, materials: readonly TaskMaterial[], files: ReadonlyMap<string, string> = new Map()): void {
  mkdirSync(dirname(paths.handback), { recursive: true });
  mkdirSync(inputFolder(paths), { recursive: true });
  mkdirSync(outputFolder(paths), { recursive: true });
  for (const material of materials) {
    const given = files.get(material.name);
    if (given !== undefined) {
      const file = join(inputFolder(paths), material.name);
      if (!existsSync(file)) {
        copyFileSync(given, file);
      }
      continue;
    }
    if (material.text === null) {
      continue;
    }
    const file = join(inputFolder(paths), material.name);
    if (!existsSync(file)) {
      writeFileSync(file, material.text, "utf8");
    }
  }
}

export function listOutput(paths: WorkPaths): string[] {
  const folder = outputFolder(paths);
  if (!existsSync(folder)) {
    return [];
  }
  const names = readdirSync(folder, { recursive: true, encoding: "utf8" });
  return names.sort().flatMap((name) => {
    try {
      const stat = lstatSync(join(folder, name));
      return stat.isFile() ? [`${name} (${stat.size} bytes)`] : [];
    } catch {
      return [];
    }
  });
}

export function taskQuestionPath(paths: WorkPaths): string {
  return join(dirname(paths.handback), "question.json");
}

const QuestionFile = z.strictObject({ question: z.string().trim().min(1) });

export function readTaskQuestion(paths: WorkPaths): string | undefined {
  try {
    return QuestionFile.parse(JSON.parse(readFileSync(taskQuestionPath(paths), "utf8").replace(/^\uFEFF/u, ""))).question;
  } catch {
    return undefined;
  }
}

export function clearOutput(paths: WorkPaths): void {
  rmSync(outputFolder(paths), { recursive: true, force: true });
  rmSync(paths.handback, { force: true });
  rmSync(taskQuestionPath(paths), { force: true });
}

const mediaTypes: Readonly<Record<string, string>> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".srt": "text/plain",
  ".vtt": "text/vtt",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".zip": "application/zip",
};

export function mediaTypeOf(name: string): string {
  return mediaTypes[extname(name).toLowerCase()] ?? "application/octet-stream";
}

export type TaskCheckOutcome =
  | { readonly ok: true; readonly outcome: TaskOutcome; readonly text: string | null; readonly files: readonly DeliveredFile[]; readonly report: GeneratedText; readonly decisions: readonly Decision[]; readonly products?: readonly string[] }
  | { readonly ok: false; readonly problem: string };

export interface TaskCheck {
  readonly paths: WorkPaths;
  readonly inlineBytes?: number;
  readonly agentWringArticle?: true | undefined;
}

const decoder = new TextDecoder("utf-8", { fatal: true });

export function travelsInline(text: string, limit: number = largestMessageBytes): boolean {
  return Buffer.byteLength(JSON.stringify(text), "utf8") <= limit;
}

export function checkTaskHandback(check: TaskCheck): TaskCheckOutcome {
  const { handback } = check.paths;
  const output = outputFolder(check.paths);
  let text: string;
  try {
    text = readFileSync(handback, "utf8").replace(/^﻿/, "");
  } catch {
    return {
      ok: false,
      problem: `You have not handed back: there is no file at ${handback}. Put any text or files in the output folder ${output}, then write that file as described in your task, with "outcome" done or failed and your "report".`,
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, problem: `The hand-back file ${handback} is not valid JSON (${error instanceof Error ? error.message : String(error)}). Write it again.` };
  }
  const parsed = TaskHandback.safeParse(raw);
  if (!parsed.success) {
    const fields = check.agentWringArticle === true
      ? 'and may name "products" (the unique 16-character lowercase hexadecimal product IDs returned by save_article, required when done)'
      : 'and may name "text" (a file in the output folder whose text the owner reads), "files" (a list of file names in the output folder)';
    return {
      ok: false,
      problem: `The hand-back file ${handback} does not have the expected shape: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "(file)"}: ${issue.message}`).join("; ")}. It needs "outcome" ("done" or "failed"), "report" with "en" in English and "zh" in Simplified Chinese, ${fields} and "decisions" (each with "chosen", "why" and "otherOptions", every one of them with "en" and "zh").`,
    };
  }
  const given = parsed.data;
  if (check.agentWringArticle === true) {
    if (given.outcome === "done" && given.products === undefined) {
      return { ok: false, problem: `Write the hand-back file ${handback} again with "products" listing the product IDs returned by Agent_wring save_article.` };
    }
    return { ok: true, outcome: given.outcome, text: null, files: [], report: given.report, decisions: given.decisions,
      ...(given.outcome === "done" && given.products !== undefined ? { products: given.products } : {}) };
  }
  const names = [...(given.text === undefined || given.text === null ? [] : [given.text]), ...given.files];
  if (new Set(names).size !== names.length) {
    return { ok: false, problem: `The hand-back file ${handback} names a file twice. Each file is named once: the text file in "text", every other file in "files".` };
  }
  const sizes = new Map<string, number>();
  for (const name of names) {
    if (!DeliveryFileName.safeParse(name).success) {
      return { ok: false, problem: `"${name}" is not a file name. Name files that are directly in the output folder ${output}, without a folder path.` };
    }
    const path = join(output, name);
    let size: number;
    try {
      const stat = lstatSync(path);
      if (!stat.isFile()) {
        return { ok: false, problem: `"${name}" in the output folder is not a regular file. Put the result there as a file.` };
      }
      size = stat.size;
    } catch {
      return { ok: false, problem: `The hand-back file names "${name}", but there is no such file in the output folder ${output}. Create it there or correct the name.` };
    }
    sizes.set(name, size);
  }
  let delivered: string | null = null;
  const listed = [...given.files];
  if (given.text !== undefined && given.text !== null) {
    const name = given.text;
    const inline = check.inlineBytes ?? largestMessageBytes;
    if ((sizes.get(name) ?? 0) > inline) {
      listed.unshift(name);
    } else {
      let decoded: string;
      try {
        decoded = decoder.decode(readFileSync(join(output, name))).replace(/^\uFEFF/, "");
      } catch {
        return { ok: false, problem: `"${name}" is not valid UTF-8 text. Write your text result as a UTF-8 file.` };
      }
      if (decoded.trim() === "") {
        return { ok: false, problem: `"${name}" is empty. Write your result into it.` };
      }
      if (travelsInline(decoded, inline)) {
        delivered = decoded;
      } else {
        listed.unshift(name);
      }
    }
  }
  const files: DeliveredFile[] = listed.map((name) => ({ name, size: sizes.get(name) ?? 0, mediaType: mediaTypeOf(name) }));
  return { ok: true, outcome: given.outcome, text: delivered, files, report: given.report, decisions: given.decisions };
}

export function materialLine(material: TaskMaterial): string {
  if (material.attachment !== null && material.attachment !== undefined) {
    return `- input/${material.name}, from ${material.source} (the file the owner attached, ${material.attachment.size} bytes)`;
  }
  return material.text === null
    ? `- Not a file: get it yourself from ${material.source} (named ${material.name})`
    : `- input/${material.name}, from ${material.source}`;
}

export interface TaskPlace {
  readonly scratch: string;
  readonly input: string;
  readonly output: string;
  readonly handback: string;
  readonly question?: string;
  readonly checkout: string | null;
  readonly commit: string | null;
  readonly machine: string | undefined;
  readonly deployment?: DeploymentFile | undefined;
  readonly artifacts?: ArtifactFolder;
  readonly project?: LocalProjectPlace | undefined;
}

export interface LocalProjectPlace {
  readonly id: string;
  readonly root: string;
  readonly run: string;
  readonly folder: string;
  readonly workstream: { readonly id: string; readonly path: string } | null;
  readonly sources?: readonly { readonly name: string; readonly path: string; readonly copy: string; readonly kind: string }[];
  readonly notes?: readonly string[];
}

export function taskPlace(paths: WorkPaths, checkout: TaskAssignment["checkout"], commit: string | null, machine: string | undefined, deployment?: DeploymentFile, project?: LocalProjectPlace): TaskPlace {
  return {
    scratch: scratchFolder(paths),
    input: inputFolder(paths),
    output: outputFolder(paths),
    handback: paths.handback,
    question: taskQuestionPath(paths),
    checkout: checkout === null ? null : paths.worktree,
    commit,
    machine,
    deployment,
    ...(paths.artifacts === undefined ? {} : { artifacts: paths.artifacts }),
    ...(project === undefined ? {} : { project }),
  };
}

function sourceLines(project: LocalProjectPlace): string[] {
  const sources = project.sources ?? [];
  const notes = project.notes ?? [];
  if (sources.length === 0 && notes.length === 0) return [];
  return [
    ...(sources.length === 0 ? [] : [
      "The runner copied the registered external sources into the project for this run; work on these copies and never on the originals:",
      ...sources.map((source) => `- ${source.name} (${source.kind} ${source.path}): ${source.copy}`),
    ]),
    ...notes.map((note) => `- Not copied: ${note}.`),
  ];
}

export function localProjectLines(place: TaskPlace): string[] {
  const project = place.project;
  if (project === undefined) return [];
  const workstream = project.workstream;
  const docs = workstream === null ? "docs" : `${workstream.path}/docs`;
  return [
    "",
    "# Local project",
    "",
    `You work directly in the local project ${project.id}, whose folder is ${project.root}; it is your working folder.`,
    ...(workstream === null ? [] : [`You work in its workstream ${workstream.id}, whose folder is ${workstream.path} in the project; change nothing outside that folder except by adding new material under inputs.`]),
    `Your run folder is ${place.scratch} (${project.folder} in the project): your material is in its input folder and the files you hand back go in its output folder.`,
    `Read AGENTS.md, docs/status.md, ${docs}/status.md, ${docs}/method.md and ${docs}/log.md in the project first. At the end, update ${docs}/status.md with where the work stands and where to resume${workstream === null ? "" : `, and append one entry at the end of ${docs}/log.md for this run`}.`,
    workstream === null
      ? "You work at the project level: change only AGENTS.md, docs, shared and .superagent2, never a workstream folder; new material may be added under inputs."
      : "The project level (AGENTS.md, docs, shared and .superagent2), the other workstreams and the registered external sources are for reading only; when the project level needs a change, say so in your report so that a project-level task can make it.",
    ...sourceLines(project),
    "The owner's boundary rules:",
    "- Change files offline only inside the project folder. You may read files outside it, and copy them into the folder to change them there, but never change a file outside the folder in place.",
    "- A document the owner has open, for example a model open in Rhino reached through live MCP tools, may be changed live even when its file is outside the folder.",
    "- Only one task runs in a local project at a time; the runner holds the project for you until you hand back.",
    "The runner committed any uncommitted changes of the owner before you started, and records every file outside Git.",
    "After you hand back, the runner runs the run check and commits your changes only when it passes; a failure comes back to you with its output.",
    "The run check holds you to .superagent2/project.json and .superagent2/check.json:",
    "- Change only the writable paths, and never the read-only ones.",
    "- Under the append-only paths, such as inputs, you may add new files and folders, but never change or delete a file that was there before.",
    "- The protected files keep their content.",
    `- Before you change or delete a binary file outside Git that existed before the run, copy it unchanged to .superagent2/backup/${project.run}/ under the same relative path.`,
    `- Update ${docs}/status.md${workstream === null ? "." : `, and append to ${docs}/log.md without changing its earlier entries.`}`,
    `- If ${project.folder}/expected.json lists expected outputs, each exists in the run folder and validates against its schema.`,
    "- The project check passes: the standard structure of the project and of every workstream is present, Markdown documents have one sentence per line, files in tools have no comments, every JSON file in config and shared validates against the <name>.schema.json beside it, the records in every decisions.md have a date, a title and Chosen, Why and Other options bullets, and the declared check command and verification scripts succeed.",
    "Fix the work when a check fails; never weaken, skip or change a check.",
    "Do not commit, reset or rewrite the project's Git history yourself.",
  ];
}

export function deploymentInstructions(task: TaskAssignment, place: TaskPlace): string[] {
  if (!task.deploys || place.checkout === null) return [];
  const lines = [`Deployment recipe: ${join(place.checkout, deploymentFile)}`];
  const { commit, deployment } = place;
  if (deployment === undefined || commit === null) return lines;
  const { deploy, health, rollback } = deployment;
  if ([deploy, health.command, rollback].some((command) => command.includes(deploymentCommitPlaceholder))) {
    lines.push("Use these commands with the checkout commit filled in. Follow the recipe's folder and health timings.",
      `Deploy: ${deploymentCommand(deploy, commit)}`, `Health: ${deploymentCommand(health.command, commit)}`, `Rollback: ${deploymentCommand(rollback, commit)}`);
  }
  return lines;
}

export function assignmentText(task: TaskAssignment, place: TaskPlace): string {
  const repository = task.checkout?.repository;
  return [
    "# Your task",
    "",
    ...(task.ticketReference === undefined ? [] : [`You are working on ticket ${task.ticketReference}.`]),
    `Title: ${task.title}`,
    ...(place.machine === undefined ? [] : [`This machine: ${place.machine}`]),
    ...(place.project === undefined ? [`Scratch folder: ${place.scratch}`] : [`Project folder: ${place.project.root}`, `Run folder: ${place.scratch}`]),
    `Material folder: ${place.input}`,
    `Output folder: ${place.output}`,
    ...(repository === undefined || place.checkout === null
      ? []
      : [`Checkout of ${repository}: ${place.checkout}, at commit ${place.commit ?? "unknown"} (detached; you start there)`]),
    ...deploymentInstructions(task, place),
    ...(task.flow === undefined ? [`Hand back by writing the JSON file at: ${place.handback}`] : []),
    ...(task.light === true && place.question !== undefined ? [
      `If only the owner can resolve a blocker, ask one short question in Simplified Chinese by writing {"question":"..."} to ${place.question}, then end your turn without a hand-back. The runner sends it to the conversation and resumes you when the owner replies.`,
    ] : []),
    "",
    "What to do:",
    "",
    task.task,
    "",
    task.materials.length === 0 ? "There is no material beyond the task text." : "Material, and where each piece comes from:",
    ...task.materials.map(materialLine),
    ...(task.flow === undefined ? [] : ["", "# Flow", "", flowOverview(task.flow)]),
    ...localProjectLines(place),
    ...(task.agentWringArticle === true ? [
      "",
      "# Agent_wring article delivery",
      "",
      "Read the relevant passages and the Agent_wring article guide, then author the finished article directly as a complete HTML page.",
      "Save the page with Agent_wring's save_article tool using its html argument.",
      'In your completed hand-back JSON, put each returned product_id once in "products", for example ["cc992985d3ce4559"].',
      'Keep "report" to one short line in each language and omit "text" and "files".',
      "The hub fetches the saved pages and delivers them as HTML files.",
    ] : []),
  ].join("\n");
}
