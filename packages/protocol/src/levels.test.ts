import { describe, expect, it } from "vitest";
import { brainModels, brainOffers, type ProviderState } from "./brain.js";
import { defaultHiddenLevels, effortLabel, hiddenLevelsWith, HiddenLevelsChange, levelsOf, orderModels, visibleEfforts, visibleFor } from "./levels.js";

const claude = (id: string) => ({ id, efforts: ["low", "medium", "high", "xhigh", "max"] });
const reported = ["claude-opus-5-6", "claude-sonnet-5-6", "claude-fable-5-2", "claude-haiku-5-5"].map(claude);
const state = (model: string, models = reported): ProviderState =>
  ({ provider: "claude", model, effort: "high", available: true, until: null, models });

describe("the levels the owner sees", () => {
  it("hides Max and Persistent for GPT by default and nothing for Claude or DeepSeek", () => {
    expect(defaultHiddenLevels).toEqual({ gpt: ["max", "persistent"], claude: [], deepseek: [] });
    const astra = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
    expect(visibleFor(defaultHiddenLevels, "codex", astra)).toEqual(["low", "medium", "high", "xhigh", "ultra"]);
    expect(visibleFor(defaultHiddenLevels, "claude", ["low", "medium", "high", "xhigh", "max"])).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(visibleFor(defaultHiddenLevels, "antigravity", astra)).toEqual(astra);
  });

  it("stops the Luna models at xhigh when their top level is hidden", () => {
    expect(visibleEfforts(["max", "persistent"], ["low", "medium", "high", "xhigh", "max"])).toEqual(["low", "medium", "high", "xhigh"]);
  });

  it("still shows a hidden level that is the current value, and shows a level a program newly reports", () => {
    expect(visibleEfforts(["max"], ["low", "max"], "max")).toEqual(["low", "max"]);
    expect(visibleEfforts(["max"], ["low", "future"])).toEqual(["low", "future"]);
  });

  it("names levels as each vendor does", () => {
    expect(["low", "medium", "high", "xhigh", "max"].map((level) => effortLabel("claude", level))).toEqual(["Low", "Medium", "High", "Extra", "Max"]);
    expect(["xhigh", "ultra"].map((level) => effortLabel("gpt", level))).toEqual(["Extra High", "Ultra"]);
    expect(effortLabel("deepseek", "off")).toBe("Off");
  });

  it("lists every level a provider reports or hides, in the programs' order", () => {
    expect(levelsOf([{ id: "a", efforts: ["high", "low"] }, { id: "b", efforts: ["max", "persistent"] }], ["ultra"])).toEqual(["low", "high", "max", "ultra", "persistent"]);
  });

  it("fills in the defaults for a stored change", () => {
    expect(hiddenLevelsWith({ claude: ["max"] })).toEqual({ gpt: ["max", "persistent"], claude: ["max"], deepseek: [] });
    expect(HiddenLevelsChange.safeParse({ provider: "gpt", hidden: [] }).success).toBe(true);
    expect(HiddenLevelsChange.safeParse({ provider: "gemini", hidden: [] }).success).toBe(false);
  });
});

describe("the order of models", () => {
  it("puts Claude models by family then newest version, and an unknown family last", () => {
    const ids = orderModels("claude", [...reported, { id: "mystery", efforts: [] }, claude("claude-opus-5-5")]).map(({ id }) => id);
    expect(ids).toEqual(["claude-fable-5-2", "claude-opus-5-6", "claude-opus-5-5", "claude-sonnet-5-6", "claude-haiku-5-5", "mystery"]);
  });

  it("keeps the program's order for GPT and DeepSeek", () => {
    const models = [{ id: "gpt-6.3-astra" }, { id: "gpt-6-luna" }, { id: "gpt-6.1-sol" }];
    expect(orderModels("gpt", models)).toEqual(models);
  });

  it("reads Fable 5.2, Opus 5.6, Sonnet 5.6, Haiku 5.5 when the default is reported", () => {
    expect(brainModels(state("claude-opus-5-6")).map(({ id }) => id)).toEqual(["claude-fable-5-2", "claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"]);
  });

  it("puts an unreported default in its sorted place with its nearest relative's levels", () => {
    const models = brainModels(state("claude-opus-5-5"));
    expect(models.map(({ id }) => id)).toEqual(["claude-fable-5-2", "claude-opus-5-6", "claude-opus-5-5", "claude-sonnet-5-6", "claude-haiku-5-5"]);
    expect(models[2]?.efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(brainOffers([state("claude-opus-5-5")], { provider: "claude", model: "claude-opus-5-5", effort: "max" })).toBe(true);
  });

  it("keeps the configured level offered when no relative is reported", () => {
    const only = state("claude-opus-5-5", [claude("claude-haiku-5-5")]);
    expect(brainModels(only).find(({ id }) => id === "claude-opus-5-5")?.efforts).toEqual(["high"]);
    const empty = brainModels({ ...only, models: [] });
    expect(empty).toEqual([{ id: "claude-opus-5-5", efforts: ["high"] }]);
  });

  it("puts an unreported GPT default first, as before", () => {
    const gpt: ProviderState = { provider: "gpt", model: "gpt-6.1-sol", effort: "high", available: true, until: null, models: [{ id: "gpt-6.3-astra", efforts: ["low", "high", "ultra"] }, { id: "gpt-6.1-terra", efforts: ["high", "max"] }] };
    expect(brainModels(gpt).map(({ id }) => id)).toEqual(["gpt-6.1-sol", "gpt-6.3-astra", "gpt-6.1-terra"]);
    expect(brainModels({ ...gpt, model: "gpt-6.2-terra" })[0]?.efforts).toEqual(["high", "max"]);
  });
});
