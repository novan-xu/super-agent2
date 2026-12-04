import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HubDatabase, openDatabase } from "./database.js";
import { migrations } from "./migrations.js";
import { createRepositoryAccounts, isContributorRepository } from "./repositories.js";
import { createRepositoryDiscovery } from "./repository-discovery.js";
import { TestClock } from "./testing/access.js";
import { type FakeForge, fakeForge, fakeGitHubBase } from "./testing/forge.js";
import { createTicketService } from "./tickets.js";

const base = "https://forge.example";
const organizationRepo = "Island-Exterior-Fabricators/Design";
let dataDir: string;
let clock: TestClock;
const opened: HubDatabase[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-repositories-"));
  clock = new TestClock();
});

afterEach(() => {
  for (const database of opened.splice(0)) database.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function open(versions = migrations) {
  const database = openDatabase({ dataDir, clock, migrations: versions });
  opened.push(database);
  return database;
}

function addTicket(database: HubDatabase, repository: string, number: number) {
  const title = { en: "Example work", zh: "示例工单" };
  createTicketService({ database, clock }).open({
    repository, kind: "feature", title, summary: title,
    issues: [{ repository, number, url: `https://github.com/${repository}/issues/${number}`, title, summary: title }],
  });
}

function addHistoricalTicket(database: HubDatabase, repository: string, coded = false) {
  const codeColumns = coded ? ", code, code_date" : "";
  const codeValues = coded ? ", 'aa', '2026-11-17'" : "";
  database.connection.prepare(`
    INSERT INTO tickets (repository, kind, title_en, title_zh, summary_en, summary_zh, state, created_at, updated_at${codeColumns})
    VALUES (?, 'feature', 'Example work', '示例工单', 'Example work', '示例工单', 'pending', ?, ?${codeValues})
  `).run(repository, clock.now(), clock.now());
}

function githubRepo(full_name: string, archived = false, pushed_at: string | null = "2026-11-19T00:00:00Z") {
  return { full_name, owner: { login: full_name.split("/")[0] }, archived, pushed_at, default_branch: "main" };
}

function startDiscovery(repositories: ReturnType<typeof createRepositoryAccounts>, fetch: typeof globalThis.fetch) {
  const report = vi.fn();
  const changed = vi.fn();
  const discovery = createRepositoryDiscovery({
    repositories, clock, fetch, base, changed, report,
    credentials: (account) => ({ ok: true, credentials: { GITHUB_TOKEN: account } }),
  });
  return { discovery, report, changed };
}

describe("repository discovery", () => {
  it("paginates personal ownership and checks work authorship with the work credential", async () => {
    const repositories = createRepositoryAccounts(open(), clock);
    const requested: string[] = [];
    const checked: string[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const token = new Headers(init?.headers).get("authorization");
      if (url.pathname === "/user/repos") {
        requested.push(`${token} ${url.searchParams.get("affiliation")} ${url.searchParams.get("page")}`);
        if (token === "Bearer novan-xu") {
          return url.searchParams.get("page") === "1"
            ? Response.json([githubRepo("Novan-Xu/Personal"), githubRepo("other/stray"), githubRepo("novan-xu/Old", true)], {
              headers: { link: `<${base}/user/repos?page=2>; rel="next"` },
            })
            : Response.json([githubRepo("novan-xu/Fork")]);
        }
        return Response.json([
          githubRepo("nuofan-island/Personal"), githubRepo("nuofan-island/NoCommits"), githubRepo(organizationRepo),
          githubRepo("Island-Exterior-Fabricators/Empty", false, null), githubRepo("Island-Exterior-Fabricators/Other"),
          githubRepo("Island-Exterior-Fabricators/Old", true), githubRepo("novan-xu/personal"),
        ]);
      }
      expect(token).toBe("Bearer nuofan-island");
      expect(url.searchParams.get("author")).toBe("nuofan-island");
      const name = url.pathname.slice("/repos/".length, -"/commits".length);
      checked.push(name);
      if (name.endsWith("/Empty")) return Response.json({ message: "Git Repository is empty." }, { status: 409 });
      const authored = [organizationRepo, "nuofan-island/Personal", "novan-xu/personal"].includes(name);
      return Response.json(authored ? [{ sha: "commit" }] : []);
    };
    const { discovery, report, changed } = startDiscovery(repositories, fetcher);
    await discovery.refresh();
    expect(report).not.toHaveBeenCalled();
    expect(changed).toHaveBeenCalledOnce();
    expect(requested).toEqual([
      "Bearer novan-xu owner 1",
      "Bearer novan-xu owner 2",
      "Bearer nuofan-island owner,collaborator,organization_member 1",
    ]);
    expect(checked).toEqual(expect.arrayContaining([organizationRepo, "nuofan-island/NoCommits", "Island-Exterior-Fabricators/Empty"]));
    expect(checked.every((name) => !name.endsWith("/Old"))).toBe(true);
    expect(repositories.list()).toEqual([
      { repository: organizationRepo, account: "nuofan-island", chosen: false, pinned: false },
      { repository: "novan-xu/Fork", account: "novan-xu", chosen: false, pinned: false },
      { repository: "Novan-Xu/Personal", account: "novan-xu", chosen: false, pinned: false },
      { repository: "nuofan-island/Personal", account: "nuofan-island", chosen: false, pinned: false },
    ]);
    expect(repositories.conversationNames()).toEqual([]);
    expect(repositories.accountOf(organizationRepo.toLowerCase())).toBe("nuofan-island");
    repositories.set(organizationRepo, "novan-xu");
    expect(repositories.accountOf(organizationRepo)).toBe("novan-xu");
    expect(repositories.list()[0]?.chosen).toBe(true);
    repositories.set(organizationRepo, "nuofan-island");
    expect(repositories.list()[0]?.chosen).toBe(false);

    await discovery.refresh();
    expect(requested).toHaveLength(3);
    const firstChecks = checked.length;
    clock.advance(60_000);
    await discovery.refresh();
    expect(requested).toHaveLength(6);
    expect(checked).toHaveLength(firstChecks);
  });

  it("keeps the full catalog on a failed refresh and restores a pin after GitHub unarchives a repository", async () => {
    const database = open();
    addTicket(database, organizationRepo, 1);
    const repositories = createRepositoryAccounts(database, clock);
    let fail = false;
    let archived = false;
    let visible = true;
    let personal = [githubRepo("novan-xu/Present")];
    let pushed = "2026-11-19T00:00:00Z";
    const { discovery, report, changed } = startDiscovery(repositories, async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/commits")) {
        return fail ? Response.json({ message: "Try again" }, { status: 503 }) : Response.json([{ sha: "commit" }]);
      }
      const token = new Headers(init?.headers).get("authorization");
      const work = visible ? [githubRepo(organizationRepo, archived, pushed)] : [];
      return Response.json(token === "Bearer novan-xu" ? personal : work);
    });
    await discovery.refresh();
    expect(repositories.setPinned(organizationRepo, true)).toBe(true);
    const previous = repositories.list();
    expect(previous.map((row) => row.repository)).toEqual([organizationRepo, "novan-xu/Present"]);
    fail = true;
    pushed = "2026-11-19T01:00:00Z";
    personal = [];
    clock.advance(60_000);
    await discovery.refresh();
    expect(report).toHaveBeenCalledWith(expect.stringContaining("503"));
    expect(changed).toHaveBeenCalledOnce();
    expect(repositories.list()).toEqual(previous);

    fail = false;
    archived = true;
    clock.advance(60_000);
    await discovery.refresh();
    expect(repositories.list()).toEqual([]);
    expect(repositories.setPinned(organizationRepo, false)).toBe(false);
    expect(repositories.conversationNames()).toEqual([organizationRepo]);

    archived = false;
    clock.advance(60_000);
    await discovery.refresh();
    expect(repositories.list()).toEqual([{ repository: organizationRepo, account: "nuofan-island", chosen: false, pinned: true, pinnedOrder: 1 }]);
    expect(createRepositoryAccounts(open(), clock).list()).toEqual(repositories.list());
    visible = false;
    clock.advance(60_000);
    await discovery.refresh();
    expect(repositories.list()).toEqual([{ repository: organizationRepo, account: "nuofan-island", chosen: false, pinned: true, pinnedOrder: 1 }]);
  });
});

