import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type ProcessRunner, runProcess } from "./git.js";
import { removalDelays, removeTree } from "./removals.js";
import { events, git, home, kinds, programs, repository, scratch, start, task, writingTask } from "./testing/works.js";
import { withClone, workPaths } from "./workplace.js";
import type { Works, WorksOptions } from "./works.js";

const remove = (ticket: number) => ({ type: "work.stop", ticket, save: false, remove: true, reportCleanup: true }) as const;

function projects(): { readonly projectsDir: string; readonly clone: string; readonly worktree: (ticket: number) => string } {
  const projectsDir = join(realpathSync(scratch), "Projects");
  mkdirSync(projectsDir, { recursive: true });
  return { projectsDir, clone: join(projectsDir, "super-agent-sandbox"), worktree: (ticket) => join(projectsDir, "_agent", "super-agent-sandbox", `t${ticket}`) };
}

async function prepared(ticket: number, options: Partial<WorksOptions> = {}): Promise<Works> {
  const { projectsDir } = projects();
  const works = start({ storage: () => ({ projectsDir }), ...options });
  works.receive({ type: "work.start", task: task(ticket) });
  await works.idle();
  return works;
}

const interrupted = (path: string): Promise<void> => {
  rmSync(join(path, ".git"), { force: true });
  return Promise.reject(new Error("Could not delete node_modules: directory not empty"));
};

async function leftover(ticket: number): Promise<string> {
  const { clone, worktree } = projects();
  const works = await prepared(ticket, { deleteTree: interrupted });
  writeFileSync(join(worktree(ticket), "left.txt"), "left");
  works.receive(remove(ticket));
  await works.idle();
  expect(events(ticket).at(-1)?.event).toEqual({ kind: "cleanup", state: "failed", path: worktree(ticket), reason: "Could not delete node_modules: directory not empty" });
  expect(kinds(ticket)).not.toContain("phase:removed");
  expect(works.held().map((work) => work.ticket)).toEqual([ticket]);
  await works.close();
  await git(clone).must(["worktree", "prune"], clone);
  expect(await git(clone).must(["worktree", "list"], clone)).not.toContain(`t${ticket}`);
  return worktree(ticket);
}

