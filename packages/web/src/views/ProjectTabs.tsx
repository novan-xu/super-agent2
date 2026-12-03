import { text } from "@super-agent2/catalog";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RepositorySummary } from "../live/repository-summary.js";
import type { Project } from "../live/workspace-links.js";
import { Icon } from "../parts/icons.js";
import { buttonClass } from "../ui/Button.js";
import { cx } from "../ui/cx.js";
import { Menu, MenuItem, MenuSearch, MenuSeparator } from "../ui/Menu.js";
import { SlidingTabs } from "../ui/SlidingTabs.js";
import { TabShape } from "../ui/TabShape.js";
import { remoteName } from "../parts/app-path.js";
import { sameRepository } from "./ProjectSelect.js";

export interface ProjectItem {
  readonly id: string;
  readonly label: string;
  readonly pinned: boolean;
  readonly local?: boolean;
}

export interface ProjectCreation {
  readonly key: string;
  readonly label: string;
  readonly open: () => void;
}

export const transferRow = ":transfer";
export const projectKey = (value: Project) => value === transferRow ? "transfer" : value === undefined ? "all" : value === null ? "daily" : `repo:${value.toLowerCase()}`;

export function ProjectAddMenu({ projects, creations, pin, busy = false, className }: {
  readonly projects: readonly ProjectItem[];
  readonly creations: readonly ProjectCreation[];
  readonly pin: (project: string) => void;
  readonly busy?: boolean;
  readonly className?: string;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const available = projects.filter((row) => !row.pinned && (needle === "" || `${row.label} ${row.id}`.toLocaleLowerCase().includes(needle)));
  return <Menu label={text("workbench.openRepository")} placement="bottom-end" className="project-add-menu"
    trigger={(props) => <button {...props} type="button" className={cx(className ?? "sidebar-icon-button", "project-add")} disabled={busy}
      aria-label={text("workbench.openRepository")} title={text("workbench.openRepository")}><Icon name="plus" /></button>}>
    <MenuSearch label={text("workbench.filterRepositories")} value={query} change={setQuery} />
    <div className="project-select-list">
      {available.map((row) => <MenuItem key={row.id} className="project-add-option" onSelect={() => { setQuery(""); pin(row.id); }}>
        <Icon name="repo" /><span>{row.label}</span>
      </MenuItem>)}
    </div>
    {available.length === 0 ? <p className="project-select-empty">{text("workbench.noRepositories")}</p> : null}
    {creations.length === 0 ? null : <>
      <MenuSeparator />
      {creations.map((creation) => <MenuItem key={creation.key} className="project-add-create" onSelect={() => { setQuery(""); creation.open(); }}>
        <Icon name="plus" /><span>{creation.label}</span>
      </MenuItem>)}
    </>}
  </Menu>;
}

function TabMark({ project, summary }: { readonly project: Project; readonly summary: RepositorySummary | undefined }) {
  if (summary?.waiting) return <span className="agent-threads-state agent-threads-state-waiting" role="img" aria-label={text("workbench.mark.waits")}><Icon name="question" /></span>;
  if (summary?.working) return <span className="agent-threads-state agent-threads-state-working" role="img" aria-label={text("workbench.mark.runs")}><span className="agent-row-thinking-dots"><i /><i /><i /></span></span>;
  if ((summary?.unread ?? 0) > 0) return <span className="agent-threads-state agent-threads-unread" role="img" aria-label={text("conversation.unread")} />;
  return <Icon name={project === transferRow ? "clip" : project === null ? "calendar" : project === undefined ? "chat" : "repo"} />;
}

function readTabs(key: string): string[] {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(entries)) return [...new Set(entries.filter((entry): entry is string => typeof entry === "string" && (["all", "daily", "transfer"].includes(entry) || entry.startsWith("repo:"))))];
  } catch {}
  return [];
}

export interface RepositoryTabsProps {
  readonly projects: readonly ProjectItem[];
  readonly creations?: readonly ProjectCreation[];
  readonly summary: (project: Project) => RepositorySummary | undefined;
  readonly selected: Project;
  readonly select: (project: Project) => void;
  readonly pin: (project: string, pinned: boolean) => Promise<boolean>;
}

