import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { checksOf, type LocalCheckResult, type SourceWriteBack, LocalRunName, LocalRunRecord, localRunRecordFile, runFolderPath } from "@super-agent2/protocol";
import { type CommandRunner, projectCheck, runCheck } from "./local-project-check.js";
import { logTexts, manifestPathOf, protectedEntries, readManifest, runChanges } from "./local-project-run.js";
import { type Environment, projectGitProgram, withProjectGit } from "./project-git.js";

export const projectUsage: readonly string[] = [
  "Usage: node packages/runner/dist/main.js project <command>",
  "  check <path>             Run the project check of the local project at <path>",
  "  run-check <path> <run>   Run the run check of the run <run> in the local project at <path>",
];

export interface ProjectCliOptions {
  readonly environment: Environment;
  readonly platform: NodeJS.Platform;
  readonly say: (line: string) => void;
  readonly runCommand?: CommandRunner;
}

export function checkLines(results: readonly LocalCheckResult[]): string[] {
  const lines = results.flatMap((result) => [
    `${result.ok ? "ok  " : "FAIL"} ${result.name}${result.note === undefined ? "" : ` (${result.note})`}`,
    ...result.problems.map((problem) => `     ${problem}`),
  ]);
  const failed = results.filter((result) => !result.ok).length;
  lines.push(failed === 0 ? `All ${results.length} checks passed.` : `${failed} of ${results.length} checks failed.`);
  return lines;
}

function folderProblem(path: string): string | undefined {
  try {
    return existsSync(path) && statSync(path).isDirectory() ? undefined : `${path} is not a folder.`;
  } catch {
    return `${path} cannot be read.`;
  }
}

function recordedWrites(text: string): SourceWriteBack[] {
  try {
    return LocalRunRecord.parse(JSON.parse(text)).writeBacks ?? [];
  } catch {
    return [];
  }
}

export async function projectCli(args: readonly string[], options: ProjectCliOptions): Promise<number> {
  const [command, given, run] = args;
  const checks = { environment: options.environment, platform: options.platform, ...(options.runCommand === undefined ? {} : { runCommand: options.runCommand }) };
  if (command === "check" && given !== undefined && run === undefined) {
    const root = resolve(given);
    const problem = folderProblem(root);
    if (problem !== undefined) {
      options.say(problem);
      return 2;
    }
    const results = await projectCheck(root, checks);
    checkLines(results).forEach(options.say);
    return checksOf(results).passed ? 0 : 1;
  }
  if (command === "run-check" && given !== undefined && run !== undefined) {
    const root = resolve(given);
    const problem = folderProblem(root) ?? (LocalRunName.safeParse(run).success ? undefined : `${run} is not a run name such as 20261129-0905_export.`);
    if (problem !== undefined) {
      options.say(problem);
      return 2;
    }
    if (!existsSync(manifestPathOf(root, run))) {
      options.say(`There is no manifest at ${manifestPathOf(root, run)}, so the run cannot be checked.`);
      return 2;
    }
    const program = projectGitProgram({ platform: options.platform, environment: options.environment });
    if (program === undefined) {
      options.say("Git is not installed on this machine.");
      return 2;
    }
    const results = await withProjectGit({ platform: options.platform, environment: options.environment }, program, async (git) => {
      const manifest = readManifest(root, run);
      const changes = await runChanges(git, root, manifest);
      const protectedNow = await protectedEntries(root, manifest.protected.map((entry) => entry.path), new Map(manifest.protected.map((entry) => [entry.path, entry])), manifest.hashLimit);
      const log = await logTexts(git, root, manifest.base, manifest.workstream);
      const record = await git.run(["show", `HEAD:${runFolderPath(manifest.workstream, run)}/${localRunRecordFile}`], root);
      return runCheck({ root, run, manifest, changes, protectedNow, options: checks, log, writeBacks: record.code === 0 ? recordedWrites(record.stdout) : [] });
    });
    checkLines(results).forEach(options.say);
    return checksOf(results).passed ? 0 : 1;
  }
  projectUsage.forEach(options.say);
  return 2;
}
