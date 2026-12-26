import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultProgramAutoUpdate, type MachineReport, programIsConfigured } from "@super-agent2/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { formatSettings, runnerFiles } from "./config.js";
import type { LinkSocketEvents } from "./link.js";
import { CaptureError } from "./programs.js";
import { MachineStorage } from "./storage.js";
import { startRunnerService } from "./service.js";

let home = "";
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (home !== "") rmSync(home, { recursive: true, force: true });
});

it.each(["win32", "darwin", "linux", "android"] as const)("reads only the requested allowance on desktop, platform %s", async (platform) => {
  home = mkdtempSync(join(tmpdir(), "runner-allowance-"));
  const files = runnerFiles(home);
  writeFileSync(files.settings, formatSettings({ SUPERAGENT2_HUB: "http://localhost:1234", MACHINE_NAME: "test", ACCESS_CLIENT_ID: "id", ACCESS_CLIENT_SECRET: "secret", RUNNER_TOKEN: "a".repeat(43) }));
  const calls: string[][] = [];
  const sent: unknown[] = [];
  let events: LinkSocketEvents | undefined;
  vi.useFakeTimers();
  const service = await startRunnerService({
    phone: { listen: async () => async () => undefined },
    files, platform, environment: { SUPERAGENT2_PROGRAM_AUTO_UPDATE: "0" }, log: () => undefined,
    sampleLoad: async () => ({ sampledAt: Date.now(), cpuPercent: 25, ownCpuPercent: 8, gpuPercent: platform === "linux" ? null : 10 }),
    prober: { find: (name) => name === "codex" ? "/codex" : undefined, capture: async (_path, args) => { calls.push([...args]); return args[0] === "--version" ? "codex-cli 1.0.0" : ""; } },
    connect: (_url, _headers, handlers) => { events = handlers; return { send: (message) => sent.push(JSON.parse(message)), close: () => handlers.close(1000, ""), terminate: () => handlers.close(1000, "") }; },
  });
  if (service === undefined || events === undefined) throw new Error("Runner did not start");
  events.open();
  await service.probed;
  const reads = platform !== "android";
  const allowanceCalls = () => calls.filter((args) => args[0] === "app-server").length;
  expect(allowanceCalls()).toBe(0);
  events.message(JSON.stringify({ type: "allowance.read", id: "00000000-0000-4000-8000-000000000001", program: "codex" }));
  await vi.advanceTimersByTimeAsync(0);
  expect(allowanceCalls()).toBe(reads ? 1 : 0);
  events.message(JSON.stringify({ type: "programs.refresh", id: "00000000-0000-4000-8000-000000000000" }));
  await vi.advanceTimersByTimeAsync(0);
  expect(allowanceCalls()).toBe(reads ? 1 : 0);
  expect(sent).toContainEqual(expect.objectContaining({
    type: "report", refreshId: "00000000-0000-4000-8000-000000000000",
    machine: platform === "android" ? expect.not.objectContaining({ load: expect.anything() }) : expect.objectContaining({ load: expect.objectContaining({ cpuPercent: 25, ownCpuPercent: 8, gpuPercent: platform === "linux" ? null : 10 }) }),
  }));
  await vi.advanceTimersByTimeAsync(600_000);
  expect(allowanceCalls()).toBe(reads ? 1 : 0);
  const reports = sent.filter((message): message is { machine: { allowances: unknown[] } } => typeof message === "object" && message !== null && "machine" in message);
  if (platform === "android") {
    expect(reports[0]?.machine).toMatchObject({ platform, slots: { total: 1, free: 1 } });
    expect(reports[0]?.machine).not.toHaveProperty("repositoryChecks");
    expect(reports[0]?.machine).not.toHaveProperty("localProjects");
  }
  if (!reads) expect(reports.every((message) => message.machine.allowances.length === 0)).toBe(true);
  expect(calls.some((args) => args[0] === "--version")).toBe(true);
  await service.close();
});

