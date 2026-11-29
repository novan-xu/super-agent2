import { type GitHubAccount, gitHubAccounts, type RepositoryProject } from "@super-agent2/protocol";
import type { CredentialSource } from "./credentials.js";
import { createGitHubApi, type Fetch, ForgeError, type GitHubApi } from "./github-api.js";
import type { RepositoryAccounts } from "./repositories.js";

export type RepositoryProjectOutcome =
  | { readonly ok: true; readonly repository: string; readonly account: GitHubAccount; readonly created: boolean }
  | { readonly ok: false; readonly status: 404 | 409 | 502 | 503; readonly error: "not_found" | "conflict" | "unavailable"; readonly reason: string };

export interface ProjectRepositories {
  add(request: RepositoryProject): Promise<RepositoryProjectOutcome>;
}

export interface ProjectRepositoriesOptions {
  readonly repositories: RepositoryAccounts;
  readonly credentials: CredentialSource;
  readonly fetch: Fetch;
  readonly base?: string | undefined;
}

export function createProjectRepositories(options: ProjectRepositoriesOptions): ProjectRepositories {
  const apiFor = (account: GitHubAccount): GitHubApi | string => {
    const found = options.credentials(account);
    if (!found.ok) return found.reason;
    const token = found.credentials.GITHUB_TOKEN ?? found.credentials.GH_TOKEN;
    if (token === undefined || token === "") return `There is no GitHub token for ${account}.`;
    return createGitHubApi({ fetch: options.fetch, token, ...(options.base === undefined ? {} : { base: options.base }) });
  };
  const unavailable = (reason: string): RepositoryProjectOutcome => ({ ok: false, status: 503, error: "unavailable", reason });
  const failed = (error: unknown): RepositoryProjectOutcome => ({ ok: false, status: 502, error: "unavailable", reason: error instanceof Error ? error.message : String(error) });

  return {
    add: async (request) => {
      if ("repository" in request) {
        const preferred = options.repositories.accountOf(request.repository);
        const accounts = [preferred, ...gitHubAccounts.filter((account) => account !== preferred)];
        const reasons: string[] = [];
        for (const account of accounts) {
          const api = apiFor(account);
          if (typeof api === "string") {
            reasons.push(api);
            continue;
          }
          try {
            const found = await api.repository(request.repository);
            if (found === null) continue;
            if (found.archived) return { ok: false, status: 409, error: "conflict", reason: `${found.full_name} is archived on GitHub.` };
            options.repositories.link(found.full_name, account);
            return { ok: true, repository: found.full_name, account, created: false };
          } catch (error) {
            return failed(error);
          }
        }
        return reasons.length === accounts.length
          ? unavailable(reasons.join(" "))
          : { ok: false, status: 404, error: "not_found", reason: `No connected GitHub account can see ${request.repository}.` };
      }
      const api = apiFor(request.account);
      if (typeof api === "string") return unavailable(api);
      try {
        const created = await api.createRepository(request.name);
        options.repositories.link(created.full_name, request.account);
        return { ok: true, repository: created.full_name, account: request.account, created: true };
      } catch (error) {
        if (error instanceof ForgeError && error.status === 422) {
          return { ok: false, status: 409, error: "conflict", reason: `${request.account} already has a repository named ${request.name}, or the name is not allowed.` };
        }
        return failed(error);
      }
    },
  };
}
