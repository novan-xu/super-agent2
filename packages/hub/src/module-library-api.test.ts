import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type FlowDefinition,
  type FlowProblem,
  type ModuleLibraryState,
  type ModuleManifest,
  moduleCheckScriptPath,
  moduleFolderProblems,
  moduleNode,
  type ModulePromotion,
} from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Hub } from "./hub.js";
import type { ModuleForge } from "./module-library.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { startTestHub } from "./testing/http.js";

const library = "novan-xu/super-agent-modules";

function fakeForge() {
  const repositories = new Set<string>();
  const created: string[] = [];
  const puts: string[] = [];
  const tags: { name: string; commit: string }[] = [];
  const trees = new Map<string, { path: string; size: number }[]>();
  const texts = new Map<string, string>();
  const issues: { title: string; body: string }[] = [];
  const forge: ModuleForge = {
    repository: async (name) => repositories.has(name) ? { full_name: name, owner: { login: name.split("/")[0]! }, archived: false, pushed_at: null, default_branch: "main" } : null,
    createRepository: async (name) => {
      created.push(name);
      repositories.add(`novan-xu/${name}`);
      return { full_name: `novan-xu/${name}`, owner: { login: "novan-xu" }, archived: false, pushed_at: null, default_branch: "main" };
    },
    putFile: async (_repository, path) => { puts.push(path); },
    tags: async () => [...tags],
    tree: async (_repository, commit) => trees.get(commit) ?? [],
    fileText: async (_repository, path, commit) => texts.get(`${commit}:${path}`) ?? null,
    createIssue: async (_repository, title, body) => {
      issues.push({ title, body });
      return { number: issues.length, url: `https://github.com/${library}/issues/${issues.length}` };
    },
  };
  const publish = (id: string, version: string, digit: string, files: Record<string, string>) => {
    const commit = digit.repeat(40);
    tags.push({ name: `${id}/v${version}`, commit });
    trees.set(commit, [{ path: "README.md", size: 10 }, ...Object.entries(files).map(([path, text]) => ({ path: `modules/${id}/${path}`, size: text.length }))]);
    for (const [path, text] of Object.entries(files)) texts.set(`${commit}:modules/${id}/${path}`, text);
    return commit;
  };
  return { forge, created, puts, issues, publish };
}

const manifest = (version: string, extra: Partial<ModuleManifest> = {}): ModuleManifest => ({
  schema: 1, id: "sheet", version, title: "Spreadsheet", description: "Builds a spreadsheet from a facts JSON.",
  node: { kind: "script", script: "scripts/run.mjs" }, inputs: [{ name: "facts", kind: "json", default: {} }], outputs: [{ name: "sheet", kind: "file" }],
  parameters: [{ name: "title", kind: "string", default: "Facts" }], ...extra,
});
const moduleFiles = (value: ModuleManifest) => ({ "module.json": JSON.stringify(value), "scripts/run.mjs": "process.exitCode = 0;\n", "README.md": "# Spreadsheet\n" });

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub;
let fake: ReturnType<typeof fakeForge>;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-modules-"));
  key = await signingKey("key-1");
  clock = new TestClock();
  fake = fakeForge();
  hub = await startTestHub({ config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock, workTicker: () => () => undefined, moduleForge: () => fake.forge });
  expect(hub.localProjects.create({ slug: "rhino", name: "Rhino", path: join(dataDir, "rhino") }).ok).toBe(true);
});

