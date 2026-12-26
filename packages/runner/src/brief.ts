import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Attachment, attachmentLine, type TaskAssignment, type WorkSender, type WorkTask } from "@super-agent2/protocol";
import { assignmentText, deploymentInstructions, type TaskPlace } from "./task.js";
import type { FolderState } from "./workplace.js";
import type { ArtifactFolder } from "./storage.js";
import { screenshotFolder } from "./screenshots.js";

export const workerGuidanceFile = fileURLToPath(new URL("../guidance/WORKER.md", import.meta.url));

export const contributorGuidanceFile = fileURLToPath(new URL("../guidance/CONTRIBUTOR.md", import.meta.url));

let guidance: string | undefined;
let contributorText: string | undefined;

function guidanceSections() {
  guidance ??= readFileSync(workerGuidanceFile, "utf8").trim();
  return guidance.split(/(?=^## )/m);
}

export function workerGuidance(): string {
  return guidanceSections().filter((section) => !section.startsWith("## Batch lanes")).join("").trim();
}

function laneGuidance(): string {
  const shared = guidanceSections().filter((section) => /^## (What you know|How to work|Deciding on|Language|Batch lanes)/.test(section));
  return "# Guidance for a lane worker\n\n" + shared.join("");
}

export function contributorGuidance(): string {
  contributorText ??= readFileSync(contributorGuidanceFile, "utf8").trim();
  return contributorText;
}

function branchLine(task: WorkTask, place: BriefPlace): string {
  if (task.batchClose) return [
    `You are now closing a batch on ${task.branch} in this working folder. This replaces any earlier lane instructions.`,
    `All lanes are already integrated. Fetch and fast-forward to the pushed integration head, then merge the latest default branch ${place.base} into it and resolve any conflicts.`,
    "Run the full local check on the combined result before pushing. Fix failures here. Never force push.",
    task.batchClose.pullRequest === null
      ? `Use exactly one pull request from ${task.branch} to ${place.base}. Update the existing one if present or open it with gh pr create.`
      : `Update and hand back the same pull request #${task.batchClose.pullRequest}.`,
    "Include a separate Closes #<number> line for every open issue below. Do not split this batch. Capture screenshots for the combined change.",
  ].join("\n");
  if (task.integrationBranch) return [
    `Lane branch: ${task.branch}. Integration branch: ${task.integrationBranch}.`,
    ...(task.mergeDefault ? ["This lane depends on work merged into the default branch. Before editing, finish any pending merge and ensure your lane contains both the default branch and the integration branch. Resolve conflicts on your lane."] : []),
  ].join("\n");
  const wave = task.contributor;
  if (wave === undefined) return `Branch: ${task.branch}, made from ${place.base}, which is the default branch`;
  return wave.pullRequest === null
    ? `Branch: ${task.branch}, a provisional name made from ${place.base}, which is the default branch. No wave is open: rename the branch under the repository's convention before your first push and open the wave's pull request from it.`
    : `Branch: ${task.branch}, the branch of the open wave's pull request #${wave.pullRequest}. Update #${wave.pullRequest}; do not open another pull request.`;
}

function handInLines(task: WorkTask, place: BriefPlace): string[] {
  return task.contributor === undefined ? screenshotLines(place) : [];
}

export interface BriefPlace {
  readonly worktree: string;
  readonly base: string;
  readonly handback: string;
  readonly artifacts?: ArtifactFolder;
  readonly shared?: true;
}

function artifactLines(artifacts: ArtifactFolder | undefined): string[] {
  if (artifacts === undefined) return [];
  return [
    `Artifacts folder: ${artifacts.path}`,
    "Write build outputs, test reports, and other large generated files here, outside the working folder. Scripts can use SUPERAGENT2_ARTIFACTS_DIR.",
    ...(artifacts.unavailable === null ? [] : [`The shared artifacts folder ${artifacts.unavailable} is unavailable. These outputs are on this machine.`]),
  ];
}

function issueLines(task: WorkTask): string[] {
  return [
    "Issues, in working order:",
    ...task.issues.map((issue, index) => {
      const status = task.merged?.includes(issue.number)
        ? ", already closed by a merged pull request"
        : task.closedOutside?.includes(issue.number) ? ", closed on GitHub without a pull request of this chain; nothing to do" : "";
      return `${index + 1}. #${issue.number} ${issue.title} (${issue.url})${status}`;
    }),
  ];
}

const failedHandback = 'If you cannot hand in a pull request for any open issue, write the same file with "outcome": "failed" and a bilingual "report" explaining why.';

function screenshotLines(place: BriefPlace): string[] {
  return [
    "",
    "If this pull request changes paths declared in .superagent2/ui.json at its head, capture the affected views in a light theme at 390 × 844 (phone) and 1440 × 900 (desktop).",
    "Use a headless browser and the repository's screenshot script when available.",
    `Take the before images from ${place.base} and the after images from the pushed pull request head.`,
    `Put the PNG or JPEG files of at most 2 MiB each in ${screenshotFolder(dirname(place.handback))}.`,
    'Add a "screenshots" array to handback.json with one entry per file, such as {"file":"history-phone-after.png","view":"history","width":"phone","phase":"after"}.',
    'Provide after screenshots at both widths and a matching before screenshot for each existing view and width.',
    'If a view is new, put its name in the "newViews" array instead of supplying before images for it.',
    "The hub returns a hand-in that is missing required screenshots so you can correct it on the same pull request.",
  ];
}

export function taskText(task: WorkTask, place: BriefPlace): string {
  return [
    "# Your task",
    "",
    ...(task.ticketReference === undefined ? [] : [`You are working on ticket ${task.ticketReference}.`]),
    `Repository: ${task.repository}`,
    `Working folder: ${place.worktree}`,
    ...artifactLines(place.artifacts),
    ...(place.shared ? [`This worktree shares the project's Git configuration. Use the session's Git identity and credentials. Push with \`git push https://github.com/${task.repository}.git HEAD\` and leave the repository's configuration and upstream settings alone.`] : []),
    branchLine(task, place),
    `Chain: ${task.title}`,
    "",
    ...issueLines(task),
    "",
    `Only for a blocker that requires the owner, write {"question":"..."} in Simplified Chinese to ${join(dirname(place.handback), "question.json")} and end the turn without a hand-back. The runner resumes you with the answer.`,
    ...(task.integrationBranch ? [`Write the lane JSON hand-back at ${place.handback}.`] : [
      `Hand in each pull request by writing the JSON file at: ${place.handback}`,
      failedHandback,
      ...handInLines(task, place),
    ]),
  ].join("\n");
}

export function brief(task: WorkTask, place: BriefPlace): string {
  const instructions = task.batchClose
    ? guidanceSections().filter((section) => !/^## (Batch lanes|How the chain goes|When you take over)/.test(section)).join("").trim()
    : task.integrationBranch ? laneGuidance() : workerGuidance();
  const parts = [instructions, ...(task.contributor === undefined ? [] : [contributorGuidance()]), taskText(task, place)];
  if (task.note !== null) {
    parts.push(`# A note from the hub\n\n${task.note}`);
  }
  return parts.join("\n\n");
}

export function resumeText(task: WorkTask, place: BriefPlace): string {
  if (task.integrationBranch || task.batchClose) return continueText(task, place, task.note ?? "The runner restarted. Inspect git status and continue on your assigned branch.");
  return [
    `[hub] Your previous turn was cut off because the machine's runner restarted. Continue ${task.ticketReference === undefined ? "the task" : `ticket ${task.ticketReference}`} from where you left off.`,
    "Check `git status` and `git log` in your working folder first, and look at what is already on the branch and in any open pull request from it.",
    `Hand in by writing the JSON file at ${place.handback} when a pull request is open, as described at the start.`,
    failedHandback,
    ...artifactLines(place.artifacts),
    task.note === null ? "" : `\n${task.note}`,
    "",
    ...issueLines(task),
    ...handInLines(task, place),
  ]
    .join("\n")
    .trim();
}

export function continueText(task: WorkTask, place: BriefPlace, note: string): string {
  if (task.integrationBranch || task.batchClose) return brief({ ...task, note }, place);
  return [`[hub] ${task.ticketReference === undefined ? "" : `Continue ticket ${task.ticketReference}. `}${note}`, "", ...issueLines(task), "", `Hand in the pull request by writing the JSON file at ${place.handback}, as before.`, failedHandback, ...artifactLines(place.artifacts), ...handInLines(task, place)].join("\n");
}

export interface LeftoverPlace {
  readonly branch: string;
  readonly commit: string;
  readonly carried: boolean;
  readonly into: string;
  readonly base: string;
}

export function leftoverText(leftover: LeftoverPlace): string {
  const kept = `the local branch ${leftover.branch} (commit ${leftover.commit})`;
  return leftover.carried
    ? `[hub] Uncommitted changes were found in your folder when it moved to the new branch ${leftover.into}. They were carried over: they are uncommitted changes on ${leftover.into} now, and a copy is kept on ${kept}. Check that they still belong in the next pull request.`
    : `[hub] Uncommitted changes were found in your folder when it moved to the new branch ${leftover.into}. They did not apply cleanly on the updated ${leftover.base}, so ${leftover.into} starts clean, and they are kept on ${kept}. Take what you need from there, for example with \`git cherry-pick --no-commit ${leftover.commit}\` or \`git checkout ${leftover.commit} -- <path>\`.`;
}

export function takeoverText(state: FolderState, branch: string, base: string): string {
  const lines = [
    `[hub] The state of your folder as you take over, read just now. Commits on ${branch} that are not on ${base}:`,
    state.commits === "" ? "none" : state.commits,
    "Uncommitted changes in the folder (git status --short):",
    state.status === "" ? "none, the folder is clean" : state.status,
    ...state.unread.map((problem) => `Could not read part of it: ${problem}`),
    "Check them against the note above before you go on.",
  ];
  return lines.join("\n");
}

export function takeoverTaskText(output: readonly string[], checkout: FolderState | null, place: TaskPlace): string {
  const lines = [
    `[hub] What is in your folders as you take over, read just now. Files in your output folder ${place.output}:`,
    output.length === 0 ? "none" : output.map((name) => `- ${name}`).join("\n"),
  ];
  if (checkout !== null && place.checkout !== null) {
    lines.push(`Changes in the checkout ${place.checkout} (git status --short):`, checkout.status === "" ? "none, the checkout is clean" : checkout.status, ...checkout.unread.map((problem) => `Could not read part of it: ${problem}`));
  }
  lines.push("Check them against the note above before you go on.");
  return lines.join("\n");
}

export interface AttachedFile {
  readonly attachment: Attachment;
  readonly path: string;
}

export function messageText(from: WorkSender, text: string, files: readonly AttachedFile[] = []): string {
  const who = from === "owner" ? "the owner" : from === "brain" ? "the brain" : "the hub";
  if (files.length === 0) {
    return `[Message from ${who}] ${text}`;
  }
  return [
    `[Message from ${who}] ${text}`.trimEnd(),
    `[hub] ${files.length === 1 ? "A file is" : `${files.length} files are`} attached to this message, outside your worktree so they are never committed by accident:`,
    ...files.map((file) => `- ${attachmentLine(file.attachment, file.path)}`),
    "An image (PNG, JPEG, GIF or WebP) of up to 20 MB is also shown to you with this message: look at it directly, without a tool. Read any other attached file with your own tools at its path; copy it into the repository only if the task needs it there.",
  ].join("\n");
}

export function lostSessionNote(): string {
  return "An earlier worker on this ticket was cut off and its session could not be resumed. Work from earlier may already be in this folder, on the branch, and in an open pull request: check `git status`, `git log` and `gh pr list --head <branch>` first and continue from there.";
}

export const taskGuidanceFile = fileURLToPath(new URL("../guidance/TASK.md", import.meta.url));

let taskGuide: string | undefined;

export function taskGuidance(): string {
  taskGuide ??= readFileSync(taskGuidanceFile, "utf8").trim();
  return taskGuide;
}

export function taskBrief(task: TaskAssignment, place: TaskPlace): string {
  const parts = [taskGuidance(), assignmentText(task, place), artifactLines(place.artifacts).join("\n")];
  if (task.note !== null) {
    parts.push(`# A note from the hub\n\n${task.note}`);
  }
  return parts.join("\n\n");
}

export function taskResumeText(task: TaskAssignment, place: TaskPlace): string {
  return [
    `[hub] Your previous turn was cut off because the machine's runner restarted. Continue ${task.ticketReference === undefined ? "the task" : `ticket ${task.ticketReference}`} from where you left off.`,
    `Look at what is already in your output folder ${place.output}${place.checkout === null ? "" : ` and in the checkout ${place.checkout}`} first, and check the state of anything you were changing on this machine before you do it again.`,
    `Hand back by writing the JSON file at ${place.handback} when you are done or know the task failed, as described at the start.`,
    ...deploymentInstructions(task, place),
    ...artifactLines(place.artifacts),
    task.note === null ? "" : `\n${task.note}`,
  ]
    .join("\n")
    .trim();
}

export function taskContinueText(task: TaskAssignment, place: TaskPlace, note: string): string {
  return [`[hub] ${task.ticketReference === undefined ? "" : `Continue ticket ${task.ticketReference}. `}${note}`, "", `When you are done, hand back again by writing the JSON file at ${place.handback}.`, ...deploymentInstructions(task, place), ...artifactLines(place.artifacts)].join("\n");
}

export function taskLostSessionNote(): string {
  return "An earlier worker on this task was cut off and its session could not be resumed. Work from earlier may already be done: look in the output folder, in the checkout if there is one, and at the state of what the task changes on this machine, and continue from there.";
}