it("migrates existing ticket repositories once and leaves later repositories archived", () => {
  const previous = open(migrations.filter((migration) => migration.version < 40));
  addHistoricalTicket(previous, "novan-xu/Existing");
  addHistoricalTicket(previous, "novan-xu/existing");
  const database = open();
  addTicket(database, "novan-xu/Later", 3);
  const repositories = createRepositoryAccounts(database, clock);
  expect(repositories.list().map(({ repository, pinned }) => [repository.toLowerCase(), pinned])).toEqual([
    ["novan-xu/existing", true], ["novan-xu/later", false],
  ]);
  expect(repositories.setPinned("novan-xu/existing", false)).toBe(true);
  expect(createRepositoryAccounts(open(), clock).list().every((row) => !row.pinned)).toBe(true);
});


it("migrates and persists repository aliases independently of pins and discovery", () => {
  const previous = open(migrations.filter((migration) => migration.version < 41));
  addHistoricalTicket(previous, "Org/Project");
  const repositories = createRepositoryAccounts(open(), clock);
  expect(repositories.setAlias("ORG/PROJECT", "  Project  ")).toBe(true);
  expect(repositories.setAlias("org/missing", "Missing")).toBe(false);
  repositories.setPinned("org/project", true);
  repositories.replaceDiscovered(["novan-xu"], [{ repository: "org/project", account: "novan-xu", archived: false }]);
  const reloaded = createRepositoryAccounts(open(), clock);
  expect(reloaded.list()[0]).toMatchObject({ alias: "Project", pinned: true });
  reloaded.setPinned("org/project", false);
  expect(reloaded.list()[0]?.alias).toBe("Project");
  reloaded.setAlias("org/project", "   ");
  expect(createRepositoryAccounts(open(), clock).list()[0]?.alias).toBeUndefined();
});

