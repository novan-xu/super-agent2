import { text } from "@super-agent2/catalog";
import type { LocalProject, RepositoryAccount } from "@super-agent2/protocol";

export interface ProjectOption {
  readonly repository: string;
  readonly label: string;
}

export function repositoryOptions(
  configured: readonly RepositoryAccount[],
  locals: readonly LocalProject[],
  known: readonly string[],
): ProjectOption[] {
  const projects = new Map<string, ProjectOption>();
  const add = (repository: string, label = repository) => {
    const key = repository.toLowerCase();
    if (!projects.has(key)) projects.set(key, { repository, label });
  };
  const pinned = configured.filter((row) => row.pinned).sort((a, b) =>
    (a.pinnedOrder ?? 0) - (b.pinnedOrder ?? 0) || (a.alias ?? a.repository).localeCompare(b.alias ?? b.repository));
  for (const row of pinned) add(row.repository, row.alias ?? row.repository);
  for (const project of locals) if (project.active) add(project.id, project.name);
  const remaining = configured.filter((row) => !row.pinned).map((row) => ({ repository: row.repository, label: row.alias ?? row.repository }));
  for (const row of remaining.sort((a, b) => a.label.localeCompare(b.label))) add(row.repository, row.label);
  for (const repository of known) add(repository);
  return [...projects.values()];
}

const dailyValue = ":daily";

export function RepositoryFilter({ projects, value, select, daily = false }: {
  readonly projects: readonly ProjectOption[];
  readonly value: string | null | undefined;
  readonly select: (repository: string | null | undefined) => void;
  readonly daily?: boolean;
}) {
  return <select className="ui-native-select repository-filter" data-size="md" aria-label={text("conversation.repository")}
    value={value === null ? dailyValue : value?.toLowerCase() ?? ""} onChange={(event) => {
      const key = event.target.value;
      select(key === dailyValue ? null : projects.find(({ repository }) => repository.toLowerCase() === key)?.repository);
    }}>
    <option value="">{text(daily ? "workbench.all" : "conversation.repositories.all")}</option>
    {daily ? <option value={dailyValue}>{text("conversation.daily")}</option> : null}
    {projects.map(({ repository, label }) => <option key={repository} value={repository.toLowerCase()}>{label}</option>)}
  </select>;
}
