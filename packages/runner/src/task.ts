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
  | { readonly ok: true; readonly outcome: TaskOutcome; readonly text: string | null; readonly textZh?: string; readonly textFiles?: { readonly en: string; readonly zh: string }; readonly files: readonly DeliveredFile[]; readonly report: GeneratedText; readonly decisions: readonly Decision[]; readonly products?: readonly string[] }
  | { readonly ok: false; readonly problem: string };

export interface TaskCheck {
  readonly paths: WorkPaths;
  readonly inlineBytes?: number;
  readonly agentWringArticle?: true | undefined;
}

const decoder = new TextDecoder("utf-8", { fatal: true });

export function travelsInline(text: string | { readonly en: string; readonly zh: string }, limit: number = largestMessageBytes): boolean {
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
      : 'and may name "text" (a file name, or {"en":"...","zh":"..."} with two file names for a bilingual light-task result), "files" (a list of file names in the output folder)';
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
  const source = given.text ?? null;
  const textNames = source === null ? [] : typeof source === "string" ? [source] : [source.en, source.zh];
  const names = [...textNames, ...given.files];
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
  const inline = check.inlineBytes ?? largestMessageBytes;
  const decodedText: string[] = [];
  if (textNames.reduce((size, name) => size + (sizes.get(name) ?? 0), 0) <= inline) {
    for (const name of textNames) {
      let decoded: string;
      try {
        decoded = decoder.decode(readFileSync(join(output, name))).replace(/^\uFEFF/, "");
      } catch {
        return { ok: false, problem: `"${name}" is not valid UTF-8 text. Write your text result as a UTF-8 file.` };
      }
      if (decoded.trim() === "") {
        return { ok: false, problem: `"${name}" is empty. Write your result into it.` };
      }
      decodedText.push(decoded);
    }
  }
  const [en, zh] = decodedText;
  const result = en === undefined ? null : zh === undefined ? en : { en, zh };
  const fits = result !== null && travelsInline(result, inline);
  const listed = fits ? given.files : names;
  const files: DeliveredFile[] = listed.map((name) => ({ name, size: sizes.get(name) ?? 0, mediaType: mediaTypeOf(name) }));
  return {
    ok: true, outcome: given.outcome, text: fits ? en ?? null : null, files, report: given.report, decisions: given.decisions,
    ...(fits && zh !== undefined ? { textZh: zh } : {}),
    ...(!fits && source !== null && typeof source !== "string" ? { textFiles: source } : {}),
  };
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
  readonly adoption?: AdoptionPlace | undefined;
}

export interface AdoptionPlace {
  readonly id: string;
  readonly name: string;
  readonly root: string;
  readonly inventory: string;
  readonly plan: string;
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

export function taskPlace(paths: WorkPaths, checkout: TaskAssignment["checkout"], commit: string | null, machine: string | undefined, deployment?: DeploymentFile, project?: LocalProjectPlace, adoption?: AdoptionPlace): TaskPlace {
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
    ...(adoption === undefined ? {} : { adoption }),
  };
}

