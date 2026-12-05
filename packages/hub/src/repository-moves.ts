import { RepositoryName } from "@super-agent2/protocol";
import type { SQLInputValue } from "node:sqlite";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";

export interface RepositoryMove {
  readonly from: string;
  readonly to: string;
  readonly migrated: readonly { readonly what: string; readonly count: number }[];
  readonly topics: readonly string[];
}

export interface RepositoryMoves {
  canonical(repository: string): string;
  resolver(): (repository: string) => string;
  canonicalValues<T>(value: T): T;
  record(from: string, to: string): RepositoryMove | undefined;
  forget(repositories: readonly string[]): void;
}

const MoveRow = z.object({ old: z.string(), new: z.string() });
const TopicRow = z.object({ id: z.string() });
const CatalogRow = z.object({
  repository: z.string(),
  account: z.string().nullable(),
  pinned: z.number(),
  pinned_order: z.number().nullable(),
  pinned_at: z.number().nullable(),
  alias: z.string().nullable(),
  listed: z.number(),
  retained: z.number(),
  github_archived: z.number(),
  contributor: z.number(),
});

const gitHubPage = "https://github.com/";
const maximumHops = 10;

export function describeMove(move: RepositoryMove): string {
  const migrated = move.migrated.map(({ what, count }) => `${what} (${count})`);
  return `[hub] GitHub repository ${move.from} now answers as ${move.to}, after a transfer or rename on GitHub. The hub follows it under the new name: ${migrated.length === 0 ? "nothing stored referred to the old name" : `moved ${migrated.join(", ")}`}. References to ${move.from} now resolve to ${move.to}, and the old name no longer appears in the hub's lists.`;
}