it("does not check Gemini or DeepSeek usage during startup, background or work-triggered probes", async () => {
  home = mkdtempSync(join(tmpdir(), "runner-allowance-"));
  const files = runnerFiles(home);
  writeFileSync(files.settings, formatSettings({ SUPERAGENT2_HUB: "http://localhost:1234", MACHINE_NAME: "test", ACCESS_CLIENT_ID: "id", ACCESS_CLIENT_SECRET: "secret", RUNNER_TOKEN: "a".repeat(43) }));
  const calls: string[][] = [];
  const sent: unknown[] = [];
  let events: LinkSocketEvents | undefined;
  vi.useFakeTimers();
  const service = await startRunnerService({
    files, platform: "darwin", checkSignIn: true, reprobeMilliseconds: 5000,
    environment: { SUPERAGENT2_PROGRAM_AUTO_UPDATE: "0" }, log: () => undefined,
    sampleLoad: async () => ({ sampledAt: Date.now(), cpuPercent: null, ownCpuPercent: null, gpuPercent: null }),
    prober: { find: (name) => ["agy", "dsh"].includes(name) ? `/${name}` : undefined, capture: async (_path, args) => {
      if (args.includes("--patch") && readFileSync(args.at(-1)!, "utf8").includes("dsh-sign-in")) return JSON.stringify({ id: "superagent2-sign-in", signedIn: true });
      calls.push([...args]);
      return args[0] === "--version" ? "1.5.13" : "";
    } },
    connect: (_url, _headers, handlers) => { events = handlers; return { send: (raw) => sent.push(JSON.parse(raw)), close: () => handlers.close(1000, ""), terminate: () => handlers.close(1000, "") }; },
  });
  if (!service || !events) throw new Error("Runner did not start");
  events.open();
  events.message(JSON.stringify({ type: "welcome", protocol: 1, name: "test" }));
  await service.probed;
  const id = "00000000-0000-4000-8000-000000000000";
  events.message(JSON.stringify({ type: "programs.refresh", id }));
  await vi.advanceTimersByTimeAsync(6000);
  expect(calls.filter((args) => args.includes("/usage") || args.includes("--patch"))).toEqual([]);
  events.message(JSON.stringify({ type: "allowance.read", id, program: "antigravity" }));
  await vi.advanceTimersByTimeAsync(0);
  expect(calls.filter((args) => args.includes("/usage") || args.includes("--patch"))).toHaveLength(1);
  expect(sent).toContainEqual(expect.objectContaining({ type: "allowance.reply", id, reading: expect.objectContaining({ program: "antigravity" }) }));
  await service.close();
});

it("updates a closed desktop app by itself once the hub has sent its settings", async () => {
  home = mkdtempSync(join(tmpdir(), "runner-automatic-"));
  const files = runnerFiles(home);
  writeFileSync(files.settings, formatSettings({ SUPERAGENT2_HUB: "http://localhost:1234", MACHINE_NAME: "test", ACCESS_CLIENT_ID: "id", ACCESS_CLIENT_SECRET: "secret", RUNNER_TOKEN: "a".repeat(43) }));
  const sent: { machine?: MachineReport }[] = [];
  let events: LinkSocketEvents | undefined;
  let installed = "1.0";
  vi.useFakeTimers();
  const service = await startRunnerService({
    files, platform: "darwin", environment: {}, log: () => undefined,
    sampleLoad: async () => ({ sampledAt: 0, cpuPercent: null, ownCpuPercent: null, gpuPercent: null }),
    prober: { find: () => undefined, capture: async () => "" },
    programUpdateSteps: { check: async () => undefined },
    attendance: async () => ({ idleMilliseconds: 0, battery: false }),
    desktopApps: {
      detect: async () => [{ program: "claude", name: "Claude", version: installed, open: false, route: "fixture", location: "/Claude", executable: "/Claude", identity: "claude", source: { kind: "none" } }],
      route: () => ({ latest: async () => "1.1", install: async () => { installed = "1.1"; } }),
      quit: async () => { throw new Error("must not quit"); },
      start: async () => undefined,
    },
    connect: (_url, _headers, handlers) => { events = handlers; return { send: (message) => sent.push(JSON.parse(message)), close: () => handlers.close(1000, ""), terminate: () => handlers.close(1000, "") }; },
  });
  if (service === undefined || events === undefined) throw new Error("Runner did not start");
  events.open();
  events.message(JSON.stringify({ type: "welcome", protocol: 1, name: "test" }));
  await service.probed;
  await vi.advanceTimersByTimeAsync(0);
  expect(installed).toBe("1.0");
  events.message(JSON.stringify({ type: "programs.auto", settings: defaultProgramAutoUpdate }));
  await vi.advanceTimersByTimeAsync(0);
  expect(installed).toBe("1.1");
  expect(sent.at(-1)?.machine?.programUpdates).toMatchObject({
    automatic: { disabled: false, changes: [{ program: "claude", from: "1.0", to: "1.1" }] },
    entries: [{ kind: "app", version: "1.1", state: "updated", updated: { automatic: true } }],
  });
  await service.close();
});

