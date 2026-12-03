import { text } from "@super-agent2/catalog";
import type { FlowSummary } from "@super-agent2/protocol";
import { type ReactNode, useState } from "react";
import { Icon } from "../parts/icons.js";
import { Menu, MenuItem } from "../ui/Menu.js";
import { projectLabel } from "./ProjectSelect.js";
import type { ProjectItem } from "./ProjectTabs.js";

export function FlowBrowser({ id, flows, projects, current, select, triggersOnly, toggleFilter, create, importFlow, distil, busy, summary, runBadge, children }: {
  readonly id: string;
  readonly flows: readonly FlowSummary[];
  readonly projects: readonly ProjectItem[];
  readonly current: string | undefined;
  readonly select: (id: string) => void;
  readonly triggersOnly: boolean;
  readonly toggleFilter: () => void;
  readonly create: () => void;
  readonly importFlow: () => void;
  readonly distil: (() => void) | undefined;
  readonly busy: boolean;
  readonly runBadge: string | undefined;
  readonly summary: (flow: FlowSummary) => string;
  readonly children?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const groups = new Map<string, FlowSummary[]>();
  for (const flow of flows) {
    const project = flow.project?.toLowerCase() ?? null;
    const key = `${project ?? ""}|${flow.workstream ?? ""}`;
    if (triggersOnly && flow.triggers.length === 0) continue;
    if (!`${flow.title} ${flow.description} ${flow.project ?? ""} ${projectLabel(project, projects)}`.toLocaleLowerCase().includes(needle)) continue;
    const group = groups.get(key) ?? [];
    group.push(flow);
    groups.set(key, group);
  }
  return <aside id={id} className="flows-list topic-browser sidebar" aria-label={text("flows.list")}>
    <div className="sidebar-topbar"><h2 className="repository-browser-title sidebar-server-name">{text("flows.listTitle")}</h2></div>
    <div className="sidebar-search-wrap topic-search">
      <label className="search-field sidebar-search-trigger"><Icon name="search" />
        <input type="search" aria-label={text("flows.search")} placeholder={text("flows.search")} value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <button type="button" className={`flows-filter sidebar-icon-button sidebar-filter-button${triggersOnly ? " sidebar-filter-button-active" : ""}`}
        aria-pressed={triggersOnly} aria-label={text("flows.filter.triggers")} title={text("flows.filter.triggers")} onClick={toggleFilter}>
        <Icon name="filter" />{triggersOnly ? <span className="sidebar-filter-dot" /> : null}
      </button>
      <Menu label={text("flows.new")} placement="bottom-end" trigger={(props) =>
        <button {...props} className="flows-add-menu sidebar-icon-button sidebar-new-button" type="button" disabled={busy} aria-label={text("flows.new")}><Icon name="plus" /></button>}>
        <MenuItem className="flows-new" onSelect={create}><Icon name="plus" />{text("flows.new")}</MenuItem>
        <MenuItem onSelect={importFlow}><Icon name="doc" />{text("flows.import")}</MenuItem>
        {distil === undefined ? null : <MenuItem className="flows-new-distil" onSelect={distil}><Icon name="flow" />{text("flows.newDistil")}</MenuItem>}
      </Menu>
    </div>
    <div className="topic-browser-scroll">
      {[...groups].map(([key, rows]) => <section key={key} className="flows-group">
        <h3>{projectLabel(rows[0]!.project, projects)}{rows[0]!.workstream ? <span className="flows-group-workstream muted"> · {rows[0]!.workstream === "project" ? text("flows.workstream.project") : text("flows.workstream.badge", { workstream: rows[0]!.workstream })}</span> : null}</h3>
        <ul className="topic-rows">{rows.map((flow) => <li key={flow.id} className="sidebar-agent-item">
          <button type="button" className={`flows-item agent-row${current === flow.id ? " agent-row-active" : ""}`} aria-current={current === flow.id ? "true" : undefined} onClick={() => select(flow.id)}>
            <span className="agent-row-avatar"><span className="topic-avatar-mark"><Icon name="flow" /></span></span>
            <span className="agent-row-copy">
              <span className="agent-row-heading"><span className="agent-row-title">
                <span className="agent-row-name"><strong title={flow.title} dir="auto">{flow.title}</strong></span>
                {current === flow.id && runBadge ? <span className="z-badge z-badge-variant-warning-light agent-role-badge">{runBadge}</span> : flow.pending > 0 ? <span className="z-badge z-badge-variant-warning-light agent-role-badge">{text("flows.state.pending")}</span> : null}
              </span></span>
              <span className={flow.triggers.length > 0 ? "agent-row-preview flows-trigger" : "agent-row-preview"} title={summary(flow)}>{summary(flow)}</span>
            </span>
          </button>
        </li>)}</ul>
      </section>)}
      {groups.size > 0 ? null : <p className="rail-empty">{text(needle || triggersOnly ? "flows.noMatch" : "flows.listEmpty")}</p>}
      {children}
    </div>
  </aside>;
}
