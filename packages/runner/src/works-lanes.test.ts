import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { workPaths } from "./workplace.js";
import { repository, scratch, home, programs, git, start, task, ended, events, finishTurn, handBack } from "./testing/works.js";

it("includes both an already running batch and a later default branch merge after moving a leftover folder aside", async () => {
  const seed = join(scratch, "seed");
  const integrationBranch = "batch/ongoing";
  const repo = git(seed);
  await repo.must(["switch", "-c", integrationBranch], seed);
  writeFileSync(join(seed, "README.md"), "integration\n");
  await repo.must(["commit", "-am", "Integrate another lane"], seed);
  await repo.must(["push", "origin", integrationBranch], seed);
  await repo.must(["switch", "main"], seed);
  writeFileSync(join(seed, "dependency.txt"), "available");
  await repo.must(["add", "dependency.txt"], seed);
  await repo.must(["commit", "-m", "Close the preceding batch"], seed);
  await repo.must(["push", "origin", "main"], seed);
  const projectsDir = join(scratch, "Projects");
  const occupied = join(projectsDir, "_agent", "super-agent-sandbox", "t6");
  mkdirSync(occupied, { recursive: true });
  writeFileSync(join(occupied, "keep.txt"), "earlier work");
  start({ storage: () => ({ projectsDir }) }).receive({ type: "work.start", task: task(6, { integrationBranch, mergeDefault: true }) });
  const handle = await programs.prompted(1);
  expect(events(6).find(({ event }) => event.kind === "phase" && event.phase === "prepared")?.event).toMatchObject({
    detail: expect.stringContaining("Moved a leftover folder aside"),
  });
  expect(handle.settings.environment.SUPERAGENT2_CHECK_BASE).toBe(`refs/remotes/origin/${integrationBranch}`);
  expect(handle.prompts[0]).toContain("both the default branch and the integration branch");
  const cwd = handle.options.workspace;
  expect(readFileSync(join(cwd, "README.md"), "utf8").trim()).toBe("integration");
  expect(readFileSync(join(cwd, "dependency.txt"), "utf8")).toBe("available");
  await repo.must(["merge-base", "--is-ancestor", "origin/main", "HEAD"], cwd);
  await repo.must(["merge-base", "--is-ancestor", `origin/${integrationBranch}`, "HEAD"], cwd);
});

