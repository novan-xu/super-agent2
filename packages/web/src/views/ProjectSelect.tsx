import { text } from "@super-agent2/catalog";
import { useState } from "react";
import type { Project } from "../live/workspace-links.js";
import { Icon } from "../parts/icons.js";
import { buttonClass } from "../ui/Button.js";
import { cx } from "../ui/cx.js";
import { Menu, MenuRadio, MenuSearch, MenuSeparator } from "../ui/Menu.js";
import type { ProjectItem } from "./ProjectTabs.js";
import { shortRepositoryName } from "./RepositoryFilter.js";

const SEARCH_FROM = 8;

export function sameRepository(left: Project, right: Project): boolean {
  return typeof left === "string" && typeof right === "string" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function projectLabel(project: Project, projects: readonly ProjectItem[]): string {
  if (project === undefined) return text("workbench.all");
  if (project === null) return text("conversation.daily");
  return projects.find((row) => sameRepository(row.id, project))?.label ?? shortRepositoryName(project);
}

export function ProjectSelect({ projects, selected, select, daily = true, allLabel = text("workbench.all"), className }: {
  readonly projects: readonly ProjectItem[];
  readonly selected: Project;
  readonly select: (project: Project) => void;
  readonly daily?: boolean;
  readonly allLabel?: string;
  readonly className?: string;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const ordered = [...projects.filter((row) => row.pinned), ...projects.filter((row) => !row.pinned)];
  const matching = ordered.filter((row) => needle === "" || `${row.label} ${row.id}`.toLocaleLowerCase().includes(needle));
  const fixed = ([[undefined, allLabel], ...(daily ? [[null, text("conversation.daily")]] as const : [])] as const)
    .filter(([, label]) => needle === "" || label.toLocaleLowerCase().includes(needle));
  const label = selected === undefined ? allLabel : projectLabel(selected, projects);
  const choose = (project: Project) => { setQuery(""); select(project); };
  return <Menu label={text("projects.select")} className="project-select-menu"
    trigger={(props) => <button {...props} type="button" className={buttonClass("ghost", "sm", cx("project-select", className))}
      aria-label={text("projects.current", { project: label })} title={typeof selected === "string" ? selected : projectLabel(selected, projects)}>
      <Icon name={selected === null ? "calendar" : "repo"} />
      <span className="project-select-label">{label}</span>
      <svg className="project-select-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9.5l6 6 6-6" /></svg>
    </button>}>
    {projects.length + 2 > SEARCH_FROM ? <MenuSearch label={text("projects.search")} value={query} change={setQuery} /> : null}
    {fixed.map(([value, name]) => <MenuRadio key={value === undefined ? "all" : "daily"} value={value === undefined ? "all" : "daily"} checked={sameRepository(selected, value)} closeOnSelect onSelect={() => choose(value)}>{name}</MenuRadio>)}
    {matching.length === 0 ? null : <>
      {fixed.length === 0 ? null : <MenuSeparator />}
      <div className="project-select-list">
        {matching.map((row) => <MenuRadio key={row.id} value={row.id} checked={sameRepository(selected, row.id)} closeOnSelect onSelect={() => choose(row.id)}
          trailing={row.local === true ? text("workbench.local") : undefined}>{row.label}</MenuRadio>)}
      </div>
    </>}
    {matching.length + fixed.length === 0 ? <p className="project-select-empty">{text("projects.none")}</p> : null}
  </Menu>;
}
