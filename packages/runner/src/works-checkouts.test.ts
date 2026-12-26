import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { artifactsVariable, MachineStorage } from "./storage.js";
import { createRemovals } from "./removals.js";
import { checkWorktreePath, withClone, workPaths } from "./workplace.js";
import { token, scratch, remote, programs, git, start, task, events, repository, home, writingTask } from "./testing/works.js";

describe("a worker on the runner", () => {
  it("serializes operations through alternate spellings of the same checkout", async () => {
    const checkout = join(scratch, "seed");
    const canonical = realpathSync.native(checkout);
    const alias = process.platform === "win32" ? canonical.toUpperCase() : canonical;
    const order: string[] = [];
    await Promise.all([checkout, alias].map((path, index) => withClone(path, async () => {
      order.push(`start ${index}`);
      await git(path).must(["rev-parse", "HEAD"], path);
      order.push(`end ${index}`);
    })));
    expect(order).toEqual(["start 0", "end 0", "start 1", "end 1"]);
  });

  it.each([false, true])("shares the owner's checkout and retains NAS outputs after restart and cleanup (override: %s)", async (override) => {
    const root = realpathSync(scratch);
    const projects = join(root, "Code Projects");
    const nas = join(root, "NAS");
    const owner = join(override ? root : projects, "Sandbox in use");
    mkdirSync(projects);
    mkdirSync(nas);
    const repo = git(projects);
    await repo.must(["clone", remote, owner], projects);
    await repo.must(["remote", "set-url", "origin", "git@GitHub.com:Novan-Xu/Super-Agent-Sandbox.git"], owner);
    await repo.must(["switch", "-c", "owners-branch"], owner);
    await repo.must(["config", "core.hooksPath", ".githooks"], owner);
    writeFileSync(join(owner, ".env"), "local");
    mkdirSync(join(owner, ".venv-ingest"));
    writeFileSync(join(owner, ".venv-ingest", "keep"), "venv");
    writeFileSync(join(owner, "README.md"), "staged");
    await repo.must(["add", "README.md"], owner);
    writeFileSync(join(owner, "README.md"), "owner's edit");
    writeFileSync(join(owner, "notes.txt"), "owner's notes");
    const config = readFileSync(join(owner, ".git", "config"), "utf8");
    const status = await repo.must(["status", "--porcelain"], owner);
    const seed = await repo.must(["rev-parse", "HEAD"], owner);

    const storage = new MachineStorage(home, {});
    storage.apply({ projectsDir: projects, artifactsDir: nas, repositoryLocations: override ? [{ repository: repository.toUpperCase(), path: owner }] : [] });
    expect((await storage.report()).repositoryLocations).toEqual(storage.selection().repositoryLocations);
    const works = start({ storage: () => storage.selection() });
    for (const ticket of [51, 52]) works.receive({ type: "work.start", task: task(ticket) });
    await works.idle();
    expect(programs.handles).toHaveLength(2);
    for (const ticket of [51, 52]) {
      const worktree = join(projects, "_agent", "Sandbox in use", `t${ticket}`);
      const artifacts = join(nas, "super-agent-sandbox", "tickets", `t${ticket}`);
      const handle = programs.handles.find((item) => item.options.workspace === worktree);
      expect(handle?.settings.environment[artifactsVariable]).toBe(artifacts);
      expect(handle?.settings.environment.GIT_CONFIG_PARAMETERS).not.toContain("core.hooksPath");
      expect(handle?.settings.environment.GH_TOKEN).toBe(token);
      expect(handle?.prompts[0]).toContain(`Artifacts folder: ${artifacts}`);
      expect((await repo.must(["branch", "--show-current"], worktree)).trim()).toBe(task(ticket).branch);
      expect(await repo.must(["rev-parse", "HEAD"], worktree)).toBe(seed);
      writeFileSync(join(artifacts, "check.log"), `Checks for ${ticket}`);
    }
    expect(existsSync(join(projects, "super-agent-sandbox"))).toBe(false);
    await works.close();
    const cleanupLogs: string[] = [];
    const restarted = start({ storage: () => ({}), log: (line) => cleanupLogs.push(line) });
    expect(restarted.held().map(({ ticket }) => ticket).sort()).toEqual([51, 52]);
    for (const ticket of [51, 52]) restarted.receive({ type: "work.stop", ticket, save: false, remove: true });
    await restarted.idle();
    expect(cleanupLogs).toEqual([]);
    for (const ticket of [51, 52]) {
      expect(existsSync(join(projects, "_agent", "Sandbox in use", `t${ticket}`))).toBe(false);
      expect(existsSync(join(nas, "super-agent-sandbox", "tickets", `t${ticket}`, "check.log"))).toBe(true);
      expect(await repo.must(["branch", "--list", task(ticket).branch], owner)).toBe("");
    }
    expect(await repo.must(["status", "--porcelain"], owner)).toBe(status);
    expect((await repo.must(["branch", "--show-current"], owner)).trim()).toBe("owners-branch");
    expect(await repo.must(["rev-parse", "HEAD"], owner)).toBe(seed);
    expect(readFileSync(join(owner, ".git", "config"), "utf8")).toBe(config);
    expect(readFileSync(join(owner, "README.md"), "utf8")).toBe("owner's edit");
    expect(readFileSync(join(owner, "notes.txt"), "utf8")).toBe("owner's notes");
    expect(readFileSync(join(owner, ".env"), "utf8")).toBe("local");
    expect(readFileSync(join(owner, ".venv-ingest", "keep"), "utf8")).toBe("venv");
    expect(await repo.must(["show", ":README.md"], owner)).toBe("staged");
  });

  it("uses a location only for new work on that repository and resumes discovery when cleared", async () => {
    const root = realpathSync(scratch);
    const projectsDir = join(root, "Projects");
    const old = join(projectsDir, "sandbox");
    const path = join(root, "dev", "sandbox");
    mkdirSync(projectsDir);
    const repo = git(root);
    const other = join(projectsDir, "other");
    await repo.must(["clone", remote, other], root);
    await repo.must(["remote", "set-url", "origin", "https://github.com/owner/other.git"], other);
    for (const clone of [old, path]) {
      await repo.must(["clone", remote, clone], root);
      await repo.must(["remote", "set-url", "origin", `https://github.com/${repository}.git`], clone);
    }
    const storage = new MachineStorage(home, { projectsDir });
    const works = start({ storage: () => storage.selection() });
    works.receive({ type: "work.start", task: task(61) });
    await works.idle();
    const original = await repo.must(["worktree", "list"], old);
    storage.apply({ repositoryLocations: [{ repository, path }] });
    works.receive({ type: "work.start", task: task(62) });
    works.receive({ type: "work.task", task: writingTask(63, { checkout: { repository, account: "novan-xu", commit: null, ref: "main" } }) });
    works.receive({ type: "work.start", task: task(64, { repository: "owner/other" }) });
    await works.idle();
    expect(await repo.must(["worktree", "list"], old)).toBe(original);
    for (const ticket of [62, 63]) {
      const tree = join(projectsDir, "_agent", "sandbox", `t${ticket}`);
      const common = (await repo.must(["rev-parse", "--path-format=absolute", "--git-common-dir"], tree)).trim();
      expect(relative(realpathSync.native(common), realpathSync.native(join(path, ".git")))).toBe("");
      expect(events(ticket).some(({ event }) => event.kind === "phase" && event.detail.includes(path) && event.detail.includes(tree))).toBe(true);
    }
    expect(await repo.must(["worktree", "list"], other)).toContain(task(64).branch);
    works.receive({ type: "work.start", task: task(61, { attempt: 2 }) });
    await works.idle();
    expect(events(61, 2).some(({ event }) => event.kind === "phase" && event.detail.includes("Reusing the worktree"))).toBe(true);
    const followUp = async (folder: number, ticket: number) => {
      works.receive({ type: "work.stop", ticket: folder, save: false, remove: true });
      await works.idle();
      works.receive({ type: "work.start", task: task(ticket, {
        folder, followUp: { workspaceOf: folder, fromCommit: null, resumeOriginal: false, takeoverNote: "Continue the work" },
      }) });
      await works.idle();
    };
    await followUp(61, 66);
    expect(await repo.must(["worktree", "list"], path)).toContain(task(66).branch);
    storage.apply({});
    works.receive({ type: "work.start", task: task(65) });
    await works.idle();
    expect(await repo.must(["worktree", "list"], old)).toContain(task(65).branch);
    expect(await repo.must(["worktree", "list"], path)).toContain(task(62).branch);
    await followUp(62, 67);
    expect(await repo.must(["worktree", "list"], old)).toContain(task(67).branch);
  });

  it("reports invalid paths and refuses preparation even with a usable projects copy", async () => {
    const root = realpathSync(scratch);
    const projectsDir = join(root, "Projects");
    const old = join(projectsDir, "super-agent-sandbox");
    await git(root).must(["clone", remote, old], root);
    const storage = new MachineStorage(home, { projectsDir });
    const works = start({ storage: () => new MachineStorage(home, { projectsDir }).selection() });
    const wrong = join(root, "seed");
    await git(root).must(["remote", "set-url", "origin", "https://user:secret@github.com/Owner/Other.git"], wrong);
    let ticket = 70;
    for (const [path, problem, reason] of [
      ["relative", "not-absolute", "absolute"],
      [join(root, "missing"), "not-found", "not found"],
      [projectsDir, "not-checkout", "not a Git checkout"],
      [wrong, "wrong-origin", "origin"],
    ] as const) {
      const location = { repository, path };
      storage.apply({ repositoryLocations: [location] });
      const expected = problem === "wrong-origin" ? { ...location, problem, origin: "owner/other" } : { ...location, problem };
      expect((await storage.report()).repositoryLocations).toEqual([expected]);
      works.receive({ type: "work.start", task: task(++ticket) });
      await works.idle();
      expect(events(ticket).at(-1)?.event).toMatchObject({ kind: "failed", failure: "prepare", reason: expect.stringContaining(reason) });
    }
    expect(programs.handles).toHaveLength(0);
    expect(existsSync(join(projectsDir, "_agent"))).toBe(false);
  });

  it.each(["missing", "different"])("reuses a same-name checkout with %s origin without changing owner state", async (origin) => {
    const projects = join(realpathSync(scratch), "Projects");
    const owner = join(projects, "Super-Agent-Sandbox");
    mkdirSync(projects);
    const repo = git(projects);
    await repo.must(["clone", remote, owner], projects);
    if (origin === "missing") await repo.must(["remote", "remove", "origin"], owner);
    else await repo.must(["remote", "set-url", "origin", "https://example.com/other.git"], owner);
    await repo.must(["switch", "-c", "owner-branch"], owner);
    if (origin === "different") {
      const tree = (await repo.must(["rev-parse", "HEAD^{tree}"], owner)).trim();
      const other = (await repo.must(["commit-tree", tree, "-m", "Other remote"], owner)).trim();
      await repo.must(["update-ref", "refs/remotes/origin/main", other], owner);
    }
    writeFileSync(join(owner, "README.md"), "owner edit");
    const config = readFileSync(join(owner, ".git", "config"), "utf8");
    const status = await repo.must(["status", "--porcelain"], owner);
    const refs = await repo.must(["for-each-ref", "refs/remotes/origin", "--format=%(refname) %(objectname)"], owner);
    const works = start({ storage: () => ({ projectsDir: projects }) });
    works.receive({ type: "work.start", task: task(55) });
    await works.idle();
    const worktree = join(projects, "_agent", "Super-Agent-Sandbox", "t55");
    expect(programs.last().options.workspace).toBe(worktree);
    expect(await repo.must(["rev-parse", "HEAD"], worktree)).toBe(await repo.must(["rev-parse", "refs/remotes/superagent2/main"], owner));
    expect(events(55).some(({ event }) => "detail" in event && event.detail.includes(`Matched checkout ${owner} by folder name; origin: ${origin === "missing" ? "not configured" : "https://example.com/other.git"}`))).toBe(true);
    expect(readFileSync(join(owner, ".git", "config"), "utf8")).toBe(config);
    expect(await repo.must(["status", "--porcelain"], owner)).toBe(status);
    expect((await repo.must(["branch", "--show-current"], owner)).trim()).toBe("owner-branch");
    expect(await repo.must(["for-each-ref", "refs/remotes/origin", "--format=%(refname) %(objectname)"], owner)).toBe(refs);
  });

  it("prefers an origin match over a same-name checkout and refuses a non-checkout fallback", async () => {
    const projects = join(realpathSync(scratch), "Projects");
    const sameName = join(projects, "SUPER-AGENT-SANDBOX");
    const matching = join(projects, "other folder");
    mkdirSync(sameName, { recursive: true });
    writeFileSync(join(sameName, "keep"), "owner file");
    const repo = git(projects);
    await repo.must(["clone", remote, matching], projects);
    const works = start({ storage: () => ({ projectsDir: projects }) });
    works.receive({ type: "work.start", task: task(56) });
    await works.idle();
    expect(programs.last().options.workspace).toBe(join(projects, "_agent", "other folder", "t56"));
    await repo.must(["remote", "remove", "origin"], matching);
    works.receive({ type: "work.start", task: task(57) });
    await works.idle();
    expect(events(57).at(-1)?.event).toMatchObject({ kind: "failed", failure: "prepare", reason: expect.stringContaining("not a Git checkout") });
    expect(readFileSync(join(sameName, "keep"), "utf8")).toBe("owner file");
  });

  it("clones an absent checkout and moves a leftover directory at a worktree path aside", async () => {
    const projects = join(realpathSync(scratch), "Projects");
    const managed = join(projects, "_agent", "super-agent-sandbox");
    const occupied = join(managed, "t53");
    mkdirSync(occupied, { recursive: true });
    writeFileSync(join(occupied, "keep.txt"), "owner file");
    const logged: string[] = [];
    const works = start({ storage: () => ({ projectsDir: projects }), log: (line) => logged.push(line) });
    works.receive({ type: "work.start", task: task(53) });
    await programs.prompted(1);
    expect(programs.last().options.workspace).toBe(occupied);
    expect(readFileSync(join(occupied, "README.md"), "utf8")).toContain("sandbox");
    const aside = readdirSync(managed).filter((name) => name.startsWith("t53.leftover-"));
    expect(aside).toEqual([expect.stringMatching(/^t53\.leftover-\d{4}-\d{2}-\d{2}T\d{6}$/)]);
    expect(readFileSync(join(managed, aside[0]!, "keep.txt"), "utf8")).toBe("owner file");
    expect(logged).toContain(`Moved a leftover folder aside to ${join(managed, aside[0]!)}`);
    expect(events(53).find(({ event }) => event.kind === "phase" && event.phase === "prepared")?.event).toMatchObject({ detail: expect.stringContaining("Moved a leftover folder aside") });
    expect(readFileSync(join(projects, "super-agent-sandbox", "README.md"), "utf8")).toContain("sandbox");
  });

  it("moves aside a task folder left behind, a dead worktree pointer and a registered folder without one", async () => {
    const projects = join(realpathSync(scratch), "Projects");
    const agent = join(projects, "_agent");
    mkdirSync(join(agent, "_tasks", "t58"), { recursive: true });
    writeFileSync(join(agent, "_tasks", "t58", "notes.txt"), "earlier result");
    const dead = join(agent, "super-agent-sandbox", "t59");
    mkdirSync(dead, { recursive: true });
    writeFileSync(join(dead, ".git"), `gitdir: ${join(scratch, "gone")}\n`);
    const works = start({ storage: () => ({ projectsDir: projects }) });
    works.receive({ type: "work.task", task: writingTask(58) });
    await programs.prompted(1);
    works.receive({ type: "work.start", task: task(59) });
    await programs.changed.until(() => programs.handles.length === 2 && programs.last().prompts.length === 1);
    expect(readdirSync(join(agent, "_tasks")).some((name) => name.startsWith("t58.leftover-"))).toBe(true);
    expect(readFileSync(join(dead, "README.md"), "utf8")).toContain("sandbox");
    await works.close();
    rmSync(join(dead, ".git"));
    const restarted = start({ storage: () => ({ projectsDir: projects }) });
    restarted.receive({ type: "work.start", task: task(59, { attempt: 2 }) });
    await programs.changed.until(() => programs.handles.length === 3 && programs.last().prompts.length === 1);
    expect(programs.last().options.workspace).toBe(dead);
    expect(existsSync(join(dead, ".git"))).toBe(true);
  });

  it("leaves a folder outside the runner's area alone and says why", async () => {
    const outside = join(scratch, "elsewhere", "t53");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "keep.txt"), "owner file");
    const clone = join(scratch, "seed");
    const paths = { ...workPaths(home, repository, 53), clone, worktree: outside, shared: true as const };
    await expect(checkWorktreePath(git(clone), paths, createRemovals(home))).rejects.toThrow(/already occupied.*outside the runner's _agent folder.*delete the folder, then try again/);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("owner file");
  });

  it("leaves a directory with a checkout of its own at a worktree path alone and says what to do", async () => {
    const projects = join(realpathSync(scratch), "Projects");
    const managed = join(projects, "_agent", "super-agent-sandbox");
    const occupied = join(managed, "t53");
    mkdirSync(join(occupied, ".git"), { recursive: true });
    writeFileSync(join(occupied, "keep.txt"), "owner file");
    const works = start({ storage: () => ({ projectsDir: projects }) });
    works.receive({ type: "work.start", task: task(53) });
    await works.idle();
    expect(events(53).at(-1)?.event).toMatchObject({ kind: "failed", failure: "prepare", reason: expect.stringMatching(/already occupied.*move or delete the folder, then try again/) });
    expect(programs.handles).toHaveLength(0);
    works.receive({ type: "work.stop", ticket: 53, save: false, remove: true, reportCleanup: true });
    await works.idle();
    expect(events(53).at(-1)?.event).toMatchObject({ kind: "cleanup", state: "failed", path: occupied, reason: expect.stringContaining("already occupied") });
    expect(readFileSync(join(occupied, "keep.txt"), "utf8")).toBe("owner file");
  });
});