async function startWithClaude(answer: { signIn: "yes" | "no" | "hangs"; version?: Promise<void>; antigravity?: boolean }) {
  home = mkdtempSync(join(tmpdir(), "runner-programs-"));
  const files = runnerFiles(home);
  writeFileSync(files.settings, formatSettings({ SUPERAGENT2_HUB: "http://localhost:1234", MACHINE_NAME: "test", ACCESS_CLIENT_ID: "id", ACCESS_CLIENT_SECRET: "secret", RUNNER_TOKEN: "a".repeat(43) }));
  const sent: { type: string; refreshId?: string; machine?: MachineReport }[] = [];
  let events: LinkSocketEvents | undefined;
  vi.useFakeTimers();
  const models = JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: "superagent2-models", response: { models: [{ value: "opus", resolvedModel: "claude-opus-5-5", supportedEffortLevels: ["high"] }] } } });
  const service = await startRunnerService({
    files, platform: "win32", checkSignIn: true, environment: { SUPERAGENT2_PROGRAM_AUTO_UPDATE: "0" }, log: () => undefined,
    sampleLoad: async () => ({ sampledAt: 0, cpuPercent: null, ownCpuPercent: null, gpuPercent: null }),
    prober: {
      find: (name) => name === "claude" ? "/claude" : name === "agy" && answer.antigravity ? "/agy" : undefined,
      capture: async (_path, args) => {
        if (args[0] === "--version") { await answer.version; return "2.1.332 (Claude Code)"; }
        if (args[0] === "auth") {
          if (answer.signIn === "hangs") throw new CaptureError("/claude auth status --json did not finish within 8 s", "timeout", "");
          return JSON.stringify({ loggedIn: answer.signIn === "yes" });
        }
        return models;
      },
    },
    connect: (_url, _headers, handlers) => { events = handlers; return { send: (message) => sent.push(JSON.parse(message)), close: () => handlers.close(1000, ""), terminate: () => handlers.close(1000, "") }; },
  });
  if (service === undefined || events === undefined) throw new Error("Runner did not start");
  const hub = events;
  const latest = () => sent.filter((message) => message.machine !== undefined).at(-1)?.machine;
  return { service, files, sent, hub, latest };
}

const usable = (report: MachineReport | undefined) => (report?.programs ?? []).filter(programIsConfigured).map((program) => program.id);

