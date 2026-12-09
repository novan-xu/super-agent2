import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const problems = [];
const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    problems.push(`${path}: not valid JSON`);
    return undefined;
  }
};
const walk = (folder) => existsSync(folder)
  ? readdirSync(folder, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(folder, entry.name)) : [join(folder, entry.name)])
  : [];
const project = readJson(".superagent2/project.json") ?? {};
const workstreams = Array.isArray(project.workstreams) ? project.workstreams.filter((workstream) => typeof workstream?.path === "string") : [];
const projectPaths = ["AGENTS.md","docs/status.md","docs/decisions.md","inputs","shared",".superagent2/project.json",".superagent2/check.json"];
const workstreamPaths = ["docs/status.md","docs/decisions.md","docs/method.md","docs/log.md","inputs","config","tools","runs","deliverables","archive"];
const required = [...projectPaths, ...workstreams.flatMap((workstream) => workstreamPaths.map((path) => `${workstream.path}/${path}`))];
for (const path of required) if (!existsSync(path)) problems.push(`${path}: missing`);
for (const path of walk(".superagent2").filter((file) => file.endsWith(".json"))) readJson(path);
const declared = ["shared", ...workstreams.map((workstream) => join(workstream.path, "config"))];
for (const path of declared.flatMap(walk).filter((file) => file.endsWith(".json") && !file.endsWith(".schema.json"))) {
  readJson(path);
  const schema = path.replace(/\.json$/, ".schema.json");
  if (!existsSync(schema)) problems.push(`${path}: no schema at ${schema}`);
}
for (const workstream of workstreams) {
  const runs = join(workstream.path, "runs");
  const folders = existsSync(runs) ? readdirSync(runs, { withFileTypes: true }).filter((entry) => entry.isDirectory()) : [];
  for (const run of folders) {
    const record = join(runs, run.name, "run.json");
    if (existsSync(record)) readJson(record);
    else problems.push(`${join(runs, run.name)}: no run.json`);
  }
}
for (const problem of problems) console.error(problem);
if (problems.length === 0) console.log("The project structure is complete.");
process.exitCode = problems.length === 0 ? 0 : 1;
