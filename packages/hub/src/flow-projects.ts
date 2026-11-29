import { ProjectName } from "@super-agent2/protocol";
import { z } from "zod";
import type { HubDatabase } from "./database.js";

export interface FlowProjects {
  list(): string[];
  setPinned(project: string, pinned: boolean): boolean;
  setOrder(projects: readonly string[]): boolean;
}

const Row = z.object({ project: z.string() });

export function createFlowProjects(database: HubDatabase, known: (project: string) => string | undefined): FlowProjects {
  const { connection } = database;
  const selectAll = connection.prepare("SELECT project FROM flow_projects ORDER BY position, project");
  const insert = connection.prepare("INSERT OR IGNORE INTO flow_projects (project, position) VALUES (?, (SELECT coalesce(max(position), 0) + 1 FROM flow_projects))");
  const remove = connection.prepare("DELETE FROM flow_projects WHERE project = ?");
  const move = connection.prepare("UPDATE flow_projects SET position = ? WHERE project = ?");
  const list = () => selectAll.all().map((row) => Row.parse(row).project);
  return {
    list,
    setPinned: (project, pinned) => {
      if (!ProjectName.safeParse(project).success) return false;
      if (!pinned) {
        remove.run(project);
        return true;
      }
      const name = known(project);
      if (name === undefined) return false;
      insert.run(name);
      return true;
    },
    setOrder: (projects) => {
      connection.exec("BEGIN IMMEDIATE");
      try {
        const current = new Map(list().map((name) => [name.toLowerCase(), name]));
        const keys = projects.map((name) => name.toLowerCase());
        if (keys.length !== current.size || new Set(keys).size !== current.size || keys.some((key) => !current.has(key))) {
          connection.exec("ROLLBACK");
          return false;
        }
        keys.forEach((key, index) => move.run(index + 1, current.get(key)!));
        connection.exec("COMMIT");
        return true;
      } catch (error) {
        connection.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