it("keeps the programs while a sign-in check does not finish, retries, and records why", async () => {
  const answer: { signIn: "yes" | "hangs" } = { signIn: "yes" };
  const { service, files, hub, latest } = await startWithClaude(answer);
  hub.open();
  hub.message(JSON.stringify({ type: "welcome", protocol: 1, name: "test" }));
  await service.probed;
  expect(usable(latest())).toEqual(["claude"]);
  expect(latest()?.programsProbe).toMatchObject({ problems: [], retryAt: null });
  answer.signIn = "hangs";
  hub.message(JSON.stringify({ type: "programs.refresh", id: "00000000-0000-4000-8000-000000000000" }));
  await vi.advanceTimersByTimeAsync(0);
  expect(usable(latest())).toEqual(["claude"]);
  expect(latest()?.programsProbe?.problems).toEqual(["claude: sign-in check: /claude auth status --json did not finish within 8 s; kept the result from before while retrying"]);
  expect(latest()?.programsProbe?.retryAt).toBe(Date.now() + 60_000);
  answer.signIn = "yes";
  await vi.advanceTimersByTimeAsync(60_000);
  expect(usable(latest())).toEqual(["claude"]);
  expect(latest()?.programsProbe).toMatchObject({ problems: [], retryAt: null });
  const log = readFileSync(files.probeLog, "utf8");
  expect(log).toContain("Probe (asked by the hub) started");
  expect(log).toContain("claude: 2.1.332 at /claude, not signed in, 0 models from none, problem: sign-in check: /claude auth status --json did not finish within 8 s");
  expect(log).toContain("Probe (retry) settled: claude 2.1.332 (1 models from program)");
  await service.close();
});

it("checks a signed-out program again within minutes", async () => {
  const answer: { signIn: "yes" | "no"; antigravity: boolean } = { signIn: "no", antigravity: true };
  const { service, files, hub, latest } = await startWithClaude(answer);
  const minutes = async (count: number) => {
    for (let minute = 0; minute < count; minute += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
      hub.ping();
    }
    await vi.advanceTimersByTimeAsync(0);
  };
  hub.open();
  hub.message(JSON.stringify({ type: "welcome", protocol: 1, name: "test" }));
  await service.probed;
  expect(usable(latest())).toEqual(["antigravity"]);
  expect(latest()?.programsProbe?.retryAt).toBeNull();
  await minutes(5);
  expect(usable(latest())).toEqual(["antigravity"]);
  answer.signIn = "yes";
  await minutes(5);
  expect(usable(latest())).toEqual(["claude", "antigravity"]);
  expect(readFileSync(files.probeLog, "utf8")).toContain("Sign-in recheck found signed in again: claude 2.1.332");
  await service.close();
});

it("tells the hub the programs once welcomed, even when the probe finished between hello and welcome", async () => {
  let release = () => undefined as void;
  const version = new Promise<void>((resolve) => { release = resolve; });
  const { service, sent, hub, latest } = await startWithClaude({ signIn: "yes", version });
  hub.open();
  expect(usable(latest())).toEqual([]);
  release();
  await service.probed;
  expect(sent.filter((message) => message.type === "report")).toEqual([]);
  hub.message(JSON.stringify({ type: "welcome", protocol: 1, name: "test" }));
  expect(sent.at(-1)?.type).toBe("report");
  expect(usable(latest())).toEqual(["claude"]);
  await service.close();
});

