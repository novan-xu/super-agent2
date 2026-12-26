import { checkFile, type HubToRunner, loopFailureOf, nextRound, protocolVersion, type RunCheck, type ScreenshotSet, ticketReference, uiConfigFile } from "@super-agent2/protocol";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ticket } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ChainDefaults, type Chains, createChains } from "./chains.js";
import type { CredentialSource } from "./credentials.js";
import { type HubDatabase, openDatabase } from "./database.js";
import { createMachineStore } from "./machines.js";
import { createRunners, type RunnerLink, type Runners } from "./runners.js";
import { TestClock } from "./testing/access.js";
import { type FakeForge, fakeForge, fakeGitHubBase, type FakePipeline, fakeWoodpeckerServer } from "./testing/forge.js";
import { createTicketService, type TicketService } from "./tickets.js";
import { createVerification, judge, type VerificationService, workflowName } from "./verification.js";
import { screenshotProblem, touchesUi } from "./ui-verification.js";

const repository = "novan-xu/super-agent-sandbox";
const twoWorkflows = [".woodpecker/check-macos.yaml", ".woodpecker/check-windows.yaml"];

interface Told {
  readonly ticket: number;
  readonly notice: string;
  readonly prompt: string;
}

let dataDir: string;
let clock: TestClock;
let forge: FakeForge;
let databases: HubDatabase[];
let database: HubDatabase;
let tickets: TicketService;
let chains: Chains;
let verification: VerificationService;
let runners: Runners;
let wire: { machine: string; message: HubToRunner }[];
let told: Told[];
let interruptNotice = false;
let begun: number[];
let sentBack: { readonly ticket: number; readonly note: string }[];
let ticks: (() => void)[];
let withWoodpecker: boolean;
let allowanceMinutes: number | undefined;
let signedOut: boolean;
let movedRepositories: { readonly from: string; readonly to: string }[];

const noDefaults: ChainDefaults = {
  resolve: () => {
    throw new Error("not used");
  },
  machinesFor: () => [],
  suggest: () => {
    throw new Error("not used");
  },
  eligible: () => [],
};

const credentials: CredentialSource = (account) => ({
  ok: true,
  credentials: {
    GH_TOKEN: `token-of-${account}`,
    GITHUB_TOKEN: `token-of-${account}`,
    ...(withWoodpecker ? { WOODPECKER_SERVER: fakeWoodpeckerServer, WOODPECKER_TOKEN: "woodpecker-token" } : {}),
  },
});

function open(): void {
  database = openDatabase({ dataDir, clock });
  databases.push(database);
  runners = createRunners({ machines: createMachineStore(database, clock) });
  tickets = createTicketService({ database, clock, work: { begin: () => undefined, stop: () => undefined } });
  chains = createChains({
    database,
    clock,
    tickets,
    verify: () => Promise.resolve({ ok: false, reason: "not used" }),
    ownerEmail: "owner@example.com",
    defaults: noDefaults,
    work: { begin: (ticket) => void begun.push(ticket.id), stop: () => undefined },
  });
  verification = createVerification({
    database,
    clock,
    tickets,
    credentials,
    runners,
    fetch: (input, init) => signedOut && String(input instanceof Request ? input.url : input).startsWith(fakeGitHubBase)
      ? Promise.resolve(Response.json({ message: "Bad credentials" }, { status: 401 }))
      : forge.fetch(input, init),
    gitHubBase: fakeGitHubBase,
    ...(allowanceMinutes === undefined ? {} : { firstAllowanceMinutes: allowanceMinutes }),
    ticker: (tick) => {
      ticks.push(tick);
      return () => undefined;
    },
    tell: (ticket, notice, prompt) => {
      if (interruptNotice) {
        interruptNotice = false;
        throw new Error("Crash before enqueue");
      }
      told.push({ ticket, notice, prompt });
    },
    moved: (from, to) => void movedRepositories.push({ from, to }),
    sendBack: (ticket, note, reason) => {
      sentBack.push({ ticket, note });
      const moved = tickets.move(ticket, "working", reason);
      return moved.ok ? { ok: true } : { ok: false, reason: moved.error };
    },
  });
}

async function shut(): Promise<void> {
  verification.close();
  await verification.idle();
  runners.close();
  chains.close();
  await chains.idle();
  database.close();
}

function restart(): void {
  open();
  verification.resume();
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-verification-"));
  clock = new TestClock();
  forge = fakeForge();
  databases = [];
  told = [];
  begun = [];
  sentBack = [];
  ticks = [];
  wire = [];
  withWoodpecker = true;
  allowanceMinutes = undefined;
  signedOut = false;
  movedRepositories = [];
  open();
});

afterEach(async () => {
  verification.close();
  await verification.idle();
  runners.close();
  chains.close();
  await chains.idle();
  for (const opened of databases) {
    try {
      opened.close();
    } catch {
      continue;
    }
  }
  rmSync(dataDir, { recursive: true, force: true });
});

function current(id: number): Ticket {
  const ticket = tickets.get(id);
  if (ticket === undefined) {
    throw new Error(`ticket ${id} missing`);
  }
  return ticket;
}

function openTicket(issues: readonly number[], waitsFor: readonly number[] = []): Ticket {
  for (const number of issues) {
    forge.repository(repository).issues.set(number, "open");
  }
  const summary = { en: "Change it", zh: "改一下" };
  return tickets.open({
    repository,
    issues: issues.map((number) => ({ repository, number, url: `https://github.com/${repository}/issues/${number}`, title: { en: `Issue ${number}`, zh: `问题 ${number}` }, summary })),
    title: { en: `Ticket for ${issues.join(", ")}`, zh: `问题 ${issues.join("、")} 的工单` },
    summary,
    kind: "feature",
    conversation: "c-1",
    waitsFor,
  });
}

function verifying(issues: readonly number[], pull: number, head: string, files: readonly string[], tree: readonly string[] = files): Ticket {
  const ticket = openTicket(issues);
  const branch = `sa2/ticket-${ticket.id}-beef`;
  forge.pull(repository, pull, head, files, branch);
  forge.tree(repository, head, tree);
  tickets.change((writes) => {
    writes.choose(ticket.id, { machine: "pc", engine: "codex", model: "gpt-6-luna", effort: "medium", by: { machine: "default", engine: "default", model: "default", effort: "default" } });
    writes.move(ticket.id, "working");
    writes.setBranch(ticket.id, branch);
    writes.setPullRequest(ticket.id, pull, { en: "Done", zh: "做完了" });
    writes.move(ticket.id, "verifying");
  });
  return current(ticket.id);
}

function handBack(id: number): void {
  tickets.change((writes) => writes.move(id, "verifying"));
}

function woodpeckerRepository(): void {
  forge.woodpecker.set(repository, { id: 6, active: true, configFile: "", pipelines: [] });
}

let stepIds = 100;

function pipeline(number: number, commit: string, pull: number, status: string, workflows: readonly (readonly [string, string])[], config: readonly string[] = ["check-macos", "check-windows"]): FakePipeline {
  const created: FakePipeline = {
    number,
    commit,
    ref: `refs/pull/${pull}/merge`,
    event: "pull_request",
    status,
    workflows: workflows.map(([name, state]) => {
      stepIds += 2;
      return {
        name,
        state,
        steps: [
          { id: stepIds, name: "clone", state: "success", exitCode: 0 },
          { id: stepIds + 1, name: "check", state: state === "failure" ? "failure" : state, exitCode: state === "failure" ? 1 : 0 },
        ],
      };
    }),
    config: [...config],
  };
  const found = forge.woodpecker.get(repository);
  if (found === undefined) {
    throw new Error("no Woodpecker repository");
  }
  found.pipelines = [...found.pipelines.filter((entry) => entry.number !== number), created];
  return created;
}

async function settle(): Promise<void> {
  await verification.idle();
  await chains.idle();
}

async function poll(): Promise<void> {
  await verification.poll();
  await settle();
}

function mergeCalls(): string[] {
  return forge.calledWith(/^PUT .*\/merge$/);
}

describe("UI screenshot requirements", () => {
  it("applies the head declaration to hidden paths and the old name of a renamed file", () => {
    expect(touchesUi([{ path: "packages/web/.config", previous: null }], ["packages/web/**"])).toBe(true);
    expect(touchesUi([{ path: "archive/page.tsx", previous: "packages/web/src/page.tsx" }], ["packages/web/**"])).toBe(true);
    expect(touchesUi([{ path: "packages/runner/main.ts", previous: null }], ["packages/web/**"])).toBe(false);
  });

  it("lets an unrelated change follow the usual rules in a repository that declares UI paths", async () => {
    const ticket = verifying([4], 12, "one", ["docs/notes.md"]);
    forge.file(repository, "one", uiConfigFile, '{"paths":["packages/web/**"]}');
    await settle();
    expect(current(ticket.id)).toMatchObject({ state: "merged", verification: { rule: "documentation" } });
    expect(sentBack).toEqual([]);
  });

  it("checks both widths, requires a before image for an existing view, and ties them to the current head", () => {
    const head = "a".repeat(40);
    const images: ScreenshotSet["images"] = (["phone", "desktop"] as const).map((width) => ({
      view: "settings", width, phase: "after", name: `settings-${width}.png`, size: 50, mediaType: "image/png",
    }));
    expect(screenshotProblem(head, { head, images: images.slice(0, 1), newViews: ["settings"] })).toContain("missing after screenshot at desktop");
    expect(screenshotProblem(head, { head, images, newViews: [] })).toContain("before screenshot for settings (phone)");
    expect(screenshotProblem(head, { head, images, newViews: ["settings"] })).toBeUndefined();
    expect(screenshotProblem("b".repeat(40), { head, images, newViews: ["settings"] })).toContain("current head bbbbbbb");
  });
});

describe("which files are text and documentation", () => {
  it("names workflows the way Woodpecker does", () => {
    expect(workflowName(".woodpecker/check-macos.yaml")).toBe("check-macos");
    expect(workflowName(".woodpecker/build.yml")).toBe("build");
    expect(workflowName(".woodpecker.yaml")).toBe("woodpecker");
  });
});

