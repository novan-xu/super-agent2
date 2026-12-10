import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative } from "node:path";

if (process.argv[2] !== "--emit") {
  const filter = ["--filter-prod", "@super-agent2/runner..."];
  const options = { stdio: "inherit", env: { ...process.env, CI: "true" } };
  execFileSync("pnpm", [...filter, "install", "--prod", "--frozen-lockfile"], options);
  execFileSync("pnpm", [...filter, "exec", process.execPath, fileURLToPath(import.meta.url), "--emit"], options);
  process.exit(0);
}

for (const source of globSync("src/**/*.ts", { exclude: ["**/*.test.ts", "**/*.d.ts"] })) {
  const output = join("dist", relative("src", source).replace(/\.ts$/, ".js"));
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, stripTypeScriptTypes(readFileSync(source, "utf8"), { mode: "transform" }));
}
