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

const laneRefusal = "Refused: the full check belongs to the batch's closing ticket; in a lane run `pnpm check`, which is the quick mode.";

export function checkPlan(root, environment, args) {
  const lane = environment.SUPERAGENT2_BATCH_LANE === "1";
  if (lane && args.includes("--full")) return { refused: laneRefusal, steps: [] };
  if (!lane && (environment.SUPERAGENT2_HUB_VERIFIES !== "1" || args.includes("--full"))) return { steps: fullSuite };
  const laneBase = environment.SUPERAGENT2_CHECK_BASE;
  let base;
  const refs = ["refs/remotes/superagent2/HEAD", "refs/remotes/origin/HEAD", "refs/heads/main"];
  for (const ref of laneBase ? [laneBase, ...refs] : refs) {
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
  const plan = checkPlan(process.cwd(), process.env, process.argv.slice(2));
  if (plan.refused) {
    console.error(plan.refused);
    process.exit(1);
  }
  if (plan.quick) console.log("Quick check: the full check runs later, on the head that is merged.");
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
