import { type GitHubAccount, gitHubAccounts, RepositoryName } from "@super-agent2/protocol";
import type { Clock } from "./clock.js";
import type { CredentialSource } from "./credentials.js";
import { createGitHubApi, type Fetch, type GitHubApi, type GitHubRepository } from "./github-api.js";
import type { DiscoveredRepository, RepositoryAccounts } from "./repositories.js";
import type { RepositoryMove } from "./repository-moves.js";

const refreshCooldown = 60_000;
const checkLifetime = 24 * 60 * 60 * 1000;
const checksInParallel = 5;

interface DiscoveryOptions {
  readonly repositories: RepositoryAccounts;
  readonly credentials: CredentialSource;
  readonly clock: Clock;
  readonly fetch: Fetch;
  readonly base?: string;
  readonly changed: () => void;
  readonly report: (line: string) => void;
  readonly moved?: (move: RepositoryMove) => void;
}

interface CommitCheck {
  readonly pushedAt: string | null;
  readonly branch: string;
  readonly checkedAt: number;
  readonly authored: boolean;
}

export function createRepositoryDiscovery(options: DiscoveryOptions) {
  const stop = new AbortController();
  const { signal } = stop;
  let startedAt = -Infinity;
  let pending: Promise<void> | undefined;
  let previousChecks = new Map<string, CommitCheck>();
  const unresolved = new Map<string, number>();

  const followMoves = async (now: number, apis: ReadonlyMap<GitHubAccount, GitHubApi>, seen: ReadonlySet<string>): Promise<RepositoryMove[]> => {
    const stored = new Map<string, string>();
    for (const name of [...options.repositories.list().map(({ repository }) => repository), ...options.repositories.conversationNames()]) {
      const key = name.toLowerCase();
      const checked = unresolved.get(key);
      if (!RepositoryName.safeParse(name).success || seen.has(key) || (checked !== undefined && now - checked < checkLifetime)) continue;
      stored.set(key, name);
    }
    const found: { readonly from: string; readonly to: string }[] = [];
    const names = [...stored.values()];
    for (let offset = 0; offset < names.length; offset += checksInParallel) {
      signal.throwIfAborted();
      await Promise.all(names.slice(offset, offset + checksInParallel).map(async (name) => {
        const api = apis.get(options.repositories.accountOf(name)) ?? apis.values().next().value;
        if (api === undefined) return;
        const answer = await api.repository(name).catch(() => undefined);
        if (answer === undefined) return;
        if (answer === null || answer.full_name.toLowerCase() === name.toLowerCase()) {
          unresolved.set(name.toLowerCase(), now);
          return;
        }
        found.push({ from: name, to: answer.full_name });
      }));
    }
    signal.throwIfAborted();
    return found.flatMap(({ from, to }) => {
      const move = options.repositories.move(from, to);
      return move === undefined ? [] : [move];
    });
  };

  const discover = async (now: number) => {
    const accounts: GitHubAccount[] = [];
    const apis = new Map<GitHubAccount, GitHubApi>();
    const seen = new Set<string>();
    const found = new Map<string, DiscoveredRepository>();
    const checked = new Map<string, CommitCheck>();
    const observe = (row: GitHubRepository, account: GitHubAccount | null) => {
      const key = row.full_name.toLowerCase();
      const existing = found.get(key);
      if (existing === undefined || row.archived || (!existing.archived && existing.account === null)) {
        found.set(key, { repository: row.full_name, account, archived: row.archived });
      }
    };

    for (const account of gitHubAccounts) {
      signal.throwIfAborted();
      const credentials = options.credentials(account);
      if (!credentials.ok) continue;
      const token = credentials.credentials.GITHUB_TOKEN ?? credentials.credentials.GH_TOKEN;
      if (!token) continue;
      const api = createGitHubApi({ fetch: options.fetch, token, signal, ...(options.base === undefined ? {} : { base: options.base }) });
      const personal = account === "novan-xu";
      const rows = await api.repositories(personal ? "owner" : "owner,collaborator,organization_member");
      accounts.push(account);
      apis.set(account, api);
      for (const row of rows) seen.add(row.full_name.toLowerCase());
      if (personal) {
        for (const row of rows) {
          if (row.owner.login.toLowerCase() === account) observe(row, row.archived ? null : account);
        }
        continue;
      }
      for (const row of rows.filter((row) => row.archived)) observe(row, null);
      const candidates = rows.filter((row) => !row.archived);
      for (let offset = 0; offset < candidates.length; offset += checksInParallel) {
        signal.throwIfAborted();
        const batch = candidates.slice(offset, offset + checksInParallel);
        await Promise.all(batch.map(async (row) => {
          const key = row.full_name.toLowerCase();
          const last = previousChecks.get(key);
          const check = last !== undefined && last.pushedAt === row.pushed_at && last.branch === row.default_branch && now - last.checkedAt < checkLifetime
            ? last
            : { pushedAt: row.pushed_at, branch: row.default_branch, checkedAt: now, authored: await api.hasAuthoredCommits(row.full_name, account) };
          checked.set(key, check);
          observe(row, check.authored ? account : null);
        }));
      }
    }
    if (!signal.aborted && accounts.length > 0) {
      options.repositories.replaceDiscovered(accounts, [...found.values()]);
      previousChecks = checked;
      const moves = await followMoves(now, apis, seen);
      options.changed();
      for (const move of moves) options.moved?.(move);
    }
  };

  return {
    refresh: (): Promise<void> => {
      if (pending !== undefined) return pending;
      const now = options.clock.now();
      if (signal.aborted || now - startedAt < refreshCooldown) return Promise.resolve();
      startedAt = now;
      pending = discover(now).catch((error: unknown) => {
        if (!signal.aborted) options.report(`Refreshing GitHub repositories failed: ${error instanceof Error ? error.message : String(error)}`);
      }).finally(() => { pending = undefined; });
      return pending;
    },
    close: () => stop.abort(),
  };
}
