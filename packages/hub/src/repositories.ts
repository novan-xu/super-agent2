import { GitHubAccount, isLocalProjectId, type RepositoryAccount, RepositoryName, SidebarOrder } from "@super-agent2/protocol";
import { z } from "zod";
import type { Clock } from "./clock.js";
import type { HubDatabase } from "./database.js";
import { accountFor } from "./filing.js";
import { createRepositoryMoves, type RepositoryMove } from "./repository-moves.js";

export interface RepositoryAccounts {
  accountOf(repository: string): GitHubAccount;
  conversationNames(): string[];
  list(): RepositoryAccount[];
  set(repository: string, account: GitHubAccount): boolean;
  link(repository: string, account: GitHubAccount): void;
  setPinned(repository: string, pinned: boolean): boolean;
  pinForWork(repository: string): boolean;
  sweepInactive(): number;
  sidebarOrder(): string[] | undefined;
  setOrder(repositories: readonly string[], sidebar?: readonly string[]): boolean;
  setAlias(repository: string, alias: string | null): boolean;
  setContributor(repository: string, contributor: boolean): ContributorChange;
  isContributor(repository: string): boolean;
  replaceDiscovered(accounts: readonly GitHubAccount[], found: readonly DiscoveredRepository[]): void;
  canonical(repository: string): string;
  canonicalValues<T>(value: T): T;
  move(from: string, to: string): RepositoryMove | undefined;
}

export type ContributorChange = "changed" | "not_found" | "busy";

export function isContributorRepository(repositories: Pick<RepositoryAccounts, "isContributor"> | undefined, repository: string | null | undefined): boolean {
  return repositories !== undefined && typeof repository === "string" && RepositoryName.safeParse(repository).success && repositories.isContributor(repository);
}

export interface DiscoveredRepository {
  readonly repository: string;
  readonly account: GitHubAccount | null;
  readonly archived: boolean;
}

const NameRow = z.object({ repository: z.string() });
const AccountRow = z.object({ repository: z.string(), account: z.string() });
const PinStateRow = z.object({ repository: z.string(), pinned: z.number(), github_archived: z.number() });
const CatalogRow = z.object({
  repository: z.string(),
  account: GitHubAccount.nullable(),
  pinned: z.number(),
  pinned_order: z.number().nullable(),
  alias: z.string().nullable(),
  listed: z.number(),
  retained: z.number(),
  github_archived: z.number(),
  contributor: z.number(),
});
const ContributorRow = z.object({ contributor: z.number() });

function sortedNames(names: ReadonlyMap<string, string>): string[] {
  return [...names.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, name]) => name);
}