describe("a documentation-only pull request", () => {
  it("merges without waiting for any pipeline, closes its issues, deletes its branch and reports", async () => {
    woodpeckerRepository();
    const ticket = verifying([21, 22], 7, "d0c5", ["docs/guide.md", "README.md", "LICENSE"], ["docs/guide.md", "README.md", "LICENSE", ...twoWorkflows]);
    await settle();
    const merged = current(ticket.id);
    expect(merged.state).toBe("merged");
    expect(merged.verification).toMatchObject({ rule: "documentation", level: "documentation", state: "merged", head: "d0c5", mergeCommit: "merge-of-d0c5", deployment: false });
    expect(forge.merges).toEqual([{ repository, number: 7, sha: "d0c5", method: "squash" }]);
    expect(forge.calledWith(/woodpecker\.test/)).toEqual([]);
    expect([...forge.repository(repository).issues]).toEqual([
      [21, "closed"],
      [22, "closed"],
    ]);
    expect(forge.repository(repository).branches.has(`sa2/ticket-${ticket.id}-beef`)).toBe(false);
    expect(tickets.moves(ticket.id).at(-1)).toMatchObject({ from: "verifying", to: "merged", reason: { zh: "只改了文本和文档，直接合并" } });
    expect(told).toHaveLength(1);
    expect(told[0]?.notice).toBe(`工单 ${ticket.code.toUpperCase()} 已合并`);
    expect(told[0]?.prompt).toContain("only text and documentation files changed");
  });

  it("counts a renamed code file as code, even when its new name is documentation", async () => {
    withWoodpecker = false;
    const ticket = openTicket([5]);
    const head = "d".repeat(40);
    const branch = `sa2/ticket-${ticket.id}-beef`;
    forge.pull(repository, 9, head, [], branch).files = [{ path: "notes.md", previous: "src/notes.ts" }];
    forge.file(repository, head, checkFile, JSON.stringify({ command: "node check.mjs" }));
    tickets.change((writes) => {
      writes.move(ticket.id, "working");
      writes.setBranch(ticket.id, branch);
      writes.setPullRequest(ticket.id, 9, { en: "Done", zh: "做完了" });
      writes.move(ticket.id, "verifying");
    });
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ level: "code", rule: "check", state: "waiting", waiting: "check" });
    expect(forge.merges).toEqual([]);
  });
});

