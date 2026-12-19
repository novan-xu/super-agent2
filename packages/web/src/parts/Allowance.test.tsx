import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyFeatures, FeatureContext } from "../live/features.js";
import { AllowanceDetails, AllowanceRings } from "./Allowance.js";

it("only shows allowances for providers configured on the hub", () => {
  const render = (features: typeof emptyFeatures) => renderToStaticMarkup(
    <FeatureContext.Provider value={features}><AllowanceRings report={null} now={0} /></FeatureContext.Provider>,
  );
  expect(render(emptyFeatures)).toBe("");
  const sidebar = render({ ...emptyFeatures, workerPrograms: ["antigravity"], brainProviders: ["claude"] });
  expect(sidebar).toContain("<strong>Claude</strong>");
  expect(sidebar).toContain("<strong>Antigravity</strong>");
  expect(sidebar).not.toContain("<strong>DeepSeek</strong>");
  expect(sidebar).not.toContain("<strong>GPT</strong>");
});

describe("allowance components", () => {
  it("renders provider allowances in an expandable panel", () => {
    const props = { report: null, now: 0, refresh: () => undefined };
    const details = renderToStaticMarkup(<AllowanceDetails {...props} />);
    expect(details).toContain("<details");
    expect(details).toContain("供应商额度");
    expect(details).toContain("刷新额度");
    for (const provider of ["GPT", "Claude", "Antigravity", "DeepSeek"]) expect(details).toContain(`<strong>${provider}</strong>`);
    const sidebar = renderToStaticMarkup(<AllowanceRings {...props} />);
    expect(sidebar).not.toContain("allowance-heading");
    expect(sidebar).not.toContain("刷新额度");
    expect(sidebar).toContain("本周");
    expect(sidebar).toContain("5 小时");
    expect(sidebar).not.toContain("7 天");
    expect(sidebar).toContain("Antigravity");
  });
  it("renders remaining percentages and bars without read details", () => {
    const report = {
      subscriptions: [
        { program: "codex" as const, state: "available" as const, remainingPercent: 77, resetsAt: null, readAt: 10, machine: "mini", windows: [{ name: "secondary", usedPercent: 23, durationMinutes: 10080, resetsAt: null }] },
        { program: "claude" as const, state: "available" as const, remainingPercent: 10, resetsAt: null, readAt: 10, machine: "mini", windows: [{ name: "session", usedPercent: 75, resetsAt: null }, { name: "weekly_all", usedPercent: 91, resetsAt: null }] },
        {
          program: "antigravity" as const, state: "available" as const, remainingPercent: 18, resetsAt: null, readAt: 10, machine: "mini",
          windows: [
            { name: "five_hour", usedPercent: 82, durationMinutes: 300, resetsAt: null },
            { name: "seven_day", usedPercent: 54, durationMinutes: 10080, resetsAt: 10_000 },
            { name: "Gemini 4 Argon", usedPercent: 99, durationMinutes: 10080, resetsAt: null },
          ],
        },
      ],
      balance: { program: "dsh" as const, available: true, readAt: 10, machine: "mini", problem: null, state: "ok" as const, wallets: [{ currency: "CNY", total: 371.76, granted: 0, toppedUp: 371.76 }] },
      unavailable: [],
    };
    const props = { report, now: 100, refresh: () => undefined };
    const sidebar = renderToStaticMarkup(<AllowanceRings {...props} />);
    expect([...sidebar.matchAll(/class="allowance-name"><strong>([^<]+)/g)].map((match) => match[1])).toEqual(["GPT", "Claude", "Antigravity", "DeepSeek"]);
    expect(sidebar.match(/class="allowance-window-label">本周/g)).toHaveLength(3);
    const gemini = sidebar.slice(sidebar.indexOf("<strong>Antigravity"), sidebar.indexOf("<strong>DeepSeek"));
    expect(gemini.match(/class="allowance-window"/g)).toHaveLength(2);
    expect(gemini.match(/class="allowance-reset">[^<]+/g)).toHaveLength(1);
    expect(gemini).toContain("剩余 18%");
    expect(gemini).toContain("剩余 46%");
    expect(gemini).not.toContain("Gemini 4 Argon");
    expect(gemini).not.toContain("剩余 1%");
    expect(sidebar).toContain("剩余 77%");
    expect(sidebar).toContain('inline-size:77%');
    expect(sidebar).toContain('allowance-fill" style="inline-size:25%');
    expect(sidebar).toContain('allowance-fill" style="inline-size:9%');
    expect(sidebar).toContain("¥371.76");
    expect(sidebar).not.toContain("mini");
    expect(sidebar).not.toContain("读取");
    const details = renderToStaticMarkup(<AllowanceDetails {...props} />);
    for (const quota of ["77%", "9%", "18%", "¥371.76"]) expect(details).toContain(quota);
  });
});