it("keeps an idle phone quiet across failed checks, battery restarts and restored power", async () => {
  home = mkdtempSync(join(tmpdir(), "runner-power-"));
  const files = runnerFiles(home);
  writeFileSync(files.settings, formatSettings({ SUPERAGENT2_HUB: "http://localhost:1234", MACHINE_NAME: "phone", ACCESS_CLIENT_ID: "id", ACCESS_CLIENT_SECRET: "secret", RUNNER_TOKEN: "a".repeat(43) }));
  vi.useFakeTimers();
  const storage = vi.spyOn(MachineStorage.prototype, "report");
  const sampleLoad = vi.fn(async () => ({ sampledAt: 0, cpuPercent: 1, ownCpuPercent: 0, gpuPercent: null }));
  const check = vi.fn(async () => undefined);
  const lines: string[] = [];
  const calls: string[] = [];
  const sockets: LinkSocketEvents[] = [];
  const sent: unknown[] = [];
  let rpc!: (request: unknown) => unknown;
  const start = async () => {
    const service = await startRunnerService({
      files, platform: "android", environment: {}, log: (line) => lines.push(line), sampleLoad, checkSignIn: true,
      phone: { listen: async (_path, handle) => { rpc = handle; return async () => undefined; } },
      programUpdateSteps: { check },
      prober: {
        find: (name) => "/" + name,
        capture: async (path, args) => {
          calls.push([path, ...args].join(" "));
          if (args[0] === "--version") return "1.0.0";
          if (args[0] === "login") return "Logged in";
          return "";
        },
      },
      connect: (_url, _headers, events) => {
        sockets.push(events);
        return {
          send: (raw) => {
            const message = JSON.parse(raw);
            sent.push(message);
            if (message.type === "phone.disconnect") events.close(1000, "on battery");
          },
          close: () => events.close(1000, ""), terminate: () => events.close(1006, ""),
        };
      },
    });
    if (!service) throw new Error("Phone failed to start");
    await service.probed;
    return service;
  };
  const welcome = () => {
    const hub = sockets.at(-1)!;
    hub.open();
    hub.message(JSON.stringify({ type: "welcome", name: "phone", protocol: 1 }));
    return hub;
  };
  const power = (external: boolean) => expect(rpc({ op: "power", external })).toMatchObject({ ok: true, external });
  const probes = () => lines.filter((line) => line.startsWith("Programs:")).length;
  let service = await start();
  const hub = welcome();
  expect(probes()).toBe(1);
  expect(calls.filter((call) => /^\/(agy|dsh) /.test(call)).sort()).toEqual(["/agy --version", "/dsh --version"]);
  expect(sent.at(-1)).toMatchObject({ machine: { programsProbe: { retryAt: null, problems: expect.arrayContaining([expect.stringContaining("sign-in")]) } } });
  const before = [...calls];
  const reports = sent.length;
  hub.message(JSON.stringify({ type: "allowance.refresh" }));
  for (let i = 0; i < 40; i++) {
    await vi.advanceTimersByTimeAsync(50_000);
    hub.ping();
  }
  expect(service.link.connected()).toBe(true);
  expect(vi.getTimerCount()).toBe(1);
  expect(sent).toHaveLength(reports);
  expect(calls).toEqual(before);
  expect(check).not.toHaveBeenCalled();
  expect(sampleLoad).not.toHaveBeenCalled();
  expect(storage).not.toHaveBeenCalled();
  expect(lines.some((line) => line.startsWith("Allowance:"))).toBe(false);
  const id = "00000000-0000-4000-8000-000000000000";
  hub.message(JSON.stringify({ type: "programs.refresh", id }));
  await vi.advanceTimersByTimeAsync(0);
  expect(probes()).toBe(2);
  expect(sent.at(-1)).toMatchObject({ type: "report", refreshId: id, machine: { allowances: [] } });
  power(false);
  expect(sent.slice(-2)).toMatchObject([{ type: "report", machine: { phoneAdmission: "battery", slots: { free: 0 } } }, { type: "phone.disconnect" }]);
  expect(service.link.connected()).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  await service.close();
  service = await start();
  expect(rpc({ op: "status" })).toMatchObject({ external: false });
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(24 * 3600_000);
  expect(probes()).toBe(2);
  expect(sockets).toHaveLength(1);
  rpc({ op: "travel", on: true });
  power(true);
  power(true);
  expect(sockets).toHaveLength(2);
  const second = welcome();
  await vi.advanceTimersByTimeAsync(0);
  expect(probes()).toBe(3);
  expect(sent.at(-1)).toMatchObject({ machine: { phoneAdmission: "travel", slots: { free: 0 } } });
  rpc({ op: "travel", on: false });
  expect(sent.at(-1)).toMatchObject({ machine: { slots: { free: 1 } } });
  second.close(1006, "");
  power(false);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sockets).toHaveLength(2);
  await service.close();
});
