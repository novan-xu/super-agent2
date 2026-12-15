import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { checksOf, type LocalCheckResult, type SourceWriteBack, LocalRunName, LocalRunRecord, localRunRecordFile, runFolderPath } from "@super-agent2/protocol";
import { type CommandRunner, projectCheck, runCheck } from "./local-project-check.js";
import { manifestPathOf, readManifest, runChanges } from "./local-project-run.js";
import { localProjectFile } from "@super-agent2/protocol";
import { projectFromText } from "./local-project-scaffold.js";

export const projectUsage: readonly string[] = [
  "Usage: node packages/runner/dist/main.js project <command>",
  "  upgrade <path>           Upgrade a project already laid out for structure 3",
  "  check <path>             Run the project check of the local project at <path>",
  "  run-check <path> <run>   Run the run check of the run <run> in the local project at <path>",
];

export interface ProjectCliOptions {
  readonly environment: NodeJS.ProcessEnv;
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

function recordedWrites(path: string): SourceWriteBack[] {
  try {
    return LocalRunRecord.parse(JSON.parse(readFileSync(path, "utf8"))).writeBacks ?? [];
  } catch {
    return [];
  }
}

export async function projectCli(args: readonly string[], options: ProjectCliOptions): Promise<number> {
  const [command, given, run] = args;
  const checks = { environment: options.environment, platform: options.platform, ...(options.runCommand === undefined ? {} : { runCommand: options.runCommand }) };
  if (command === "upgrade" && given !== undefined && run === undefined) {
    const root = resolve(given);
    try {
      const project = projectFromText(root, readFileSync(join(root, localProjectFile), "utf8"));
      options.say(`${project.id} uses structure ${project.schema}.`);
      return 0;
    } catch (error) {
      options.say(String(error));
      return 1;
    }
  }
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
    const manifest = readManifest(root, run);
    const { changes } = await runChanges(root, manifest);
    const record = join(root, runFolderPath(manifest.workstream, run), localRunRecordFile);
    const results = await runCheck({ root, run, manifest, changes, options: checks, writeBacks: recordedWrites(record) });
    checkLines(results).forEach(options.say);
    return checksOf(results).passed ? 0 : 1;
  }
  projectUsage.forEach(options.say);
  return 2;
}
