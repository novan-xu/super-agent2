import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ticket } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allowsInstructionChanges, type ContributorWaves, createContributorWaves, instructionFiles, judgeChecks } from "./contributor.js";
import type { CredentialSource } from "./credentials.js";
import { type HubDatabase, openDatabase } from "./database.js";
import type { FailureReport } from "./failure-loop.js";
import { TestClock } from "./testing/access.js";
import { type FakeForge, fakeForge, fakeGitHubBase } from "./testing/forge.js";
import { createTicketService, type TicketService } from "./tickets.js";
import { createVerification, type VerificationService } from "./verification.js";

const repository = "island/currents";
const owned = "novan-xu/owned";

interface Told {
  readonly ticket: number;
  readonly notice: string;
  readonly prompt: string;
}

let dataDir: string;
let clock: TestClock;
let forge: FakeForge;
let database: HubDatabase;
let tickets: TicketService;
let waves: ContributorWaves;
let verification: VerificationService;
let told: Told[];
let sentBack: { readonly ticket: number; readonly note: string }[];
let reports: FailureReport[];

const credentials: CredentialSource = (account) => ({ ok: true, credentials: { GH_TOKEN: `token-of-${account}`, GITHUB_TOKEN: `token-of-${account}` } });

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-contributor-"));
  clock = new TestClock();
  forge = fakeForge();
  told = [];
  sentBack = [];
  reports = [];
  database = openDatabase({ dataDir, clock });
  tickets = createTicketService({ database, clock, work: { begin: () => undefined, stop: () => undefined } });
  waves = createContributorWaves(database, clock);
  verification = createVerification({
    database,
    clock,
    tickets,
    credentials,
    fetch: forge.fetch,
    gitHubBase: fakeGitHubBase,
    ticker: () => () => undefined,
    tell: (ticket, notice, prompt) => void told.push({ ticket, notice, prompt }),
    report: (report) => void reports.push(report),
    sendBack: (ticket, note, reason) => {
      sentBack.push({ ticket, note });
      const moved = tickets.move(ticket, "working", reason);
      return moved.ok ? { ok: true } : { ok: false, reason: moved.error };
    },
    contributor: (name) => name.toLowerCase() === repository,
    waves,
  });
});

