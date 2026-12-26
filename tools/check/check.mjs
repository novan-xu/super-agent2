import { execFileSync, execSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import picomatch from "picomatch";

const staticChecks = ["comments", "markup", "sentences"];
const fullSuite = ["typecheck", "test", "build", "test:local", ...staticChecks, "layout"];
const needsBuild = ["test:local", ...staticChecks, "layout"];
const results = [];

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function checkPlan(root, signal, args) {
  if (signal !== "1" || args.includes("--full")) return { steps: fullSuite };
  let base;
  for (const ref of ["refs/remotes/superagent2/HEAD", "refs/remotes/origin/HEAD", "refs/heads/main"]) {
    try {
      base = git(root, "merge-base", ref, "HEAD").trim();
      break;
    } catch {
      continue;
    }
  }
  const tracked = base
    ? git(root, "diff", "--cached", "--name-only", "--no-renames", "-z", base, "--")
    : git(root, "ls-files", "--cached", "-z");
  const working = git(root, "ls-files", "--others", "--modified", "--exclude-standard", "-z");
  const changed = (tracked + working).split("\0").filter(Boolean);
  const config = JSON.parse(readFileSync(join(root, ".superagent2", "ui.json"), "utf8"));
  const matchesUi = picomatch(config.paths, { dot: true, nonegate: true, windows: false });
  const ui = changed.some((file) => matchesUi(file));
  const steps = ["typecheck", base ? "affected-tests" : "test", ui ? "build" : "build-static-tools", ...staticChecks];
  if (ui) steps.push("layout");
  return { steps, base, quick: true };
}

if (import.meta.main ?? (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
  const plan = checkPlan(process.cwd(), process.env.SUPERAGENT2_HUB_VERIFIES, process.argv.slice(2));
  if (plan.quick) console.log("Quick check: the hub runs the full check on the pull request head.");
  for (const step of plan.steps) {
    const blocker = results.find(({ blocks }) => blocks.includes(step));
    if (blocker) {
      results.push({ step, outcome: `not run: ${blocker.reason}`, blocks: [] });
      continue;
    }
    try {
      if (step === "affected-tests") {
        execFileSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--changed", plan.base, "--passWithNoTests"], { stdio: "inherit" });
      } else if (step === "build-static-tools") {
        execSync("pnpm --filter @super-agent2/sentence-lines... --filter @super-agent2/markup-text build", { stdio: "inherit" });
      } else {
        execSync(`pnpm ${step}`, { stdio: "inherit" });
      }
      results.push({ step, outcome: "passed", blocks: [] });
    } catch (error) {
      console.error(error.message);
      const stopped = Boolean(error.signal) || error.status >= 128;
      results.push({
        step,
        outcome: "failed",
        blocks: stopped ? plan.steps : step.startsWith("build") ? needsBuild : [],
        reason: stopped ? `the check was stopped during ${step}` : `${step} failed`,
      });
    }
  }
  console.log(["Check summary:", ...results.map(({ step, outcome }) => `  ${step}: ${outcome}`)].join("\n"));
  if (results.some(({ outcome }) => outcome !== "passed")) process.exitCode = 1;
}
