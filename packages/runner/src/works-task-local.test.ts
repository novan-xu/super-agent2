import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { projectRootVariable, writeRootsVariable } from "@super-agent2/programs";
import { LocalRunRecord } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { scaffoldLocalProject } from "./local-project-scaffold.js";
import { taskPaths } from "./task.js";
import { ended, events, home, programs, scratch, start, summary, writingTask } from "./testing/works.js";

function prepared(ticket: number): string {
  const found = events(ticket).find(({ event }) => event.kind === "phase" && event.phase === "prepared")?.event;
  return found?.kind === "phase" ? found.detail : "";
}

async function project(): Promise<string> {
  const path = join(realpathSync(scratch), "Projects", "rhino");
  mkdirSync(join(path, ".."), { recursive: true });
  const result = await scaffoldLocalProject({ id: "local:rhino", name: "Rhino flows", path, workstreams: [{ id: "work", name: "Work", path: "W" }] }, { platform: process.platform, environment: process.env });
  expect(result).toMatchObject({ state: "created" });
  return path;
}

function appendLog(path: string): void {
  const log = join(path, "W", "docs", "log.md");
  writeFileSync(log, `${readFileSync(log, "utf8")}\n## 2026-11-29 09:05 — export\n\nThe layers were exported.\n`);
}

function git(path: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "safe.directory=*", ...args], { cwd: path, encoding: "utf8" }).trim();
}

const localTask = (ticket: number, path: string) =>
  writingTask(ticket, { engine: "claude", model: "opus", ticketReference: `ae-2026-11-${ticket}`, title: "Export the layers", localProject: { id: "local:rhino", path } });