describe("a code pull request", () => {
  it("merges only after green on its head, and not on green for an older commit", async () => {
    woodpeckerRepository();
    pipeline(1, "old1", 8, "success", [
      ["check-macos", "success"],
      ["check-windows", "success"],
    ]);
    const ticket = verifying([31], 8, "new2", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    await settle();
    expect(current(ticket.id).state).toBe("verifying");
    expect(current(ticket.id).verification).toMatchObject({ rule: "workflows", state: "waiting", waiting: "pipeline", head: "new2" });
    pipeline(2, "new2", 8, "running", [
      ["check-macos", "success"],
      ["check-windows", "running"],
    ]);
    await poll();
    expect(current(ticket.id).verification).toMatchObject({ state: "waiting", waiting: "workflows", pipeline: { number: 2, url: `${fakeWoodpeckerServer}/repos/6/pipeline/2` } });
    expect(mergeCalls()).toEqual([]);
    pipeline(2, "new2", 8, "success", [
      ["check-macos", "success"],
      ["check-windows", "success"],
    ]);
    await poll();
    expect(current(ticket.id).state).toBe("merged");
    expect(current(ticket.id).verification).toMatchObject({ rule: "workflows", state: "merged", workflows: [{ name: "check-macos", state: "success" }, { name: "check-windows", state: "success" }] });
    expect(forge.merges).toEqual([{ repository, number: 8, sha: "new2", method: "squash" }]);
  });

  it("starts the wait again when a new commit arrives, even when the old head turns green", async () => {
    woodpeckerRepository();
    const ticket = verifying([32], 9, "c1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    pipeline(1, "c1", 9, "running", [
      ["check-macos", "running"],
      ["check-windows", "running"],
    ]);
    await poll();
    const pull = forge.repository(repository).pulls.get(9);
    if (pull === undefined) {
      throw new Error("pull missing");
    }
    pull.head = "c2";
    forge.tree(repository, "c2", ["src/app.ts", ...twoWorkflows]);
    pipeline(1, "c1", 9, "success", [
      ["check-macos", "success"],
      ["check-windows", "success"],
    ]);
    await poll();
    expect(current(ticket.id).verification).toMatchObject({ head: "c2", state: "waiting", waiting: "pipeline" });
    expect(forge.merges).toEqual([]);
    pipeline(2, "c2", 9, "success", [
      ["check-macos", "success"],
      ["check-windows", "success"],
    ]);
    await poll();
    expect(forge.merges).toEqual([{ repository, number: 9, sha: "c2", method: "squash" }]);
  });

  it.each([
    ["a pending pipeline", "pending", [["check-macos", "pending"], ["check-windows", "pending"]], ["check-macos", "check-windows"], "workflows"],
    ["a skipped workflow", "success", [["check-macos", "success"], ["check-windows", "skipped"]], ["check-macos", "check-windows"], "halted"],
    ["a declined pipeline", "declined", [], ["check-macos", "check-windows"], "halted"],
    ["a pipeline built without a workflow the head defines", "success", [["check-macos", "success"]], ["check-macos"], "halted"],
  ] as const)("does not merge on %s", async (_name, status, workflows, config, waiting) => {
    woodpeckerRepository();
    const ticket = verifying([33], 10, "h1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    pipeline(3, "h1", 10, status, workflows, config);
    await poll();
    await poll();
    expect(current(ticket.id).state).toBe("verifying");
    expect(current(ticket.id).verification).toMatchObject({ state: "waiting", waiting });
    if (status !== "declined") expect(loopFailureOf(current(ticket.id))).toBeNull();
    expect(mergeCalls()).toEqual([]);
  });

  it("does not take a pipeline of another pull request or of a push for its own", async () => {
    woodpeckerRepository();
    const ticket = verifying([34], 11, "h2", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    const elsewhere = pipeline(4, "h2", 111, "success", [
      ["check-macos", "success"],
      ["check-windows", "success"],
    ]);
    elsewhere.ref = "refs/pull/111/merge";
    const pushed = pipeline(5, "h2", 11, "success", [
      ["check-macos", "success"],
      ["check-windows", "success"],
    ]);
    pushed.event = "push";
    pushed.ref = "refs/heads/sa2/ticket-1-beef";
    await poll();
    expect(current(ticket.id).verification).toMatchObject({ state: "waiting", waiting: "pipeline" });
    expect(mergeCalls()).toEqual([]);
  });

  it("accepts a workflow Woodpecker filtered out of the pipeline by its own conditions", async () => {
    woodpeckerRepository();
    const ticket = verifying([35], 12, "h3", ["src/app.ts"], ["src/app.ts", ".woodpecker/check.yaml", ".woodpecker/docs.yml"]);
    pipeline(6, "h3", 12, "success", [["check", "success"]], ["check", "docs"]);
    await poll();
    expect(current(ticket.id).state).toBe("merged");
  });

  it("records a red workflow with its failing step and log, tells the brain once, and does not retry", async () => {
    woodpeckerRepository();
    const ticket = verifying([37], 14, "bad1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    const red = pipeline(7, "bad1", 14, "failure", [
      ["check-macos", "success"],
      ["check-windows", "failure"],
    ]);
    const step = red.workflows[1]?.steps[1]?.id ?? 0;
    const log = ["pnpm check", "trace".repeat(9_000), "1 comment finding(s) in 321 checked file(s).", "[ELIFECYCLE] Command failed with exit code 1."];
    forge.logs.set(step, log);
    await poll();
    await poll();
    const failed = current(ticket.id);
    expect(failed.state).toBe("verifying");
    expect(failed.verification).toMatchObject({ rule: "workflows", state: "failed", failures: [{ workflow: "check-windows", step: "check", exitCode: 1 }] });
    expect(verification.logs(ticket.id)).toEqual([
      { workflow: "check-windows", step: "check", exitCode: 1, log: log.join("\n") },
    ]);
    expect(told).toHaveLength(1);
    expect(told[0]?.notice).toBe(`工单 ${ticket.code.toUpperCase()} 没有通过验证，大脑会决定怎么处理`);
    expect(told[0]?.prompt).toContain("workflow check-windows, step check (exit code 1)");
    expect(told[0]?.prompt).toContain(log.join("\n"));
    expect(mergeCalls()).toEqual([]);
    expect(forge.calledWith(/restart|POST/)).toEqual([]);
    expect(sentBack).toEqual([]);
  });

  it("waits while another workflow runs after a failure, then reports red once with every log", async () => {
    woodpeckerRepository();
    const ticket = verifying([37], 14, "bad1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    const first = pipeline(7, "bad1", 14, "running", [["check-macos", "running"], ["check-windows", "failure"]]);
    forge.logs.set(first.workflows[1]?.steps[1]?.id ?? 0, ["windows test failed"]);
    await poll();
    await poll();
    expect(current(ticket.id).verification).toMatchObject({ state: "waiting", waiting: "workflows", reason: expect.stringContaining("Already failed: workflow check-windows.") });
    expect(told).toEqual([]);
    const both = pipeline(7, "bad1", 14, "failure", [["check-macos", "failure"], ["check-windows", "failure"]]);
    forge.logs.set(both.workflows[0]?.steps[1]?.id ?? 0, ["macos test failed"]);
    forge.logs.set(both.workflows[1]?.steps[1]?.id ?? 0, ["windows test failed"]);
    await poll();
    await poll();
    expect(current(ticket.id).verification).toMatchObject({ state: "failed", failures: [{ workflow: "check-macos" }, { workflow: "check-windows" }] });
    expect(told).toHaveLength(1);
    expect(told[0]?.prompt).toContain("macos test failed");
    expect(told[0]?.prompt).toContain("windows test failed");
  });

  it("does not wait silently for a workflow that never starts beside a failed one", async () => {
    history(14);
    const ticket = verifying([37], 14, "bad1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    const stuck = pipeline(7, "bad1", 14, "running", [["check-macos", "failure"], ["check-windows", "pending"]]);
    stuck.created = ago(0);
    await settle();
    await after(30);
    expect(told).toHaveLength(1);
    const prompt = told[0]?.prompt ?? "";
    expect(prompt).toContain("check-windows: pending, no agent has picked it up");
    expect(prompt).toContain("Already failed: workflow check-macos.");
    expect(prompt).toContain("/api/repos/<id>/pipelines/<number>/cancel");
    expect(prompt).not.toContain("nothing failed");
    pipeline(7, "bad1", 14, "killed", [["check-macos", "failure"], ["check-windows", "skipped"]]);
    await poll();
    expect(current(ticket.id).verification).toMatchObject({ state: "failed" });
    expect(told).toHaveLength(2);
    expect(told[1]?.prompt).toContain("Did not run: workflow check-windows.");
  });

  it("follows a newer pipeline for the same head after a killed run", async () => {
    woodpeckerRepository();
    const ticket = verifying([37], 14, "bad1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    pipeline(7, "bad1", 14, "killed", [["check-macos", "success"], ["check-windows", "killed"]]);
    await poll();
    expect(current(ticket.id).verification).toMatchObject({ state: "failed", pipeline: { number: 7 } });
    pipeline(8, "bad1", 14, "success", [["check-macos", "success"], ["check-windows", "success"]]);
    await poll();
    expect(current(ticket.id).state).toBe("merged");
  });

  it("re-reads the head immediately before merging and merges only that commit", async () => {
    woodpeckerRepository();
    const ticket = verifying([38], 15, "g1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    pipeline(8, "g1", 15, "success", [
      ["check-macos", "success"],
      ["check-windows", "success"],
    ]);
    forge.tree(repository, "g2", ["src/app.ts", "src/more.ts", ...twoWorkflows]);
    forge.beforePullRead = (_name, pull, reads) => {
      if (reads === 2) {
        pull.head = "g2";
      }
    };
    await poll();
    expect(mergeCalls()).toEqual([]);
    expect(current(ticket.id).verification).toMatchObject({ head: "g2", state: "waiting", waiting: "pipeline" });
  });

  it("is refused by GitHub when a push lands between the last read and the merge, and does not merge it", async () => {
    woodpeckerRepository();
    const ticket = verifying([39], 16, "k1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    pipeline(9, "k1", 16, "success", [
      ["check-macos", "success"],
      ["check-windows", "success"],
    ]);
    forge.tree(repository, "k2", ["src/app.ts", ...twoWorkflows]);
    forge.beforeMerge = (_name, pull) => {
      pull.head = "k2";
      forge.beforeMerge = undefined;
    };
    await poll();
    expect(forge.merges).toEqual([]);
    expect(current(ticket.id).state).toBe("verifying");
    expect(current(ticket.id).verification).toMatchObject({ head: "k2", waiting: "pipeline" });
  });
});

describe("a repository without a Woodpecker workflow", () => {
  it("offers quick mode only for an active default-branch workflow or a declared check", async () => {
    forge.tree(repository, "HEAD", twoWorkflows);
    expect(await verification.verifiesHead(repository)).toBe(false);
    woodpeckerRepository();
    expect(await verification.verifiesHead(repository)).toBe(true);
    forge.tree(repository, "HEAD", []);
    expect(await verification.verifiesHead(repository)).toBe(false);
    withWoodpecker = false;
    forge.file(repository, "topic", checkFile, '{"command":"pnpm check"}');
    expect(await verification.verifiesHead(repository)).toBe(false);
    forge.file(repository, "HEAD", checkFile, '{"command":"pnpm check"}');
    expect(await verification.verifiesHead(repository)).toBe(true);
  });

  it("merges when Woodpecker does not run the repository", async () => {
    const ticket = verifying([41], 17, "n1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ rule: "none", state: "merged" });
    expect(told[0]?.prompt).toContain("no Woodpecker workflow applies to this pull request");
  });

  it("merges when Woodpecker runs the repository but the head defines no workflow", async () => {
    woodpeckerRepository();
    const ticket = verifying([42], 18, "n2", ["src/app.ts"]);
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ rule: "none", state: "merged" });
  });

  it("records the absent declaration when the hub has no Woodpecker", async () => {
    withWoodpecker = false;
    const none = verifying([43], 19, "n3", ["src/app.ts"]);
    const some = verifying([44], 20, "n4", ["src/app.ts"], ["src/app.ts", ".woodpecker.yml"]);
    await settle();
    expect(current(none.id).state).toBe("merged");
    expect(current(some.id).verification).toMatchObject({ state: "merged", rule: "no-check" });
  });

  it("accepts a pull request whose repository moved on GitHub after the ticket was filed", async () => {
    withWoodpecker = false;
    const moved = "Island-Exterior-Fabricators/super-agent-sandbox";
    const ticket = verifying([49], 50, "m1", ["src/app.ts"]);
    forge.transfer(repository, moved);
    await settle();
    expect(current(ticket.id).state).toBe("merged");
    expect(forge.merges).toEqual([{ repository: moved, number: 50, sha: "m1", method: "squash" }]);
    expect(forge.repository(moved).issues.get(49)).toBe("closed");
    expect(forge.repository(moved).branches.has(`sa2/ticket-${ticket.id}-beef`)).toBe(false);
    expect(movedRepositories).toContainEqual({ from: repository, to: moved });
  });
});

describe("repository checks", () => {
  const head = "a".repeat(40);
  const later = "b".repeat(40);
  const declaration = JSON.stringify({ command: "node check.mjs" });

  it("merges without promising or waiting for cleanup pipelines", async () => {
    woodpeckerRepository();
    const ticket = verifying([41], 17, head, ["config.json"]);
    for (const ref of ["HEAD", head]) {
      for (const os of ["macos", "windows"]) {
        forge.file(repository, ref, `.woodpecker/cleanup-${os}.yaml`, `when:
  - event: cron
    cron: runner-cleanup-${os}
  - event: push
    path:
      include:
        - 'ci/cleanup/*${os}*'
        - '.woodpecker/cleanup-${os}.yaml'
  - event: manual`);
      }
    }
    expect(await verification.verifiesHead(repository)).toBe(false);
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ state: "merged", rule: "no-check", reason: expect.stringContaining("cleanup-macos, cleanup-windows") });
    expect(forge.calledWith(/\/pipelines/)).toEqual([]);
  });

  it.each([
    "when: {event: pull_request}",
    "steps: []",
    "when: {event: pull_request, evaluate: something}",
    "when: {ref: refs/heads/main, branch: release/*}",
    "when: [",
    "when: [{event: push}, {branch: main, path: {include: 'src/**', exclude: 'src/test/*'}}]",
  ])("waits when a workflow may run with %s", async (content) => {
    woodpeckerRepository();
    const ticket = verifying([41], 17, head, ["src/app.ts"]);
    forge.file(repository, head, ".woodpecker.yml", content);
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ state: "waiting", waiting: "pipeline" });
  });

  it.each(["path: {include: ['docs/**']}", "path: {exclude: 'src/**'}", "branch: release/*"])("falls back to the declared check for a missed %s", async (filter) => {
    woodpeckerRepository();
    const ticket = verifying([41], 17, head, ["src/app.ts"]);
    forge.file(repository, head, ".woodpecker.yml", `when: {event: pull_request, ${filter}}`);
    forge.file(repository, head, checkFile, declaration);
    const worker = online("pc");
    await settle();
    complete(worker, sent("pc").id, 0);
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ state: "merged", rule: "check" });
  });

  it("expects only the pull request workflow in the green pipeline", async () => {
    woodpeckerRepository();
    const ticket = verifying([41], 17, head, ["src/app.ts"]);
    forge.file(repository, head, ".woodpecker/check.yaml", "when: {event: pull_request}");
    forge.file(repository, head, ".woodpecker/cleanup.yml", "when: {event: [cron, manual], evaluate: something}");
    pipeline(6, head, 17, "success", [["check", "success"]], ["check"]);
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ state: "merged", rule: "workflows" });
  });

  function online(machine: string, free = 1, platform: "win32" | "android" = "win32"): RunnerLink {
    const store = createMachineStore(database, clock);
    const record = store.active(machine) ?? store.add({ name: machine, accessClientId: "service" }).machine;
    const link = runners.attach(record, { send: (message) => void wire.push({ machine, message }), close: () => undefined });
    link.receive({ type: "hello", protocol: protocolVersion, works: [], machine: {
      hostname: machine, platform, release: "1", arch: "x64", user: "owner", programs: [], allowances: [],
      slots: { total: 1, free }, repositoryChecks: true,
    } });
    return link;
  }

  function sent(machine: string): RunCheck {
    const matching = wire.findLast((entry) => entry.machine === machine && entry.message.type === "check.run")?.message;
    if (matching?.type !== "check.run") throw new Error(`No check reached ${machine}`);
    return matching;
  }

  function complete(link: RunnerLink, id: string, exitCode: number): void {
    link.receive({ type: "check.reply", id, result: { state: "finished", exitCode, artifact: "artifacts/check.log", output: "Last line of the check" } });
  }

  it("fails a head that removes the base declaration", async () => {
    withWoodpecker = false;
    const ticket = verifying([145], 40, head, [checkFile], []);
    forge.file(repository, "main", checkFile, declaration);
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ rule: "check", state: "failed" });
    expect(forge.merges).toEqual([]);
  });

  it("waits for the runner, ignores the result from another machine and merges after green on the exact head", async () => {
    withWoodpecker = false;
    const ticket = verifying([144], 40, head, ["src/app.ts"]);
    forge.file(repository, head, checkFile, declaration);
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ rule: "check", state: "waiting", waiting: "check" });
    expect(forge.merges).toEqual([]);
    online("phone", 1, "android");
    await poll();
    expect(wire.some(({ message }) => message.type === "check.run")).toBe(false);
    const preferred = online("pc");
    const other = online("backup");
    await poll();
    const job = sent("pc");
    expect(job).toMatchObject({ head, ticket: ticket.id, repository, command: "node check.mjs" });
    complete(other, job.id, 0);
    await settle();
    expect(forge.merges).toEqual([]);
    complete(preferred, job.id, 0);
    await settle();
    expect(forge.merges).toEqual([{ repository, number: 40, sha: head, method: "squash" }]);
    expect(current(ticket.id).verification).toMatchObject({ rule: "check", state: "merged" });
  });

  it("keeps to one check per machine: a machine with a check of another repository gets no second one while another machine is free", async () => {
    withWoodpecker = false;
    const elsewhere = openTicket([150]);
    const ticket = verifying([151], 46, head, ["src/app.ts"]);
    forge.file(repository, head, checkFile, declaration);
    database.connection.prepare("INSERT INTO repository_checks (id, ticket_id, entry, repository, head, machine, assigned_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run("00000000-0000-4000-8000-000000000001", elsewhere.id, 1, "owner/elsewhere", head, "pc", clock.now());
    const busy = online("pc", 2);
    const idle = online("backup", 2);
    await poll();
    expect(wire.some(({ machine, message }) => machine === "pc" && message.type === "check.run" && message.ticket === ticket.id)).toBe(false);
    const job = sent("backup");
    expect(job.ticket).toBe(ticket.id);
    complete(idle, job.id, 0);
    await settle();
    expect(current(ticket.id).state).toBe("merged");
    busy.closed();
  });

  it("names the checks behind an offline holder and releases the repository on revocation", async () => {
    withWoodpecker = false;
    const first = verifying([145], 41, head, ["src/app.ts"]);
    forge.file(repository, head, checkFile, declaration);
    const worker = online("pc");
    await settle();
    expect(sent("pc").ticket).toBe(first.id);
    worker.closed();
    const next = verifying([146], 42, later, ["src/app.ts"]);
    forge.file(repository, later, checkFile, declaration);
    const backup = online("backup");
    await settle();
    clock.advance(121 * 60_000);
    await poll();
    await poll();
    expect(told.filter(({ ticket }) => ticket === first.id)).toHaveLength(1);
    expect(told.filter(({ ticket }) => ticket === next.id)).toMatchObject([{ prompt: expect.stringContaining(ticketReference(first)) }]);
    const notices = told.filter(({ prompt }) => prompt.includes("wait behind"));
    expect(notices).toMatchObject([{ ticket: first.id, prompt: expect.stringContaining(ticketReference(next)) }]);
    expect(notices[0]?.prompt).toContain("offline since");
    clock.advance(119 * 60_000);
    await poll();
    expect(told.filter(({ ticket }) => ticket === first.id)).toHaveLength(2);
    expect(told.filter(({ ticket }) => ticket === next.id)).toHaveLength(2);
    runners.revoke("pc");
    await settle();
    const job = sent("backup");
    if (job.ticket === first.id) {
      complete(backup, job.id, 0);
      await poll();
    }
    expect(sent("backup").ticket).toBe(next.id);
  });

  it.each(["revoked", "superseded"])("releases a %s offline check without waiting for a reply", async (reason) => {
    withWoodpecker = false;
    const ticket = verifying([145], 41, head, ["src/app.ts"]);
    forge.file(repository, head, checkFile, declaration);
    const worker = online("pc");
    await settle();
    const old = sent("pc");
    worker.closed();
    online("backup");
    if (reason === "revoked") {
      runners.revoke("pc");
      await settle();
    } else {
      forge.repository(repository).pulls.get(41)!.head = later;
      forge.file(repository, later, checkFile, declaration);
      await poll();
      online("pc");
      expect(wire.some(({ message }) => message.type === "check.cancel" && message.id === old.id)).toBe(true);
    }
    expect(sent("backup")).toMatchObject({ ticket: ticket.id, head: reason === "revoked" ? head : later });
    expect(sent("backup").id).not.toBe(old.id);
  });

  it("waits through reconnects and hub restart with the same assignment", async () => {
    withWoodpecker = false;
    const ticket = verifying([145], 41, head, ["src/app.ts"]);
    forge.file(repository, head, checkFile, declaration);
    const busy = online("pc", 0);
    const fallback = online("fallback");
    await settle();
    const job = sent("fallback");
    fallback.closed();
    busy.closed();
    await shut();
    restart();
    online("pc");
    await settle();
    expect(current(ticket.id).verification?.waiting).toBe("check");
    const resumed = online("fallback");
    await poll();
    expect(sent("fallback").id).toBe(job.id);
    complete(resumed, job.id, 0);
    await settle();
    expect(current(ticket.id).state).toBe("merged");
  });

  it("releases an unavailable runner and reports red output as a counted check failure", async () => {
    withWoodpecker = false;
    const ticket = verifying([146], 42, head, ["src/app.ts"]);
    forge.file(repository, head, checkFile, declaration);
    const preferred = online("pc");
    const fallback = online("backup");
    await settle();
    preferred.receive({ type: "check.reply", id: sent("pc").id, result: { state: "unavailable", reason: "Missing checkout" } });
    await settle();
    complete(fallback, sent("backup").id, 7);
    await settle();
    const stopped = current(ticket.id);
    const failure = loopFailureOf(stopped);
    expect(failure).toMatchObject({ kind: "check", detail: expect.stringContaining("artifacts/check.log") });
    expect(nextRound(stopped, failure!).counted).toBe(true);
    expect(told).toHaveLength(1);
    expect(told[0]?.prompt).toContain("Last line of the check");
    expect(verification.logs(ticket.id)).toMatchObject([{ exitCode: 7, log: "Last line of the check" }]);
    expect(forge.merges).toEqual([]);
  });

  it("cancels a superseded job and waits for a green result on the replacement head", async () => {
    withWoodpecker = false;
    const ticket = verifying([147], 43, head, ["src/app.ts"]);
    forge.file(repository, head, checkFile, declaration);
    const worker = online("pc");
    await settle();
    const old = sent("pc");
    forge.repository(repository).pulls.get(43)!.head = later;
    forge.file(repository, later, checkFile, declaration);
    await poll();
    expect(wire.some(({ message }) => message.type === "check.cancel" && message.id === old.id)).toBe(true);
    complete(worker, old.id, 0);
    await poll();
    expect(forge.merges).toEqual([]);
    const currentJob = sent("pc");
    expect(currentJob).toMatchObject({ head: later });
    expect(currentJob.id).not.toBe(old.id);
    complete(worker, currentJob.id, 0);
    await settle();
    expect(current(ticket.id).state).toBe("merged");
    expect(forge.merges[0]?.sha).toBe(later);
  });

  it("fails an invalid declaration and takes the documentation path without evaluating it", async () => {
    withWoodpecker = false;
    const code = verifying([148], 44, head, ["src/app.ts"]);
    const docs = verifying([149], 45, later, ["docs/example.md"]);
    forge.file(repository, head, checkFile, JSON.stringify({ command: "node test.mjs\nnode other.mjs" }));
    forge.file(repository, later, checkFile, "invalid");
    online("pc");
    await settle();
    expect(loopFailureOf(current(code.id))).toMatchObject({ kind: "check", detail: expect.stringContaining(checkFile) });
    expect(current(docs.id).verification).toMatchObject({ state: "merged", rule: "documentation" });
    expect(wire.some(({ message }) => message.type === "check.run")).toBe(false);
    expect(forge.calledWith(/contents\/.superagent2\/check\.json/)).toHaveLength(2);
  });

  it("keeps Woodpecker on the configured installation even if the check declaration is invalid", async () => {
    const ticket = verifying([150], 46, head, ["src/app.ts"]);
    forge.file(repository, head, checkFile, "invalid");
    online("pc");
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ state: "merged", rule: "none" });
    expect(forge.calledWith(/contents\/.superagent2\/check\.json/)).toEqual([]);
  });

  it("uses Woodpecker after restart when the local check previously failed", async () => {
    withWoodpecker = false;
    const ticket = verifying([151], 47, head, ["src/app.ts"], ["src/app.ts", ".woodpecker.yml"]);
    forge.file(repository, head, checkFile, declaration);
    const worker = online("pc");
    await settle();
    complete(worker, sent("pc").id, 7);
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ state: "failed", rule: "check" });
    await shut();
    withWoodpecker = true;
    woodpeckerRepository();
    pipeline(18, head, 47, "success", [["woodpecker", "success"]], ["woodpecker"]);
    restart();
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ state: "merged", rule: "workflows" });
  });
});

