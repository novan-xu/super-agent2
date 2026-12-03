import type { LocalProject, RepositoryAccount } from "@super-agent2/protocol";

export interface ProjectOption {
  readonly repository: string;
  readonly label: string;
}

export function shortRepositoryName(repository: string): string {
  return repository.split("/").at(-1) ?? repository;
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