afterEach(async () => {
  await hub?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const base = `http://127.0.0.1:${hub.address.port}`;
  return fetch(`${base}${path}`, {
    method,
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json", origin: base },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function state(method: "GET" | "POST", path: string, body?: unknown): Promise<ModuleLibraryState> {
  const response = await call(method, path, body);
  expect(response.status).toBe(200);
  return ((await response.json()) as { library: ModuleLibraryState }).library;
}

function flowWith(commit: string, version = "1.0.0"): FlowDefinition {
  return {
    title: "Rooms",
    graph: {
      nodes: [
        { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } },
        moduleNode({ library, id: "sheet", version, commit }, manifest(version), "table"),
      ],
      edges: [],
    },
  };
}

describe("the module library", () => {
  it("creates the library with its check on first use, and lists only valid published versions, newest first", async () => {
    expect(await state("GET", "/api/modules")).toEqual({ library: null, suggested: library, modules: [], problems: [], refreshedAt: null });
    expect((await call("POST", "/api/modules/refresh", {})).status).toBe(409);
    const enabled = await state("POST", "/api/modules/library", { library });
    expect(fake.created).toEqual(["super-agent-modules"]);
    expect(fake.puts).toEqual(["README.md", moduleCheckScriptPath, ".superagent2/check.json", "modules/.gitkeep"]);
    expect(enabled).toMatchObject({ library, modules: [], problems: [] });

    fake.publish("sheet", "1.0.0", "a", moduleFiles(manifest("1.0.0")));
    fake.publish("sheet", "1.1.0", "b", moduleFiles(manifest("1.1.0")));
    fake.publish("broken", "1.0.0", "c", { "module.json": "{" });
    fake.publish("sheet", "2.0.0", "d", moduleFiles(manifest("1.9.0")));
    const refreshed = await state("POST", "/api/modules/refresh", {});
    expect(refreshed.modules.map((item) => [item.id, item.versions.map((version) => version.version)])).toEqual([["sheet", ["1.1.0", "1.0.0"]]]);
    expect(refreshed.problems).toEqual([
      "broken/v1.0.0: broken/module.json: not valid JSON",
      "sheet/v2.0.0: sheet/module.json: the version 1.9.0 differs from the tag",
    ]);
    expect(fake.created).toHaveLength(1);
    expect(await state("POST", "/api/modules/library", { library })).toMatchObject({ library });
    expect(fake.created).toHaveLength(1);
  });

  it("runs a flow with its pinned version, and a newer version changes nothing until the owner upgrades", async () => {
    await state("POST", "/api/modules/library", { library });
    const first = fake.publish("sheet", "1.0.0", "a", moduleFiles(manifest("1.0.0")));
    await state("POST", "/api/modules/refresh", {});

    const unknown = hub.flows.create("local:rhino", flowWith("e".repeat(40)));
    const refused = await call("POST", `/api/flows/${unknown.id}/revisions/1/confirm`, {});
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { problems: FlowProblem[] }).problems).toEqual([expect.objectContaining({ rule: "module", node: "table" })]);

    const flow = hub.flows.create("local:rhino", flowWith(first));
    expect((await call("POST", `/api/flows/${flow.id}/revisions/1/confirm`, {})).status).toBe(200);
    const run = hub.flowRuns.start(flow.id, {});
    expect(hub.flowRuns.plan(run.id)?.modules).toEqual([expect.objectContaining({ id: "sheet", version: "1.0.0", commit: first, files: moduleFiles(manifest("1.0.0")) })]);

    fake.publish("sheet", "1.1.0", "b", moduleFiles(manifest("1.1.0", { outputs: [{ name: "sheet", kind: "file" }, { name: "log", kind: "text" }] })));
    const later = await state("POST", "/api/modules/refresh", {});
    expect(later.modules[0]?.versions.map((version) => version.version)).toEqual(["1.1.0", "1.0.0"]);
    expect(hub.flows.get(flow.id)).toMatchObject({ latestRevision: 1, confirmedRevision: 1 });
    expect(hub.flows.confirmed(flow.id)?.definition.graph.nodes[1]).toMatchObject({ module: { version: "1.0.0", commit: first } });
    expect((await call("POST", `/api/tickets/${run.id}/stop`, {})).status).toBe(202);
    const again = hub.flowRuns.start(flow.id, {});
    expect(hub.flowRuns.plan(again.id)?.modules.map((item) => item.version)).toEqual(["1.0.0"]);
  });

  it("promotes a saved step by filing an issue in the library with a valid draft module", async () => {
    expect((await call("POST", "/api/modules/promote", { flow: "00000000-0000-4000-8000-000000000001", node: "x" })).status).toBe(409);
    await state("POST", "/api/modules/library", { library });
    const flow = hub.flows.create("local:rhino", {
      title: "Letters",
      graph: {
        nodes: [
          { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } },
          { id: "entry", kind: "agent", title: "Log entry", prompt: "Write the log entry.", inputs: [], outputs: [{ name: "entry", kind: "text" }] },
        ],
        edges: [],
      },
    });
    expect((await call("POST", "/api/modules/promote", { flow: flow.id, node: "start" })).status).toBe(422);
    const response = await call("POST", "/api/modules/promote", { flow: flow.id, node: "entry" });
    expect(response.status).toBe(201);
    const promotion = ((await response.json()) as { promotion: ModulePromotion }).promotion;
    expect(promotion).toMatchObject({ flow: flow.id, node: "entry", library, id: "log-entry", version: "0.1.0", issue: 1 });
    expect(fake.issues[0]?.title).toBe("Add the module log-entry 0.1.0");
    const blocks = [...fake.issues[0]!.body.matchAll(/### `modules\/log-entry\/([^`]+)`\n\n(`{3,})[a-z]*\n([\s\S]*?)\n\2\n/g)];
    const files = Object.fromEntries(blocks.map((match) => [match[1]!, `${match[3]!}\n`]));
    expect(Object.keys(files).sort()).toEqual(["README.md", "module.json", "prompt.md"]);
    expect(moduleFolderProblems("log-entry", files)).toEqual([]);
    const listed = await call("GET", `/api/modules/promotions?flow=${flow.id}`);
    expect(((await listed.json()) as { promotions: ModulePromotion[] }).promotions).toEqual([promotion]);
  });
});
