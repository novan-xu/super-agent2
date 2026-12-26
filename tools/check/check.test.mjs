import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkPlan } from "./check.mjs";

let root;
const quick = { SUPERAGENT2_HUB_VERIFIES: "1" };
const full = ["typecheck", "test", "build", "test:local", "comments", "markup", "sentences", "layout"];
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "check-modes-"));
  git("init", "--quiet", "--template=", "--initial-branch=main");
  mkdirSync(join(root, ".superagent2"));
  mkdirSync(join(root, "ui"));
  writeFileSync(join(root, ".superagent2/ui.json"), JSON.stringify({ paths: ["ui/**"] }));
  writeFileSync(join(root, "ui/old"), "");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "Base");
  git("switch", "-qc", "work");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it("requires an explicit hub signal and lets the full flag override it", () => {
  for (const [signal, args] of [[undefined, []], ["0", []], ["1", ["--full"]]]) {
    expect(checkPlan(root, { SUPERAGENT2_HUB_VERIFIES: signal }, args).steps).toEqual(full);
  }
  expect(checkPlan(root, quick, [])).toEqual({
    quick: true,
    base: git("rev-parse", "main"),
    steps: ["typecheck", "affected-tests", "build-static-tools", "comments", "markup", "sentences"],
  });
});

it("measures a lane against its integration branch and falls back to the default branch", () => {
  git("switch", "-qc", "integration");
  writeFileSync(join(root, "ui/other-lane"), "");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "Other lane");
  git("switch", "-qc", "lane");
  writeFileSync(join(root, "own"), "");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "Own lane");
  const plan = checkPlan(root, { ...quick, SUPERAGENT2_CHECK_BASE: "refs/heads/integration" }, []);
  expect(plan.base).toBe(git("rev-parse", "integration"));
  expect(plan.steps).not.toContain("layout");
  expect(checkPlan(root, { ...quick, SUPERAGENT2_CHECK_BASE: "refs/heads/missing" }, []).base).toBe(git("rev-parse", "main"));
});

it("never starts the full suite in a lane session, and still runs it for the closing session", () => {
  const lane = { ...process.env, SUPERAGENT2_BATCH_LANE: "1", SUPERAGENT2_HUB_VERIFIES: "1" };
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./check.mjs", import.meta.url)), "--full"], { cwd: root, env: lane, encoding: "utf8" });
  expect(run.status).toBe(1);
  expect(run.stdout).toBe("");
  expect(run.stderr.trim()).toMatch(/^Refused: the full check belongs to the batch's closing ticket.*`pnpm check`.*$/);
  expect(checkPlan(root, { SUPERAGENT2_BATCH_LANE: "1" }, []).quick).toBe(true);
  expect(checkPlan(root, {}, ["--full"]).steps).toEqual(full);
  expect(checkPlan(root, {}, []).steps).toEqual(full);
});

it("includes layout for untracked UI files and for a committed rename out of the UI", () => {
  writeFileSync(join(root, "ui/.added"), "");
  expect(checkPlan(root, quick, []).steps).toContain("layout");
  rmSync(join(root, "ui/.added"));
  renameSync(join(root, "ui/old"), join(root, "outside"));
  git("add", "-A");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "Move");
  expect(checkPlan(root, quick, []).steps).toEqual(["typecheck", "affected-tests", "build", "comments", "markup", "sentences", "layout"]);
});

it("includes staged UI edits even when the worktree contains the original bytes", () => {
  writeFileSync(join(root, "ui/old"), "staged");
  git("add", "ui/old");
  writeFileSync(join(root, "ui/old"), "");
  expect(checkPlan(root, quick, []).steps).toContain("layout");
});

it("checks all tracked paths in quick mode when the default branch is unavailable", () => {
  git("branch", "-D", "main");
  expect(checkPlan(root, quick, [])).toEqual({
    quick: true,
    base: undefined,
    steps: ["typecheck", "test", "build", "comments", "markup", "sentences", "layout"],
  });
});

it("runs independent steps after a failure, skips what needs a failed build and stops at a killed step", () => {
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "pnpm.mjs"), "process.exit(JSON.parse(process.env.STEP_STATUS)[process.argv[2]] ?? 0);\n");
  writeFileSync(join(bin, "pnpm"), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/pnpm.mjs" "$@"\n`, { mode: 0o755 });
  writeFileSync(join(bin, "pnpm.cmd"), `@"${process.execPath}" "%~dp0pnpm.mjs" %*\r\n`);
  const check = (statuses) => spawnSync(process.execPath, [fileURLToPath(new URL("./check.mjs", import.meta.url))], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: [bin, process.env.PATH].join(process.platform === "win32" ? ";" : ":"),
      SUPERAGENT2_BATCH_LANE: "",
      SUPERAGENT2_HUB_VERIFIES: "",
      STEP_STATUS: JSON.stringify(statuses),
    },
  });
  const summary = (...lines) => ["Check summary:", ...lines.map((line) => `  ${line}`), ""].join("\n");

  const failed = check({ typecheck: 2, build: 1 });
  expect(failed.status).toBe(1);
  expect(failed.stdout).toBe(summary("typecheck: failed", "test: passed", "build: failed", "test:local: not run: build failed", "comments: not run: build failed", "markup: not run: build failed", "sentences: not run: build failed", "layout: not run: build failed"));

  const killed = check({ test: 130 });
  expect(killed.status).toBe(1);
  expect(killed.stdout).toBe(summary("typecheck: passed", "test: failed", ...["build", "test:local", "comments", "markup", "sentences", "layout"].map((step) => `${step}: not run: the check was stopped during test`)));

  const passed = check({});
  expect(passed.status).toBe(0);
  expect(passed.stdout).not.toContain("failed");
});
