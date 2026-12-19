import { allowanceFrom, type AllowanceWindow, type SubscriptionReading } from "@super-agent2/protocol";
import { z } from "zod";

const CodexWindow = z.looseObject({ usedPercent: z.number().nonnegative(), windowDurationMins: z.number().positive().nullable().optional(), resetsAt: z.number().int().nullable().optional() });

export const CodexLimits = z.object({
  ordinaryUsageAllowed: z.boolean().nullable().optional(),
  rateLimits: z.looseObject({
    primary: CodexWindow.nullable().optional(),
    secondary: CodexWindow.nullable().optional(),
    rateLimitReachedType: z.string().nullable().optional(),
  }),
});

export function codexLimits(result: z.infer<typeof CodexLimits>, readAt: number): SubscriptionReading {
  const limits = result.rateLimits;
  const windows: AllowanceWindow[] = [];
  for (const [name, window] of [
    ["primary", limits.primary],
    ["secondary", limits.secondary],
  ] as const) {
    if (window !== null && window !== undefined) {
      windows.push({ name, usedPercent: window.usedPercent, ...(window.windowDurationMins == null ? {} : { durationMinutes: window.windowDurationMins }), resetsAt: window.resetsAt === null || window.resetsAt === undefined ? null : window.resetsAt * 1000 });
    }
  }
  const blocked = (limits.rateLimitReachedType ?? null) !== null || result.ordinaryUsageAllowed === false;
  return allowanceFrom("codex", readAt, windows, blocked);
}
