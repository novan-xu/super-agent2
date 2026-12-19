import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProgramId, ProgramReport } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { createProbeLog, doubtHoldMilliseconds, retryDelay, settlePrograms } from "./program-registry.js";
import { CaptureError, inspectPrograms, type Prober, programDefinitions, type ProgramProbe } from "./programs.js";
import { programSignedIn } from "./sign-in.js";

const claude: ProgramReport = { id: "claude", installed: true, signedIn: true, path: "/bin/claude", version: "2.1.332", models: [{ id: "claude-opus-5-5", efforts: ["high"] }], source: "program", problem: null };
const codex: ProgramReport = { id: "codex", installed: true, signedIn: true, path: "/bin/codex", version: "0.174.0", models: [{ id: "gpt-6", efforts: [] }], source: "program", problem: null };

function probe(report: ProgramReport, doubt: string | null = null): ProgramProbe {
  return { report, doubt, milliseconds: 5 };
}

function doubtfulSignIn(report: ProgramReport): ProgramProbe {
  return probe({ ...report, signedIn: false, models: [], source: "none", problem: "sign-in check: did not finish within 8 s" }, "sign-in check: did not finish within 8 s");
}

describe("settling a probe against the earlier list", () => {
  it("keeps a good earlier program while a doubtful probe is retried, then accepts it after the hold", () => {
    const since = new Map<ProgramId, number>();
    const first = settlePrograms([claude, codex], [doubtfulSignIn(claude), doubtfulSignIn(codex)], since, 1_000);
    expect(first.programs).toEqual([claude, codex]);
    expect(first.kept).toEqual(["claude", "codex"]);
    expect(first.retry).toBe(true);
    expect(first.problems[0]).toContain("kept the result from before while retrying");
    const held = settlePrograms(first.programs, [doubtfulSignIn(claude), probe(codex)], since, 1_000 + doubtHoldMilliseconds - 1);
    expect(held.programs).toEqual([claude, codex]);
    expect(held.kept).toEqual(["claude"]);
    const accepted = settlePrograms(held.programs, [doubtfulSignIn(claude), probe(codex)], since, 1_000 + doubtHoldMilliseconds);
    expect(accepted.programs[0]).toMatchObject({ id: "claude", signedIn: false, problem: "sign-in check: did not finish within 8 s" });
    expect(accepted.kept).toEqual([]);
    expect(accepted.retry).toBe(true);
  });

  it("takes a clear answer at once, also when it says signed out, and stops retrying", () => {
    const since = new Map<ProgramId, number>([["claude", 0]]);
    const signedOut = { ...claude, signedIn: false, models: [], source: "none" as const };
    const settled = settlePrograms([claude, codex], [probe(signedOut), probe(codex)], since, 10);
    expect(settled.programs).toEqual([signedOut, codex]);
    expect(settled.retry).toBe(false);
    expect(since.size).toBe(0);
  });

  it("does not keep an earlier program that was itself unusable, and retries while nothing is usable", () => {
    const signedOut = { ...claude, signedIn: false, models: [], source: "none" as const };
    const settled = settlePrograms([signedOut], [doubtfulSignIn(claude)], new Map(), 0);
    expect(settled.programs[0]).toMatchObject({ signedIn: false, problem: "sign-in check: did not finish within 8 s" });
    expect(settled.retry).toBe(true);
    expect(settlePrograms([], [probe({ ...claude, installed: false, signedIn: undefined, path: null })], new Map(), 0).retry).toBe(true);
  });

  it("keeps the update note of an unchanged installation", () => {
    const noted = { ...claude, update: { channel: "npm", note: null } };
    expect(settlePrograms([noted], [probe(claude)], new Map(), 0).programs).toEqual([noted]);
  });

  it("backs off retries up to a ceiling", () => {
    expect([0, 1, 2, 3, 4, 5, 30].map((attempt) => retryDelay(attempt, 60_000, 900_000))).toEqual([60_000, 120_000, 240_000, 480_000, 900_000, 900_000, 900_000]);
  });
});