it("reads existing repositories as not in contributor mode and persists the switch unless a ticket is running", () => {
  const previous = open(migrations.filter((migration) => migration.version < 101));
  addHistoricalTicket(previous, "Org/Project", true);
  previous.connection.prepare("INSERT INTO repositories (repository, pinned) VALUES ('Org/Project', 1)").run();
  const repositories = createRepositoryAccounts(open(), clock);
  expect(repositories.list()[0]?.contributor).toBeUndefined();
  expect(repositories.isContributor("org/project")).toBe(false);
  expect(isContributorRepository(repositories, "org/project")).toBe(false);
  expect(repositories.setContributor("org/missing", true)).toBe("not_found");
  expect(repositories.setContributor("ORG/PROJECT", true)).toBe("changed");
  const reloaded = createRepositoryAccounts(open(), clock);
  expect(reloaded.list()[0]).toMatchObject({ repository: "Org/Project", contributor: true, pinned: true });
  expect(isContributorRepository(reloaded, "org/project")).toBe(true);
  expect(isContributorRepository(reloaded, "local:greenhouse")).toBe(false);
  expect(isContributorRepository(undefined, "org/project")).toBe(false);
  const database = open();
  database.connection.prepare("UPDATE tickets SET state = 'working'").run();
  expect(reloaded.setContributor("org/project", false)).toBe("busy");
  expect(reloaded.setContributor("org/project", true)).toBe("changed");
  database.connection.prepare("UPDATE tickets SET state = 'delivered'").run();
  expect(reloaded.setContributor("org/project", false)).toBe("changed");
  expect(createRepositoryAccounts(open(), clock).list()[0]?.contributor).toBeUndefined();
});

