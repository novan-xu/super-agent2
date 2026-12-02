import type { AllowanceReport } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { usageTone, providersOf } from "./allowance.js";

const report: AllowanceReport = {
  subscriptions: [
    { program: "codex", state: "available", remainingPercent: 50, resetsAt: null, readAt: 10, machine: "mini", windows: [{ name: "primary", usedPercent: 99, durationMinutes: 300, resetsAt: 11 }, { name: "secondary", usedPercent: 15, durationMinutes: 10080, resetsAt: 12 }] },
    { program: "claude", state: "available", remainingPercent: 51, resetsAt: null, readAt: 10, machine: "mini", windows: [{ name: "session", usedPercent: 49, resetsAt: 11 }, { name: "weekly_all", usedPercent: 81, resetsAt: 12 }] },
    { program: "antigravity", state: "available", remainingPercent: 70, resetsAt: null, readAt: 10, machine: "mini", windows: [{ name: "seven_day", usedPercent: 15, durationMinutes: 10080, resetsAt: 12 }, { name: "five_hour", usedPercent: 30, durationMinutes: 300, resetsAt: null }] },
  ],
  balance: { program: "dsh", available: true, readAt: 10, machine: "mini", problem: null, state: "low", wallets: [{ currency: "CNY", total: 29.99, granted: 0, toppedUp: 29.99 }] },
  unavailable: [],
};

describe("provider allowance display", () => {
  it("shows shorter windows before longer ones and preserves the provider order", () => {
    const providers = providersOf(report);
    expect(providers.map((provider) => provider.name)).toEqual(["GPT", "Claude", "Antigravity", "DeepSeek"]);
    const [gpt, claude, antigravity, deepseek] = providers;
    expect(gpt?.windows).toMatchObject([{ name: "fiveHours", remaining: 1 }, { name: "week", remaining: 85 }]);
    expect(claude?.windows).toMatchObject([{ name: "fiveHours", remaining: 51 }, { name: "week", remaining: 19 }]);
    expect(antigravity?.windows).toMatchObject([{ name: "fiveHours", remaining: 70, resetsAt: null }, { name: "week", remaining: 85, resetsAt: 12 }]);
    expect(deepseek).toMatchObject({ amount: "¥29.99", tone: "warn" });
  });
  it("uses state hues at boundaries and distinguishes unknown and unavailable", () => {
    expect([usageTone(null), usageTone(0), usageTone(9), usageTone(10), usageTone(29), usageTone(30), usageTone(100)]).toEqual(["unknown", "bad", "bad", "warn", "warn", "ok", "ok"]);
    expect(providersOf(null).map((item) => item.tone)).toEqual(["unknown", "unknown", "unknown", "unknown"]);
    const marked = providersOf({ ...report, unavailable: [{ program: "antigravity", reason: "login required", since: 1, until: 100, given: true }] });
    expect(marked[2]).toMatchObject({ tone: "bad", unavailableUntil: 100 });
    expect(providersOf({ ...report, balance: { ...report.balance!, state: "empty" } })[3]?.tone).toBe("bad");
  });
  it("preserves the legacy Codex weekly reading and rounds and clamps window percentages", () => {
    const codex = report.subscriptions[0]!;
    const windows = (usedPercent: number) => providersOf({
      ...report, subscriptions: [{ ...codex, windows: [{ name: "primary", usedPercent, resetsAt: 12 }] }],
    })[0]?.windows;
    expect(windows(70.4)).toMatchObject([{ name: "week", remaining: 30, tone: "ok", resetsAt: 12 }]);
    expect(windows(110)).toMatchObject([{ name: "week", remaining: 0, tone: "bad" }]);
  });
});