describe("a conflict at merge time", () => {
  it("goes back to the worker, and the pull request merges after the fix", async () => {
    woodpeckerRepository();
    const ticket = verifying([51], 21, "x1", ["docs/a.md"]);
    const pull = forge.repository(repository).pulls.get(21);
    if (pull === undefined) {
      throw new Error("pull missing");
    }
    pull.mergeable = false;
    await settle();
    expect(current(ticket.id).state).toBe("working");
    expect(sentBack).toHaveLength(1);
    expect(sentBack[0]?.note).toContain("conflicts with main");
    expect(tickets.moves(ticket.id).at(-1)).toMatchObject({ from: "verifying", to: "working", reason: { zh: "和 main 有冲突，交回工作者解决" } });
    expect(forge.merges).toEqual([]);
    pull.head = "x2";
    pull.mergeable = true;
    forge.tree(repository, "x2", ["docs/a.md"]);
    handBack(ticket.id);
    await settle();
    expect(current(ticket.id).state).toBe("merged");
    expect(forge.merges).toEqual([{ repository, number: 21, sha: "x2", method: "squash" }]);
    expect(sentBack).toHaveLength(1);
  });

  it("sends the same conflict back as often as it comes, counts each time on the ticket, and never reports it as a failure", async () => {
    const ticket = verifying([52], 22, "y1", ["docs/a.md"]);
    const pull = forge.repository(repository).pulls.get(22);
    if (pull === undefined) {
      throw new Error("pull missing");
    }
    pull.mergeable = false;
    await settle();
    for (let time = 2; time <= 4; time += 1) {
      handBack(ticket.id);
      await settle();
      await poll();
      expect(current(ticket.id).state).toBe("working");
      expect(sentBack).toHaveLength(time);
      expect(sentBack.at(-1)?.note).toContain(`this is time ${time}`);
    }
    expect(sentBack[0]?.note).not.toContain("this is time");
    expect(current(ticket.id).verification).toMatchObject({ state: "conflict", conflictReturns: 4 });
    expect(current(ticket.id).round).toBe(0);
    expect(told.map((entry) => entry.notice)).toEqual([3, 4].map((times) => `工单 ${ticket.code.toUpperCase()} 已连续 ${times} 次退回给工作者（与目标分支冲突），大脑会去看原因`));
    pull.head = "y2";
    pull.mergeable = true;
    handBack(ticket.id);
    await settle();
    expect(current(ticket.id).state).toBe("merged");
    expect(current(ticket.id).verification?.conflictReturns).toBe(4);
  });
});

