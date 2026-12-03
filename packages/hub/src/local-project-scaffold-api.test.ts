import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ChangeLocalProject, type HubToRunner, type LocalProject, type LocalProjectReach, type MachineReport, type ProjectChangeResult, protocolVersion, type ScaffoldLocalProject, type ScaffoldResult } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Hub } from "./hub.js";
import type { RunnerLink } from "./runners.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { startTestHub } from "./testing/http.js";

const path = "V:\\Engineering\\Rhino flows";
const commit = "0123456789abcdef0123456789abcdef01234567";

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-local-scaffold-"));
  key = await signingKey("key-1");
  clock = new TestClock();
  hub = await startTestHub({ config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock, workTicker: () => () => undefined });
});

afterEach(async () => {
  await hub?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function request(route: string, method = "GET", body?: unknown): Promise<Response> {
  const base = `http://127.0.0.1:${hub.address.port}`;
  return fetch(`${base}/api/local-projects${route}`, {
    method,
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), ...(body === undefined ? {} : { "content-type": "application/json", origin: base }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function connect(name: string, answer: ((request: ScaffoldLocalProject) => ScaffoldResult | undefined) | null, reaches: LocalProjectReach[] = []) {
  hub.machines.add({ name, accessClientId: `${name}.access` });
  const machine = hub.machines.get(name);
  if (machine === undefined) throw new Error("The test machine was not stored");
  const asked: ScaffoldLocalProject[] = [];
  let link: RunnerLink | undefined;
  const send = (message: HubToRunner) => {
    if (message.type !== "projects.scaffold") return;
    asked.push(message);
    const result = answer?.(message);
    if (result !== undefined) queueMicrotask(() => link?.receive({ type: "projects.scaffold.reply", id: message.id, result }));
  };
  link = hub.runners.attach(machine, { send, close: () => undefined });
  const report: MachineReport = {
    hostname: name, platform: "win32", release: "1", arch: "x64", user: "owner", slots: { total: 1, free: 1 }, programs: [], allowances: [],
    localProjects: reaches, ...(answer === null ? {} : { localProjectScaffold: true as const }),
  };
  link.receive({ type: "hello", protocol: protocolVersion, machine: report, works: [] });
  return { link, asked };
}

describe("local project scaffolding through the API", () => {
  it("creates the project after a machine scaffolds its folder", async () => {
    const pc = connect("pc", () => ({ state: "created", commit }));
    const response = await request("", "POST", { name: "Rhino flows", path, scaffold: true });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { project: LocalProject; scaffold: { machine: string; state: string; commit: string } };
    expect(body.project).toMatchObject({ id: "local:rhino-flows", path, active: true });
    expect(body.scaffold).toEqual({ machine: "pc", state: "created", commit });
    expect(pc.asked.map((asked) => asked.project)).toEqual([{ id: "local:rhino-flows", name: "Rhino flows", path }]);
  });

  it("refuses a non-empty folder and registers nothing", async () => {
    connect("pc", () => ({ state: "refused", reason: "V:\\Engineering\\Rhino flows is not empty." }));
    const response = await request("", "POST", { name: "Rhino flows", path, scaffold: true });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "refused", reason: "V:\\Engineering\\Rhino flows is not empty.", machine: "pc" });
    expect(hub.localProjects.list(true)).toEqual([]);
  });

  it("tries the next machine when one cannot reach the path, preferring one that reports it reachable", async () => {
    const mac = connect("mac", (asked) => asked.project.path === path ? { state: "unavailable", reason: "not absolute" } : { state: "created", commit });
    const pc = connect("pc", () => ({ state: "created", commit }), [{ id: "local:rhino-flows", path, reachable: true }]);
    const laptop = connect("laptop", () => ({ state: "unavailable", reason: "parent missing" }));
    const response = await request("", "POST", { name: "Rhino flows", path, scaffold: true });
    expect(response.status).toBe(201);
    expect(pc.asked).toHaveLength(1);
    expect(mac.asked).toHaveLength(0);
    expect(laptop.asked).toHaveLength(0);
    pc.link.closed();
    const second = await request("", "POST", { name: "Second", path: "W:\\Second", scaffold: true });
    expect(second.status).toBe(201);
    expect(laptop.asked).toHaveLength(1);
    expect(mac.asked).toHaveLength(1);
    expect(((await second.json()) as { scaffold: { machine: string } }).scaffold.machine).toBe("mac");
  });

  it("answers unavailable when no allowed machine can scaffold", async () => {
    const old = connect("old", null);
    const pc = connect("pc", () => ({ state: "created", commit }));
    const response = await request("", "POST", { name: "Rhino flows", path, machines: ["old"], scaffold: true });
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: string }).error).toBe("unavailable");
    expect(old.asked).toEqual([]);
    expect(pc.asked).toEqual([]);
    expect(hub.localProjects.list(true)).toEqual([]);
  });

  it("scaffolds an already registered project and accepts a folder that already declares it", async () => {
    connect("pc", () => ({ state: "existing" }));
    const created = await request("", "POST", { name: "Rhino flows", path });
    const project = ((await created.json()) as { project: LocalProject }).project;
    const response = await request(`/${project.id}/scaffold`, "POST", {});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ project: { id: project.id }, scaffold: { machine: "pc", state: "existing" } });
    expect((await request("/local:missing/scaffold", "POST", {})).status).toBe(404);
  });

  it("gives up on a machine that leaves before answering", async () => {
    const pc = connect("pc", () => undefined);
    const pending = request("", "POST", { name: "Rhino flows", path, scaffold: true });
    while (pc.asked.length === 0) await new Promise((resolve) => setImmediate(resolve));
    pc.link.closed();
    const response = await pending;
    expect(response.status).toBe(503);
    expect(((await response.json()) as { reason: string }).reason).toContain("pc did not answer");
  });

  it("scaffolds the workstreams named at creation", async () => {
    const pc = connect("pc", () => ({ state: "created", commit }));
    const response = await request("", "POST", { name: "MET", path, scaffold: true, workstreams: [{ name: "01_EPS drawings" }, { id: "stn", name: "Stone surfaces", path: "02_STN surfaces" }] });
    expect(response.status).toBe(201);
    expect(pc.asked[0]?.project.workstreams).toEqual([
      { id: "eps-drawings", name: "01_EPS drawings", path: "01_EPS drawings" },
      { id: "stn", name: "Stone surfaces", path: "02_STN surfaces" },
    ]);
    expect((await request("", "POST", { name: "Other", path: "W:\\Other", workstreams: [{ name: "A" }] })).status).toBe(400);
    expect((await request("", "POST", { name: "Other", path: "W:\\Other", scaffold: true, workstreams: [{ name: "docs" }] })).status).toBe(400);
  });

  it("adds a workstream and registers sources on a machine that reaches the project, and shows the declaration", async () => {
    const created = await request("", "POST", { name: "MET", path });
    const project = ((await created.json()) as { project: LocalProject }).project;
    const declared = { workstreams: [{ id: "eps", name: "EPS", path: "EPS" }], sources: [] };
    hub.machines.add({ name: "pc", accessClientId: "pc.access" });
    const machine = hub.machines.get("pc");
    if (machine === undefined) throw new Error("The test machine was not stored");
    const asked: ChangeLocalProject[] = [];
    let link: RunnerLink | undefined;
    const send = (message: HubToRunner) => {
      if (message.type !== "projects.change") return;
      asked.push(message);
      const result: ProjectChangeResult = message.change.kind === "add-workstream"
        ? { state: "changed", commit, declared: { ...declared, workstreams: [...declared.workstreams, message.change.workstream] } }
        : { state: "changed", commit, declared: { ...declared, sources: message.change.sources.map(({ name, kind }) => ({ name, kind })) } };
      queueMicrotask(() => link?.receive({ type: "projects.change.reply", id: message.id, result }));
    };
    link = hub.runners.attach(machine, { send, close: () => undefined });
    link.receive({ type: "hello", protocol: protocolVersion, machine: {
      hostname: "pc", platform: "win32", release: "1", arch: "x64", user: "owner", slots: { total: 1, free: 1 }, programs: [], allowances: [],
      localProjects: [{ id: project.id, path, reachable: true, declared }], localProjectChanges: true,
    }, works: [] });
    const shown = await request(`/${project.id}`);
    expect(await shown.json()).toMatchObject({ project: { id: project.id }, declared });
    const added = await request(`/${project.id}/workstreams`, "POST", { name: "EPS", path: "EPS 2" });
    expect(added.status).toBe(200);
    expect(asked[0]?.change).toEqual({ kind: "add-workstream", workstream: { id: "eps-2", name: "EPS", path: "EPS 2" } });
    expect(await added.json()).toMatchObject({ machine: "pc", commit, declared: { workstreams: [{ id: "eps" }, { id: "eps-2" }] } });
    expect((await request(`/${project.id}/workstreams`, "POST", { name: "Again", path: "eps" })).status).toBe(409);
    const sources = [{ name: "wireframe", path: "../MET - Wireframe.3dm", kind: "file" }];
    const registered = await request(`/${project.id}/sources`, "PUT", { sources });
    expect(registered.status).toBe(200);
    expect(asked.at(-1)?.change).toEqual({ kind: "set-sources", sources });
    expect((await request(`/${project.id}/sources`, "PUT", { sources: [{ name: "bad", path: "C:/abs", kind: "file" }] })).status).toBe(400);
    expect((await request("/local:missing/workstreams", "POST", { name: "A" })).status).toBe(404);
  });
});
