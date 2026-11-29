import type { Conversation, LocalProject, RepositoryAccount, Ticket } from "@super-agent2/protocol";
import { useMemo } from "react";
import type { WaitingState } from "../live/waiting.js";
import { type ProjectItem, ProjectTabs } from "./ProjectTabs.js";

interface RepositoryTabsProps {
  readonly repositories: readonly RepositoryAccount[];
  readonly localProjects?: readonly LocalProject[];
  readonly tickets: readonly Ticket[];
  readonly topics: readonly Conversation[];
  readonly waiting: WaitingState;
  readonly selected: string | null | undefined;
  readonly select: (repository: string | null | undefined) => void;
  readonly pin: (repository: string, pinned: boolean) => Promise<boolean>;
  readonly order: (repositories: readonly string[]) => Promise<boolean>;
}

export function RepositoryTabs({ repositories, localProjects = [], ...rest }: RepositoryTabsProps) {
  const projects = useMemo<ProjectItem[]>(() => [
    ...repositories.filter((row) => row.pinned).sort((a, b) =>
      (a.pinnedOrder ?? 0) - (b.pinnedOrder ?? 0) || (a.alias ?? a.repository).localeCompare(b.alias ?? b.repository) || a.repository.localeCompare(b.repository))
      .map((row) => ({ id: row.repository, label: row.alias ?? row.repository, pinned: true })),
    ...repositories.filter((row) => !row.pinned).map((row) => ({ id: row.repository, label: row.alias ?? row.repository, pinned: false })),
    ...localProjects.filter((project) => project.active).map((project) => ({ id: project.id, label: project.name, pinned: true, local: true, fixed: true })),
  ], [repositories, localProjects]);
  return <ProjectTabs projects={projects} {...rest} />;
}