it("keeps legacy pins before newly opened tabs and persists opening order", () => {
  const old = open(migrations.filter((migration) => migration.version < 61));
  addHistoricalTicket(old, "org/legacy", true);
  old.connection.prepare("INSERT INTO repositories (repository, pinned) VALUES (?, 1)").run("org/legacy");
  const database = open();
  addTicket(database, "org/first", 10);
  addTicket(database, "org/second", 11);
  const repositories = createRepositoryAccounts(database, clock);
  repositories.setPinned("org/second", true);
  repositories.setPinned("org/first", true);
  repositories.setPinned("org/second", true);
  let rows = createRepositoryAccounts(open(), clock).list();
  expect(rows.find((row) => row.repository === "org/legacy")?.pinnedOrder).toBeUndefined();
  expect(rows.find((row) => row.repository === "org/second")?.pinnedOrder).toBe(1);
  expect(rows.find((row) => row.repository === "org/first")?.pinnedOrder).toBe(2);
  repositories.setPinned("org/second", false);
  repositories.setPinned("org/second", true);
  rows = createRepositoryAccounts(open(), clock).list();
  expect(rows.find((row) => row.repository === "org/second")?.pinnedOrder).toBe(3);
});


describe("inactive repository pins", () => {
  it("keeps open tickets and recent moves, messages and pins, then retains inactive repositories", () => {
    const database = open();
    const repositories = createRepositoryAccounts(database, clock);
    const names = ["org/open", "org/move", "org/message", "org/pin", "org/idle"];
    repositories.replaceDiscovered(["novan-xu"], names.map((repository) => ({ repository, account: "novan-xu" as const, archived: false })));
    for (const name of names) repositories.setPinned(name, true);
    repositories.setAlias("org/idle", "Idle");
    addTicket(database, "org/open", 1);
    clock.advance(2 * 60 * 60_000);
    const now = clock.now();
    database.connection.prepare(`INSERT INTO tickets (repository, kind, title_en, title_zh, summary_en, summary_zh, state, created_at, updated_at, code, code_date) VALUES ('org/move', 'feature', 'a', 'a', 'a', 'a', 'merged', ?, ?, 'zz', '2026-11-17')`).run(now, now);
    const id = Number(database.connection.prepare("SELECT id FROM tickets WHERE repository = 'org/move'").get()!.id);
    database.connection.prepare("INSERT INTO ticket_moves (ticket_id, seq, to_state, at) VALUES (?, 1, 'merged', ?)").run(id, now);
    database.connection.prepare("INSERT INTO conversations (id, title, state, created_at, updated_at, repository) VALUES ('topic', 'topic', 'idle', ?, ?, 'org/message')").run(now, now);
    database.connection.prepare("INSERT INTO conversation_entries (id, conversation_id, seq, kind, body, created_at) VALUES ('entry', 'topic', 1, 'owner', '{}', ?)").run(now);
    repositories.setPinned("org/pin", true);
    clock.advance((7 * 24 - 1) * 60 * 60_000);
    expect(repositories.sweepInactive()).toBe(1);
    expect(repositories.list().find((row) => row.repository === "org/idle")).toMatchObject({ pinned: false, alias: "Idle" });
    expect(repositories.list().filter((row) => row.pinned).map((row) => row.repository)).toEqual(["org/message", "org/move", "org/open", "org/pin"]);
    repositories.replaceDiscovered(["novan-xu"], []);
    expect(repositories.list().find((row) => row.repository === "org/idle")).toMatchObject({ pinned: false, alias: "Idle" });
    expect(repositories.setPinned("org/idle", true)).toBe(true);
    clock.advance(2 * 60 * 60_000);
    expect(repositories.sweepInactive()).toBe(3);
    expect(repositories.list().find((row) => row.repository === "org/open")?.pinned).toBe(true);
  });

  it("pins a repository for new work at the end of the order and lets the sweep unpin it", () => {
    const database = open();
    const repositories = createRepositoryAccounts(database, clock);
    repositories.replaceDiscovered(["novan-xu"], [
      { repository: "org/first", account: "novan-xu", archived: false },
      { repository: "org/archived", account: "novan-xu", archived: true },
    ]);
    expect(repositories.pinForWork("org/first")).toBe(true);
    expect(repositories.pinForWork("org/second")).toBe(true);
    expect(repositories.pinForWork("ORG/FIRST")).toBe(false);
    expect(repositories.pinForWork("org/archived")).toBe(false);
    expect(repositories.pinForWork("local:notes")).toBe(false);
    expect(repositories.list().filter((row) => row.pinned).map((row) => [row.repository, row.pinnedOrder])).toEqual([["org/first", 1], ["org/second", 2]]);
    clock.advance(7 * 24 * 60 * 60_000);
    expect(repositories.sweepInactive()).toBe(2);
    expect(repositories.list().some((row) => row.pinned)).toBe(false);
    expect(repositories.pinForWork("org/first")).toBe(true);
    expect(repositories.list().find((row) => row.repository === "org/first")).toMatchObject({ pinned: true, pinnedOrder: 1 });
  });

  it("grants existing pins a full week from migration", () => {
    const old = open(migrations.slice(0, 65));
    old.connection.prepare("INSERT INTO repositories (repository, pinned, listed) VALUES ('org/old', 1, 1)").run();
    old.close();
    opened.pop();
    const repositories = createRepositoryAccounts(open(), clock);
    clock.advance((7 * 24 - 1) * 60 * 60_000);
    expect(repositories.sweepInactive()).toBe(0);
    clock.advance(60 * 60_000);
    expect(repositories.sweepInactive()).toBe(1);
  });
});

