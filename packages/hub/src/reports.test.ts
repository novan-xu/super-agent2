import { type MachineStatus, subscriptionsOf } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { allowanceReport, choiceText } from "./reports.js";

describe("start choice report", () => {
  it("names the unavailable engine, model and effort when no machine fits", () => {
    expect(choiceText({
      machine: null,
      engine: "codex",
      model: "gpt-6.1-sol",
      effort: "high",
      by: { machine: "default", engine: "default", model: "default", effort: "default" },
      missing: ["model"],
    })).toContain("No online machine matching the platform offers codex, gpt-6.1-sol at high.");
  });
});

describe("machine lines of the allowance report", () => {
  it("gives the reason and the probe time when a machine has no usable programs", () => {
    const at = Date.UTC(2026, 11, 8, 15, 1, 42);
    const machine: MachineStatus = {
      name: "local", online: true, createdAt: 0, lastSeenAt: at,
      report: {
        hostname: "pc", platform: "win32", release: "10", arch: "x64", user: "owner", slots: { total: 8, free: 8 }, allowances: [],
        programs: [
          { id: "codex", installed: true, signedIn: false, path: "C:/codex.cmd", version: null, models: [], source: "none", problem: "sign-in check: codex exited with 1" },
          { id: "claude", installed: false, path: null, version: null, models: [], source: "none", problem: null },
        ],
        programsProbe: { at, problems: ["codex: sign-in check: codex exited with 1"], retryAt: at + 60_000 },
      },
    };
    expect(allowanceReport(subscriptionsOf([], at), [machine])).toContain(
      "Machine local (win32), 8 free slot(s), CPU unknown (own unknown), GPU unknown, normal (load reporting unavailable): no programs (codex not signed in (sign-in check: codex exited with 1); claude not installed) (programs checked at 2026-12-08T15:01:42.000Z, problems: codex: sign-in check: codex exited with 1, checking again at 2026-12-08T15:02:42.000Z)",
    );
  });
});
