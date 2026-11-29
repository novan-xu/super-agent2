import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LocalRunRecord, localRunLockFile } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { scaffoldLocalProject } from "./local-project-scaffold.js";
import { taskPaths } from "./task.js";
import { ended, events, home, programs, scratch, start, summary, writingTask } from "./testing/works.js";

async function project(): Promise<string> {
  const path = join(realpathSync(scratch), "Projects", "rhino");
  mkdirSync(join(path, ".."), { recursive: true });
  const result = await scaffoldLocalProject({ id: "local:rhino", name: "Rhino flows", path }, { platform: process.platform, environment: process.env });
  expect(result.state).toBe("created");
  return path;
}

function git(path: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "safe.directory=*", ...args], { cwd: path, encoding: "utf8" }).trim();
}

const localTask = (ticket: number, path: string) =>
  writingTask(ticket, { engine: "claude", model: "opus", ticketReference: `ae-2026-11-${ticket}`, title: "Export the layers", localProject: { id: "local:rhino", path } });

describe("a task in a local project", () => {
  it("works in the project folder inside a run folder, commits the run and reports the changes", async () => {
    const path = await project();
    writeFileSync(join(path, "docs", "status.md"), "# Status\n\nThe owner edited this.\n");
    const projectsDir = join(realpathSync(scratch), "Shared projects");
    const works = start({ storage: () => ({ projectsDir }) });
    works.receive({ type: "work.task", task: localTask(70, path) });
    const handle = await programs.prompted(1);
    const run = readdirSync(join(path, "runs")).find((name) => name !== ".gitkeep") ?? "";
    expect(run).toMatch(/^[0-9]{8}-[0-9]{4}_export-the-layers$/);
    const runFolder = join(path, "runs", run);
    expect(handle.options.workspace).toBe(path);
    const prompt = handle.prompts[0] ?? "";
    expect(prompt).toContain(`Project folder: ${path}`);
    expect(prompt).toContain(`Run folder: ${runFolder}`);
    expect(prompt).toContain(`Output folder: ${join(runFolder, "output")}`);
    expect(prompt).toContain("Read AGENTS.md, docs/status.md and docs/method.md in the project first");
    expect(prompt).toContain("never change a file outside the folder in place");
    expect(readFileSync(join(runFolder, "input", "notice.txt"), "utf8")).toBe("你好，世界。");
    expect(git(path, "log", "-1", "--format=%s")).toBe(`Owner changes before ${run}`);
    expect(existsSync(join(path, localRunLockFile))).toBe(true);
    writeFileSync(join(runFolder, "output", "result.md"), "Exported.\n");
    writeFileSync(join(runFolder, "output", "layers.pdf"), "drawing");
    writeFileSync(join(path, "docs", "status.md"), "# Status\n\nThe layers were exported.\n");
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
        run,
        commit: git(path, "rev-parse", "HEAD"),
        tracked: { changed: ["docs/status.md"] },
        untracked: { added: [`runs/${run}/output/layers.pdf`], changed: [], deleted: [] },
      },
    });
    expect(git(path, "log", "--format=%s", "-3").split("\n")).toEqual([`Run ${run}: Export the layers`, `Owner changes before ${run}`, "Create the standard local project structure"]);
    expect(git(path, "status", "--porcelain")).toBe("");
    expect(LocalRunRecord.parse(JSON.parse(readFileSync(join(runFolder, "run.json"), "utf8")))).toMatchObject({ ticket: 70, reference: "ae-2026-11-70", outcome: "done" });
    expect(existsSync(join(path, localRunLockFile))).toBe(false);
    expect(existsSync(join(projectsDir, "_agent"))).toBe(false);
    works.receive({ type: "work.stop", ticket: 70, save: false, remove: true });
    await works.idle();
    expect(existsSync(join(runFolder, "run.json"))).toBe(true);
    expect(existsSync(join(path, "AGENTS.md"))).toBe(true);
    expect(existsSync(taskPaths(home, 70).folder)).toBe(false);
  });

  it("refuses a second ticket while another holds the project, and frees it when the holder is removed", async () => {
    const path = await project();
    const works = start();
    works.receive({ type: "work.task", task: localTask(71, path) });
    await programs.prompted(1);
    works.receive({ type: "work.task", task: localTask(72, path) });
    const refused = await ended(72);
    expect(refused).toMatchObject({ kind: "failed", failure: "prepare" });
    expect(refused.kind === "failed" ? refused.reason : "").toContain("Only one task runs in a local project at a time");
    works.receive({ type: "work.stop", ticket: 71, save: false, remove: true });
    await works.idle();
    expect(existsSync(join(path, localRunLockFile))).toBe(false);
    expect(existsSync(join(path, "AGENTS.md"))).toBe(true);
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
