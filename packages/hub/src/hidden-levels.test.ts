import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultHiddenLevels, SettingsSnapshot } from "@super-agent2/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Hub } from "./hub.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { fakeTarget, testCredentials } from "./testing/commands.js";
import { startTestHub } from "./testing/http.js";

let directory: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub | undefined;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "hidden-levels-"));
  clock = new TestClock();
  key = await signingKey("hidden-levels");
});

afterEach(async () => {
  await hub?.close();
  hub = undefined;
  rmSync(directory, { recursive: true, force: true });
});

async function start(): Promise<Hub> {
  hub = await startTestHub({ config: testConfig(directory), clock, keySource: staticKeySource(keySet(key)), targets: [fakeTarget("hub")], credentials: testCredentials });
  return hub;
}

async function owner(running: Hub, path: string, method = "GET", body?: unknown): Promise<Response> {
  const origin = `http://127.0.0.1:${running.address.port}`;
  return fetch(`${origin}${path}`, {
    method,
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), origin, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

it("hides Max and Persistent for GPT until the owner changes the visible levels of a provider, and keeps the change", async () => {
  let running = await start();
  expect(SettingsSnapshot.parse(await (await owner(running, "/api/settings")).json()).hiddenLevels).toEqual(defaultHiddenLevels);
  const changed = await owner(running, "/api/settings/hidden-levels", "PUT", { provider: "gpt", hidden: ["persistent"] });
  expect(changed.status).toBe(200);
  expect(SettingsSnapshot.parse(await changed.json()).hiddenLevels).toEqual({ gpt: ["persistent"], claude: [], deepseek: [] });
  expect((await owner(running, "/api/settings/hidden-levels", "PUT", { provider: "claude", hidden: ["max"] })).status).toBe(200);
  expect((await owner(running, "/api/settings/hidden-levels", "PUT", { provider: "gemini", hidden: [] })).status).toBe(400);
  expect((await owner(running, "/api/settings/hidden-levels", "PUT", { provider: "gpt" })).status).toBe(400);
  await running.close();
  running = await start();
  expect(running.settings.snapshot().hiddenLevels).toEqual({ gpt: ["persistent"], claude: ["max"], deepseek: [] });
});