describe("repositories moved on GitHub", () => {
  const before = "nuofan-island/IEF_appstore";
  const after = "Island-Exterior-Fabricators/IEF_appstore";

  function followWith(repositories: ReturnType<typeof createRepositoryAccounts>, forge: FakeForge) {
    const report = vi.fn();
    const moved = vi.fn();
    const discovery = createRepositoryDiscovery({
      repositories, clock, fetch: forge.fetch, base: fakeGitHubBase, changed: vi.fn(), report, moved,
      credentials: (account) => ({ ok: true, credentials: { GITHUB_TOKEN: account } }),
    });
    return { discovery, report, moved };
  }

  it("follows a transfer with every stored reference and resolves the old name afterwards", async () => {
    const database = open();
    const now = clock.now();
    addTicket(database, before, 7);
    database.connection.prepare(`INSERT INTO tickets (repository, kind, title_en, title_zh, summary_en, summary_zh, state, created_at, updated_at, code, code_date, pull_request)
      VALUES (?, 'feature', 'a', 'a', 'a', 'a', 'merged', ?, ?, 'zz', '2026-11-17', 5)`).run(before, now, now);
    database.connection.prepare("INSERT INTO conversations (id, title, state, created_at, updated_at, repository) VALUES ('topic', 'topic', 'idle', ?, ?, ?)").run(now, now, before);
    database.connection.prepare("INSERT INTO flow_projects (project, position) VALUES (?, 1)").run(before);
    const repositories = createRepositoryAccounts(database, clock);
    expect(repositories.setPinned(before, true)).toBe(true);
    expect(repositories.setAlias(before, "App store")).toBe(true);
    expect(repositories.set(before, "novan-xu")).toBe(true);
    const forge = fakeForge();
    forge.repository(before);
    forge.transfer(before, after);
    const { discovery, report, moved } = followWith(repositories, forge);

    await discovery.refresh();

    expect(report).not.toHaveBeenCalled();
    expect(moved).toHaveBeenCalledOnce();
    expect(moved.mock.calls[0]?.[0]).toMatchObject({ from: before, to: after, topics: expect.arrayContaining(["topic"]) });
    expect(repositories.list()).toEqual([{ repository: after, account: "novan-xu", chosen: true, pinned: true, pinnedOrder: 1, alias: "App store" }]);
    expect(repositories.conversationNames()).toEqual([after]);
    const stored = (sql: string) => database.connection.prepare(sql).all().map((row) => Object.values(row).join(" "));
    expect(stored("SELECT DISTINCT repository FROM tickets")).toEqual([after]);
    expect(stored("SELECT state FROM tickets ORDER BY id")).toEqual(["pending", "merged"]);
    expect(stored("SELECT repository, url FROM ticket_issues")).toEqual([`${after} https://github.com/${after}/issues/7`]);
    expect(stored("SELECT DISTINCT repository FROM conversations")).toEqual([after]);
    expect(stored("SELECT project FROM flow_projects")).toEqual([after]);
    expect(repositories.canonical(before.toUpperCase())).toBe(after);
    expect(repositories.canonicalValues({ repository: before, issues: [{ url: `https://github.com/${before}/issues/7` }], text: `see ${before}` }))
      .toEqual({ repository: after, issues: [{ url: `https://github.com/${after}/issues/7` }], text: `see ${before}` });
    expect(repositories.accountOf(before)).toBe("novan-xu");
    expect(repositories.pinForWork(before)).toBe(false);
    expect(repositories.list().map((row) => row.repository)).toEqual([after]);

    clock.advance(60_000);
    await discovery.refresh();
    expect(moved).toHaveBeenCalledOnce();
  });

  it("merges into settings the owner already chose for the new name", () => {
    const database = open();
    addTicket(database, before, 7);
    const repositories = createRepositoryAccounts(database, clock);
    repositories.setPinned(before, true);
    repositories.setAlias(before, "Old alias");
    repositories.replaceDiscovered(["nuofan-island"], [{ repository: after, account: "nuofan-island", archived: false }]);
    repositories.setAlias(after, "New alias");
    const move = repositories.move(before, after);
    expect(move?.migrated).toEqual([{ what: "repository settings", count: 1 }, { what: "topics", count: 1 }, { what: "tickets", count: 1 }, { what: "ticket issues", count: 1 }]);
    expect(repositories.list()).toEqual([{ repository: after, account: "nuofan-island", chosen: false, pinned: true, pinnedOrder: 1, alias: "New alias" }]);
    expect(repositories.move(after, before)?.to).toBe(before);
    expect(repositories.canonical(after)).toBe(before);
    expect(repositories.canonical(before)).toBe(before);
    expect(repositories.list().map((row) => row.repository)).toEqual([before]);
  });

  it("does not treat a repository GitHub answers with 404 as moved, and asks again only after a day", async () => {
    const database = open();
    addTicket(database, before, 7);
    const repositories = createRepositoryAccounts(database, clock);
    const forge = fakeForge();
    const { discovery, moved } = followWith(repositories, forge);

    await discovery.refresh();
    expect(moved).not.toHaveBeenCalled();
    expect(repositories.list().map((row) => row.repository)).toEqual([before]);
    expect(repositories.canonical(before)).toBe(before);
    const asked = () => forge.calledWith(new RegExp(`^GET ${fakeGitHubBase}/repos/${before}$`)).length;
    expect(asked()).toBe(1);
    clock.advance(60_000);
    await discovery.refresh();
    expect(asked()).toBe(1);
    clock.advance(24 * 60 * 60_000);
    await discovery.refresh();
    expect(asked()).toBe(2);
  });

  it("forgets a move when GitHub lists a repository under the old name again", () => {
    const database = open();
    addTicket(database, before, 7);
    const repositories = createRepositoryAccounts(database, clock);
    repositories.move(before, after);
    repositories.replaceDiscovered(["nuofan-island"], [{ repository: before, account: "nuofan-island", archived: false }]);
    expect(repositories.canonical(before)).toBe(before);
    expect(repositories.list().map((row) => row.repository)).toEqual([after, before]);
  });
});