describe("the skip shortcut", () => {
  it("merges the current head at once with the rules skipped, and does everything a merge does", async () => {
    woodpeckerRepository();
    const ticket = verifying([61, 62], 23, "s1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    await settle();
    expect(current(ticket.id).verification).toMatchObject({ waiting: "pipeline" });
    const outcome = await verification.skip(ticket.id, "The owner wants it merged now");
    expect(outcome.ok && outcome.ticket.state).toBe("merged");
    expect(current(ticket.id).verification).toMatchObject({ rule: "skipped", skipReason: "The owner wants it merged now", mergeCommit: "merge-of-s1" });
    expect(forge.merges).toEqual([{ repository, number: 23, sha: "s1", method: "squash" }]);
    expect([...forge.repository(repository).issues.values()]).toEqual(["closed", "closed"]);
    expect(told.at(-1)?.prompt).toContain("you merged it with the rules skipped (The owner wants it merged now)");
  });

  it("refuses a ticket that is not in verifying", async () => {
    const ticket = openTicket([63]);
    expect(await verification.skip(ticket.id, "Because")).toEqual({ ok: false, reason: `Ticket ${ticketReference(ticket)} is pending; only a ticket in verifying, whose worker has handed back its pull request, can be merged.` });
    expect(forge.merges).toEqual([]);
  });
});

describe("after the merge", () => {
  it("begins the ticket that waited for it, once", async () => {
    const first = verifying([71], 24, "w1", ["src/app.ts"]);
    const second = openTicket([72], [first.id]);
    tickets.change((writes) => writes.move(second.id, "waiting"));
    await settle();
    await poll();
    expect(current(first.id).state).toBe("merged");
    expect(current(second.id).state).toBe("working");
    expect(begun).toEqual([second.id]);
  });

  it("reports whether the repository has a deployment at the merged commit", async () => {
    const plain = verifying([81], 26, "p1", ["src/app.ts"]);
    const deployed = verifying([82], 27, "p2", ["src/app.ts"], ["src/app.ts", ".superagent2/deployment.json"]);
    await settle();
    expect(current(plain.id).verification?.deployment).toBe(false);
    expect(current(deployed.id).verification?.deployment).toBe(true);
    const plainReport = told.find((entry) => entry.prompt.includes(`Ticket ${ticketReference(plain)} (`));
    const deployedReport = told.find((entry) => entry.prompt.includes(`Ticket ${ticketReference(deployed)} (`));
    expect(plainReport?.notice).toBe(`工单 ${plain.code.toUpperCase()} 已合并`);
    expect(plainReport?.prompt).toContain("the repository has no deployment");
    expect(deployedReport?.notice).toBe(`工单 ${deployed.code.toUpperCase()} 已合并，这次改动需要部署`);
    expect(deployedReport?.prompt).toContain("no task ticket is arranged to deploy it");
    expect(deployedReport?.prompt).toContain("Read deployment.md and skip separate deployment if a batch owns it");
    expect(deployedReport?.prompt).toContain("check whether this installation has a registered machine named in the recipe");
    expect(deployedReport?.prompt).toContain(`open_task_ticket (deploy true, after ["${ticketReference(deployed)}"]`);
    expect(deployedReport?.prompt).not.toContain("deploy_repository");
  });

  it("says the task ticket arranged after a chain deploys it, and begins by itself, for Super Agent as for any repository", async () => {
    const chain = verifying([83], 30, "p3", ["src/app.ts"], ["src/app.ts", ".superagent2/deployment.json"]);
    const deployment = tickets.open({
      form: "task",
      repository,
      issues: [],
      title: { en: "Deploy it", zh: "部署" },
      summary: { en: "Deploy the merged chain", zh: "部署合并的改动" },
      kind: "operation",
      conversation: "c-1",
      waitsFor: [chain.id],
      task: { task: "Deploy the repository by its deployment file.", materials: [], commitRef: "merged", deploys: true },
    });
    tickets.change((writes) => writes.move(deployment.id, "waiting"));
    await settle();
    const report = told.find((entry) => entry.prompt.includes(`Ticket ${ticketReference(chain)} (`));
    expect(report?.notice).toBe(`工单 ${chain.code.toUpperCase()} 已合并，接着部署`);
    expect(report?.prompt).toContain(`task ticket ${ticketReference(deployment)} deploys it, arranged after this chain: it begins by itself now`);
    expect(report?.prompt).not.toContain("report_deployment");
  });

  it("stops polling a ticket that is no longer verifying", async () => {
    withWoodpecker = false;
    const ticket = verifying([91], 28, "q1", ["src/app.ts"]);
    const head = "a".repeat(40);
    const stopped = verifying([92], 29, head, ["src/app.ts"]);
    forge.file(repository, head, checkFile, JSON.stringify({ command: "node check.mjs" }));
    await settle();
    expect(current(stopped.id).verification).toMatchObject({ waiting: "check" });
    tickets.stop(stopped.id, { en: "Not wanted", zh: "不要了" });
    const before = forge.calls.length;
    await poll();
    await poll();
    expect(current(ticket.id).state).toBe("merged");
    expect(forge.calls.slice(before)).toEqual([]);
  });

  it("takes an issue GitHub closed itself while the hub was closing it as closed", async () => {
    forge.closedMeanwhile.add(94);
    const ticket = verifying([94], 35, "v1", ["docs/a.md"]);
    await settle();
    expect(current(ticket.id).state).toBe("merged");
    expect(forge.repository(repository).issues.get(94)).toBe("closed");
  });

  it("retries a notice after a crash between marking and enqueueing", async () => {
    woodpeckerRepository();
    verifying([93], 30, "o1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    forge.repository(repository).pulls.get(30)!.open = false;
    interruptNotice = true;
    await settle();
    expect(told).toHaveLength(0);
    await shut();
    restart();
    await poll();
    expect(told).toHaveLength(1);
  });

  it("closes an ongoing verification when stopped", async () => {
    woodpeckerRepository();
    const ticket = verifying([93], 30, "o1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    await settle();
    tickets.stop(ticket.id, { en: "Stopped", zh: "已停止" });
    expect(current(ticket.id).verification).toMatchObject({ state: "stopped", waiting: null });
  });

  it.each(["verifying", "stuck", "working"] as const)("finishes a pull request merged outside the hub while %s", async (state) => {
    woodpeckerRepository();
    const ticket = verifying([93], 30, "o1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    await settle();
    const pull = forge.repository(repository).pulls.get(30);
    if (pull === undefined) {
      throw new Error("pull missing");
    }
    pull.merged = true;
    pull.open = false;
    if (state === "stuck") tickets.change((writes) => writes.stick(ticket.id, { kind: "workflow", detail: "failed" }));
    if (state === "working") tickets.move(ticket.id, "working");
    pull.mergeCommit = "by-hand";
    await poll();
    expect(current(ticket.id).verification).toMatchObject({ rule: "outside", state: "merged", mergeCommit: "by-hand" });
    expect(forge.merges).toEqual([]);
    expect(forge.repository(repository).issues.get(93)).toBe("closed");
  });
});

describe("merging exactly once", () => {
  it("merges once when several triggers arrive together", async () => {
    const first = verifying([101, 102], 31, "e1", ["src/app.ts"]);
    const after = openTicket([103], [first.id]);
    tickets.change((writes) => writes.move(after.id, "waiting"));
    await Promise.all([verification.check(first.id), verification.check(first.id), verification.poll(), verification.skip(first.id, "Now"), verification.check(first.id)]);
    await settle();
    expect(forge.merges).toHaveLength(1);
    expect(forge.calledWith(/^PATCH .*\/issues\/101$/)).toHaveLength(1);
    expect(forge.calledWith(/^PATCH .*\/issues\/102$/)).toHaveLength(1);
    expect(begun).toEqual([after.id]);
    expect(told.filter((entry) => entry.notice.includes("已合并"))).toHaveLength(1);
  });

  it("picks up after a restart in the middle of a merge, without merging twice", async () => {
    const first = verifying([111], 32, "r1", ["src/app.ts"]);
    const after = openTicket([112], [first.id]);
    tickets.change((writes) => writes.move(after.id, "waiting"));
    forge.loseMergeAnswer = true;
    await settle();
    expect(forge.merges).toHaveLength(1);
    expect(current(first.id).state).toBe("verifying");
    expect(current(first.id).verification).toMatchObject({ state: "waiting", waiting: "github" });
    await shut();
    restart();
    await settle();
    expect(current(first.id).state).toBe("merged");
    expect(current(first.id).verification).toMatchObject({ rule: "none", mergeCommit: "merge-of-r1" });
    expect(forge.merges).toHaveLength(1);
    expect(forge.calledWith(/^PATCH .*\/issues\/111$/)).toHaveLength(1);
    expect(begun).toEqual([after.id]);
    await poll();
    expect(forge.merges).toHaveLength(1);
    expect(begun).toEqual([after.id]);
  });

  it("finishes after a restart that came while closing the issues, and reports once", async () => {
    forge.failing = /\/issues\/122$/;
    const ticket = verifying([121, 122], 33, "t1", ["src/app.ts"]);
    await settle();
    expect(current(ticket.id).state).toBe("verifying");
    expect(current(ticket.id).verification).toMatchObject({ state: "merging", waiting: "finishing" });
    expect(forge.repository(repository).issues.get(121)).toBe("closed");
    await shut();
    forge.failing = undefined;
    restart();
    await settle();
    expect(current(ticket.id).state).toBe("merged");
    expect(forge.merges).toHaveLength(1);
    expect(forge.calledWith(/^PATCH .*\/issues\/121$/)).toHaveLength(1);
    expect(forge.calledWith(/^PATCH .*\/issues\/122$/)).toHaveLength(1);
    expect(told.filter((entry) => entry.notice.includes("已合并"))).toHaveLength(1);
    await shut();
    restart();
    await settle();
    expect(told.filter((entry) => entry.notice.includes("已合并"))).toHaveLength(1);
  });

  it("checks every ticket in verifying again after a restart, without being told", async () => {
    withWoodpecker = false;
    const head = "a".repeat(40);
    const ticket = verifying([131], 34, head, ["src/app.ts"], ["src/app.ts", ".woodpecker.yml"]);
    forge.file(repository, head, checkFile, JSON.stringify({ command: "node check.mjs" }));
    await settle();
    expect(current(ticket.id).state).toBe("verifying");
    await shut();
    withWoodpecker = true;
    woodpeckerRepository();
    pipeline(10, head, 34, "success", [["woodpecker", "success"]], ["woodpecker"]);
    restart();
    await settle();
    expect(current(ticket.id).state).toBe("merged");
    expect(ticks).toHaveLength(1);
  });
});

describe("rerunning an intermittent failure", () => {
  const intermittent = { checks: ["check-windows: schedule API test (ECONNRESET)"], reason: { en: "A loopback reset unrelated to the change", zh: "与改动无关的回环连接重置" } };
  type States = readonly [string, string];
  const run = (number: number, head: string, pull: number, status: string, [macos, windows]: States, createdMinutesAgo = number === 2 ? 0 : 5): FakePipeline => {
    const made = pipeline(number, head, pull, status, [["check-macos", macos], ["check-windows", windows]]);
    made.created = ago(createdMinutesAgo);
    return made;
  };
  const posts = () => forge.calledWith(/^POST https:\/\/woodpecker\.test/);
  const pushed = (minutesAgo: number) => forge.pushes.set("main", [new Date(clock.now() - minutesAgo * minute).toISOString()]);
  const rerun = async (id: number) => {
    const outcome = await verification.rerun(id, intermittent);
    await settle();
    return outcome;
  };

  async function red(head = "flaky1", pull = 60): Promise<Ticket> {
    woodpeckerRepository();
    pushed(60);
    const ticket = verifying([60], pull, head, ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    run(1, head, pull, "failure", ["success", "failure"]);
    await poll();
    expect(current(ticket.id).verification).toMatchObject({ state: "failed", pipeline: { number: 1 } });
    return ticket;
  }

  it("restarts the pipeline once, merges when it passes and names the unstable checks", async () => {
    const ticket = await red();
    expect(await rerun(ticket.id)).toMatchObject({ ok: true, original: 1, pipeline: 2, passed: ["check-macos"], baseMoved: false });
    expect(posts()).toEqual([`POST ${fakeWoodpeckerServer}/api/repos/6/pipelines/1`]);
    expect(current(ticket.id).verification).toMatchObject({ state: "waiting", waiting: "workflows", rerun: { state: "running", original: 1, pipeline: 2, ...intermittent } });
    run(2, "flaky1", 60, "success", ["success", "success"]);
    await poll();
    const merged = current(ticket.id);
    expect(merged).toMatchObject({ state: "merged", round: 0, verification: { rerun: { state: "passed" } } });
    expect(sentBack).toEqual([]);
    const report = told.at(-1)?.prompt ?? "";
    expect(report).toContain("check-windows: schedule API test (ECONNRESET) failed in pipeline #1 and passed on the rerun of the same commit, #2");
    expect(report).toContain("search the open issues first");
  });

  it("refuses a verification that has not failed, a pipeline still running and a second rerun of the head", async () => {
    woodpeckerRepository();
    pushed(60);
    const ticket = verifying([61], 61, "once1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    expect(await rerun(ticket.id)).toMatchObject({ ok: false, reason: expect.stringContaining("no failed Woodpecker verification") });
    run(1, "once1", 61, "running", ["running", "failure"]);
    await poll();
    expect(told).toEqual([]);
    expect(current(ticket.id).verification).toMatchObject({ state: "waiting", waiting: "workflows", reason: expect.stringContaining("Already failed: workflow check-windows") });
    expect(await rerun(ticket.id)).toMatchObject({ ok: false, reason: expect.stringContaining("still running") });
    run(1, "once1", 61, "blocked", ["pending", "pending"]);
    await poll();
    expect(await rerun(ticket.id)).toMatchObject({ ok: false, reason: expect.stringContaining("no failed Woodpecker verification") });
    expect(posts()).toEqual([]);
    run(1, "once1", 61, "failure", ["success", "failure"]);
    await poll();
    expect(await rerun(ticket.id)).toMatchObject({ ok: true });
    const again = { ok: false, reason: expect.stringContaining("already rerun once, as pipeline #2") };
    expect(await rerun(ticket.id)).toMatchObject(again);
    run(2, "once1", 61, "failure", ["success", "failure"]);
    await poll();
    expect(await rerun(ticket.id)).toMatchObject(again);
    expect(current(ticket.id).verification).toMatchObject({ state: "failed", rerun: { state: "failed" } });
    expect(posts()).toHaveLength(1);
    forge.tree(repository, "once2", ["src/app.ts", ...twoWorkflows]);
    const pull = forge.repository(repository).pulls.get(61);
    if (pull !== undefined) pull.head = "once2";
    run(3, "once2", 61, "failure", ["success", "failure"]);
    await poll();
    expect(await rerun(ticket.id)).toMatchObject({ ok: true, original: 3, pipeline: 4 });
  });

  it("refuses a ticket that is no longer verifying", async () => {
    const ticket = await red();
    tickets.change((writes) => writes.move(ticket.id, "working"));
    expect(await rerun(ticket.id)).toMatchObject({ ok: false, reason: expect.stringContaining("is working") });
    expect(posts()).toEqual([]);
  });

  it("lets only the failed platform decide while the base has not moved", async () => {
    const ticket = await red();
    await rerun(ticket.id);
    run(2, "flaky1", 60, "running", ["failure", "success"]);
    await poll();
    expect(current(ticket.id).state).toBe("merged");
  });

  it.each([
    ["has moved", () => pushed(2)],
    ["cannot be read", () => forge.pushes.clear()],
  ])("requires every workflow to be green when the base %s", async (_case, change) => {
    const ticket = await red();
    change();
    expect(await rerun(ticket.id)).toMatchObject({ ok: true, baseMoved: true });
    run(2, "flaky1", 60, "failure", ["failure", "success"]);
    await poll();
    expect(mergeCalls()).toEqual([]);
    expect(current(ticket.id).verification).toMatchObject({ state: "failed", failures: [{ workflow: "check-macos", step: "check" }], rerun: { state: "failed" } });
  });

  it("starts one rerun when the answer to the restart call is lost", async () => {
    const ticket = await red();
    forge.loseRestartAnswer = "after";
    expect(await rerun(ticket.id)).toMatchObject({ ok: true, pipeline: 2 });
    expect(await rerun(ticket.id)).toMatchObject({ ok: false });
    expect(posts()).toHaveLength(1);
  });

  it("looks for the pipeline before asking a second time", async () => {
    const ticket = await red();
    forge.loseRestartAnswer = "before";
    expect(await rerun(ticket.id)).toMatchObject({ ok: false, reason: expect.stringContaining("call rerun_verification once more") });
    expect(current(ticket.id).verification).toMatchObject({ state: "failed", rerun: { state: "requested", pipeline: null } });
    run(2, "flaky1", 60, "pending", ["pending", "pending"]);
    expect(await verification.rerun(ticket.id, intermittent)).toMatchObject({ ok: true, original: 1, pipeline: 2 });
    await settle();
    expect(posts()).toHaveLength(1);
  });

  it("adopts a late rerun on the next check, without asking again", async () => {
    const ticket = await red();
    forge.loseRestartAnswer = "before";
    await rerun(ticket.id);
    run(2, "flaky1", 60, "success", ["success", "success"]);
    await poll();
    expect(current(ticket.id)).toMatchObject({ state: "merged", verification: { rerun: { state: "passed", pipeline: 2 } } });
    expect(posts()).toHaveLength(1);
  });

  it("asks again after a lost request that never arrived", async () => {
    const ticket = await red();
    forge.loseRestartAnswer = "before";
    await rerun(ticket.id);
    expect(await rerun(ticket.id)).toMatchObject({ ok: true, pipeline: 2 });
    expect(posts()).toHaveLength(2);
  });

  it("keeps the head open for a rerun when Woodpecker refuses the call", async () => {
    const ticket = await red();
    forge.refuseRestart = 403;
    expect(await rerun(ticket.id)).toMatchObject({ ok: false, reason: expect.stringContaining("nothing was restarted") });
    expect(current(ticket.id).verification?.rerun).toBeUndefined();
    forge.refuseRestart = undefined;
    expect(await rerun(ticket.id)).toMatchObject({ ok: true });
  });
});

describe("judging a pipeline", () => {
  const base = { number: 4, status: "success", commit: "abc", errors: null, created: null, started: null, finished: null };
  const flow = (name: string, state: string) => ({ name, state, agent: null, started: null, finished: null, steps: [] });

  it("is green only when every workflow of the head's pipeline succeeded", () => {
    expect(judge("abc", ["a", "b"], { ...base, workflows: [flow("a", "success"), flow("b", "success")] }, ["a", "b"]).kind).toBe("green");
    expect(judge("abd", ["a"], { ...base, workflows: [flow("a", "success")] }, ["a"]).kind).toBe("waiting");
    expect(judge("abc", ["a"], { ...base, workflows: [] }, ["a"]).kind).toBe("waiting");
    expect(judge("abc", ["a"], { ...base, status: "error", errors: "config not found", workflows: [] }, ["a"])).toMatchObject({ kind: "red", failed: [{ workflow: "", step: "" }] });
  });

  it("uses failed steps only to locate logs for failed workflows", () => {
    const step = { id: 42, name: "test", state: "killed", exitCode: null };
    const killed = { ...flow("check-windows", "killed"), steps: [step] };
    const result = judge("abc", ["check-windows"], { ...base, status: "killed", workflows: [killed] }, ["check-windows"]);
    expect(result).toMatchObject({ kind: "red", failed: [{ workflow: "check-windows", step: "test", stepId: 42 }], reason: expect.stringContaining("step test was killed") });
    expect(judge("abc", [], { ...base, status: "killed", workflows: [] }, [])).toMatchObject({ kind: "red", reason: expect.stringContaining("pipeline was killed") });
    const optional = { ...killed, state: "success", steps: [{ ...step, state: "failure" }] };
    expect(judge("abc", ["check-windows"], { ...base, workflows: [optional] }, ["check-windows"]).kind).toBe("green");
    expect(judge("abc", [], { ...base, workflows: [{ ...optional, state: "failure" }] }, [])).toMatchObject({ kind: "red", failed: [{ stepId: 42 }] });
    expect(judge("abc", [], { ...base, workflows: [flow("check", "killed")] }, [])).toMatchObject({ kind: "red", reason: expect.stringContaining("workflow check was killed") });
  });

  it("reports a failure once every workflow has ended, or at once when the pipeline's own status is final", () => {
    const beside = (state: string, status: string) => judge("abc", [], { ...base, status, workflows: [flow("a", "failure"), flow("b", state)] }, []);
    for (const state of ["pending", "running", "created"]) {
      expect(beside(state, "running")).toMatchObject({ kind: "waiting", wait: "workflows", reason: expect.stringContaining("Already failed: workflow a.") });
      for (const status of ["failure", "error", "killed"]) expect(beside(state, status).kind).toBe("red");
    }
    expect(beside("success", "running").kind).toBe("red");
    expect(beside("success", "failure").kind).toBe("red");
  });

  it("names the steps and workflows that did not run", () => {
    const step = (name: string, state: string, id: number) => ({ id, name, state, exitCode: null });
    const workflows = [{ ...flow("a", "failure"), steps: [step("test", "failure", 1), step("build", "skipped", 2)] }, flow("b", "skipped")];
    expect(judge("abc", [], { ...base, status: "failure", workflows }, [])).toMatchObject({ skipped: ["workflow a, step build", "workflow b"] });
  });

  it.each(["declined", "blocked", "skipped"])("keeps %s workflows halted", (state) => {
    expect(judge("abc", ["check"], { ...base, status: state, workflows: [flow("check", state)] }, ["check"])).toMatchObject({ kind: "waiting", wait: "halted" });
  });

  it.each(["declined", "blocked"])("treats a %s pipeline as ended even while its workflows read as pending", (status) => {
    expect(judge("abc", ["check"], { ...base, status, workflows: [flow("check", "pending")] }, ["check"])).toMatchObject({ kind: "waiting", wait: "halted" });
    expect(judge("abc", ["check"], { ...base, status, workflows: [] }, [])).toMatchObject({ kind: "waiting", wait: "halted" });
  });
});

const minute = 60_000;

function ago(minutes: number): number {
  return (clock.now() - minutes * minute) / 1000;
}

function past(number: number, commit: string, pull: number, length: number, endedMinutesAgo: number): void {
  const done = pipeline(number, commit, pull, "success", [
    ["check-macos", "success"],
    ["check-windows", "success"],
  ]);
  done.created = ago(endedMinutesAgo + length);
  done.finished = ago(endedMinutesAgo);
}

function running(number: number, commit: string, pull: number): FakePipeline {
  const live = pipeline(number, commit, pull, "running", [
    ["check-macos", "success"],
    ["check-windows", "running"],
  ]);
  live.created = ago(0);
  return live;
}

function history(pull: number): void {
  woodpeckerRepository();
  past(1, "o1", pull, 8, 300);
  past(2, "o2", pull, 10, 200);
  past(3, "o3", pull, 40, 100);
}

async function after(minutes: number): Promise<void> {
  clock.advance(minutes * minute);
  await poll();
}

describe("a pipeline that runs far beyond the usual", () => {
  it("tells the brain once at three times the usual and again at each doubling, and decides nothing", async () => {
    history(8);
    const ticket = verifying([31], 8, "new2", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    running(4, "new2", 8);
    await settle();
    await after(29);
    expect(told).toEqual([]);
    await after(1);
    expect(told).toHaveLength(1);
    expect(told[0]?.notice).toBe(`工单 ${ticket.code.toUpperCase()} 的验证已等了 30 分钟，通常 10 分钟，大脑会先去看一眼，没有问题就不打扰你`);
    const prompt = told[0]?.prompt ?? "";
    expect(prompt).toContain(`ticket ${ticketReference(ticket)}`);
    expect(prompt).toContain("has waited 30 minutes");
    expect(prompt).toContain("Pull request #8 in novan-xu/super-agent-sandbox, head new2");
    expect(prompt).toContain(`pipeline ${fakeWoodpeckerServer}/repos/6/pipeline/4`);
    expect(prompt).toContain("pipeline #4 is running, created 30 minutes ago");
    expect(prompt).toContain("check-macos: success");
    expect(prompt).toContain("check-windows: running");
    expect(prompt).toContain("What is usual for novan-xu/super-agent-sandbox: 10 minutes, the median of its last 3 green pipelines");
    expect(prompt).toContain("3 times that, 30 minutes");
    expect(prompt).toContain("Nothing is decided from the time: the ticket stays verifying, nothing failed, no guided round is counted, and nothing was cancelled or restarted.");
    expect(prompt).toContain("/api/repos/<id>/logs/<number>/<step id>");
    expect(prompt).toContain("Never cancel a progressing pipeline or use merge_ticket to bypass a slow one.");
    expect(prompt).toContain("tells you again at 1 hour");
    await after(10);
    await after(10);
    expect(told).toHaveLength(1);
    await after(10);
    expect(told).toHaveLength(2);
    expect(told[1]?.prompt).toContain("notice 2");
    expect(told[1]?.prompt).toContain("tells you again at 2 hours");
    await after(60 * 10);
    expect(told).toHaveLength(3);
    expect(told[2]?.prompt).toContain("has waited 11 hours");
    expect(told[2]?.prompt).toContain("notice 5");
    await after(1);
    expect(told).toHaveLength(3);
    const now = current(ticket.id);
    expect(now.state).toBe("verifying");
    expect(now.round).toBe(0);
    expect(now.verification).toMatchObject({ state: "waiting", waiting: "workflows" });
    expect(sentBack).toEqual([]);
    expect(mergeCalls()).toEqual([]);
    expect(forge.calledWith(/^(POST|PUT|PATCH|DELETE) https:\/\/woodpecker\.test/)).toEqual([]);
  });

  it("says whether a pending workflow has been picked up by an agent", async () => {
    history(9);
    verifying([32], 9, "h1", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    const queued = pipeline(4, "h1", 9, "pending", [
      ["check-macos", "pending"],
      ["check-windows", "pending"],
    ]);
    queued.created = ago(0);
    const taken = queued.workflows[1];
    if (taken === undefined) {
      throw new Error("workflow missing");
    }
    taken.agent = 3;
    await settle();
    await after(30);
    const prompt = told[0]?.prompt ?? "";
    expect(prompt).toContain("check-macos: pending, no agent has picked it up");
    expect(prompt).toContain("check-windows: pending, assigned to agent 3, not started");
  });

  it("says which agent a running workflow is on, and for how long", async () => {
    history(10);
    verifying([33], 10, "h2", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    const live = running(4, "h2", 10);
    const busy = live.workflows[1];
    if (busy === undefined) {
      throw new Error("workflow missing");
    }
    busy.agent = 2;
    busy.started = ago(-5);
    await settle();
    await after(30);
    expect(told[0]?.prompt).toContain("check-windows: running on agent 2, started 25 minutes ago");
  });

  it("covers a head for which no pipeline appeared, counted from when the hub first saw the head, with the first-time allowance", async () => {
    woodpeckerRepository();
    const ticket = verifying([36], 13, "h4", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    await settle();
    await after(119);
    expect(told).toEqual([]);
    await after(1);
    expect(told).toHaveLength(1);
    expect(told[0]?.notice).toBe(`工单 ${ticket.code.toUpperCase()} 的验证已等了 2 小时，这个仓库还没有足够的历史，先按 2 小时 算，大脑会先去看一眼，没有问题就不打扰你`);
    expect(told[0]?.prompt).toContain("Woodpecker says: it has no pipeline for this head, 2 hours after the hub first saw the head.");
    expect(told[0]?.prompt).toContain("This is notice 1 for this head.");
    expect(told[0]?.prompt).toContain("The hub has no usual time for novan-xu/super-agent-sandbox yet (0 green pipelines recorded, 3 needed), so it uses a first-time allowance of 2 hours");
    expect(told[0]?.prompt).toContain("tells you again at 4 hours");
    await after(60 * 24 * 5);
    expect(told).toHaveLength(2);
    expect(current(ticket.id).state).toBe("verifying");
    expect(current(ticket.id).verification).toMatchObject({ state: "waiting", waiting: "pipeline" });
  });

  it("uses the allowance setting only until the repository has history", async () => {
    allowanceMinutes = 20;
    await shut();
    open();
    woodpeckerRepository();
    verifying([37], 14, "h5", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    running(4, "h5", 14);
    await settle();
    await after(19);
    expect(told).toEqual([]);
    await after(1);
    expect(told).toHaveLength(1);
    expect(told[0]?.prompt).toContain("first-time allowance of 20 minutes");
  });

  it("does not use the allowance once three green pipelines are recorded", async () => {
    allowanceMinutes = 20;
    await shut();
    open();
    woodpeckerRepository();
    past(1, "o1", 15, 2, 300);
    past(2, "o2", 15, 2, 200);
    past(3, "o3", 15, 4, 100);
    verifying([38], 15, "h6", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    running(4, "h6", 15);
    await settle();
    await after(5);
    expect(told).toEqual([]);
    await after(1);
    expect(told).toHaveLength(1);
    expect(told[0]?.prompt).toContain("What is usual for novan-xu/super-agent-sandbox: 2 minutes");
  });

  it("tells once per pipeline: a restarted pipeline, which is a new one, is told again", async () => {
    history(16);
    verifying([39], 16, "h7", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    running(4, "h7", 16);
    await settle();
    await after(30);
    expect(told).toHaveLength(1);
    running(5, "h7", 16);
    await after(29);
    expect(told).toHaveLength(1);
    await after(1);
    expect(told).toHaveLength(2);
    expect(told[1]?.prompt).toContain("pipeline #5 is running");
    expect(told[1]?.prompt).toContain("notice 1 for this pipeline");
  });

  it("does not tell again after a restart of the hub", async () => {
    history(17);
    verifying([40], 17, "h8", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    running(4, "h8", 17);
    await settle();
    await after(30);
    expect(told).toHaveLength(1);
    await shut();
    restart();
    await settle();
    await after(5);
    expect(told).toHaveLength(1);
    await after(25);
    expect(told).toHaveLength(2);
  });

  it("tells nothing for a pipeline that finishes in the usual time, and records its length as a green run", async () => {
    woodpeckerRepository();
    const ticket = verifying([41], 18, "h9", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    const live = running(4, "h9", 18);
    await settle();
    await after(12);
    expect(told).toEqual([]);
    expect(database.connection.prepare("SELECT COUNT(*) AS n FROM pipeline_durations").get()).toEqual({ n: 0 });
    live.status = "success";
    for (const workflow of live.workflows) {
      workflow.state = "success";
    }
    live.finished = ago(0);
    await poll();
    expect(current(ticket.id).state).toBe("merged");
    expect(database.connection.prepare("SELECT repository, number, finished_at - created_at AS length FROM pipeline_durations").all()).toEqual([{ repository, number: 4, length: 12 * minute }]);
    expect(verification.waitedFor(ticket.id)).toBeNull();
  });

  it("does not tell for a pipeline that is over, red or not green", async () => {
    woodpeckerRepository();
    verifying([42], 19, "h10", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    const failed = pipeline(4, "h10", 19, "failure", [
      ["check-macos", "success"],
      ["check-windows", "failure"],
    ]);
    failed.created = ago(0);
    await settle();
    told.length = 0;
    await after(60 * 24);
    expect(told).toEqual([]);
  });

  it("reports what the ticket has waited and what is usual, while it waits", async () => {
    history(20);
    const ticket = verifying([43], 20, "h11", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    running(4, "h11", 20);
    await settle();
    await after(7);
    expect(verification.waitedFor(ticket.id)).toEqual({ waited: 7 * minute, usual: 10 * minute, samples: 3, threshold: 30 * minute });
  });
});

describe("a wait that does not end", () => {
  const code = (ticket: Ticket) => ticket.code.toUpperCase();
  const day = 60 * 24;

  function ended(status: "blocked" | "declined", pull: number, head: string): Ticket {
    woodpeckerRepository();
    const ticket = verifying([pull + 100], pull, head, ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    pipeline(4, head, pull, status, [
      ["check-macos", status],
      ["check-windows", status],
    ]).created = ago(0);
    return ticket;
  }

  async function threeDays(): Promise<void> {
    for (let passed = 0; passed < 3; passed += 1) await after(day);
  }

  it.each([
    ["blocked", "流水线在等审批，还没有执行，大脑会决定怎么处理"],
    ["declined", "流水线被拒绝执行，大脑会决定怎么处理"],
  ] as const)("tells at once about a %s pipeline, lets it be guided and reminds with doubling", async (status, words) => {
    forge.failing = /\/pipelines\/4\/config$/;
    const ticket = ended(status, 50, "w1");
    await settle();
    expect(told.map((entry) => entry.notice)).toEqual([`工单 ${code(ticket)} 的${words}`]);
    expect(told[0]?.prompt).toContain("guide_ticket");
    await poll();
    expect(told).toHaveLength(1);
    const now = current(ticket.id);
    expect(now).toMatchObject({ state: "verifying", round: 0, verification: { state: "waiting", waiting: "halted" } });
    expect(loopFailureOf(now)).toMatchObject({ kind: "workflow", detail: expect.stringContaining("Pipeline #4") });
    await threeDays();
    expect(told).toHaveLength(4);
    expect(told.slice(1).map((entry) => /notice (\d+)/.exec(entry.prompt)?.[1])).toEqual(["4", "5", "6"]);
    expect(current(ticket.id)).toMatchObject({ state: "verifying", round: 0 });
  });

  it("resumes normal verification after approval without charging a round", async () => {
    const ticket = ended("blocked", 55, "w5");
    await settle();
    running(4, "w5", 55);
    await poll();
    expect(loopFailureOf(current(ticket.id))).toBeNull();
    pipeline(4, "w5", 55, "success", [["check-macos", "success"], ["check-windows", "success"]]);
    await poll();
    expect(current(ticket.id)).toMatchObject({ state: "merged", round: 0 });
  });

  it("keeps the same clock across external errors and reports the latest cause", async () => {
    signedOut = true;
    woodpeckerRepository();
    const ticket = verifying([66], 56, "w6", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    await settle();
    signedOut = false;
    forge.failing = /^\/api\//;
    await after(119);
    expect(told).toEqual([]);
    await after(1);
    expect(told).toHaveLength(1);
    expect(told[0]?.prompt).toContain("What holds it (woodpecker):");
    signedOut = true;
    await after(120);
    expect(told).toHaveLength(2);
    expect(told[1]?.prompt).toContain("401");
    expect(current(ticket.id)).toMatchObject({ state: "verifying", round: 0 });
  });

  it.each([
    ["woodpecker", "读不到 Woodpecker 的结果", () => { forge.failing = /^\/api\//; }],
    ["github", "暂时读不到 GitHub", () => { signedOut = true; }],
  ] as const)("tells the brain when the %s wait does not end, again at each doubling, and not again after a restart", async (kind, words, broken) => {
    woodpeckerRepository();
    broken();
    const ticket = verifying([60], 51, "w2", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    await settle();
    await after(119);
    expect(told).toEqual([]);
    await after(1);
    expect(told.map((entry) => entry.notice)).toEqual([`工单 ${code(ticket)} 的验证已停了 2 小时（${words}），大脑会先去看一眼`]);
    expect(told[0]?.prompt).toContain(`What holds it (${kind}):`);
    expect(told[0]?.prompt).toContain("tells you again at 4 hours");
    await shut();
    restart();
    await settle();
    expect(told).toHaveLength(1);
    await threeDays();
    expect(told).toHaveLength(4);
    expect(current(ticket.id)).toMatchObject({ state: "verifying", round: 0, verification: { waiting: kind } });
    expect(mergeCalls()).toEqual([]);
  });

  it("counts the wait afresh once a pipeline is seen again", async () => {
    history(52);
    verifying([61], 52, "w3", ["src/app.ts"], ["src/app.ts", ...twoWorkflows]);
    running(4, "w3", 52);
    await settle();
    signedOut = true;
    await after(20);
    signedOut = false;
    await after(5);
    signedOut = true;
    await after(4);
    await after(29);
    expect(told.filter((entry) => entry.prompt.includes("What holds it"))).toEqual([]);
    await after(1);
    expect(told.filter((entry) => entry.prompt.includes("What holds it (github)"))).toHaveLength(1);
  });

  it("tells about a repository check that no machine takes", async () => {
    withWoodpecker = false;
    const ticket = verifying([62], 53, "w4", ["src/app.ts"]);
    forge.file(repository, "w4", checkFile, JSON.stringify({ command: "node check.mjs" }));
    await settle();
    await after(120);
    expect(told.map((entry) => entry.notice)).toEqual([`工单 ${code(ticket)} 的验证已停了 2 小时（等待仓库检查），大脑会先去看一眼`]);
  });

  it("reports a screenshot return from the third in a row, and counts again once screenshots pass", async () => {
    const head = "f".repeat(40);
    const ticket = verifying([63], 54, head, ["web/page.tsx"]);
    forge.file(repository, head, uiConfigFile, '{"paths":["web/**"]}');
    await settle();
    for (let time = 2; time <= 3; time += 1) {
      expect(told).toEqual([]);
      handBack(ticket.id);
      await settle();
    }
    expect(sentBack).toHaveLength(3);
    expect(told.map((entry) => entry.notice)).toEqual([`工单 ${code(ticket)} 已连续 3 次退回给工作者（界面截图不合要求），大脑会去看原因`]);
    expect(told[0]?.prompt).toContain("Hand in after screenshots at phone (390 px) and desktop (1440 px) widths.");
    expect(current(ticket.id).round).toBe(0);
    woodpeckerRepository();
    tickets.change((writes) => {
      writes.setPullRequest(ticket.id, 54, { en: "Done", zh: "做完了" }, { screenshots: { head, newViews: ["page"], images: (["phone", "desktop"] as const).map((width) => ({ view: "page", width, phase: "after", name: `page-${width}.png`, size: 50, mediaType: "image/png" })) } });
      writes.move(ticket.id, "verifying");
    });
    await settle();
    expect(database.connection.prepare("SELECT return_streaks FROM ticket_verifications WHERE ticket_id = ?").get(ticket.id)).toEqual({ return_streaks: "{}" });
  });
});
