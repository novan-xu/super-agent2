import { z } from "zod";
import type { Provider } from "./conversations.js";
import type { ProgramModel } from "./program-model.js";
import type { ProgramId } from "./runner.js";

const Levels = z.array(z.string().min(1).max(40)).max(32);

export const HiddenLevels = z.strictObject({ gpt: Levels, claude: Levels, deepseek: Levels });
export type HiddenLevels = z.infer<typeof HiddenLevels>;

export const HiddenLevelsChange = z.strictObject({
  provider: z.enum(["gpt", "claude", "deepseek"]),
  hidden: Levels,
});
export type HiddenLevelsChange = z.infer<typeof HiddenLevelsChange>;

export const hiddenLevelsPath = "/api/settings/hidden-levels";
export const defaultHiddenLevels: HiddenLevels = { gpt: ["max", "persistent"], claude: [], deepseek: [] };

export const noHiddenLevels: HiddenLevels = { gpt: [], claude: [], deepseek: [] };

export function hiddenLevelsWith(stored: Partial<Record<Provider, readonly string[]>> | undefined): HiddenLevels {
  return {
    gpt: [...(stored?.gpt ?? defaultHiddenLevels.gpt)],
    claude: [...(stored?.claude ?? defaultHiddenLevels.claude)],
    deepseek: [...(stored?.deepseek ?? defaultHiddenLevels.deepseek)],
  };
}

export const programProvider: Readonly<Record<ProgramId, Provider | null>> = { codex: "gpt", claude: "claude", dsh: "deepseek", antigravity: null };
export function visibleEfforts(hidden: readonly string[], efforts: readonly string[], current: string | null = null): string[] {
  return efforts.filter((effort) => effort === current || !hidden.includes(effort));
}
export function visibleFor(hidden: HiddenLevels, program: ProgramId, efforts: readonly string[], current: string | null = null): string[] {
  const provider = programProvider[program];
  return provider === null ? [...efforts] : visibleEfforts(hidden[provider], efforts, current);
}

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export function effortLabel(provider: Provider, effort: string): string {
  if (effort === "xhigh") return provider === "claude" ? "Extra" : provider === "gpt" ? "Extra High" : "XHigh";
  return capital(effort);
}
export function levelsOf(models: readonly ProgramModel[], hidden: readonly string[]): string[] {
  const levels = new Set<string>();
  for (const model of models) for (const effort of model.efforts) levels.add(effort);
  for (const effort of hidden) levels.add(effort);
  return [...levels].sort((a, b) => rank(a) - rank(b));
}

const levelOrder = ["off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
function rank(effort: string): number {
  const index = levelOrder.indexOf(effort);
  return index === -1 ? levelOrder.length : index;
}

const claudeFamilies = ["fable", "opus", "sonnet", "haiku"];

interface ModelKey {
  readonly family: string;
  readonly version: number;
}

function keyOf(provider: Provider, id: string): ModelKey | undefined {
  if (provider === "claude") {
    const found = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?![\d])/.exec(id);
    return found ? { family: found[1]!, version: Number(found[2]) * 100 + Number(found[3] ?? 0) } : undefined;
  }
  if (provider === "gpt") {
    const found = /^gpt-(\d+)(?:\.(\d+))?-([a-z0-9-]+)$/.exec(id);
    return found ? { family: found[3]!, version: Number(found[1]) * 100 + Number(found[2] ?? 0) } : undefined;
  }
  return undefined;
}
export function orderModels<T extends { readonly id: string }>(provider: Provider, models: readonly T[]): T[] {
  if (provider !== "claude") return [...models];
  const keyed = models.map((model, index) => {
    const key = keyOf(provider, model.id);
    const family = key === undefined ? -1 : claudeFamilies.indexOf(key.family);
    return { model, index, family: family === -1 ? claudeFamilies.length : family, version: key?.version ?? 0 };
  });
  return keyed.sort((a, b) => a.family - b.family || b.version - a.version || a.index - b.index).map(({ model }) => model);
}

function nearest(provider: Provider, id: string, models: readonly ProgramModel[]): ProgramModel | undefined {
  const target = keyOf(provider, id);
  if (target === undefined) return undefined;
  let best: { model: ProgramModel; distance: number; version: number } | undefined;
  for (const model of models) {
    const key = keyOf(provider, model.id);
    if (key === undefined || key.family !== target.family) continue;
    const distance = Math.abs(key.version - target.version);
    if (best === undefined || distance < best.distance || (distance === best.distance && key.version > best.version)) {
      best = { model, distance, version: key.version };
    }
  }
  return best?.model;
}
export function modelsWithConfigured(provider: Provider, reported: readonly ProgramModel[], model: string, effort: string): ProgramModel[] {
  if (!model || reported.some(({ id }) => id === model)) return orderModels(provider, reported);
  const relative = nearest(provider, model, reported);
  const efforts = [...(relative?.efforts ?? [])];
  if (effort && !efforts.includes(effort)) efforts.push(effort);
  const added = { id: model, efforts };
  return provider === "claude" ? orderModels(provider, [...reported, added]) : [added, ...reported];
}