export function adoptionLines(place: TaskPlace): string[] {
  const adoption = place.adoption;
  if (adoption === undefined) return [];
  return [
    "",
    "# Adoption",
    "",
    `You adopt the existing folder ${adoption.root} as the local project ${adoption.name} (${adoption.id}) in the standard local project structure, version 2, without recreating the work by hand.`,
    "The work has two stages, and nothing in the folder may change before the owner approves your plan.",
    "",
    "## Stage 1: the migration plan",
    "",
    `The runner recorded every file of the folder except .git, with its size, modification time and SHA-256 hash, in ${adoption.inventory}.`,
    "Read the folder and its documents, and decide how the work maps to the structure: which workstreams it holds, which document is the status, which are decisions and which describe the method, which JSON files are parameters and which are generated output, and which material was received.",
    `Write the plan as JSON to ${adoption.plan}, then end your turn without writing a hand-back file; the runner checks the plan against the inventory and shows it to the owner for approval.`,
    "The plan is a JSON object with these fields:",
    "- \"summary\": {\"en\": ..., \"zh\": ...}, a short description of the mapping for the owner, in English and in Simplified Chinese.",
    "- \"workstreams\": the workstreams to declare, each {\"id\", \"name\", \"path\"}, where id is a slug such as stn-surfaces and path a first-level folder of the project such as \"02_STN surfaces\".",
    "- \"moves\": every file that is kept with its content unchanged, as {\"from\", \"to\"} with paths relative to the folder and forward slashes; \"to\" may equal \"from\".",
    "- \"replaced\": text documents you will rewrite, as {\"from\", \"into\": [new paths], \"reason\"}, such as a plan file split into docs/status.md, docs/decisions.md and docs/method.md, an old work log rewritten as docs/log.md, or a script whose comments move into docs/method.md.",
    "- \"deletions\": files to delete, each listed on its own as {\"path\", \"reason\"}; no other file may be deleted.",
    "- \"documents\": the documents you will write, as {\"path\", \"from\": [old paths], \"content\"}, where content says briefly what goes in.",
    "- \"sources\": external material the project reads in place, as {\"name\", \"path\", \"kind\"}, with kind file or folder and a path relative to the project root that may leave it with ...",
    "- \"absolutePaths\": absolute machine-local paths found in documents, as {\"file\", \"found\", \"replacement\"}, with a relative replacement.",
    "Every file of the inventory appears exactly once, in moves, replaced or deletions.",
    "New paths lie inside a declared workstream folder or at a project-level place: AGENTS.md, docs, inputs, shared, .gitattributes or .gitignore.",
    "Material received goes under inputs/<yyyy-mm-dd>_<label>/ of the project or of a workstream, definitions every workstream reads under shared, parameters under a workstream's config, scripts under its tools and promoted results under its deliverables.",
    "Content that does not fit the structure, such as old logs, historical outputs and backups, goes into the matching workstream's archive folder; old outputs never go under runs, because every run folder needs a run.json from the runner.",
    "Delete only what is clearly redundant, such as stray backup copies, and give each deletion its reason.",
    "If the owner declines the plan, you receive the comment and write a new plan in the same way.",
    "If the folder cannot be adopted sensibly, hand back with the outcome failed and explain why in your report instead of writing a plan.",
    "",
    "## Stage 2: execution",
    "",
    "When the owner approves, the runner keeps a copy of every file, deletes the listed files, moves the others to their new paths, and writes the standard files of the structure where none exists, including .superagent2/project.json from your plan; then you are told to continue.",
    "Then write the documents of the plan, drawing on the old documents: the project's AGENTS.md and docs/status.md, each workstream's docs/status.md, docs/decisions.md, docs/method.md and docs/log.md, and the replacements the plan names.",
    "Never move, delete or change a file the plan keeps; the runner verifies each against the inventory by its hash, and a lost or changed file fails the adoption, after which the runner restores the folder.",
    "Documents have one sentence per line and are in English, tools hold no comments, every JSON file in shared and in a workstream's config has a <name>.schema.json beside it, decision records are headed `## <yyyy-mm-dd> — <title>` with Chosen, Why and Other options bullets, and documents use relative paths instead of absolute machine-local ones.",
    "Run node .superagent2/check.mjs in the folder, then hand back; the runner runs the project check, sends a failure back to you to fix, and commits and registers the project only when everything passes.",
    "Do not use Git in the folder; the runner makes the commit.",
  ];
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
    ...(workstream === null ? [] : [
      `You work in its workstream ${workstream.id}, whose folder is ${workstream.path} in the project; change nothing outside that folder except by adding new material under inputs.`,
      `You may save new result files anywhere in ${workstream.path}, including its root, but change or delete a file that was there before the run only under the writable paths.`,
    ]),
    `Your run folder is ${place.scratch} (${project.folder} in the project): your material is in its input folder and the files you hand back go in its output folder.`,
    `Read AGENTS.md, docs/status.md, ${docs}/status.md, ${docs}/method.md and ${docs}/log.md in the project first. At the end, update ${docs}/status.md with where the work stands and where to resume${workstream === null ? "" : `, and append one entry at the end of ${docs}/log.md for this run`}; the project's own docs/status.md is not yours to update.`,
    "The project level (AGENTS.md, docs, shared and .superagent2), the other workstreams and the registered external sources are for reading only; when the project level needs a change, describe it in your report so that the owner can make it.",
    ...sourceLines(project),
    "The owner's boundary rules:",
    "- Change files offline only inside the project folder. You may read files outside it, and copy them into the folder to change them there, but never change a file outside the folder in place.",
    "- A document the owner has open, for example a model open in Rhino reached through live MCP tools, may be changed live even when its file is outside the folder.",
    "- Only one task runs in a workstream at a time, and other workstreams of the project may run beside you; the runner holds your workstream for you until you hand back.",
    "The runner committed any uncommitted changes of the owner before you started, and records every file outside Git.",
    "After you hand back, the runner runs the run check and commits your changes only when it passes; a failure comes back to you with its output.",
    "The run check holds you to .superagent2/project.json and .superagent2/check.json:",
    "- Change only the writable paths, and never the read-only ones.",
    "- Under the append-only paths, such as inputs, you may add new files and folders, but never change or delete a file that was there before.",
    "- Leave protected originals untouched during offline work.",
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
    ...(task.light === true && task.flow === undefined && task.agentWringArticle !== true ? [
      'If you have a text result, write the English and Simplified Chinese copies in separate UTF-8 files and set "text" to an object naming both files: {"en":"result.en.md","zh":"result.zh.md"}.',
    ] : []),
    ...(task.light === true && place.question !== undefined && place.adoption === undefined ? [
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
    ...adoptionLines(place),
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
