import { text } from "@super-agent2/catalog";
import type { FlowTrigger } from "@super-agent2/protocol";

export function describeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return cron;
  const [minute, hour, day, month, weekday] = parts as [string, string, string, string, string];
  if (!/^\d{1,2}$/.test(minute) || Number(minute) > 59 || day !== "*" || month !== "*") return cron;
  const minutes = minute.padStart(2, "0");
  if (hour === "*" && weekday === "*") return text("flows.condition.hourly", { minute: minutes });
  if (!/^\d{1,2}$/.test(hour) || Number(hour) > 23) return cron;
  const time = `${hour.padStart(2, "0")}:${minutes}`;
  if (weekday === "*") return text("flows.condition.daily", { time });
  if (weekday === "1-5") return text("flows.condition.weekdays", { time });
  if (/^[0-7]$/.test(weekday)) return text("flows.condition.weekly", { day: [text("flows.condition.weekday.0"), text("flows.condition.weekday.1"), text("flows.condition.weekday.2"), text("flows.condition.weekday.3"), text("flows.condition.weekday.4"), text("flows.condition.weekday.5"), text("flows.condition.weekday.6")][Number(weekday) % 7]!, time });
  return cron;
}

export function triggerCondition(trigger: FlowTrigger, flows: readonly { readonly id: string; readonly title: string }[] = []): string {
  switch (trigger.type) {
    case "manual": return text("flows.condition.manual");
    case "cron": return describeCron(trigger.cron);
    case "once": return new Date(trigger.at).toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
    case "service": return text("flows.condition.service", { source: trigger.source });
    case "folder": return text("flows.condition.folder", { path: trigger.path, pattern: trigger.pattern, items: text(`flows.condition.items.${trigger.items}`) });
    case "flow": return text(`flows.condition.flow.${trigger.on}`, { flow: flows.find((flow) => flow.id === trigger.flow)?.title ?? trigger.flow });
  }
}