export function createRepositoryMoves(database: HubDatabase, clock: Clock): RepositoryMoves {
  const { connection } = database;
  const selectMoves = connection.prepare("SELECT old, new FROM repository_moves");
  const saveMove = connection.prepare("INSERT INTO repository_moves (old, new, moved_at) VALUES (?, ?, ?) ON CONFLICT (old) DO UPDATE SET new = excluded.new, moved_at = excluded.moved_at");
  const followOn = connection.prepare("UPDATE repository_moves SET new = ? WHERE new = ? COLLATE NOCASE");
  const dropMove = connection.prepare("DELETE FROM repository_moves WHERE old = ?");
  const selectCatalog = connection.prepare("SELECT * FROM repositories WHERE repository = ?");
  const topicsOf = connection.prepare("SELECT id FROM conversations WHERE repository = ? COLLATE NOCASE");

  const moves = (): Map<string, string> => new Map(selectMoves.all().map((row) => {
    const move = MoveRow.parse(row);
    return [move.old.toLowerCase(), move.new] as const;
  }));
  const resolve = (known: ReadonlyMap<string, string>, repository: string): string => {
    let current = repository;
    for (let hop = 0; hop < maximumHops; hop += 1) {
      const next = known.get(current.toLowerCase());
      if (next === undefined) return current;
      current = next;
    }
    return current;
  };
  const rewrite = (known: ReadonlyMap<string, string>, text: string): string => {
    if (known.has(text.toLowerCase())) return resolve(known, text);
    if (!text.toLowerCase().startsWith(gitHubPage)) return text;
    const [owner, name, ...rest] = text.slice(gitHubPage.length).split("/");
    if (owner === undefined || name === undefined || !known.has(`${owner}/${name}`.toLowerCase())) return text;
    return `${gitHubPage}${[resolve(known, `${owner}/${name}`), ...rest].join("/")}`;
  };
  const deep = (known: ReadonlyMap<string, string>, value: unknown): unknown => {
    if (typeof value === "string") return rewrite(known, value);
    if (Array.isArray(value)) return value.map((item) => deep(known, item));
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, deep(known, item)]));
    }
    return value;
  };

  const run = (sql: string, ...values: SQLInputValue[]): number => Number(connection.prepare(sql).run(...values).changes);
  const renameIn = (table: string, column: string, from: string, to: string): number =>
    run(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ? COLLATE NOCASE`, to, from);
  const mergeIn = (table: string, column: string, from: string, to: string): number => {
    const moved = run(`UPDATE OR IGNORE ${table} SET ${column} = ? WHERE ${column} = ? COLLATE NOCASE`, to, from);
    run(`DELETE FROM ${table} WHERE ${column} = ? COLLATE NOCASE`, from);
    return moved;
  };
  const relink = (table: string, column: string, from: string, to: string): number => {
    const prefix = `${gitHubPage}${from}/`;
    return run(
      `UPDATE ${table} SET ${column} = ? || substr(${column}, ?) WHERE lower(substr(${column}, 1, ?)) = lower(?)`,
      `${gitHubPage}${to}/`, prefix.length + 1, prefix.length, prefix,
    );
  };
  const mergeCatalog = (from: string, to: string): number => {
    const oldRow = selectCatalog.get(from);
    if (oldRow === undefined) return 0;
    const stale = CatalogRow.parse(oldRow);
    const newRow = selectCatalog.get(to);
    if (newRow === undefined) {
      run("UPDATE repositories SET repository = ? WHERE repository = ?", to, stale.repository);
      return 1;
    }
    const kept = CatalogRow.parse(newRow);
    const pinnedHere = kept.pinned === 1;
    run("DELETE FROM repositories WHERE repository = ?", stale.repository);
    run(
      `UPDATE repositories SET repository = ?, account = ?, pinned = ?, pinned_order = ?, pinned_at = ?, alias = ?, listed = ?, retained = ?, contributor = ? WHERE repository = ?`,
      to,
      kept.account ?? stale.account,
      Math.max(kept.pinned, stale.pinned),
      pinnedHere ? kept.pinned_order : stale.pinned_order,
      pinnedHere ? kept.pinned_at : stale.pinned_at,
      kept.alias ?? stale.alias,
      Math.max(kept.listed, stale.listed),
      Math.max(kept.retained, stale.retained),
      Math.max(kept.contributor, stale.contributor),
      kept.repository,
    );
    return 1;
  };
  const mergeAccountChoice = (from: string, to: string): number => {
    const target = to.toLowerCase();
    const present = connection.prepare("SELECT 1 FROM repository_accounts WHERE repository = ? COLLATE NOCASE").get(target) !== undefined;
    if (present) {
      return run("DELETE FROM repository_accounts WHERE repository = ? COLLATE NOCASE", from) > 0 ? 1 : 0;
    }
    return run("UPDATE repository_accounts SET repository = ? WHERE repository = ? COLLATE NOCASE", target, from);
  };

  return {
    canonical: (repository) => {
      const known = moves();
      return known.size === 0 ? repository : resolve(known, repository);
    },
    resolver: () => {
      const known = moves();
      return (repository) => known.size === 0 ? repository : resolve(known, repository);
    },
    canonicalValues: <T>(value: T): T => {
      const known = moves();
      return known.size === 0 ? value : deep(known, value) as T;
    },
    record: (from, to) => {
      if (!RepositoryName.safeParse(from).success || !RepositoryName.safeParse(to).success || from.toLowerCase() === to.toLowerCase()) return undefined;
      connection.exec("BEGIN IMMEDIATE");
      try {
        const topics = topicsOf.all(from).map((row) => TopicRow.parse(row).id);
        const counted: [string, number][] = [
          ["repository settings", mergeCatalog(from, to) + mergeAccountChoice(from, to)],
          ["topics", renameIn("conversations", "repository", from, to)],
          ["tickets", renameIn("tickets", "repository", from, to) + renameIn("tickets", "project", from, to)],
          ["ticket issues", renameIn("ticket_issues", "repository", from, to)],
          ["flow projects", mergeIn("flow_projects", "project", from, to) + mergeIn("flow_conversations", "project", from, to)],
          ["flows", renameIn("flows", "project", from, to)],
          ["issue filings", renameIn("issue_filings", "repository", from, to)],
          ["repository checks", run("UPDATE OR IGNORE repository_checks SET repository = ? WHERE repository = ? COLLATE NOCASE", to, from)],
          ["pipeline times", mergeIn("pipeline_durations", "repository", from, to)],
          ["peer hand-offs", renameIn("peer_handoffs_sent", "repository", from, to) + renameIn("peer_handoffs_received", "repository", from, to)],
          ["module library records", renameIn("module_library", "library", from, to) + mergeIn("module_versions", "library", from, to) + renameIn("module_promotions", "library", from, to)],
        ];
        for (const [table, column] of [["ticket_issues", "url"], ["ticket_pull_requests", "url"], ["issue_filings", "url"], ["ticket_follow_ups", "url"], ["module_promotions", "url"]] as const) {
          relink(table, column, from, to);
        }
        dropMove.run(to);
        followOn.run(to, from);
        saveMove.run(from, to, clock.now());
        connection.exec("COMMIT");
        return { from, to, topics, migrated: counted.filter(([, count]) => count > 0).map(([what, count]) => ({ what, count })) };
      } catch (error) {
        connection.exec("ROLLBACK");
        throw error;
      }
    },
    forget: (repositories) => {
      for (const repository of repositories) dropMove.run(repository);
    },
  };
}
