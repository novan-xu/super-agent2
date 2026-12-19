import { type AllowanceProgram, type AllowanceReport, type AllowanceUpdate, type AllowanceWindow, allowancePrograms, type Subscription } from "@super-agent2/protocol";

export type Tone = "ok" | "warn" | "bad" | "unknown";
export type WindowName = "week" | "fiveHours";
export interface WindowView { readonly name: WindowName; readonly remaining: number | null; readonly resetsAt: number | null; readonly tone: Tone }
export interface ProviderView {
  readonly id: AllowanceProgram | "dsh";
  readonly name: string;
  readonly update: AllowanceUpdate | undefined;
  readonly readAt: number | null;
  readonly windows: readonly WindowView[];
  readonly amount: string | null;
  readonly tone: Tone;
  readonly unavailableUntil: number | null | undefined;
}

export function usageTone(value: number | null): Tone {
  return value === null ? "unknown" : value < 10 ? "bad" : value < 30 ? "warn" : "ok";
}

function windowView(name: WindowName, item: AllowanceWindow | undefined): WindowView {
  const remaining = item === undefined ? null : Math.max(0, Math.round(100 - item.usedPercent));
  return { name, remaining, resetsAt: item?.resetsAt ?? null, tone: usageTone(remaining) };
}

function weekly(windows: readonly AllowanceWindow[]): AllowanceWindow | undefined {
  return windows.find((item) => item.durationMinutes === 10080) ?? windows.find((item) => item.name === "secondary" && item.durationMinutes === undefined) ?? (windows.length === 1 && windows[0]?.durationMinutes === undefined ? windows[0] : undefined);
}

function windowsOf(id: AllowanceProgram, subscription: Subscription | undefined): WindowView[] {
  const windows = subscription?.windows ?? [];
  if (id === "codex") {
    const week = weekly(windows);
    const fiveHours = windows.find((item) => item.durationMinutes === 300)
      ?? windows.find((item) => item !== week && item.name === "primary" && item.durationMinutes === undefined);
    return fiveHours === undefined ? [windowView("week", week)] : [windowView("fiveHours", fiveHours), windowView("week", week)];
  }
  return [windowView("fiveHours", windows.find((item) => item.name === "five_hour" || item.name === "session")), windowView("week", windows.find((item) => item.name === "seven_day" || item.name === "weekly_all"))];
}

const providerNames: Readonly<Record<AllowanceProgram, string>> = {
  codex: "GPT",
  claude: "Claude",
  antigravity: "Antigravity",
};

function currency(currency: string, total: number): string {
  const sign = currency === "CNY" ? "¥" : currency === "USD" ? "$" : `${currency} `;
  return `${sign}${total.toFixed(2)}`;
}

export function providersOf(report: AllowanceReport | null, now = 0): ProviderView[] {
  const result: ProviderView[] = allowancePrograms.map((id) => {
    const subscription = report?.subscriptions.find((item) => item.program === id);
    const windows = windowsOf(id, subscription);
    const mark = report?.unavailable.find((item) => item.program === id && (item.until === null || item.until > now));
    const tones = windows.map((item) => item.tone);
    const tone: Tone = mark || subscription?.state === "exhausted" || tones.includes("bad") ? "bad" : tones.includes("warn") ? "warn" : tones.includes("ok") ? "ok" : "unknown";
    return { id, name: providerNames[id], update: subscription?.update, readAt: subscription?.readAt ?? null, windows, amount: null, tone, unavailableUntil: mark === undefined ? undefined : mark.until };
  });
  const balance = report?.balance;
  const mark = report?.unavailable.find((item) => item.program === "dsh" && (item.until === null || item.until > now));
  result.push({ id: "dsh", name: "DeepSeek", update: balance?.update, readAt: balance?.machine ? balance.readAt : null, windows: [], amount: balance?.state === "unknown" || !balance ? null : balance.wallets.map((wallet) => currency(wallet.currency, wallet.total)).join(" · "), tone: mark || balance?.state === "empty" ? "bad" : balance?.state === "low" ? "warn" : balance?.state === "ok" ? "ok" : "unknown", unavailableUntil: mark === undefined ? undefined : mark.until });
  return result;
}
