import type { Conversation } from "@super-agent2/protocol";
import type { ProjectItem } from "./ProjectTabs.js";

export interface SidebarEntry {
  readonly id: string;
  readonly label: string;
  readonly local: boolean;
  readonly topic?: Conversation;
}

export function sidebarEntries(projects: readonly ProjectItem[], list: readonly Conversation[], order: readonly string[] = []): SidebarEntry[] {
  const machines = list.flatMap((topic) => topic.machine && !topic.machine.retired
    ? [{ id: "machine:" + topic.id, label: topic.machine.name, local: false, topic }] : []);
  machines.sort((a, b) => a.label.localeCompare(b.label));
  const pinned = projects.filter((item) => item.pinned).map(({ id, label, local }) => ({ id, label, local: !!local }));
  const key = (id: string) => id.includes("/") ? id.toLowerCase() : id;
  const remaining = new Map<string, SidebarEntry>([...machines, ...pinned].map((entry) => [key(entry.id), entry]));
  const entries: SidebarEntry[] = [];
  for (const id of order) {
    const entry = remaining.get(key(id));
    if (!entry) continue;
    entries.push(entry);
    remaining.delete(key(id));
  }
  return [...entries, ...remaining.values()];
}

export function moveSidebarEntry(ids: readonly string[], from: number, to: number): string[] | undefined {
  if (from === to || from < 0 || to < 0 || from >= ids.length || to >= ids.length) return;
  const next = [...ids];
  next.splice(to, 0, next.splice(from, 1)[0]!);
  return next;
}