it("renders longer windows on the outside and exposes every window in the accessible label", () => {
  const report = {
    subscriptions: [
      { program: "codex" as const, state: "available" as const, remainingPercent: 25, resetsAt: null, readAt: 10, machine: "mini", windows: [{ name: "secondary", usedPercent: 75, durationMinutes: 10080, resetsAt: 10000 }] },
      { program: "claude" as const, state: "available" as const, remainingPercent: 10, resetsAt: null, readAt: 10, machine: "mini", windows: [{ name: "session", usedPercent: 40, resetsAt: null }, { name: "weekly_all", usedPercent: 91, resetsAt: 20000 }] },
    ],
    unavailable: [],
  };
  const rings = renderToStaticMarkup(<AllowanceRings report={report} now={0} />);
  expect(rings).toMatch(/data-window="week".*?data-tone="warn".*?r="15.875".*?stroke-dasharray="25 100"/);
  expect(rings).toMatch(/data-window="week".*?data-tone="bad".*?r="15.875".*?stroke-dasharray="9 100".*?data-window="fiveHours".*?r="11.375".*?stroke-dasharray="60 100"/);
  expect(rings).toContain('aria-label="Claude 5 小时 剩余 60%，本周 剩余 9%"');
  expect(rings).toContain('popover="auto"');
  expect(rings).toContain('剩余 60%');
  expect(rings).toMatch(/class="allowance-reset">[^<]+/);
});

it("centres each provider logo and renders dashed tracks for missing readings", () => {
  const rings = renderToStaticMarkup(<AllowanceRings report={null} now={0} />);
  expect([...rings.matchAll(/class="allowance-ring-logo" data-provider="([^"]+)"/g)].map((match) => match[1]))
    .toEqual(["codex", "claude", "antigravity", "deepseek"]);
  expect(rings.match(/stroke-dasharray="4 6"/g)).toHaveLength(4);
  expect(rings).not.toContain('class="allowance-ring-value"');
});

it("keeps the last quota on stale and idle rings and explains both states in the panel", () => {
  const subscription = {
    program: "claude" as const, state: "unknown" as const, remainingPercent: 65, resetsAt: null, machine: "pc", readAt: 100,
    windows: [{ name: "session", usedPercent: 35, resetsAt: null }],
  };
  for (const state of ["stale", "paused"] as const) {
    const update = { state, reason: "signedOut" as const, machine: "mini" };
    const report = { subscriptions: [{ ...subscription, update }], unavailable: [] };
    const rings = renderToStaticMarkup(<FeatureContext.Provider value={emptyFeatures}><AllowanceRings report={report} now={200} /></FeatureContext.Provider>);
    const panel = renderToStaticMarkup(<AllowanceDetails report={report} now={200} refresh={() => undefined} />);
    expect(rings).toContain('stroke-dasharray="65 100"');
    for (const markup of [rings, panel]) {
      expect(markup).toContain("上次成功读取");
      expect(markup.includes("allowance-badge")).toBe(state === "stale");
      expect(markup).toContain(state === "paused" ? "空闲，暂停更新" : "未更新，mini 上未登录");
    }
  }
});

it("adds a badge to a dashed ring before the first success", () => {
  const report = { subscriptions: [{ program: "codex" as const, state: "unknown" as const, remainingPercent: null, resetsAt: null,
    machine: null, readAt: null, update: { state: "stale" as const, reason: "never" as const } }], unavailable: [] };
  const rings = renderToStaticMarkup(<AllowanceRings report={report} now={200} />);
  expect(rings).toContain("尚无成功读数");
  expect(rings).toContain("allowance-badge");
  expect(rings.match(/stroke-dasharray="4 6"/g)).toHaveLength(4);
  expect(rings).not.toContain("上次成功读取");
});