export function createRepositoryAccounts(database: HubDatabase, clock: Clock, source?: string): RepositoryAccounts {
  const { connection } = database;
  const moves = createRepositoryMoves(database, clock);
  const readSidebar = connection.prepare("SELECT value FROM hub_settings WHERE key = 'sidebar_order'");
  const writeSidebar = connection.prepare("INSERT INTO hub_settings (key, value, updated_at) VALUES ('sidebar_order', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at");
  const sidebarOrder = () => {
    const row = readSidebar.get();
    if (!row) return undefined;
    try {
      return SidebarOrder.parse(JSON.parse(z.string().parse(row["value"]))).map((id) => id.includes("/") ? moves.canonical(id) : id);
    } catch { return undefined; }
  };
  const saveSidebar = (order: readonly string[]) => writeSidebar.run(JSON.stringify(order), clock.now());
  const removeFromSidebar = (removed: readonly string[]) => {
    const order = sidebarOrder();
    if (!order) return;
    const keys = new Set(removed.map((id) => id.toLowerCase()));
    saveSidebar(order.filter((id) => !keys.has(id.toLowerCase())));
  };
  const selectNames = connection.prepare(
    "SELECT DISTINCT coalesce(repository, project) AS repository FROM tickets WHERE repository IS NOT NULL OR project IS NOT NULL",
  );
  const selectChosen = connection.prepare("SELECT repository, account FROM repository_accounts");
  const selectLocalNames = connection.prepare(
    "SELECT id AS repository FROM local_projects WHERE active = 1 UNION SELECT project AS repository FROM tickets WHERE repository IS NULL AND project LIKE 'local:%'",
  );
  const selectOne = connection.prepare("SELECT repository, account FROM repository_accounts WHERE repository = ?");
  const selectCatalog = connection.prepare("SELECT * FROM repositories");
  const selectDiscoveredAccount = connection.prepare("SELECT account FROM repositories WHERE repository = ?");
  const upsert = connection.prepare(
    "INSERT INTO repository_accounts (repository, account, updated_at) VALUES (?, ?, ?) ON CONFLICT (repository) DO UPDATE SET account = excluded.account, updated_at = excluded.updated_at",
  );
  const remove = connection.prepare("DELETE FROM repository_accounts WHERE repository = ?");
  const setPin = connection.prepare(
    `INSERT INTO repositories (repository, pinned, pinned_order, pinned_at)
     VALUES (?, ?, CASE WHEN ? = 1 THEN (SELECT coalesce(max(pinned_order), 0) + 1 FROM repositories) ELSE NULL END, ?)
     ON CONFLICT (repository) DO UPDATE SET pinned = excluded.pinned,
       pinned_order = CASE WHEN excluded.pinned = 0 THEN NULL WHEN repositories.pinned = 1 THEN repositories.pinned_order ELSE excluded.pinned_order END,
       pinned_at = excluded.pinned_at`,
  );
  const selectPinState = connection.prepare("SELECT repository, pinned, github_archived FROM repositories WHERE repository = ?");
  const linkRow = connection.prepare(
    `INSERT INTO repositories (repository, account, retained) VALUES (?, ?, 1)
     ON CONFLICT (repository) DO UPDATE SET account = excluded.account, retained = 1, github_archived = 0`,
  );
  const setAlias = connection.prepare("INSERT INTO repositories (repository, alias) VALUES (?, ?) ON CONFLICT (repository) DO UPDATE SET alias = excluded.alias");
  const setContributor = connection.prepare("INSERT INTO repositories (repository, contributor) VALUES (?, ?) ON CONFLICT (repository) DO UPDATE SET contributor = excluded.contributor");
  const selectContributor = connection.prepare("SELECT contributor FROM repositories WHERE repository = ?");
  const selectRunning = connection.prepare(
    "SELECT 1 FROM tickets WHERE (repository = ? COLLATE NOCASE OR project = ? COLLATE NOCASE) AND state IN ('working', 'verifying') LIMIT 1",
  );
  const clearListed = connection.prepare("UPDATE repositories SET listed = 0 WHERE account = ? AND listed = 1");
  const record = connection.prepare(`
    INSERT INTO repositories (repository, account, listed, github_archived) VALUES (?, ?, ?, ?)
    ON CONFLICT (repository) DO UPDATE SET
      repository = excluded.repository,
      account = CASE WHEN repositories.listed = 1 AND repositories.account = 'novan-xu'
        THEN repositories.account ELSE coalesce(excluded.account, repositories.account) END,
      listed = CASE WHEN excluded.github_archived = 1 THEN 0 ELSE max(repositories.listed, excluded.listed) END,
      github_archived = excluded.github_archived
  `);

  const chosen = (): Map<string, GitHubAccount> => {
    const map = new Map<string, GitHubAccount>();
    for (const row of selectChosen.all()) {
      const value = AccountRow.parse(row);
      const account = GitHubAccount.safeParse(value.account);
      if (account.success) {
        map.set(value.repository, account.data);
      }
    }
    return map;
  };

  const knownNames = (overrides: ReadonlyMap<string, GitHubAccount>) => {
    const names = selectNames.all().map((row) => NameRow.parse(row).repository);
    if (source !== undefined) names.push(source);
    const known = new Map<string, string>();
    for (const name of [...names, ...overrides.keys()].map(moves.resolver())) {
      const key = name.toLowerCase();
      if (RepositoryName.safeParse(name).success && !known.has(key)) known.set(key, name);
    }
    return known;
  };
  const defaultAccount = (repository: string) => {
    const account = GitHubAccount.safeParse(selectDiscoveredAccount.get(repository)?.account);
    return account.success ? account.data : accountFor(repository);
  };
  const list = (): RepositoryAccount[] => {
    const overrides = chosen();
    const names = knownNames(overrides);
    const canonical = moves.resolver();
    const catalog = new Map(selectCatalog.all().map((row) => CatalogRow.parse(row))
      .filter((stored) => canonical(stored.repository) === stored.repository)
      .map((stored) => [stored.repository.toLowerCase(), stored] as const));
    for (const [key, stored] of catalog) {
      if (stored.github_archived === 1) names.delete(key);
      else if (stored.listed === 1 || stored.retained === 1 || stored.pinned === 1) names.set(key, stored.repository);
    }
    return sortedNames(names).map((repository) => {
      const key = repository.toLowerCase();
      const stored = catalog.get(key);
      const override = overrides.get(key);
      return { repository, account: override ?? stored?.account ?? accountFor(repository), chosen: override !== undefined, pinned: stored?.pinned === 1, ...(stored?.pinned_order == null ? {} : { pinnedOrder: stored.pinned_order }), ...(stored?.alias == null ? {} : { alias: stored.alias }), ...(stored?.contributor === 1 ? { contributor: true } : {}) };
    });
  };

  return {
    accountOf: (given) => {
      const repository = moves.canonical(given);
      const row = selectOne.get(repository.toLowerCase());
      const account = row === undefined ? undefined : GitHubAccount.safeParse(AccountRow.parse(row).account);
      return account?.success === true ? account.data : defaultAccount(repository);
    },
    conversationNames: () => {
      const names = knownNames(chosen());
      for (const row of selectLocalNames.all()) {
        const name = NameRow.parse(row).repository;
        if (isLocalProjectId(name)) names.set(name.toLowerCase(), name);
      }
      return sortedNames(names);
    },
    list,
    set: (given, account) => {
      const repository = moves.canonical(given);
      if (!RepositoryName.safeParse(repository).success) {
        return false;
      }
      const key = repository.toLowerCase();
      if (account === defaultAccount(repository)) {
        remove.run(key);
      } else {
        upsert.run(key, account, clock.now());
      }
      return true;
    },
    link: (given, account) => {
      const repository = moves.canonical(given);
      const known = list().find((row) => row.repository.toLowerCase() === repository.toLowerCase());
      linkRow.run(known?.repository ?? repository, account);
    },
    setPinned: (repository, pinned) => {
      const key = moves.canonical(repository).toLowerCase();
      const known = list().find((row) => row.repository.toLowerCase() === key);
      if (known === undefined) return false;
      setPin.run(known.repository, Number(pinned), Number(pinned), pinned ? clock.now() : null);
      if (!pinned) removeFromSidebar([known.repository]);
      return true;
    },
    pinForWork: (given) => {
      const repository = moves.canonical(given);
      if (!RepositoryName.safeParse(repository).success) return false;
      const row = selectPinState.get(repository);
      const stored = row === undefined ? undefined : PinStateRow.parse(row);
      if (stored !== undefined && (stored.pinned === 1 || stored.github_archived === 1)) return false;
      setPin.run(stored?.repository ?? repository, 1, 1, clock.now());
      return true;
    },
    sweepInactive: () => {
      const cutoff = clock.now() - 7 * 24 * 60 * 60_000;
      const inactive = connection.prepare(`
        SELECT r.repository FROM repositories r
        WHERE r.pinned = 1 AND r.pinned_at <= ?
          AND NOT EXISTS (SELECT 1 FROM tickets t WHERE (t.repository = r.repository COLLATE NOCASE OR t.project = r.repository COLLATE NOCASE)
            AND (t.state IN ('pending', 'waiting', 'working', 'verifying')
              OR EXISTS (SELECT 1 FROM ticket_moves m WHERE m.ticket_id = t.id AND m.at > ?)
              OR EXISTS (SELECT 1 FROM ticket_pull_requests p WHERE p.ticket_id = t.id AND p.merged_at > ?)))
          AND NOT EXISTS (SELECT 1 FROM conversations c JOIN conversation_entries e ON e.conversation_id = c.id
            WHERE c.repository = r.repository COLLATE NOCASE AND e.kind IN ('owner', 'text', 'notice') AND e.created_at > ?)
      `).all(cutoff, cutoff, cutoff, cutoff).map((row) => NameRow.parse(row).repository);
      const retain = connection.prepare("UPDATE repositories SET retained = 1 WHERE repository = ?");
      connection.exec("BEGIN IMMEDIATE");
      try {
        if (inactive.length) removeFromSidebar(inactive);
        for (const repository of inactive) {
          retain.run(repository);
          setPin.run(repository, 0, 0, null);
        }
        connection.exec("COMMIT");
      } catch (error) { connection.exec("ROLLBACK"); throw error; }
      return inactive.length;
    },
    sidebarOrder,
    setOrder: (order, sidebar) => {
      connection.exec("BEGIN IMMEDIATE");
      try {
        const pinned = list().filter((row) => row.pinned);
        const names = new Map(pinned.map((row) => [row.repository.toLowerCase(), row.repository]));
        const keys = order.map((name) => name.toLowerCase());
        if (keys.length !== names.size || new Set(keys).size !== names.size || keys.some((key) => !names.has(key))) {
          connection.exec("ROLLBACK");
          return false;
        }
        const update = connection.prepare("UPDATE repositories SET pinned_order = ? WHERE repository = ?");
        keys.forEach((key, index) => update.run(index + 1, names.get(key)!));
        const previous = sidebarOrder();
        if (sidebar) saveSidebar(sidebar);
        else if (previous) {
          const reordered = keys.map((key) => names.get(key)!);
          let index = 0;
          const mixed = previous.flatMap((id) => !id.includes("/") ? [id] : index < reordered.length ? [reordered[index++]!] : []);
          saveSidebar([...mixed, ...reordered.slice(index)]);
        }
        connection.exec("COMMIT");
        return true;
      } catch (error) { connection.exec("ROLLBACK"); throw error; }
    },
    setAlias: (repository, alias) => {
      const key = moves.canonical(repository).toLowerCase();
      const known = list().find((row) => row.repository.toLowerCase() === key);
      if (known === undefined) return false;
      setAlias.run(known.repository, alias?.trim() || null);
      return true;
    },
    setContributor: (repository, contributor) => {
      const key = moves.canonical(repository).toLowerCase();
      const known = list().find((row) => row.repository.toLowerCase() === key);
      if (known === undefined) return "not_found";
      if ((known.contributor === true) === contributor) return "changed";
      if (selectRunning.get(known.repository, known.repository) !== undefined) return "busy";
      setContributor.run(known.repository, Number(contributor));
      return "changed";
    },
    isContributor: (given) => {
      const row = selectContributor.get(moves.canonical(given));
      return row !== undefined && ContributorRow.parse(row).contributor === 1;
    },
    replaceDiscovered: (accounts, found) => {
      connection.exec("BEGIN IMMEDIATE");
      try {
        for (const account of accounts) clearListed.run(account);
        for (const { repository, account, archived } of found) {
          record.run(repository, account, Number(account !== null && !archived), Number(archived));
        }
        moves.forget(found.map(({ repository }) => repository));
        connection.exec("COMMIT");
      } catch (error) {
        connection.exec("ROLLBACK");
        throw error;
      }
    },
    canonical: moves.canonical,
    canonicalValues: moves.canonicalValues,
    move: moves.record,
  };
}
