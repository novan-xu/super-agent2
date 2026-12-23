import { text } from "./text.js";

export interface SkippedProvider {
  readonly engine: "codex" | "claude" | "dsh" | "antigravity";
  readonly missing: "out" | "reserved" | "engine" | "signIn" | "model" | "effort";
  readonly machine: string | null;
  readonly model: string | null;
  readonly effort: string | null;
}

export interface ProviderResult {
  readonly engine: SkippedProvider["engine"];
  readonly machine: string | null;
  readonly movedFrom?: string | undefined;
}

export function providerGapText({ engine, missing, machine, model, effort }: SkippedProvider): string {
  return text(`chains.gap.${missing}`, {
    engine: text(`engine.${engine}`),
    machine: machine === null ? text("chains.gap.anyMachine") : ` ${machine} `,
    model: model ?? "",
    effort: effort ?? "",
  });
}

export function providerNoteText(skipped: readonly SkippedProvider[] | undefined, result: ProviderResult | null): string | null {
  if (skipped === undefined || skipped.length === 0) return null;
  const reasons = skipped.map(providerGapText).join("；");
  if (result === null) return reasons;
  const changes = [
    ...(skipped.some((gap) => gap.engine !== result.engine) ? [text("chains.gap.usedEngine", { engine: text(`engine.${result.engine}`) })] : []),
    ...(result.movedFrom === undefined || result.machine === null ? [] : [text("chains.gap.movedMachine", { from: result.movedFrom, to: result.machine })]),
  ];
  return [reasons, ...changes].join("，");
}