describe("removing a worktree", () => {
  it("finishes the deletion when Git unregisters the worktree but leaves files behind", async () => {
    const { worktree } = projects();
    let failures = 0;
    const run: ProcessRunner = async (command, args, options) => {
      if (command === "gh-for-tests") return { code: 1, stdout: "", stderr: "" };
      const result = await runProcess(command, args, options);
      if (args[0] !== "worktree" || args[1] !== "remove") return result;
      failures += 1;
      mkdirSync(join(worktree(80), "node_modules"), { recursive: true });
      writeFileSync(join(worktree(80), "node_modules", "left"), "left");
      return { code: 255, stdout: "", stderr: "error: failed to delete: Directory not empty" };
    };
    const works = await prepared(80, { run });
    works.receive(remove(80));
    await works.idle();
    expect(failures).toBe(1);
    expect(existsSync(worktree(80))).toBe(false);
    expect(kinds(80)).toContain("phase:removed");
    expect(kinds(80)).not.toContain("cleanup");
    expect(works.held()).toEqual([]);
  });

  it.each([true, false])("deletes links without following them (projects folder: %s)", async (shared) => {
    const { projectsDir, worktree } = projects();
    const works = start(shared ? { storage: () => ({ projectsDir }) } : {});
    works.receive({ type: "work.start", task: task(81) });
    await works.idle();
    const path = shared ? worktree(81) : workPaths(home, repository, 81).worktree;
    const outside = join(scratch, "store");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    const modules = join(path, "node_modules");
    const deep = join(modules, ...Array.from({ length: 10 }, () => "nested-folder-with-a-long-name"));
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, "file"), "deep");
    mkdirSync(join(modules, "a"));
    mkdirSync(join(modules, "z"));
    writeFileSync(join(modules, "a", "read-only"), "a");
    chmodSync(join(modules, "a", "read-only"), 0o444);
    symlinkSync(join(modules, "a"), join(modules, "z", "inside"), "junction");
    symlinkSync(join(scratch, "missing"), join(modules, "z", "dangling"), "junction");
    symlinkSync(outside, join(modules, "z", "outside"), "junction");
    works.receive(remove(81));
    await works.idle();
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
    expect(kinds(81).at(-1)).toBe("phase:removed");
  });

  it("keeps the record of a failed removal and deletes the unregistered leftover when asked again", async () => {
    const path = await leftover(82);
    const { projectsDir } = projects();
    const works = start({ storage: () => ({ projectsDir }) });
    works.receive(remove(82));
    await works.idle();
    expect(existsSync(path)).toBe(false);
    expect(kinds(82).at(-1)).toBe("phase:removed");
    expect(works.held()).toEqual([]);
  });

  it("says nothing new to a hub that does not know the report", async () => {
    const works = await prepared(83, { deleteTree: interrupted });
    works.receive({ type: "work.stop", ticket: 83, save: false, remove: true });
    await works.idle();
    expect(kinds(83).at(-1)).toBe("stopped");
    expect(works.held()).toHaveLength(1);
  });

  it("prepares a follow-up in the leftover's folder and then leaves that folder to it", async () => {
    const path = await leftover(84);
    const { projectsDir } = projects();
    const works = start({ storage: () => ({ projectsDir }) });
    works.receive({ type: "work.start", task: task(85, { folder: 84, followUp: { workspaceOf: 84, fromCommit: null, resumeOriginal: false, takeoverNote: "Continue the work" } }) });
    await works.idle();
    expect(programs.last().options.workspace).toBe(path);
    expect(existsSync(join(path, "left.txt"))).toBe(false);
    expect((await git(path).must(["branch", "--show-current"], path)).trim()).toBe(task(85).branch);
    works.receive(remove(84));
    await works.idle();
    expect(events(84).at(-1)?.event).toMatchObject({ kind: "cleanup", state: "reused", path });
    expect(existsSync(join(path, "README.md"))).toBe(true);
    expect(works.held().map((work) => work.ticket)).toEqual([85]);
  });

  it("leaves the folder to a new attempt of the same ticket that began while the removal waited", async () => {
    const { worktree } = projects();
    let reached: () => void = () => undefined;
    let open: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => { reached = resolve; });
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const works = await prepared(89);
    const blocked = withClone(projects().clone, () => { reached(); return gate; });
    await waiting;
    works.receive(remove(89));
    works.receive({ type: "work.start", task: task(89, { attempt: 2 }) });
    open();
    await blocked;
    await works.idle();
    expect(existsSync(join(worktree(89), "README.md"))).toBe(true);
    expect(works.held()).toMatchObject([{ ticket: 89, attempt: 2, live: true }]);
    expect(kinds(89)).not.toContain("phase:removed");
  });

  it("leaves a folder alone that took the place of its leftover", async () => {
    const path = await leftover(86);
    renameSync(path, `${path}-moved`);
    mkdirSync(path);
    writeFileSync(join(path, "keep.txt"), "owner file");
    const { projectsDir } = projects();
    const works = start({ storage: () => ({ projectsDir }) });
    works.receive(remove(86));
    await works.idle();
    expect(events(86).at(-1)?.event).toMatchObject({ kind: "cleanup", state: "failed", reason: expect.stringContaining("already occupied") });
    expect(readFileSync(join(path, "keep.txt"), "utf8")).toBe("owner file");
  });

  it("reports a locked worktree and leaves it whole", async () => {
    const { clone, worktree } = projects();
    const works = await prepared(87);
    await git(clone).must(["worktree", "lock", "--reason", "in use", worktree(87)], clone);
    works.receive(remove(87));
    await works.idle();
    expect(events(87).at(-1)?.event).toMatchObject({ kind: "cleanup", state: "failed", reason: expect.stringContaining("locked") });
    expect(existsSync(join(worktree(87), "README.md"))).toBe(true);
  });

  it("reports a task's scratch folder that could not be deleted", async () => {
    const works = start({ deleteTree: () => Promise.reject(new Error("busy")) });
    works.receive({ type: "work.task", task: writingTask(88) });
    await works.idle();
    works.receive(remove(88));
    await works.idle();
    expect(events(88).at(-1)?.event).toMatchObject({ kind: "cleanup", state: "failed", reason: "busy" });
    expect(works.held()).toHaveLength(1);
  });

  it.runIf(process.platform === "win32")("tries again while a process holds a folder, and gives up after the last pass", async () => {
    const held = join(scratch, "held");
    const hold = async () => {
      mkdirSync(join(held, "inner"), { recursive: true });
      const child = spawn(process.execPath, ["-e", "console.log('ready'); setInterval(() => undefined, 1000)"], { cwd: join(held, "inner"), stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
      await new Promise((resolve) => child.stdout.once("data", resolve));
      const gone = new Promise((resolve) => child.once("exit", resolve));
      return async () => {
        child.kill();
        await gone;
      };
    };
    let release = await hold();
    const waits: number[] = [];
    await removeTree(held, async (milliseconds) => {
      waits.push(milliseconds);
      await release();
    });
    expect(waits).toEqual(removalDelays.slice(0, 1));
    expect(existsSync(held)).toBe(false);
    release = await hold();
    waits.length = 0;
    await expect(removeTree(held, async (milliseconds) => { waits.push(milliseconds); })).rejects.toThrow(join(held, "inner"));
    expect(waits).toEqual(removalDelays);
    await release();
  });
});