describe("probing each program on its own", () => {
  const environment = {};

  function prober(answers: (path: string, args: readonly string[]) => Promise<string>): Prober {
    return { find: (executable) => (executable === "claude" || executable === "codex" ? `/bin/${executable}` : undefined), capture: (path, args) => answers(path, args) };
  }

  const claudeModels = JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: "superagent2-models", response: { models: [{ value: "opus", resolvedModel: "claude-opus-5-5", supportedEffortLevels: ["high"] }] } } });

  it("lists Claude Code when Codex is broken", async () => {
    const probes = await inspectPrograms(programDefinitions({}), prober(async (path, args) => {
      if (path === "/bin/codex") throw new CaptureError("codex exited with 1", "exit", "Error: Missing optional dependency @openai/codex-win32-x64");
      if (args[0] === "--version") return "2.1.332 (Claude Code)";
      if (args[0] === "auth") return JSON.stringify({ loggedIn: true });
      return claudeModels;
    }), (id, path, version) => programSignedIn(id, path, version, environment, prober(async (_path, args) => {
      if (_path === "/bin/codex") throw new CaptureError("codex exited with 1", "exit", "Error: Missing optional dependency @openai/codex-win32-x64");
      return args[0] === "auth" ? JSON.stringify({ loggedIn: true }) : "";
    })));
    expect(probes.map((entry) => [entry.report.id, entry.report.installed, entry.report.signedIn])).toEqual([
      ["codex", true, false], ["claude", true, true], ["dsh", false, undefined], ["antigravity", false, undefined],
    ]);
    expect(probes[0]?.doubt).toBe("sign-in check: codex exited with 1");
    expect(probes[1]?.report.models).toEqual([{ id: "claude-opus-5-5", efforts: ["high"] }]);
  });

  it("checks dsh account state without querying the balance", async () => {
    for (const signedIn of [true, false]) {
      const result = await programSignedIn("dsh", "/bin/dsh", null, environment, prober(async (_path, args) => {
        expect(readFileSync(args.at(-1)!, "utf8")).toContain("dsh-sign-in");
        return JSON.stringify({ id: "superagent2-sign-in", signedIn });
      }));
      expect(result).toEqual({ signedIn });
    }
  });

  it("isolates a program whose probe throws unexpectedly", async () => {
    const broken: Prober = { find: (executable) => { if (executable === "codex") throw new Error("PATH unreadable"); return undefined; }, capture: async () => "" };
    const probes = await inspectPrograms(programDefinitions({}), broken);
    expect(probes[0]).toMatchObject({ report: { id: "codex", installed: false, problem: "probe: PATH unreadable" }, doubt: "probe: PATH unreadable" });
    expect(probes.slice(1).map((entry) => entry.doubt)).toEqual([null, null, null]);
  });

  it("tells a sign-in check that did not finish apart from a signed-out answer", async () => {
    const timedOut = prober(async () => { throw new CaptureError("claude auth status --json did not finish within 8 s", "timeout", ""); });
    expect(await programSignedIn("claude", "/bin/claude", "2.1.332", environment, timedOut)).toEqual({ signedIn: null, reason: "claude auth status --json did not finish within 8 s" });
    const signedOut = prober(async () => { throw new CaptureError("claude exited with 1", "exit", JSON.stringify({ loggedIn: false })); });
    expect(await programSignedIn("claude", "/bin/claude", "2.1.332", environment, signedOut)).toEqual({ signedIn: false });
    const codexOut = prober(async () => { throw new CaptureError("codex exited with 1", "exit", "Not logged in\n"); });
    expect(await programSignedIn("codex", "/bin/codex", "0.174.0", environment, codexOut)).toEqual({ signedIn: false });
    const codexIn = prober(async () => "Logged in using ChatGPT\n");
    expect(await programSignedIn("codex", "/bin/codex", "0.174.0", environment, codexIn)).toEqual({ signedIn: true });
  });

  it("reports a doubtful sign-in as not signed in with the reason", async () => {
    const probes = await inspectPrograms(programDefinitions({}), prober(async () => "2.1.332"), async () => ({ signedIn: null, reason: "did not finish within 8 s" }));
    expect(probes[1]).toMatchObject({ report: { id: "claude", installed: true, signedIn: false, problem: "sign-in check: did not finish within 8 s" }, doubt: "sign-in check: did not finish within 8 s" });
  });
});

describe("the probe log", () => {
  it("appends timestamped lines and rotates past its limit", () => {
    const folder = mkdtempSync(join(tmpdir(), "runner-probe-log-"));
    try {
      const path = join(folder, "probe.log");
      const log = createProbeLog(path, 100, () => Date.UTC(2026, 11, 8, 15, 1, 42));
      log.write("Probe (runner start) started");
      expect(readFileSync(path, "utf8")).toBe("2026-12-08T15:01:42.000Z Probe (runner start) started\n");
      for (let index = 0; index < 5; index++) log.write("x".repeat(40));
      expect(statSync(join(folder, "probe.1.log")).size).toBeGreaterThan(100);
      expect(statSync(path).size).toBeLessThanOrEqual(150);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
