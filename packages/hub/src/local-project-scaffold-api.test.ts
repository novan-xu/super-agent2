import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HubToRunner, type LocalProject, type LocalProjectReach, type MachineReport, protocolVersion, type ScaffoldLocalProject, type ScaffoldResult } from "@super-agent2/protocol";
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
});
