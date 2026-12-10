import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { globSync } from "node:fs";

if (process.argv[2] !== "--emit") {
  const filter = ["--filter-prod", "@super-agent2/runner..."];
  const options = { stdio: "inherit", env: { ...process.env, CI: "true" } };
  execFileSync("pnpm", [...filter, "install", "--prod", "--frozen-lockfile"], options);
  execFileSync("pnpm", [...filter, "exec", process.execPath, fileURLToPath(import.meta.url), "--emit"], options);
  process.exit(0);
}

const sources = globSync("src/**/*.ts", { exclude: ["**/*.test.ts", "**/*.d.ts", "**/testing/**"] });
execFileSync("esbuild", [...sources, "--outbase=src", "--outdir=dist", "--format=esm", "--platform=node", "--target=node24", "--log-level=warning"], { stdio: "inherit" });
