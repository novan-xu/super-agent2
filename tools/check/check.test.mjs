import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkPlan } from "./check.mjs";

let root;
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
  const full = ["typecheck", "test", "build", "test:local", "comments", "markup", "sentences", "layout"];
  for (const [signal, args] of [[undefined, []], ["0", []], ["1", ["--full"]]]) {
    expect(checkPlan(root, signal, args).steps).toEqual(full);
  }
  expect(checkPlan(root, "1", [])).toEqual({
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
  const plan = checkPlan(root, "1", [], "refs/heads/integration");
  expect(plan.base).toBe(git("rev-parse", "integration"));
  expect(plan.steps).not.toContain("layout");
  expect(checkPlan(root, "1", [], "refs/heads/missing").base).toBe(git("rev-parse", "main"));
});

it("includes layout for untracked UI files and for a committed rename out of the UI", () => {
  writeFileSync(join(root, "ui/.added"), "");
  expect(checkPlan(root, "1", []).steps).toContain("layout");
  rmSync(join(root, "ui/.added"));
  renameSync(join(root, "ui/old"), join(root, "outside"));
  git("add", "-A");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "Move");
  expect(checkPlan(root, "1", []).steps).toEqual(["typecheck", "affected-tests", "build", "comments", "markup", "sentences", "layout"]);
});

it("includes staged UI edits even when the worktree contains the original bytes", () => {
  writeFileSync(join(root, "ui/old"), "staged");
  git("add", "ui/old");
  writeFileSync(join(root, "ui/old"), "");
  expect(checkPlan(root, "1", []).steps).toContain("layout");
});

it("checks all tracked paths in quick mode when the default branch is unavailable", () => {
  git("branch", "-D", "main");
  expect(checkPlan(root, "1", [])).toEqual({
    quick: true,
    base: undefined,
    steps: ["typecheck", "test", "build", "comments", "markup", "sentences", "layout"],
  });
});