describe("a task in a local project", () => {
  it("works in the project folder inside a run folder, commits the run and reports the changes", async () => {
    const path = await project();
    writeFileSync(join(path, "W", "docs", "status.md"), "# Status\n\nThe owner edited this.\n");
    const projectsDir = join(realpathSync(scratch), "Shared projects");
    const works = start({ storage: () => ({ projectsDir }) });
    works.receive({ type: "work.task", task: localTask(70, path) });
    const handle = await programs.prompted(1);
    const run = readdirSync(join(path, "W", "runs")).find((name) => name !== ".gitkeep") ?? "";
    expect(run).toMatch(/^[0-9]{8}-[0-9]{4}_export-the-layers$/);
    const runFolder = join(path, "W", "runs", run);
    expect(handle.options.workspace).toBe(path);
    const prompt = handle.prompts[0] ?? "";
    expect(prompt).toContain(`Project folder: ${path}`);
    expect(prompt).toContain(`Run folder: ${runFolder}`);
    expect(prompt).toContain(`Output folder: ${join(runFolder, "output")}`);
    expect(prompt).toContain("Read AGENTS.md, docs/status.md, W/docs/status.md, W/docs/method.md and W/docs/log.md in the project first");
    expect(prompt).toContain("You work in its workstream work, whose folder is W in the project");
    expect(prompt).toContain("never change a file outside the folder in place");
    expect(readFileSync(join(runFolder, "input", "notice.txt"), "utf8")).toBe("你好，世界。");
    expect(git(path, "log", "-1", "--format=%s")).toBe(`Owner changes before ${run}`);
    expect(existsSync(join(path, ".superagent2", "locks", "work.lock"))).toBe(true);
    writeFileSync(join(runFolder, "output", "result.md"), "Exported.\n");
    writeFileSync(join(runFolder, "output", "layers.pdf"), "drawing");
    writeFileSync(join(path, "W", "docs", "status.md"), "# Status\n\nThe layers were exported.\n");
    appendLog(path);
    const handback = taskPaths(home, 70).handback;
    writeFileSync(handback, JSON.stringify({ report: summary, text: "result.md", files: ["layers.pdf"] }));
    handle.emit({ type: "turn.finished", outcome: "completed" });
    const last = await ended(70);
    expect(last).toMatchObject({
      kind: "delivered",
      outcome: "done",
      text: "Exported.\n",
      files: [{ name: "layers.pdf", size: 7 }],
      run: {
        project: "local:rhino",
        workstream: "work",
        folder: `W/runs/${run}`,
        run,
        commit: git(path, "rev-parse", "HEAD"),
        tracked: { changed: ["W/docs/log.md", "W/docs/status.md"] },
        untracked: { added: [`W/runs/${run}/output/layers.pdf`], changed: [], deleted: [] },
      },
    });
    expect(git(path, "log", "--format=%s", "-3").split("\n")).toEqual([`Run ${run}: Export the layers`, `Owner changes before ${run}`, "Create the standard local project structure"]);
    expect(git(path, "status", "--porcelain")).toBe("");
    expect(LocalRunRecord.parse(JSON.parse(readFileSync(join(runFolder, "run.json"), "utf8")))).toMatchObject({ ticket: 70, reference: "ae-2026-11-70", outcome: "done" });
    expect(existsSync(join(path, ".superagent2", "locks", "work.lock"))).toBe(false);
    expect(existsSync(join(projectsDir, "_agent"))).toBe(false);
    works.receive({ type: "work.stop", ticket: 70, save: false, remove: true });
    await works.idle();
    expect(existsSync(join(runFolder, "run.json"))).toBe(true);
    expect(existsSync(join(path, "AGENTS.md"))).toBe(true);
    expect(existsSync(taskPaths(home, 70).folder)).toBe(false);
  });

  it("sends a run that fails its run check back without a commit and commits it once the next attempt passes", async () => {
    const path = await project();
    const works = start();
    const task = { ...localTask(74, path), localProject: { id: "local:rhino", path, workstream: "work" } } as const;
    works.receive({ type: "work.task", task });
    let handle = await programs.prompted(1);
    expect(handle.prompts[0]).toContain("never change or delete a file that was there before");
    expect(handle.prompts[0]).toContain("copy it unchanged to .superagent2/backup/");
    const run = readdirSync(join(path, "W", "runs")).find((name) => name !== ".gitkeep") ?? "";
    const sibling = join(path, "Another stream", "notes.txt");
    mkdirSync(join(sibling, ".."));
    handle.emit({ type: "tool.started", call: "edit", name: "Write", input: JSON.stringify({ file_path: sibling }) });
    writeFileSync(sibling, "Written by the worker.");
    handle.emit({ type: "tool.finished", call: "edit", ok: true, output: null });
    writeFileSync(join(path, "AGENTS.md"), "# Rewritten\n");
    writeFileSync(taskPaths(home, 74).handback, JSON.stringify({ report: summary }));
    handle.emit({ type: "turn.finished", outcome: "completed" });
    const failed = await ended(74);
    expect(failed).toMatchObject({ kind: "failed", failure: "run-check" });
    const reason = failed.kind === "failed" ? failed.reason : "";
    expect(reason).toContain("AGENTS.md: changed, but it is read-only (AGENTS.md)");
    expect(reason).toContain("docs/status.md: not updated in the run");
    expect(reason).toContain("Another stream/notes.txt: added, but it belongs to the workstream another-stream");
    expect(git(path, "log", "-1", "--format=%s")).toBe("Create the standard local project structure");
    expect(existsSync(join(path, ".superagent2", "locks", "work.lock"))).toBe(true);
    works.receive({ type: "work.task", task: { ...task, attempt: 2, note: "Restore AGENTS.md and update the status." } });
    const first = handle;
    await programs.changed.until(() => programs.last() !== first && programs.last().prompts.length === 1);
    handle = programs.last();
    expect(handle.prompts[0]).toContain(`Run folder: ${join(path, "W", "runs", run)}`);
    rmSync(sibling);
    writeFileSync(join(path, "AGENTS.md"), `${git(path, "show", "HEAD:AGENTS.md")}\n`);
    writeFileSync(join(path, "W", "docs", "status.md"), "# Status\n\nThe layers were exported.\n");
    appendLog(path);
    writeFileSync(taskPaths(home, 74).handback, JSON.stringify({ report: summary }));
    handle.emit({ type: "turn.finished", outcome: "completed" });
    expect(await ended(74, 2)).toMatchObject({ kind: "delivered", run: { run, checks: { passed: true } } });
    expect(git(path, "log", "--format=%s", "-2").split("\n")).toEqual([`Run ${run}: Export the layers`, "Create the standard local project structure"]);
    expect(existsSync(join(path, ".superagent2", "locks", "work.lock"))).toBe(false);
  });

  it("refuses to start a run while the project fails its own check", async () => {
    const path = await project();
    writeFileSync(join(path, "W", "docs", "status.md"), "# Status\n\nOne sentence. Another one.\n");
    execFileSync("git", ["-c", "safe.directory=*", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "Owner"], { cwd: path });
    const works = start();
    works.receive({ type: "work.task", task: localTask(75, path) });
    const refused = await ended(75);
    expect(refused).toMatchObject({ kind: "failed", failure: "prepare" });
    expect(refused.kind === "failed" ? refused.reason : "").toContain("docs/status.md:3:");
    expect(existsSync(join(path, ".superagent2", "locks", "work.lock"))).toBe(false);
  });

  it("refuses a second ticket while another holds the project, and frees it when the holder is removed", async () => {
    const path = await project();
    const works = start();
    works.receive({ type: "work.task", task: localTask(71, path) });
    await programs.prompted(1);
    works.receive({ type: "work.task", task: localTask(72, path) });
    const refused = await ended(72);
    expect(refused).toMatchObject({ kind: "failed", failure: "prepare" });
    expect(refused.kind === "failed" ? refused.reason : "").toContain("Only one task runs in a workstream at a time");
    works.receive({ type: "work.stop", ticket: 71, save: false, remove: true });
    await works.idle();
    expect(existsSync(join(path, ".superagent2", "locks", "work.lock"))).toBe(false);
    expect(existsSync(join(path, "AGENTS.md"))).toBe(true);
  });

  it("restricts the writes of Claude Code with its hook to the project, the task folder and the temporary folder, and says so", async () => {
    const path = await project();
    const works = start();
    works.receive({ type: "work.task", task: localTask(76, path) });
    const handle = await programs.prompted(1);
    const run = readdirSync(join(path, "W", "runs")).find((name) => name !== ".gitkeep") ?? "";
    const roots = [join(path, "W"), join(path, "inputs"), join(path, ".superagent2", "backup", run), taskPaths(home, 76).folder, join(home, "artifacts", "_tasks", "tickets", "t76"), tmpdir()].map((root) => resolve(root));
    expect(handle.options.boundary).toEqual({ projectRoot: path, workstreamRoot: join(path, "W"), writeRoots: roots, enforcement: "hook" });
    expect(handle.settings.environment.SUPERAGENT2_HUB_VERIFIES).toBeUndefined();
    expect(handle.settings.environment["SUPERAGENT2_WORKSTREAM_ROOT"]).toBe(join(path, "W"));
    expect(handle.settings.environment[writeRootsVariable]).toBe(roots.join(process.platform === "win32" ? ";" : ":"));
    expect(handle.settings.environment[projectRootVariable]).toBe(path);
    expect(prepared(76)).toContain(`Write boundary: hook; Claude Code's PreToolUse hook refuses file tool writes and obvious shell writes outside ${resolve(path)}`);
  });

  it("runs Codex in its sandbox when the probe passes", async () => {
    const path = await project();
    const asked: string[] = [];
    const works = start({ probeSandbox: async (program) => {
      asked.push(program);
      return true;
    } });
    works.receive({ type: "work.task", task: { ...localTask(77, path), engine: "codex", model: "gpt-6-luna" } });
    const handle = await programs.prompted(1);
    expect(handle.options.boundary?.enforcement).toBe("sandbox");
    expect(prepared(77)).toContain("Write boundary: sandbox; Codex runs in its workspace-write sandbox");
    expect(asked).toEqual(["/programs/codex"]);
  });

  it("falls back to the run check for Codex when its sandbox fails the probe", async () => {
    const path = await project();
    const works = start({ probeSandbox: async () => false });
    works.receive({ type: "work.task", task: { ...localTask(78, path), engine: "codex", model: "gpt-6-luna" } });
    const handle = await programs.prompted(1);
    expect(handle.options.boundary?.enforcement).toBe("check");
    expect(prepared(78)).toContain("Write boundary: check only; Codex's sandbox did not pass the probe on this machine");
  });

  it("relies on the run check alone for dsh and Antigravity, still passing the roots", async () => {
    const path = await project();
    const works = start({ probeSandbox: async () => {
      throw new Error("only Codex is probed");
    } });
    works.receive({ type: "work.task", task: { ...localTask(79, path), engine: "antigravity", model: "gemini-3.8-flash" } });
    const handle = await programs.prompted(1);
    expect(handle.options.boundary?.enforcement).toBe("check");
    expect(handle.settings.environment[projectRootVariable]).toBe(path);
    expect(prepared(79)).toContain("Write boundary: check only; Antigravity has no write restriction the runner can set");
  });

  it("refuses a registered folder that is not a Git repository", async () => {
    const path = join(realpathSync(scratch), "Plain");
    mkdirSync(path);
    const works = start();
    works.receive({ type: "work.task", task: localTask(73, path) });
    const refused = await ended(73);
    expect(refused.kind === "failed" ? refused.reason : "").toContain("is not a Git repository");
    expect(readdirSync(path)).toEqual([]);
    expect(events(73).some(({ event }) => event.kind === "phase" && event.phase === "started")).toBe(false);
  });
});
