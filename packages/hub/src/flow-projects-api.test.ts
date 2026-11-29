import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SettingsSnapshot } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Hub } from "./hub.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { startTestHub } from "./testing/http.js";

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub;
let forge: typeof fetch;
const requests: string[] = [];
const existing = new Map<string, boolean>([["owner/linked", false], ["owner/retired", true]]);

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-flow-projects-"));
  key = await signingKey("key-1");
  clock = new TestClock();
  requests.length = 0;
  forge = async (input, init) => {
    const url = new URL(String(input));
    const token = new Headers(init?.headers).get("authorization");
    requests.push(`${init?.method ?? "GET"} ${url.pathname} ${token}`);
    if (url.pathname === "/user/repos" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { name: string; private: boolean };
      const owner = token === "Bearer nuofan-island-token" ? "nuofan-island" : "novan-xu";
      const full = `${owner}/${body.name}`;
      if (existing.has(full) || body.name === "taken") return Response.json({ message: "name already exists on this account" }, { status: 422 });
      expect(body.private).toBe(true);
      existing.set(full, false);
      return Response.json({ full_name: full, owner: { login: owner }, archived: false, pushed_at: null, default_branch: "main" }, { status: 201 });
    }
    if (url.pathname === "/user/repos") return Response.json([]);
    const name = url.pathname.slice("/repos/".length);
    const archived = existing.get(name);
    return archived === undefined
      ? Response.json({ message: "Not Found" }, { status: 404 })
      : Response.json({ full_name: name, owner: { login: name.split("/")[0] }, archived, pushed_at: null, default_branch: "main" });
  };
  hub = await startTestHub({
    config: testConfig(dataDir), keySource: staticKeySource(keySet(key)), clock, workTicker: () => () => undefined, forgeFetch: forge,
    credentials: (account) => ({ ok: true, credentials: { GITHUB_TOKEN: `${account}-token` } }),
  });
});

afterEach(async () => {
  await hub?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function post(path: string, body: unknown): Promise<Response> {
  const base = `http://127.0.0.1:${hub.address.port}`;
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json", origin: base },
    body: JSON.stringify(body),
  });
}

const flows = () => hub.settings.snapshot().flowProjects;

describe("projects on the flows page", () => {
  it("links an existing repository that a connected account can see", async () => {
    const response = await post("/api/repositories", { repository: "owner/linked" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { repository: string; created: boolean; settings: SettingsSnapshot };
    expect(body).toMatchObject({ repository: "owner/linked", created: false });
    expect(body.settings.repositories.map((row) => row.repository)).toContain("owner/linked");
    expect(hub.repositories.list().find((row) => row.repository === "owner/linked")?.pinned).toBe(false);
    expect((await post("/api/repositories", { repository: "owner/missing" })).status).toBe(404);
    expect((await post("/api/repositories", { repository: "owner/retired" })).status).toBe(409);
    expect((await post("/api/repositories", { repository: "not a repository" })).status).toBe(400);
  });

  it("creates a private repository under the chosen account", async () => {
    const response = await post("/api/repositories", { account: "nuofan-island", name: "garden-flows" });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ repository: "nuofan-island/garden-flows", account: "nuofan-island", created: true });
    expect(requests).toContain("POST /user/repos Bearer nuofan-island-token");
    expect(hub.repositories.list().find((row) => row.repository === "nuofan-island/garden-flows")).toMatchObject({ account: "nuofan-island" });
    expect((await post("/api/repositories", { account: "novan-xu", name: "taken" })).status).toBe(409);
    expect((await post("/api/repositories", { account: "other", name: "x" })).status).toBe(400);
    expect((await post("/api/repositories", { account: "novan-xu", name: "a/b" })).status).toBe(400);
  });

  it("keeps its own pinned set and order for repositories and local projects", async () => {
    await post("/api/repositories", { repository: "owner/linked" });
    const local = hub.localProjects.create({ name: "Rhino", path: "V:\Rhino" });
    if (!local.ok) throw new Error("local project");
    expect(flows()).toEqual([]);
    expect((await post("/api/flows/pin", { project: "owner/linked", pinned: true })).status).toBe(200);
    expect((await post("/api/flows/pin", { project: local.project.id, pinned: true })).status).toBe(200);
    expect(flows()).toEqual(["owner/linked", "local:rhino"]);
    expect(hub.repositories.list().find((row) => row.repository === "owner/linked")?.pinned).toBe(false);
    expect((await post("/api/flows/pin", { project: "owner/unknown", pinned: true })).status).toBe(404);
    expect((await post("/api/flows/pin", { project: "local:missing", pinned: true })).status).toBe(404);
    expect((await post("/api/flows/pin", { project: "nonsense", pinned: true })).status).toBe(400);
    expect((await post("/api/flows/order", { projects: ["local:rhino", "owner/linked"] })).status).toBe(200);
    expect(flows()).toEqual(["local:rhino", "owner/linked"]);
    expect((await post("/api/flows/order", { projects: ["local:rhino"] })).status).toBe(409);
    expect((await post("/api/flows/order", { projects: ["local:rhino", "local:rhino"] })).status).toBe(409);
    expect((await post("/api/flows/pin", { project: "OWNER/LINKED", pinned: false })).status).toBe(200);
    expect(flows()).toEqual(["local:rhino"]);
    expect((await post("/api/flows/pin", { project: "local:rhino", pinned: true })).status).toBe(200);
    expect(flows()).toEqual(["local:rhino"]);
  });

  it("refuses changes from another origin", async () => {
    const response = await fetch(`http://127.0.0.1:${hub.address.port}/api/flows/pin`, {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ project: "owner/linked", pinned: true }),
    });
    expect(response.status).toBe(403);
  });
});