it("checks out the batch head, resumes after restart and resolves overlapping edits before handing back a quick-checked lane", async () => {
  const seed = join(scratch, "seed");
  const integrationBranch = "batch/example";
  const repo = git(seed);
  await repo.must(["switch", "-c", integrationBranch], seed);
  writeFileSync(join(seed, "README.md"), "integration\n");
  await repo.must(["commit", "-am", "Prepare integration"], seed);
  await repo.must(["push", "origin", integrationBranch], seed);
  const first = start();
  const launch = { type: "work.start", task: task(6, { integrationBranch, hubVerifies: true }) } as const;
  first.receive(launch);
  const handle = await programs.prompted(1);
  expect(handle.prompts[0]).toContain("Integration branch: batch/example");
  expect(handle.prompts[0]).not.toContain("gh pr create");
  expect(handle.prompts[0]).toContain('"check": "quick"');
  expect(handle.prompts[0]).not.toContain("fullCheck");
  expect(handle.settings.environment).toMatchObject({ SUPERAGENT2_HUB_VERIFIES: "1", SUPERAGENT2_BATCH_LANE: "1", SUPERAGENT2_CHECK_BASE: `refs/remotes/origin/${integrationBranch}` });
  const cwd = handle.options.workspace;
  const readme = join(cwd, "README.md");
  expect(readFileSync(readme, "utf8").replaceAll("\r", "")).toEqual("integration\n");
  writeFileSync(readme, "second lane\n");
  await repo.must(["commit", "-am", "Second lane"], cwd);
  handle.emit({ type: "session", session: "lane-session" });
  await finishTurn(first, handle);
  await first.close();

  writeFileSync(join(seed, "README.md"), "first lane\n");
  await repo.must(["commit", "-am", "First lane"], seed);
  await repo.must(["push", "origin", integrationBranch], seed);
  const restarted = start();
  const note = `Merge the latest ${integrationBranch} into your branch.`;
  restarted.receive({ ...launch, task: { ...launch.task, note } });
  const resumed = await programs.prompted(1);
  expect(resumed.prompts[0]).toContain(note);
  expect(resumed.prompts[0]).toContain("run the quick check again");
  expect(resumed.prompts[0]).not.toMatch(/repeat the full check|full local check/);
  const merge = await repo.run(["merge", `origin/${integrationBranch}`], cwd);
  expect(merge.code).toBe(1);
  expect(readFileSync(readme, "utf8")).toContain("<<<<<<<");
  writeFileSync(readme, "first lane\nsecond lane\n");
  await repo.must(["commit", "-am", "Keep both edits"], cwd);
  await repo.must(["push", "origin", "HEAD"], cwd);
  const head = (await repo.must(["rev-parse", "HEAD"], cwd)).trim();
  const give = (sha: string, checked: object) => writeFileSync(workPaths(home, repository, 6).handback, JSON.stringify({
    outcome: "lane", head: sha, ...checked, summary: { en: "Both edits", zh: "保留两处改动" },
  }));
  give(head, {});
  await finishTurn(restarted, resumed);
  expect(resumed.prompts.at(-1)).toContain('check: "quick"');
  give(head, { fullCheck: true });
  await finishTurn(restarted, resumed);
  expect(resumed.prompts.at(-1)).toContain('check: "quick"');
  give("a".repeat(40), { check: "quick" });
  await finishTurn(restarted, resumed);
  expect(resumed.prompts.at(-1)).toContain("exact checked HEAD");
  give(head, { check: "quick" });
  await finishTurn(restarted, resumed);
  expect(await ended(6)).toMatchObject({ kind: "lane", head });
  await repo.must(["fetch", "origin", launch.task.branch], seed);
  await repo.must(["merge", "--ff-only", "FETCH_HEAD"], seed);
  expect(readFileSync(join(seed, "README.md"), "utf8").replaceAll("\r", "")).toBe("first lane\nsecond lane\n");
});

it("resumes a lane session with a full closing brief and requires the same combined PR", async () => {
  const branch = "batch/close";
  const seed = join(scratch, "seed");
  const repo = git(seed);
  await repo.must(["push", "origin", `HEAD:refs/heads/${branch}`], seed);
  const runner = start();
  runner.receive({ type: "work.start", task: task(7, {
    branch, batchClose: { pullRequest: 55 }, session: "lane-session", hubVerifies: true, note: "Fix the parser",
  }) });
  const handle = await programs.prompted(1);
  const prompt = handle.prompts[0];
  expect(prompt).toContain("merge the latest default branch main");
  expect(prompt).toContain("same pull request #55");
  expect(prompt).toContain("full local check");
  expect(prompt).toContain("Fix the parser");
  expect(prompt).toContain("390 × 844");
  expect(prompt).toContain(handle.options.workspace);
  expect(handle.settings.environment.SUPERAGENT2_HUB_VERIFIES).toBeUndefined();
  expect(handle.settings.environment.SUPERAGENT2_CHECK_BASE).toBeUndefined();
  expect(handle.settings.environment.SUPERAGENT2_BATCH_LANE).toBeUndefined();
  handBack(7, 56, [11, 12], branch);
  await finishTurn(runner, handle);
  expect(handle.prompts.at(-1)).toContain("batch pull request #55");
  handBack(7, 55, [11], branch);
  await finishTurn(runner, handle);
  expect(handle.prompts.at(-1)).toContain("does not close #12");
  handBack(7, 55, [11, 12], branch);
  await finishTurn(runner, handle);
  expect(await ended(7)).toMatchObject({ kind: "finished", pullRequest: 55, closes: [11, 12] });
});
