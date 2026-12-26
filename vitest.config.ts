import react from "@vitejs/plugin-react";
import { defaultClientConditions, defaultServerConditions } from "vite";
import { configDefaults, defineConfig } from "vitest/config";

const limit = Number(process.env["SUPERAGENT2_MAX_TEST_WORKERS"]);
const workers = Number.isInteger(limit) && limit > 0 ? { maxWorkers: limit, minWorkers: 1 } : {};

const conditions = { client: ["source", ...defaultClientConditions], server: ["source", ...defaultServerConditions] };

export default defineConfig({
  resolve: { conditions: conditions.client },
  ssr: { resolve: { conditions: conditions.server } },
  test: {
    ...workers,
    testTimeout: 0,
    hookTimeout: 0,
    projects: [
      { extends: true, test: { name: "check", root: "tools/check" } },
      { extends: true, test: { name: "catalog", root: "packages/catalog" } },
      { extends: true, test: { name: "protocol", root: "packages/protocol" } },
      { extends: true, test: { name: "routing", root: "packages/routing" } },
      { extends: true, test: { name: "hub", root: "packages/hub" } },
      { extends: true, test: { name: "programs", root: "packages/programs" } },
      { extends: true, test: { name: "brain", root: "packages/brain" } },
      { extends: true, test: { name: "runner", root: "packages/runner" } },
      { extends: true, test: { name: "local", root: "packages/local" } },
      { extends: true, plugins: [react()], test: { name: "web", root: "packages/web", exclude: [...configDefaults.exclude, "**/*.dom.test.tsx"], css: { include: [/file-viewer.css/] } } },
      { extends: true, plugins: [react()], test: { name: "web-dom", root: "packages/web", include: ["**/*.dom.test.tsx"], environment: "happy-dom" } },
      { extends: true, test: { name: "markup-text", root: "tools/markup-text" } },
      { extends: true, test: { name: "sentence-lines", root: "tools/sentence-lines" } },
      { extends: true, test: { name: "zero-comment", root: "tools/zero-comment" } },
      { extends: true, test: { name: "route-eval", root: "tools/route-eval" } },
    ],
  },
});