export function RepositoryTabs({ projects, creations = [], summary, selected, select, pin }: RepositoryTabsProps) {
  const key = `conversation.tabs:${remoteName() ?? ""}`;
  const current = projectKey(selected);
  const [opened, setOpened] = useState(() => readTabs(key));
  const [busy, setBusy] = useState(false);
  const strip = useRef<HTMLDivElement | null>(null);
  const keys = opened.includes(current) ? opened : [...opened, current];
  useLayoutEffect(() => {
    setOpened((previous) => previous.includes(current) ? previous : [...previous, current]);
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [current]);
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(opened)); } catch {}
  }, [key, opened]);
  const valueOf = (id: string): Project => id === "all" ? undefined : id === "daily" ? null : id === "transfer" ? transferRow
    : projects.find((item) => projectKey(item.id) === id)?.id ?? id.slice(5);
  const close = (id: string) => {
    const remaining = keys.filter((item) => item !== id);
    if (current === id) select(valueOf(remaining[Math.min(keys.indexOf(id), remaining.length - 1)] ?? "all"));
    setOpened(remaining);
  };
  const add = async (id: string) => {
    setBusy(true);
    try { if (await pin(id, true)) select(id); } finally { setBusy(false); }
  };
  return <div className="agent-threads-header repository-tabs" data-mode="tabs">
    <div className="agent-threads-tabs-area">
      <SlidingTabs.Root className="agent-threads-tabs-root" value={current} activationMode="manual" onChange={(id) => select(valueOf(id))}>
        <SlidingTabs.List listRef={strip} className="agent-threads-tabs" indicatorClassName="agent-threads-fill" aria-label={text("conversation.repository")}>
          {keys.map((id) => {
            const value = valueOf(id);
            const project = projects.find((item) => sameRepository(item.id, value));
            const label = value === undefined ? text("workbench.all") : value === null ? text("conversation.daily") : value === transferRow
              ? text("conversation.transfer") : project?.label ?? value.split("/").at(-1) ?? value;
            const status = value === transferRow ? undefined : summary(value);
            const closable = keys.length > 1 || value !== undefined;
            return <SlidingTabs.Trigger key={id} value={id} className="agent-threads-tab repository-tab" title={project?.id ?? label} aria-label={label}
              data-repository={project?.id} data-attention={status?.waiting ? "waiting" : undefined}
              onAuxClick={(event) => { if (closable && event.button === 1) { event.preventDefault(); close(id); } }}
              onKeyDown={(event) => { if (closable && ["Backspace", "Delete"].includes(event.key)) { event.preventDefault(); close(id); } }}>
              <span className={cx("agent-threads-tab-close", closable ? "repository-tab-close" : "repository-tab-mark")}
                title={closable ? text("workspace.closeTab", { title: label }) : undefined}
                onClick={(event) => { if (closable) { event.stopPropagation(); close(id); } }}>
                <span className="agent-threads-tab-icon"><TabMark project={value} summary={status} /></span>
                {closable ? <span className="agent-threads-tab-x"><Icon name="x" size={14} /></span> : null}
              </span>
              <span className="agent-threads-tab-title">{label}</span>
              {project?.local ? <span className="z-badge z-badge-variant-secondary repository-tab-local">{text("workbench.local")}</span> : null}
            </SlidingTabs.Trigger>;
          })}
        </SlidingTabs.List>
      </SlidingTabs.Root>
    </div>
    <ProjectAddMenu className={buttonClass("ghost", "icon-sm", "agent-threads-icon-button")} projects={projects} creations={creations} busy={busy} pin={(id) => void add(id)} />
  </div>;
}

export function RepositoryShape() {
  return <TabShape selected='.repository-tab[aria-selected="true"]' sized=".agent-threads-tabs, .repository-tab, .repository-switcher" scroller=".agent-threads-tabs" />;
}
