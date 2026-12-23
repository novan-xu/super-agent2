import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "@super-agent2/catalog";
import {
  defaultMachineLoadSettings,
  defaultProgramAutoUpdate,
  HubToRunner,
  RunnerToHub,
  type MachineReport,
  protocolVersion,
  releaseVersionHeader,
  runnerCloseCodes,
  runnerLinkPath,
  runnerReleasePath,
  runnerTokenHeader,
} from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import type { Hub } from "./hub.js";
import type { RunnerLink } from "./runners.js";
import { assertion, keySet, personClaims, serviceClaims, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { fakeTarget, testCredentials, testTokens, waitForState } from "./testing/commands.js";
import { startTestHub } from "./testing/http.js";

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub | undefined;

const clientId = "0123456789abcdef.access";

const report: MachineReport = {
  hostname: "test-pc",
  platform: "win32",
  release: "10.0",
  arch: "x64",
  user: "owner",
  slots: { total: 2, free: 2 },
  programs: [],
  allowances: [],
};

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-runners-"));
  clock = new TestClock();
  key = await signingKey("key-1");
});

afterEach(async () => {
  await hub?.close();
  hub = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

async function start(withLock = false): Promise<Hub> {
  hub = await startTestHub({
    config: { ...testConfig(dataDir), projectFolders: ["/srv/projects"] },
    keySource: staticKeySource(keySet(key)),
    clock,
    targets: [fakeTarget("hub")],
    credentials: testCredentials,
    ...(withLock ? {} : { gate: () => ({ kind: "allow" as const }) }),
    machinePollMilliseconds: 10,
  });
  return hub;
}

class FakeRunner {
  readonly sent: HubToRunner[] = [];
  closedWith: { code: number; reason: string } | undefined;
  link: RunnerLink | undefined;
  private readonly waiting = new Set<() => void>();

  connect(running: Hub, name: string, machineReport = report): this {
    const machine = running.machines.active(name);
    if (machine === undefined) {
      throw new Error(`no machine ${name}`);
    }
    this.link = running.runners.attach(machine, {
      send: (message) => {
        this.sent.push(message);
        this.wake();
      },
      close: (code, reason) => {
        this.closedWith = { code, reason };
        this.link?.closed();
        this.wake();
      },
    });
    this.link.receive({ type: "hello", protocol: protocolVersion, machine: machineReport, works: [] });
    return this;
  }

  private wake(): void {
    for (const wake of this.waiting) {
      wake();
    }
  }

  until<T>(find: () => T | undefined): Promise<T> {
    return new Promise((resolve) => {
      const check = () => {
        const found = find();
        if (found !== undefined) {
          this.waiting.delete(check);
          resolve(found);
        }
      };
      this.waiting.add(check);
      check();
    });
  }

}

describe("a runner's link", () => {
  it("round trips repository locations and validation on connect, report and live edits", async () => {
    const running = await start();
    running.machines.add({ name: "pc", accessClientId: clientId });
    const location = { repository: "Owner/Repo", path: "C:\\dev\\repo" };
    const storage = { projectsDir: { path: "D:\\Projects" }, artifactsDir: { path: "N:\\Artifacts" } };
    const settings = { projectsDir: storage.projectsDir.path, repositoryLocations: [location] };
    running.runners.setStorage("pc", settings);
    const legacy = new FakeRunner().connect(running, "pc", { ...report, storage });
    expect(legacy.sent[1]).toEqual({ type: "storage.set", settings: { projectsDir: settings.projectsDir } });
    expect(running.runners.unsupportedLocation("pc", "owner/repo")).toBe(true);
    expect(running.runners.unsupportedLocation("pc", "owner/other")).toBe(false);
    const runner = new FakeRunner().connect(running, "pc", { ...report, storage: { ...storage, repositoryLocations: [] } });
    expect(HubToRunner.parse(runner.sent[1])).toEqual({ type: "storage.set", settings });
    expect(running.runners.unsupportedLocation("pc", "owner/repo")).toBe(false);
    const repositoryLocations = [{ ...location, problem: "wrong-origin" }];
    runner.link!.receive(RunnerToHub.parse({ type: "report", machine: { ...report, storage: { ...storage, repositoryLocations } } }));
    expect(running.settings.snapshot().machines[0]?.report?.storage?.repositoryLocations).toEqual(repositoryLocations);
    running.runners.setStorage("pc", {});
    expect(HubToRunner.parse(runner.sent.at(-1))).toEqual({ type: "storage.set", settings: {} });
  });

  it("sends saved storage on connect and live changes only to runners that report storage support", async () => {
    const running = await start();
    running.machines.add({ name: "pc", accessClientId: clientId });
    running.machines.add({ name: "mac-mini", accessClientId: clientId });
    expect(running.runners.statuses().map((machine) => [machine.name, machine.storage])).toEqual([
      ["mac-mini", { projectsDir: "/Users/novan/Novan/Code Projects", artifactsDir: "/Volumes/NAS/Zdir/Super-agent" }],
      ["pc", { projectsDir: "C:\\01_Projects", artifactsDir: "M:\\Zdir\\Super-agent" }],
    ]);
    const stored = { projectsDir: "D:\\Projects", artifactsDir: "N:\\Artifacts" };
    expect(running.runners.setStorage("pc", stored)).toBe(true);
    const supported = { ...report, storage: { projectsDir: { path: "C:\\Previous" }, artifactsDir: { path: "N:\\Artifacts", reachable: true } } };
    const runner = new FakeRunner().connect(running, "pc", supported);
    expect(runner.sent.slice(0, 2)).toMatchObject([{ type: "welcome" }, { type: "storage.set", settings: stored }]);
    const legacy = new FakeRunner().connect(running, "mac-mini");
    expect(running.runners.setStorage("mac-mini", {})).toBe(true);
    expect(legacy.sent.some((message) => message.type === "storage.set")).toBe(false);
    expect(running.runners.setStorage("pc", {})).toBe(true);
    expect(runner.sent.at(-1)).toEqual({ type: "storage.set", settings: {} });
    runner.link?.closed();
    const renewed = new FakeRunner().connect(running, "pc", supported);
    expect(renewed.sent[1]).toEqual({ type: "storage.set", settings: {} });
  });

  it("persists cleanup reports and notifies once across repeated low readings and reconnects until recovery", async () => {
    const running = await start();
    running.machines.add({ name: "pc", accessClientId: clientId });
    const notice = vi.spyOn(running.conversations, "systemNotice");
    const storage = { projectsDir: { path: "C:\\Projects" }, artifactsDir: { path: "C:\\Artifacts" } };
    const low = (at: number, lowSince?: number): MachineReport => ({
      ...report, storage: { ...storage, cleanup: { lowSince, last: { at, thresholdGiB: 30, trigger: "low", before: 1, after: 2, targets: [] } } },
    });
    const initial = new FakeRunner().connect(running, "pc", low(1, 1));
    initial.link?.receive({ type: "report", machine: low(2, 1) });
    initial.link?.closed();
    expect(running.runners.statuses()[0]?.report?.storage?.cleanup?.last?.at).toBe(2);
    const renewed = new FakeRunner().connect(running, "pc", low(2, 1));
    expect(notice).toHaveBeenCalledTimes(1);
    renewed.link?.receive({ type: "report", machine: low(2) });
    renewed.link?.receive({ type: "report", machine: low(3, 3) });
    expect(notice).toHaveBeenCalledTimes(2);
  });

  it("sends the load limits right after the welcome and again only when they change", async () => {
    const running = await start();
    running.machines.add({ name: "pc", accessClientId: clientId });
    const runner = new FakeRunner().connect(running, "pc");
    const limits = () => runner.sent.filter((message) => message.type === "limits.set");
    expect(limits()).toEqual([{ type: "limits.set", lowPriority: true, testWorkerPercent: 25, heavyJobs: 1 }]);
    expect(runner.sent[1]).toEqual(limits()[0]);
    running.runners.setLoadSettings({ ...defaultMachineLoadSettings, cpuHigh: 80 });
    expect(limits()).toHaveLength(1);
    running.runners.setLoadSettings({ ...defaultMachineLoadSettings, lowPriority: false, testWorkerPercent: 50, heavyJobs: 2 });
    expect(limits().at(-1)).toEqual({ type: "limits.set", lowPriority: false, testWorkerPercent: 50, heavyJobs: 2 });
    expect(running.runners.heavyJobs()).toBe(2);
  });

  it("sends the automatic update settings to runners that know them, after the welcome and when they change", async () => {
    const running = await start();
    for (const name of ["pc", "old"]) running.machines.add({ name, accessClientId: clientId });
    const automatic = { disabled: false, battery: false, at: null, changes: [] };
    const pc = new FakeRunner().connect(running, "pc", { ...report, programUpdates: { state: "idle", requested: null, finished: null, at: null, entries: [], automatic } });
    const old = new FakeRunner().connect(running, "old", { ...report, programUpdates: { state: "idle", requested: null, finished: null, at: null, entries: [] } });
    const settings = () => pc.sent.flatMap((message) => message.type === "programs.auto" ? [message.settings] : []);
    expect(settings()).toEqual([defaultProgramAutoUpdate]);
    running.settings.setProgramAutoUpdate({ apps: false });
    running.settings.setProgramAutoUpdate({ apps: false });
    expect(settings()).toEqual([defaultProgramAutoUpdate, { ...defaultProgramAutoUpdate, apps: false }]);
    expect(old.sent.some((message) => message.type === "programs.auto")).toBe(false);
  });

  it("welcomes the machine and reports it online", async () => {
    const running = await start();
    running.machines.add({ name: "pc", accessClientId: clientId });
    const runner = new FakeRunner().connect(running, "pc");
    expect(runner.sent[0]).toEqual({ type: "welcome", protocol: protocolVersion, name: "pc" });
    expect(running.runners.statuses()).toEqual([expect.objectContaining({ name: "pc", online: true, report })]);
  });

  it("disables autonomous polling on older desktop runners", async () => {
    const running = await start();
    running.machines.add({ name: "pc", accessClientId: clientId });
    const pc = new FakeRunner().connect(running, "pc");
    expect(pc.sent.at(-1)).toEqual({ type: "allowance.mode", read: false });
    expect(running.defaults.allowances?.refresh()).toBe(0);
  });

  it("waits for the matching refresh report, rather than an unrelated report, and times out older runners", async () => {
    const running = await start();
    running.machines.add({ name: "pc", accessClientId: clientId });
    const runner = new FakeRunner().connect(running, "pc");
    vi.useFakeTimers();
    try {
      const pending = running.runners.refreshPrograms("pc");
      const request = runner.sent.at(-1);
      if (request?.type !== "programs.refresh") throw new Error("No refresh request");
      runner.link?.receive({ type: "report", machine: report });
      runner.link?.receive({ type: "report", machine: report, refreshId: "00000000-0000-4000-8000-000000000000" });
      await vi.advanceTimersByTimeAsync(29999);
      runner.link?.receive({ type: "report", machine: report, refreshId: request.id });
      expect(await pending).toMatchObject([{ name: "pc", status: "refreshed" }]);
      const timeout = running.runners.refreshPrograms("pc");
      await vi.advanceTimersByTimeAsync(30000);
      expect(await timeout).toEqual([{ name: "pc", status: "timed out" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rechecks a machine's programs at most once per interval when asked by a start", async () => {
    const running = await start();
    running.machines.add({ name: "pc", accessClientId: clientId });
    const runner = new FakeRunner().connect(running, "pc");
    const asked = () => runner.sent.filter((message) => message.type === "programs.refresh").length;
    running.runners.recheckPrograms("pc");
    running.runners.recheckPrograms();
    running.runners.recheckPrograms("absent");
    expect(asked()).toBe(1);
    clock.advance(15 * 60 * 1000 - 1);
    running.runners.recheckPrograms("pc");
    expect(asked()).toBe(1);
    clock.advance(1);
    running.runners.recheckPrograms();
    expect(asked()).toBe(2);
  });

  it("is no target for a command: a command named after a machine fails, and nothing reaches the runner", async () => {
    const running = await start(true);
    running.machines.add({ name: "pc", accessClientId: clientId });
    const runner = new FakeRunner().connect(running, "pc");
    const record = running.commands.start({ target: "pc", command: "echo hi" });
    expect(await running.commands.finished(record.id)).toMatchObject({ state: "failed", reason: text("command.reason.noTarget", { target: "pc" }) });
    const held = running.commands.start({ target: "pc", command: "gh repo delete novan-xu/old-experiments --yes" });
    await waitForState(running.commands, held.id, "held");
    running.commands.stop(held.id);
    await running.commands.finished(held.id);
    expect(runner.sent.map((message) => message.type)).toEqual(["welcome", "limits.set", "allowance.mode"]);
  });

  it("closes a revoked runner's connection, also when another process revokes it", async () => {
    const running = await start();
    running.machines.add({ name: "pc", accessClientId: clientId });
    running.machines.add({ name: "mac", accessClientId: clientId });
    const pc = new FakeRunner().connect(running, "pc");
    const mac = new FakeRunner().connect(running, "mac");
    running.runners.revoke("pc");
    expect(pc.closedWith).toEqual({ code: runnerCloseCodes.revoked, reason: "revoked" });
    expect(mac.closedWith).toBeUndefined();
    const { openDatabase } = await import("./database.js");
    const { createMachineStore } = await import("./machines.js");
    const other = openDatabase({ dataDir, clock });
    try {
      createMachineStore(other, clock).revoke("mac");
    } finally {
      other.close();
    }
    await mac.until(() => mac.closedWith);
    expect(mac.closedWith).toEqual({ code: runnerCloseCodes.revoked, reason: "revoked" });
    expect(running.runners.statuses()).toEqual([]);
  });

  it("replaces an older connection of the same machine", async () => {
    const running = await start();
    running.machines.add({ name: "pc", accessClientId: clientId });
    const first = new FakeRunner().connect(running, "pc");
    const second = new FakeRunner().connect(running, "pc");
    expect(first.closedWith?.code).toBe(runnerCloseCodes.replaced);
    expect(second.closedWith).toBeUndefined();
    expect(running.runners.statuses()).toEqual([expect.objectContaining({ name: "pc", online: true })]);
  });

  it("closes the runner's connection as the hub closing when the hub closes", async () => {
    const running = await start();
    running.machines.add({ name: "pc", accessClientId: clientId });
    const runner = new FakeRunner().connect(running, "pc");
    await running.close();
    hub = undefined;
    expect(runner.closedWith?.code).toBe(runnerCloseCodes.closing);
  });
});

describe("the runner's path at the front door", () => {
  async function connect(running: Hub, path: string, headers: Record<string, string>): Promise<{ opened: boolean; status?: number; socket?: WebSocket }> {
    return new Promise((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${running.address.port}${path}`, { headers });
      socket.on("open", () => resolve({ opened: true, socket }));
      socket.on("unexpected-response", (_request, response) => {
        resolve({ opened: false, status: response.statusCode ?? 0 });
        response.resume();
        socket.terminate();
      });
      socket.on("error", () => undefined);
    });
  }

  it("admits a service token only together with its machine's runner token", async () => {
    const running = await start();
    const { token } = running.machines.add({ name: "pc", accessClientId: clientId });
    const service = await assertion({ key, clock, claims: serviceClaims() });
    const owner = await assertion({ key, clock, claims: personClaims() });
    const other = await assertion({ key, clock, claims: { ...serviceClaims(), common_name: "another.access" } });
    expect(await connect(running, runnerLinkPath, { "cf-access-jwt-assertion": service })).toMatchObject({ opened: false, status: 403 });
    expect(await connect(running, runnerLinkPath, { "cf-access-jwt-assertion": owner, [runnerTokenHeader]: token })).toMatchObject({ opened: false, status: 403 });
    expect(await connect(running, runnerLinkPath, { "cf-access-jwt-assertion": other, [runnerTokenHeader]: token })).toMatchObject({ opened: false, status: 403 });
    expect(await connect(running, runnerLinkPath, { [runnerTokenHeader]: token })).toMatchObject({ opened: false, status: 403 });
    expect(await connect(running, "/runner/other", { "cf-access-jwt-assertion": service, [runnerTokenHeader]: token })).toMatchObject({ opened: false, status: 404 });
    const admitted = await connect(running, runnerLinkPath, { "cf-access-jwt-assertion": service, [runnerTokenHeader]: token });
    expect(admitted.opened).toBe(true);
    const welcome = new Promise<unknown>((resolve) => admitted.socket?.once("message", (data) => resolve(JSON.parse(String(data)))));
    admitted.socket?.send(JSON.stringify({ type: "hello", protocol: protocolVersion, machine: report }));
    expect(await welcome).toEqual({ type: "welcome", protocol: protocolVersion, name: "pc" });
    const closed = new Promise<number>((resolve) => admitted.socket?.once("close", (code) => resolve(code)));
    running.runners.revoke("pc");
    expect(await closed).toBe(runnerCloseCodes.revoked);
    expect(await connect(running, runnerLinkPath, { "cf-access-jwt-assertion": service, [runnerTokenHeader]: token })).toMatchObject({ opened: false, status: 403 });
  });

  it("keeps a service token out of every other path, even with a runner token", async () => {
    const running = await start();
    const { token } = running.machines.add({ name: "pc", accessClientId: clientId });
    const service = await assertion({ key, clock, claims: serviceClaims() });
    const base = `http://127.0.0.1:${running.address.port}`;
    for (const path of ["/api/session", "/api/commands", "/api/machines", "/", runnerLinkPath]) {
      const answer = await fetch(`${base}${path}`, { headers: { "cf-access-jwt-assertion": service, [runnerTokenHeader]: token } });
      expect(answer.status).toBe(403);
    }
    expect(await connect(running, "/ws", { "cf-access-jwt-assertion": service, [runnerTokenHeader]: token })).toMatchObject({ opened: false, status: 403 });
    const owner = await assertion({ key, clock, claims: personClaims() });
    const machines = await fetch(`${base}/api/machines`, { headers: { "cf-access-jwt-assertion": owner } });
    expect(machines.status).toBe(200);
    expect(await machines.json()).toEqual({ machines: [expect.objectContaining({ name: "pc", online: false })] });
  });

  it("announces the hub's version and hands its release only to an admitted runner", async () => {
    const version = "a".repeat(40);
    const asked: { url: string; authorization: string | null }[] = [];
    let answer = 200;
    const forgeFetch: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === "/user/repos") return Response.json([]);
      if (/^\/repos\/[^/]+\/[^/]+$/.test(path)) return Response.json({ message: "Not Found" }, { status: 404 });
      asked.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization") });
      return answer === 200 ? new Response(new Uint8Array([31, 139, 8, 0, 1, 2, 3]), { status: 200 }) : new Response("no", { status: answer });
    };
    hub = await startTestHub({
      config: { ...testConfig(dataDir), version, sourceRepository: "novan-xu/super-agent2" },
      keySource: staticKeySource(keySet(key)),
      clock,
      targets: [fakeTarget("hub")],
      credentials: testCredentials,
      gate: () => ({ kind: "allow" as const }),
      forgeFetch,
    });
    const running = hub;
    const base = `http://127.0.0.1:${running.address.port}`;
    expect(await (await fetch(`${base}/health`)).json()).toEqual({ status: "ok", version });
    const { token } = running.machines.add({ name: "pc", accessClientId: clientId });
    const service = await assertion({ key, clock, claims: serviceClaims() });
    const owner = await assertion({ key, clock, claims: personClaims() });
    expect((await fetch(`${base}${runnerReleasePath}`, { headers: { "cf-access-jwt-assertion": service } })).status).toBe(403);
    expect((await fetch(`${base}${runnerReleasePath}`, { headers: { "cf-access-jwt-assertion": owner, [runnerTokenHeader]: token } })).status).toBe(403);
    expect(asked).toEqual([]);
    const release = await fetch(`${base}${runnerReleasePath}`, { headers: { "cf-access-jwt-assertion": service, [runnerTokenHeader]: token } });
    expect(release.status).toBe(200);
    expect(release.headers.get(releaseVersionHeader)).toBe(version);
    expect([...new Uint8Array(await release.arrayBuffer())]).toEqual([31, 139, 8, 0, 1, 2, 3]);
    expect(asked).toEqual([{ url: `https://api.github.com/repos/novan-xu/super-agent2/tarball/${version}`, authorization: `Bearer ${testTokens["novan-xu"]}` }]);
    answer = 404;
    expect((await fetch(`${base}${runnerReleasePath}`, { headers: { "cf-access-jwt-assertion": service, [runnerTokenHeader]: token } })).status).toBe(503);

    const admitted = await connect(running, runnerLinkPath, { "cf-access-jwt-assertion": service, [runnerTokenHeader]: token });
    const welcome = new Promise<unknown>((resolve) => admitted.socket?.once("message", (data) => resolve(JSON.parse(String(data)))));
    admitted.socket?.send(JSON.stringify({ type: "hello", protocol: protocolVersion, machine: { ...report, version: "b".repeat(40) } }));
    expect(await welcome).toEqual({ type: "welcome", protocol: protocolVersion, name: "pc", version });
    expect(running.runners.statuses()).toEqual([expect.objectContaining({ name: "pc", online: true, report: expect.objectContaining({ version: "b".repeat(40) }) })]);
    admitted.socket?.close();
  });

  it("closes a runner that sends something it does not understand", async () => {
    const running = await start();
    const { token } = running.machines.add({ name: "pc", accessClientId: clientId });
    const service = await assertion({ key, clock, claims: serviceClaims() });
    const admitted = await connect(running, runnerLinkPath, { "cf-access-jwt-assertion": service, [runnerTokenHeader]: token });
    const closed = new Promise<number>((resolve) => admitted.socket?.once("close", (code) => resolve(code)));
    admitted.socket?.send(JSON.stringify({ type: "hello", protocol: protocolVersion + 1, machine: report }));
    expect(await closed).toBe(1008);
  });
});
