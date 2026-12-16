import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { workPaths } from "./workplace.js";
import { repository, scratch, home, programs, git, start, task, ended, finishTurn, handBack } from "./testing/works.js";

it("checks out the batch head, resumes after restart and resolves overlapping edits before handing back a checked lane", async () => {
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
  expect(handle.settings.environment.SUPERAGENT2_HUB_VERIFIES).toBeUndefined();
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
  restarted.receive(launch);
  const resumed = await programs.prompted(1);
  expect(resumed.prompts[0]).toContain("batch/example");
  const merge = await repo.run(["merge", `origin/${integrationBranch}`], cwd);
  expect(merge.code).toBe(1);
  expect(readFileSync(readme, "utf8")).toContain("<<<<<<<");
  writeFileSync(readme, "first lane\nsecond lane\n");
  await repo.must(["commit", "-am", "Keep both edits"], cwd);
  await repo.must(["push", "origin", "HEAD"], cwd);
  const head = (await repo.must(["rev-parse", "HEAD"], cwd)).trim();
  const give = (sha: string, fullCheck: boolean) => writeFileSync(workPaths(home, repository, 6).handback, JSON.stringify({
    outcome: "lane", head: sha, fullCheck, summary: { en: "Both edits", zh: "保留两处改动" },
  }));
  give(head, false);
  await finishTurn(restarted, resumed);
  expect(resumed.prompts.at(-1)).toContain("fullCheck");
  give("a".repeat(40), true);
  await finishTurn(restarted, resumed);
  expect(resumed.prompts.at(-1)).toContain("exact checked HEAD");
  give(head, true);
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
