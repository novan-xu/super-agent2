import { text } from "@super-agent2/catalog";
import type { LocalProject, MachineStatus } from "@super-agent2/protocol";
import { Icon } from "../parts/icons.js";
import { MachineReach } from "./NewProjectDialogs.js";
import type { ProjectItem } from "./ProjectTabs.js";

export interface FlowsViewProps {
  readonly projects: readonly ProjectItem[];
  readonly selected: string | undefined;
  readonly localProjects: readonly LocalProject[];
  readonly machines: readonly MachineStatus[];
}

function Empty({ icon, title, hint }: { readonly icon: "flow" | "chat" | "folder"; readonly title: string; readonly hint: string }) {
  return <div className="empty flows-empty">
    <Icon name={icon} />
    <strong>{title}</strong>
    <span>{hint}</span>
  </div>;
}

export function FlowsView({ projects, selected, localProjects, machines }: FlowsViewProps) {
  const project = selected === undefined ? undefined : projects.find((row) => row.id.toLowerCase() === selected.toLowerCase());
  const local = project?.local === true ? localProjects.find((row) => row.id === project.id) : undefined;
  const pinned = projects.some((row) => row.pinned);
  return <div className="flows" data-project={project?.id}>
    <header className="flows-head">
      {project === undefined ? <p className="muted">{text(pinned ? "flows.allHint" : "flows.noPinned")}</p> : <>
        <h2 className="od-truncate">{project.label}</h2>
        <span className="chip">{text(project.local === true ? "flows.kind.local" : "flows.kind.repository")}</span>
        {local === undefined ? <span className="chip chip--mono od-truncate" title={project.id}>{project.id}</span> : <span className="chip chip--mono od-truncate" title={local.path}><Icon name="folder" />{local.path}</span>}
      </>}
    </header>
    <section className="flows-pane flows-list" aria-label={text("flows.list")}>
      <div className="section-head">
        <h2>{text("flows.listTitle")}</h2>
        <span className="count">0</span>
      </div>
      <Empty icon="flow" title={text("flows.listEmpty")} hint={text("flows.listEmptyHint")} />
      {local === undefined ? null : <MachineReach project={local} machines={machines} />}
      <p className="flows-readonly muted">{text("flows.readOnly")}</p>
    </section>
    <section className="flows-pane flows-canvas" aria-label={text("flows.canvas")}>
      <Empty icon="folder" title={text("flows.canvasEmpty")} hint={text("flows.canvasEmptyHint")} />
    </section>
    <section className="flows-pane flows-chat" aria-label={text("flows.conversation")}>
      <Empty icon="chat" title={text("flows.conversationEmpty")} hint={text("flows.conversationEmptyHint")} />
    </section>
  </div>;
}