afterEach(async () => {
  verification.close();
  await verification.idle();
  database.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function current(id: number): Ticket {
  const ticket = tickets.get(id);
  if (ticket === undefined) throw new Error(`ticket ${id} missing`);
  return ticket;
}

function verifying(name: string, issues: readonly number[], pull: number, head: string, branch: string, files: readonly string[] = ["src/water.ts"]): Ticket {
  for (const number of issues) forge.repository(name).issues.set(number, "open");
  const summary = { en: "Change it", zh: "改一下" };
  const ticket = tickets.open({
    repository: name,
    issues: issues.map((number) => ({ repository: name, number, url: `https://github.com/${name}/issues/${number}`, title: { en: `Issue ${number}`, zh: `问题 ${number}` }, summary })),
    title: { en: `Ticket for ${issues.join(", ")}`, zh: `问题 ${issues.join("、")} 的工单` },
    summary,
    kind: "feature",
    conversation: "c-1",
  });
  if (!forge.repository(name).pulls.has(pull)) forge.pull(name, pull, head, files, branch, issues);
  forge.tree(name, head, files);
  tickets.change((writes) => {
    writes.choose(ticket.id, { machine: "pc", engine: "codex", model: "gpt-6-luna", effort: "medium", by: { machine: "default", engine: "default", model: "default", effort: "default" } });
    writes.move(ticket.id, "working");
    writes.setBranch(ticket.id, branch);
    writes.setPullRequest(ticket.id, pull, { en: "Done", zh: "做完了" }, { url: `https://github.com/${name}/pull/${pull}`, closes: [...issues] });
    writes.move(ticket.id, "verifying");
  });
  return current(ticket.id);
}

async function poll(): Promise<void> {
  await verification.poll();
  await verification.idle();
}

function checks(head: string, runs: readonly (readonly [string, string, string | null])[]): void {
  forge.repository(repository).checkRuns.set(head, runs.map(([name, status, conclusion]) => ({ name, status, conclusion })));
}

const merges = () => forge.calledWith(/^PUT .*\/merge$/);

describe("the GitHub checks rule", () => {
  it("passes success, neutral and skipped, and fails failure, cancelled, timed_out and action_required", () => {
    const run = (name: string, conclusion: string | null, status = "completed") => ({ name, status, conclusion, url: null });
    expect(judgeChecks([run("test", "success"), run("lint", "neutral"), run("deploy", "skipped")], [], [], true)).toEqual({ kind: "green", passed: ["deploy", "lint", "test"] });
    for (const conclusion of ["failure", "cancelled", "timed_out", "action_required"]) {
      expect(judgeChecks([run("test", conclusion)], [], [], true)).toMatchObject({ kind: "red", failed: [{ name: "test", conclusion }] });
    }
    expect(judgeChecks([], [{ context: "ci/legacy", state: "error", url: null }], [], false)).toMatchObject({ kind: "red" });
    expect(judgeChecks([run("lint", "failure"), run("test", null, "in_progress")], [], [], true)).toMatchObject({ kind: "waiting", reason: expect.stringMatching(/lint \(failure\).*test \(in_progress\)/) });
    expect(judgeChecks([run("lint", "failure")], [], ["test"], true)).toMatchObject({ kind: "red" });
    expect(judgeChecks([run("test", null, "in_progress")], [], [], true)).toMatchObject({ kind: "waiting", reason: expect.stringContaining("test (in_progress)") });
    expect(judgeChecks([], [{ context: "ci/legacy", state: "pending", url: null }], [], false)).toMatchObject({ kind: "waiting" });
    expect(judgeChecks([run("lint", "success")], [], ["test"], true)).toMatchObject({ kind: "waiting", reason: expect.stringContaining("test") });
    expect(judgeChecks([run("lint", "success")], [{ context: "test", state: "success", url: null }], ["test"], true)).toMatchObject({ kind: "green" });
    expect(judgeChecks([], [], [], true)).toMatchObject({ kind: "waiting" });
    expect(judgeChecks([], [], [], false)).toEqual({ kind: "green", passed: [] });
    expect(judgeChecks([run("test", "stale")], [], [], true)).toMatchObject({ kind: "waiting" });
  });

  it("finds instruction files in any folder, in any case, including renames and deletions", () => {
    expect(instructionFiles([
      { path: "AGENTS.md", previous: null },
      { path: "apps/web/claude.md", previous: null },
      { path: "docs/rules.md", previous: "docs/Agents.md" },
      { path: "src/agents.ts", previous: null },
      { path: "AGENTS.md.bak", previous: null },
    ])).toEqual(["AGENTS.md", "apps/web/claude.md", "docs/Agents.md"]);
    expect(allowsInstructionChanges("Plan\n\nAllow-instruction-file-changes: yes\n")).toBe(true);
    expect(allowsInstructionChanges("allow-instruction-file-changes:   YES")).toBe(true);
    expect(allowsInstructionChanges("Allow-instruction-file-changes: no")).toBe(false);
    expect(allowsInstructionChanges("Do not set Allow-instruction-file-changes: yes here")).toBe(false);
    expect(allowsInstructionChanges(undefined)).toBe(false);
  });
});

describe("verification in a contributor repository", () => {
  it("delivers a green head without merging, records the wave and tells the brain it waits for review", async () => {
    const head = "a1".repeat(20);
    const ticket = verifying(repository, [3], 41, head, "feat/water-log");
    forge.repository(repository).required = ["test"];
    forge.tree(repository, head, ["src/water.ts", ".github/workflows/ci.yml"]);
    checks(head, [["test", "in_progress", null]]);
    await poll();
    expect(current(ticket.id)).toMatchObject({ state: "verifying", verification: { rule: "github-checks", waiting: "github-checks" } });
    checks(head, [["test", "completed", "success"], ["preview", "completed", "skipped"]]);
    await poll();
    expect(current(ticket.id).state).toBe("delivered");
    expect(merges()).toEqual([]);
    expect(forge.calledWith(/DELETE .*git\/refs/)).toEqual([]);
    expect(waves.open(repository)).toMatchObject({ branch: "feat/water-log", pullRequest: 41, tickets: [ticket.id], state: "open" });
    expect(told.at(-1)).toMatchObject({ ticket: ticket.id, prompt: expect.stringContaining("https://github.com/island/currents/pull/41") });
    expect(told.at(-1)?.prompt).toContain("never merges");
    expect(forge.repository(repository).issues.get(3)).toBe("open");
  });

  it("tells the brain about a check that concluded without passing or failing, and again at each doubling", async () => {
    const head = "a2".repeat(20);
    const ticket = verifying(repository, [13], 46, head, "fix/stale-check");
    checks(head, [["test", "completed", "stale"]]);
    await poll();
    expect(told).toEqual([]);
    for (const [minutes, count] of [[119, 0], [1, 1], [120, 2]] as const) {
      clock.advance(minutes * 60_000);
      await poll();
      expect(told).toHaveLength(count);
    }
    expect(told[0]?.prompt).toContain("test (stale)");
    expect(current(ticket.id)).toMatchObject({ state: "verifying", verification: { waiting: "github-checks" } });
    expect(reports).toEqual([]);
  });

  it("sends a red check back to the worker through the failure loop and delivers the fixed head", async () => {
    const head = "b1".repeat(20);
    const ticket = verifying(repository, [5], 42, head, "fix/tide-table");
    checks(head, [["test", "completed", "failure"], ["lint", "completed", "success"]]);
    await poll();
    expect(current(ticket.id)).toMatchObject({ state: "verifying", verification: { state: "failed", rule: "github-checks" } });
    expect(reports).toEqual([expect.objectContaining({ ticket: ticket.id, failure: { kind: "workflow", detail: expect.stringContaining("test (failure)") } })]);
    expect(reports[0]?.evidence).toContain("never weaken a test");
    await poll();
    expect(reports).toHaveLength(1);
    const fixed = "b2".repeat(20);
    const pull = forge.repository(repository).pulls.get(42);
    if (pull !== undefined) pull.head = fixed;
    checks(fixed, [["test", "completed", "success"]]);
    await poll();
    expect(current(ticket.id).state).toBe("delivered");
    expect(merges()).toEqual([]);
  });

  it("puts a later ticket on the wave's pull request and sends a different pull request back", async () => {
    const first = verifying(repository, [3], 41, "c1".repeat(20), "feat/water-log");
    checks("c1".repeat(20), [["test", "completed", "success"]]);
    await poll();
    expect(current(first.id).state).toBe("delivered");
    const stray = verifying(repository, [4], 43, "c2".repeat(20), "feat/other");
    await poll();
    expect(current(stray.id).state).toBe("working");
    expect(sentBack).toEqual([{ ticket: stray.id, note: expect.stringContaining("open wave is pull request #41 on branch feat/water-log") }]);
    const pull = forge.repository(repository).pulls.get(41);
    if (pull !== undefined) {
      pull.head = "c3".repeat(20);
      pull.closes = [3, 4];
    }
    checks("c3".repeat(20), [["test", "completed", "success"]]);
    tickets.change((writes) => {
      writes.setPullRequest(stray.id, 41, { en: "Done", zh: "做完了" }, { url: "https://github.com/island/currents/pull/41", closes: [4] });
      writes.move(stray.id, "verifying");
    });
    await poll();
    expect(current(stray.id).state).toBe("delivered");
    expect(waves.open(repository)).toMatchObject({ pullRequest: 41, tickets: [first.id, stray.id] });
    expect(merges()).toEqual([]);
  });

  it("sends back a pull request that changes AGENTS.md or CLAUDE.md unless a closed issue allows it", async () => {
    const head = "d1".repeat(20);
    const ticket = verifying(repository, [6], 44, head, "docs/setup", ["README.md", "apps/web/CLAUDE.md"]);
    const pull = forge.repository(repository).pulls.get(44);
    if (pull !== undefined) pull.files.push({ path: "notes/rules.md", previous: "AGENTS.md" });
    checks(head, [["test", "completed", "success"]]);
    await poll();
    expect(current(ticket.id).state).toBe("working");
    expect(sentBack).toEqual([{ ticket: ticket.id, note: expect.stringContaining("AGENTS.md, apps/web/CLAUDE.md") }]);
    expect(current(ticket.id).verification).toMatchObject({ waiting: "instructions" });
    forge.repository(repository).issueBodies.set(6, "Update the setup notes.\n\nAllow-instruction-file-changes: yes\n");
    tickets.move(ticket.id, "verifying");
    await poll();
    expect(current(ticket.id).state).toBe("delivered");
    expect(sentBack).toHaveLength(1);
  });

  it("leaves a repository that is not in contributor mode to the usual rules and merge", async () => {
    const ticket = verifying(owned, [7], 12, "e1".repeat(20), "sa2/ticket-1-beef", ["docs/notes.md", "AGENTS.md"]);
    await poll();
    expect(current(ticket.id).state).toBe("merged");
    expect(forge.merges).toHaveLength(1);
    expect(waves.opened()).toEqual([]);
  });
});

describe("watching the wave's pull request", () => {
  async function delivered(): Promise<Ticket> {
    const head = "f1".repeat(20);
    const ticket = verifying(repository, [3, 4], 41, head, "feat/water-log");
    checks(head, [["test", "completed", "success"]]);
    await poll();
    expect(current(ticket.id).state).toBe("delivered");
    told = [];
    return ticket;
  }

  it("reports a review asking for changes once, with its comments, and nothing goes to a worker", async () => {
    const ticket = await delivered();
    forge.repository(repository).reviews.set(41, [
      { id: 7, user: "maintainer", state: "CHANGES_REQUESTED", body: "Please split the parser.", comments: [{ path: "src/water.ts", line: 12, body: "Name this tideLevel." }] },
    ]);
    await poll();
    await poll();
    expect(told).toEqual([{ ticket: ticket.id, notice: expect.stringContaining("maintainer"), prompt: expect.stringContaining("Please split the parser.") }]);
    expect(told[0]?.prompt).toContain("src/water.ts:12");
    expect(told[0]?.prompt).toContain("Name this tideLevel.");
    expect(sentBack).toEqual([]);
  });

  it("tells about a conflict once per head until resolved", async () => {
    await delivered();
    const pull = forge.repository(repository).pulls.get(41);
    if (pull !== undefined) pull.mergeable = false;
    await poll();
    for (const base of ["next1", "next2", "next3"]) {
      if (pull) pull.base = base;
      await poll();
    }
    expect(told).toEqual([expect.objectContaining({ prompt: expect.stringContaining("conflicts with main") })]);
    if (pull) pull.mergeable = true;
    await poll();
    if (pull) pull.mergeable = false;
    await poll();
    expect(told).toHaveLength(2);
  });

  it("ends the wave when a human merges it, reports the closed issues, and starts the next wave fresh", async () => {
    const ticket = await delivered();
    const pull = forge.repository(repository).pulls.get(41);
    if (pull !== undefined) {
      pull.merged = true;
      pull.open = false;
      pull.mergeCommit = "9".repeat(40);
    }
    forge.repository(repository).issues.set(3, "closed");
    await poll();
    expect(told).toEqual([{ ticket: ticket.id, notice: expect.stringContaining("#41"), prompt: expect.stringContaining("Issues GitHub shows as closed: #3. Still open: #4.") }]);
    expect(waves.open(repository)).toBeUndefined();
    const next = verifying(repository, [8], 45, "f2".repeat(20), "feat/next");
    checks("f2".repeat(20), [["test", "completed", "success"]]);
    await poll();
    expect(current(next.id).state).toBe("delivered");
    expect(waves.open(repository)).toMatchObject({ pullRequest: 45, branch: "feat/next", tickets: [next.id] });
  });

  it("abandons a wave closed without merging", async () => {
    await delivered();
    const pull = forge.repository(repository).pulls.get(41);
    if (pull !== undefined) pull.open = false;
    await poll();
    expect(told).toEqual([expect.objectContaining({ prompt: expect.stringContaining("closed on GitHub without merging") })]);
    expect(waves.open(repository)).toBeUndefined();
  });

  it("warns before a ticket pushes to an approved wave", async () => {
    await delivered();
    forge.repository(repository).reviews.set(41, [{ id: 8, user: "maintainer", state: "APPROVED", body: "", comments: [] }]);
    await poll();
    expect(told).toEqual([]);
    expect(waves.open(repository)?.approved).toBe(true);
    const summary = { en: "More", zh: "再改" };
    const next = tickets.open({ repository, issues: [{ repository, number: 9, url: `https://github.com/${repository}/issues/9`, title: summary, summary }], title: summary, summary, kind: "feature", conversation: "c-1" });
    verification.contributorStarting(current(next.id));
    verification.contributorStarting(current(next.id));
    expect(told).toEqual([{ ticket: next.id, notice: expect.stringContaining("#41"), prompt: expect.stringContaining("may dismiss that approval") }]);
  });
});
