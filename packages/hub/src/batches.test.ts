import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "@super-agent2/catalog";
import { deploymentFile, ticketReference, uiConfigFile, type HubToRunner, protocolVersion, roundCap, startingEngineTable } from "@super-agent2/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { batchErrorRepeats } from "./batches.js";
import { createBoard } from "./board.js";
import type { Hub } from "./hub.js";
import type { RunnerLink } from "./runners.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { callBrainTool } from "./testing/brain-tools.js";
import { type FakeForge, fakeForge, fakeGitHubBase, fakeWoodpeckerServer } from "./testing/forge.js";
import { startTestHub } from "./testing/http.js";

const repository = "novan-xu/super-agent-sandbox";
const title = { en: "Edit the parser", zh: "修改解析器" };
const clock = new TestClock();
let key: SigningKey;
let dir: string;
let hub: Hub;
let forge: FakeForge;
let links: Map<string, RunnerLink>;
let starts: Extract<HubToRunner, { type: "work.start" }>[];
let deployments: Extract<HubToRunner, { type: "work.task" }>[];
let requests: string[];
let brokenHead: string | undefined;
let loseResponse: boolean;
let race: boolean;
let publishing: number;
let maximum: number;
const sha = (n: number) => n.toString(16).padStart(40, "0");

async function boot() {
  hub = await startTestHub({
    config: testConfig(dir), keySource: staticKeySource(keySet(key)), clock,
    credentials: () => ({ ok: true, credentials: { GH_TOKEN: "test", WOODPECKER_SERVER: fakeWoodpeckerServer, WOODPECKER_TOKEN: "test" } }),
    gitHubBase: fakeGitHubBase,
    forgeFetch: async (input, init) => {
      const path = decodeURIComponent(new URL(input instanceof Request ? input.url : String(input)).pathname);
      requests.push(path);
      if (path.includes("/compare/") && !path.includes("...merge-of-")) {
        const [base, head] = path.split("/compare/")[1]!.split("...");
        if (brokenHead && head === brokenHead) return Response.json({}, { status: 500 });
        return Response.json({ status: base === sha(1) && head === sha(2) || base === sha(7) ? "diverged" : "ahead" });
      }
      if (init?.method !== "PATCH") return forge.fetch(input, init);
      maximum = Math.max(maximum, ++publishing);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (race) {
          race = false;
          forge.repository(repository).refs.set(path.split("heads/")[1]!, sha(7));
          return Response.json({}, { status: 422 });
        }
        const response = await forge.fetch(input, init);
        if (loseResponse) {
          loseResponse = false;
          throw new Error("Lost response");
        }
        return response;
      } finally {
        publishing--;
      }
    },
  });
  links = new Map();
  starts = [];
  deployments = [];
  for (const name of ["one", "two", "three"]) {
    const machine = hub.machines.get(name) ?? hub.machines.add({ name, accessClientId: name }).machine;
    const link = hub.runners.attach(machine, { send: (message) => {
      if (message.type === "work.task") deployments.push(message);
      if (message.type === "work.start") starts.push(message);
    }, close: () => undefined });
    const codex = startingEngineTable.codex.standard;
    link.receive({ type: "hello", protocol: protocolVersion, works: [], machine: {
      hostname: name, platform: "darwin", arch: "arm64", release: "1", user: "owner", slots: { total: 1, free: 1 }, allowances: [],
      programs: [{ id: "codex", installed: true, path: null, version: null, source: "configuration", problem: null, models: [codex, startingEngineTable.codex.mechanical].map(({ model, effort }) => ({ id: model, efforts: [effort] })) }],
    } });
    links.set(name, link);
  }
}

beforeEach(async () => {
  key = await signingKey("test");
  dir = mkdtempSync(join(tmpdir(), "hub-batches-"));
  forge = fakeForge();
  forge.repository(repository).mainline.push(sha(0));
  requests = [];
  brokenHead = undefined;
  loseResponse = race = false;
  maximum = publishing = 0;
  await boot();
});

afterEach(async () => {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

function file(number: number, repo = repository) {
  return hub.tickets.open({
    repository: repo, kind: "feature", title, summary: title, conversation: hub.conversations.create().id,
    issues: [{ repository: repo, number, title, summary: title, url: `https://github.com/${repo}/issues/${number}` }],
  });
}

function add(number: number, after: number[] = [], urgent = false, repo = repository) {
  const ticket = file(number, repo);
  expect(hub.chains.arranger.arrange([{ repository: repo, issues: [number], name: "lane", after, urgent }])).toMatchObject({ ok: true });
  expect(hub.chains.arranger.state([{
    ticket: ticket.id, kind: "feature", issues: [{ number, difficulty: "standard" }], platform: "any", reason: title, ownerEngine: "codex",
  }])).toMatchObject({ ok: true });
  return ticket.id;
}

const read = (id: number) => hub.tickets.get(id)!;
const batch = (id: number) => read(id).lane!.batch;
const branch = (id: number) => `batch/${batch(id)}`;

async function start(id: number) {
  const card = hub.chains.cards().find((entry) => entry.ticket.id === id)!;
  const outcome = await hub.chains.starter.start({ assertion: await assertion({ key, clock }), chains: [{ ticket: id, fingerprint: card.fingerprint }] });
  expect(outcome).toMatchObject({ ok: true });
  await hub.chains.idle();
}

function submit(id: number, commit: number, session?: string) {
  const ticket = read(id);
  expect(ticket.work?.state).toBe("preparing");
  forge.repository(repository).refs.set(ticket.branch!, sha(commit));
  const link = links.get(ticket.work!.machine)!;
  const event = { type: "work.event", ticket: id, attempt: ticket.work!.attempt, at: clock.now() } as const;
  if (session) link.receive({ ...event, seq: 1, event: { kind: "session", session } });
  link.receive({
    ...event, seq: session ? 2 : 1,
    event: { kind: "lane", report: title, head: sha(commit), decisions: session ? [{ chosen: title, why: title, otherOptions: title }] : [] },
  });
}

it("uses each lane's brain choice when the owner starts the batch", async () => {
  const first = add(1);
  const second = add(2);
  const third = add(3);
  const choices = [first, second, third].map((ticket, index) => ({
    ticket, kind: "feature" as const, issues: [{ number: index + 1, difficulty: "standard" as const }],
    platform: "any" as const, reason: title, machine: index ? "two" : "three", machineReason: title,
  }));
  expect(hub.chains.arranger.state(choices)).toMatchObject({ ok: true });
  await start(first);
  expect(read(first)).toMatchObject({ chosenBy: { machine: "brain" }, work: { machine: "three" } });
  const competing = [read(second), read(third)];
  expect(competing.find((ticket) => ticket.state === "working")).toMatchObject({ chosenBy: { machine: "brain" }, work: { machine: "two" } });
  expect(competing.find((ticket) => ticket.state === "waiting")).toMatchObject({ chosenAt: null, startBlock: { en: expect.stringContaining("slot") } });
  expect(starts).toHaveLength(2);
});

it("starts three independent lanes, serializes concurrent submissions and releases true dependencies after integration", async () => {
  const a = add(1);
  const b = add(2);
  const c = add(3);
  const d = add(4, [a]);
  const urgent = add(5, [], true);
  expect(starts).toHaveLength(0);
  expect(batch(a)).not.toBe(batch(urgent));
  await start(a);
  expect(starts).toHaveLength(3);
  expect(new Set([a,b,c].map((id) => read(id).work?.machine)).size).toBe(3);
  expect(starts.every(({ task }) => task.integrationBranch === branch(a) && !task.hubVerifies)).toBe(true);
  expect(read(d).state).toBe("waiting");
  expect(read(urgent).state).toBe("pending");
  const refs = forge.repository(repository).refs;
  expect(refs.get(branch(a))).toBe(sha(0));
  submit(a, 1);
  submit(b, 2);
  await hub.chains.idle();
  expect(read(a).lane?.merged).toBe(sha(1));
  expect(refs.get(branch(a))).toBe(sha(1));
  expect(read(d).state).toBe("working");
  expect(starts.find(({ task }) => task.ticket === d)?.task.integrationBranch).toBe(branch(a));
  submit(d, 5);
  await hub.chains.idle();
  expect(starts.find(({ task }) => task.ticket === b && task.attempt === 2)?.task.note).toContain(sha(1));
  expect(read(b).round).toBe(0);
  const late = add(6);
  submit(b, 3);
  submit(c, 4);
  await hub.chains.idle();
  expect(read(late)).toMatchObject({ state: "working", lane: { batch: batch(a), late: true } });
  expect(hub.chains.batches!.topics(batch(a))).toHaveLength(5);
  submit(late, 6);
  await hub.chains.idle();
  expect(maximum).toBe(1);
  expect(refs.get(branch(a))).toBe(sha(6));
  expect(hub.chains.batches!.get(batch(a))?.state).toBe("closing");
  expect(batch(add(7))).not.toBe(batch(a));
  expect(requests.some((path) => /pulls|woodpecker|pipelines/.test(path))).toBe(false);
});

async function mergeBatch(first: number) {
  const closer = hub.chains.batches!.get(batch(first))!.closing_ticket!;
  forge.repository(repository).issues.set(1, "open");
  forge.woodpecker.set(repository, { id: 6, active: true, configFile: "", pipelines: [] });
  await handIn(closer, sha(4), "success");
  expect(read(closer).state).toBe("merged");
  return `merge-of-${sha(4)}`;
}

it("bases a later batch on the closing merge even when started during closure", async () => {
  const a = add(1);
  await start(a);
  submit(a, 1);
  await hub.chains.idle();
  const b = add(2, [a]);
  expect(batch(b)).not.toBe(batch(a));
  expect(hub.chains.cards().find((card) => card.ticket.id === b)?.before).toMatchObject([{ id: a, waitingBatch: batch(a) }]);
  await start(b);
  expect(read(b).state).toBe("waiting");
  expect(forge.repository(repository).refs.has(branch(b))).toBe(false);
  const board = createBoard(hub.database, hub.tickets).snapshot();
  expect(board.batches.find((item) => item.code === batch(b))?.lanes[0]?.waitingBatches).toEqual([batch(a)]);
  const merge = await mergeBatch(a);
  expect(read(b).state).toBe("working");
  expect(forge.repository(repository).refs.get(branch(b))).toBe(merge);
});

it("releases a dependent in another repository on merge without waiting for deployment", async () => {
  const other = "novan-xu/other-sandbox";
  forge.repository(other).mainline.push(sha(8));
  const a = add(1);
  const b = add(2, [a], false, other);
  await start(a);
  submit(a, 1);
  await hub.chains.idle();
  expect(read(b).state).toBe("waiting");
  expect(starts.some(({ task }) => task.ticket === b)).toBe(false);
  await mergeBatch(a);
  expect(read(a).deployedAt).toBeNull();
  expect(read(b).state).toBe("working");
  expect(forge.repository(other).refs.get(branch(b))).toBe(sha(8));
  expect(starts.find(({ task }) => task.ticket === b)?.task.mergeDefault).toBeUndefined();
});

it("lets independent work start and brings the default branch into a later dependent's worktree", async () => {
  const a = add(1);
  await start(a);
  submit(a, 1);
  await hub.chains.idle();
  const b = add(2);
  await start(b);
  const c = add(3, [a]);
  expect(read(b).state).toBe("working");
  expect(read(c).state).toBe("waiting");
  await mergeBatch(a);
  expect(starts.find(({ task }) => task.ticket === c)?.task).toMatchObject({ integrationBranch: branch(b), mergeDefault: true });
});

it("keeps an authorized dependent waiting when moved away from its predecessor", async () => {
  const a = add(1);
  const b = add(2, [a]);
  await start(a);
  expect(() => hub.chains.batches!.moveToNext(a)).toThrow(/dependent lanes first/);
  hub.chains.batches!.moveToNext(b);
  submit(a, 1);
  await hub.chains.idle();
  expect(read(b).state).toBe("waiting");
  const merge = await mergeBatch(a);
  expect(read(b).state).toBe("working");
  expect(forge.repository(repository).refs.get(branch(b))).toBe(merge);
});

it("follows the new batch when a different repository's prerequisite moves", async () => {
  const other = "novan-xu/other-sandbox";
  forge.repository(other).mainline.push(sha(8));
  const a = add(1);
  const independent = add(2, [], false, other);
  await start(independent);
  const b = add(3, [a], false, other);
  expect(read(b).state).toBe("waiting");
  const next = hub.chains.batches!.moveToNext(a);
  await start(a);
  submit(a, 1);
  await hub.chains.idle();
  expect(read(b)).toMatchObject({ state: "waiting", waits: [{ integrated: { batch: next, batchMerged: false } }] });
  await mergeBatch(a);
  expect(read(b).state).toBe("working");
});

it("treats an inherited lane wait on a direct repair as a cross-batch wait", async () => {
  const a = add(1);
  const b = add(2, [a]);
  await start(a);
  expect(hub.tickets.stop(b, title).ok).toBe(true);
  const repair = hub.tickets.repair(b, "owner", "Continue the dependent issue");
  if (!repair.ok) throw new Error(repair.reason);
  expect(hub.chains.arranger.state([{
    ticket: repair.ticket.id, kind: "feature", issues: [{ number: 2, difficulty: "standard" }], platform: "any", reason: title, ownerEngine: "codex",
  }])).toMatchObject({ ok: true });
  submit(a, 1);
  await hub.chains.idle();
  await start(repair.ticket.id);
  expect(read(repair.ticket.id).lane).toBeUndefined();
  expect(read(repair.ticket.id).state).toBe("waiting");
  await mergeBatch(a);
  expect(read(repair.ticket.id).state).toBe("working");
});

it("leaves a deferred pending dependency out of its predecessor's start", async () => {
  const a = add(1);
  const b = add(2, [a]);
  const next = hub.chains.batches!.moveToNext(b);
  expect(hub.chains.cards().map((card) => card.ticket.id)).toEqual([a]);
  await start(a);
  expect(read(b).state).toBe("pending");
  submit(a, 1);
  await hub.chains.idle();
  expect(hub.chains.batches!.get(next)).toMatchObject({ state: "open", started_at: null });
  await start(b);
  expect(read(b).state).toBe("waiting");
  await mergeBatch(a);
  expect(starts.at(-1)?.task.integrationBranch).toBe(`batch/${next}`);
});

it("starts an existing pending chain without changing the protocol of running work", async () => {
  const issue = { repository, number: 1, title, summary: title, url: `https://github.com/${repository}/issues/1` };
  const old = hub.tickets.open({ repository, kind: "feature", title, summary: title, issues: [issue] });
  const pending = hub.tickets.open({ repository, kind: "feature", title, summary: title, issues: [{ ...issue, number: 2, url: `https://github.com/${repository}/issues/2` }] });
  hub.tickets.change((writes) => {
    writes.move(old.id, "working");
    writes.state(pending.id, { kind: "feature", platform: "any", difficulty: "standard", difficultyReason: title });
  });
  await hub.close();
  await boot();
  await start(pending.id);
  expect(starts.at(-1)?.task.integrationBranch).toBe(branch(pending.id));
  expect(read(old.id).lane).toBeUndefined();
});

it("notifies once when batch preparation repeatedly fails", async () => {
  const id = add(1);
  forge.repository(repository).mainline.length = 0;
  await start(id);
  const batches = hub.chains.batches!;
  const notices = hub.database.connection.prepare("SELECT prompt FROM conversation_entries WHERE prompt LIKE '%the batch itself%'");
  expect(notices.all()).toHaveLength(0);
  for (let i = 0; i <= batchErrorRepeats; i++) {
    batches.resume();
    await batches.idle();
  }
  expect(notices.all()).toEqual([{ prompt: expect.stringContaining(batch(id)) }]);
});

it("names the last stuck lane once when the other lane has merged", async () => {
  const a = add(1);
  const b = add(2);
  await start(a);
  hub.tickets.change((writes) => writes.stick(b, { kind: "workflow", detail: "red" }));
  submit(a, 1);
  await hub.chains.idle();
  hub.chains.batches!.resume();
  const notices = hub.database.connection.prepare("SELECT prompt FROM conversation_entries WHERE prompt LIKE '%batch cannot close%'").all();
  expect(notices).toEqual([{ prompt: expect.stringContaining("ticket " + ticketReference(read(b))) }]);
});

it("integrates past a failing lane and reports its repeated error once", async () => {
  const a = add(1);
  const b = add(2);
  await start(a);
  brokenHead = sha(3);
  submit(a, 3);
  submit(b, 4);
  await hub.chains.idle();
  expect(read(b).state).toBe("merged");
  expect(read(a).state).toBe("working");
  const notices = hub.database.connection.prepare("SELECT prompt FROM conversation_entries WHERE prompt LIKE '%times in a row%'");
  expect(notices.all()).toHaveLength(0);
  for (let i = 0; i <= batchErrorRepeats; i++) {
    hub.chains.batches!.resume();
    await hub.chains.idle();
  }
  expect(notices.all()).toEqual([{ prompt: expect.stringContaining("ticket " + ticketReference(read(a))) }]);
  brokenHead = undefined;
  hub.chains.batches!.resume();
  await hub.chains.idle();
  expect(read(a).state).toBe("merged");
});

it("recovers an accepted fast-forward after a lost response and hub restart", async () => {
  const id = add(1);
  await start(id);
  loseResponse = true;
  submit(id, 1);
  await hub.chains.idle();
  expect(read(id).state).toBe("working");
  expect(() => hub.chains.batches!.moveToNext(id)).toThrow(/fast-forward/);
  expect(forge.repository(repository).refs.get(branch(id))).toBe(sha(1));
  await hub.close();
  await boot();
  await hub.chains.idle();
  expect(read(id).state).toBe("merged");
  expect(requests.filter((path) => path.includes("/git/refs/heads/"))).toHaveLength(1);
  expect(starts.map(({ task }) => task.branch)).toEqual([branch(id)]);
});

it("retries a rejected push and defers an active lane until the next integration branch", async () => {
  const a = add(1);
  const b = add(2);
  await start(a);
  const batches = hub.chains.batches!;
  const next = batches.moveToNext(b);
  expect(batches.get(next)?.state).toBe("queued");
  expect([read(a).lane!.number, read(b).lane!.number]).toEqual([1, 2]);
  submit(b, 3);
  race = true;
  submit(a, 1);
  await hub.chains.idle();
  expect(starts.at(-1)?.task.note).toContain(sha(7));
  expect(starts.at(-1)?.task.note).toContain("run the lane check your brief describes");
  expect(starts.at(-1)?.task.note).not.toContain("full");
  forge.repository(repository).refs.set(branch(a), sha(8));
  submit(a, 9);
  await hub.chains.idle();
  expect(() => batches.moveToNext(a)).toThrow(/unmerged/);
  expect(batches.get(next)?.state).toBe("open");
  expect(starts.at(-1)?.task.integrationBranch).toBe(branch(b));
  expect(starts.at(-1)?.task.note).toContain("Rebase only your lane commits");
  submit(b, 10);
  await hub.chains.idle();
  expect(forge.repository(repository).refs.get(branch(b))).toBe(sha(10));
});

it("arranges four issues into three parallel lanes through brain tools and moves an urgent lane", async () => {
  const first = file(1);
  file(2);
  const second = file(3);
  const third = file(4);
  const urgent = file(5);
  const arranged = await callBrainTool(hub, "arrange_chains", { chains: [
    { name: "producer-consumer", repository, issues: [1, 2], title, summary: title },
    { name: "independent", repository, issues: [3] },
    { name: "another", repository, issues: [4] },
    { name: "fix", repository, issues: [5], urgent: true },
  ] });
  expect(arranged.isError, arranged.text).toBe(false);
  expect(arranged.text).toContain("开始");
  expect(hub.chains.batches!.members(batch(first.id))).toEqual([first.id, second.id, third.id]);
  expect(batch(urgent.id)).not.toBe(batch(first.id));
  for (const name of ["read_ticket", "list_tickets"]) {
    expect((await callBrainTool(hub, name, name === "read_ticket" ? { ticket: first.code } : {})).text).toContain(branch(first.id));
  }
  const previous = batch(urgent.id);
  const moved = await callBrainTool(hub, "move_lane_to_next_batch", { ticket: urgent.code });
  expect(moved.isError, moved.text).toBe(false);
  expect(batch(urgent.id)).not.toBe(previous);
  expect(moved.text).toContain(branch(urgent.id));
});

it("reports automatic starts after defaults and posts only a notice for a late lane", async () => {
  const first = add(1);
  await start(first);
  const late = file(2);
  const arranged = await callBrainTool(hub, "arrange_chains", { chains: [{ name: "later", repository, issues: [2] }] });
  expect(arranged.text).toContain(branch(first));
  expect(arranged.text).toContain("starts automatically");
  const result = await callBrainTool(hub, "choose_defaults", { chains: [{
    ticket: late.code, kind: "feature", issues: [{ number: 2, difficulty: "standard" }], platform: "any", reason: title, ownerEngine: "codex",
  }] });
  expect(result.text).toContain("started automatically");
  await hub.chains.idle();
  expect(read(late.id).state).toBe("working");
  const entries = hub.database.connection.prepare("SELECT kind, body FROM conversation_entries WHERE kind IN ('notice', 'chains')").all();
  expect(entries.some((entry) => entry["kind"] === "chains")).toBe(false);
  const notice = text("conversation.chains.auto", { batch: 1, ticket: late.code });
  expect(entries.some((entry) => String(entry["body"]).includes(notice))).toBe(true);
});

it("keeps both lanes in their repository batches when waiting for deployment across repositories", async () => {
  const other = "novan-xu/other-sandbox";
  const first = file(1);
  const later = file(2, other);
  const arranged = await callBrainTool(hub, "arrange_chains", { chains: [
    { name: "api", repository, issues: [1] },
    { name: "client", repository: other, issues: [2], after: ["api"], after_deployment: true },
  ] });
  expect(arranged.isError, arranged.text).toBe(false);
  expect(batch(first.id)).not.toBe(batch(later.id));
  expect(read(later.id).waits).toMatchObject([{ ticket: first.id, deployment: true }]);
  forge.repository(other).mainline.push(sha(0));
  expect(hub.chains.arranger.state([first, later].map((ticket) => ({
    ticket: ticket.id, kind: "feature", platform: "any", reason: title, ownerEngine: "codex",
    issues: [{ number: ticket.issues[0]!.number, difficulty: "standard" }],
  })))).toMatchObject({ ok: true });
  await start(first.id);
  submit(first.id, 3);
  await hub.chains.idle();
  const closer = hub.chains.batches!.get(batch(first.id))!.closing_ticket!;
  forge.repository(repository).issues.set(1, "open");
  forge.woodpecker.set(repository, { id: 6, active: true, configFile: "", pipelines: [] });
  forge.file(repository, sha(4), deploymentFile, JSON.stringify({
    target: "one", deploy: "deploy {commit}", health: { command: "health" }, rollback: "rollback",
  }));
  await handIn(closer, sha(4), "success");
  expect(read(later.id).state).toBe("waiting");
  const task = deployments[0]!.task;
  links.get("one")!.receive({ type: "work.event", ticket: task.ticket, attempt: task.attempt, seq: 1, at: clock.now(),
    event: { kind: "delivered", outcome: "done", commit: `merge-of-${sha(4)}`, text: null, files: [], report: title } });
  await hub.taskTickets.idle();
  await hub.chains.idle();
  expect(read(later.id).state).toBe("working");
  const board = createBoard(hub.database, hub.tickets).snapshot();
  expect(board.batches.find((item) => item.code === batch(first.id))).toMatchObject({
    finished: true, stage: "deployed", merged: 1, total: 1, commit: `merge-of-${sha(4)}`, deploymentState: "delivered",
  });
});

async function handIn(id: number, head: string, state: "success" | "failure" | "running" | "blocked", pullNumber = 50) {
  const ticket = read(id);
  const pull = forge.repository(repository).pulls.get(pullNumber) ?? forge.pull(repository, pullNumber, head, ["src/app.ts"], ticket.branch!, ticket.issues.map((issue) => issue.number));
  pull.head = head;
  forge.file(repository, head, ".woodpecker/check.yaml", "");
  const pipelines = forge.woodpecker.get(repository)!.pipelines;
  const number = pipelines.length + 1;
  pipelines.push({ number, commit: head, ref: `refs/pull/${pullNumber}/merge`, event: "pull_request", status: state,
    workflows: [{ name: "check", state, steps: [{ id: number, name: "test", state, exitCode: state === "failure" ? 1 : 0 }] }],
    config: ["check"],
  });
  forge.logs.set(number, ["parser test broke"]);
  const work = ticket.work!;
  links.get(work.machine)!.receive({
    type: "work.event", ticket: id, attempt: work.attempt, seq: 1, at: clock.now(),
    event: { kind: "finished", pullRequest: pullNumber, url: `https://github.com/${repository}/pull/${pullNumber}`, report: title, closes: pull.closes },
  });
  await hub.verification.idle();
  await hub.chains.idle();
}

it("keeps an urgent batch waiting for the same repository's deployment on another machine", async () => {
  forge.woodpecker.set(repository, { id: 6, active: true, configFile: "", pipelines: [] });
  async function merged(number: number, target: string) {
    const lane = add(number, [], number === 2);
    forge.repository(repository).issues.set(number, "open");
    await start(lane);
    submit(lane, number + 2);
    await hub.chains.idle();
    const head = sha(number + 10);
    forge.file(repository, head, deploymentFile, JSON.stringify({
      target, deploy: "deploy {commit}", health: { command: "health" }, rollback: "rollback",
    }));
    const get = () => hub.chains.batches!.get(batch(lane))!;
    await handIn(get().closing_ticket!, head, "success", number + 50);
    expect(get().state).toBe("merged");
    return get().deployment_ticket!;
  }
  const first = await merged(1, "one");
  const second = await merged(2, "two");
  expect(read(first).work?.state).toBe("preparing");
  expect(read(second)).toMatchObject({ state: "waiting", work: null, startBlock: { zh: expect.stringContaining(ticketReference(read(first))) } });
  expect(deployments.map(({ task }) => task.ticket)).toEqual([first]);
  links.get("one")!.receive({ type: "work.event", ticket: first, attempt: 1, seq: 1, at: clock.now(),
    event: { kind: "delivered", outcome: "done", commit: read(first).commit!, text: null, files: [], report: title } });
  await hub.taskTickets.idle();
  await hub.chains.idle();
  expect(read(second)).toMatchObject({ startBlock: null, work: { machine: "two", state: "preparing" } });
  expect(deployments.map(({ task }) => task.ticket)).toEqual([first, second]);
});

async function threeLanes() {
  const ids = [add(1), add(2), add(3)];
  const first = ids[0]!;
  await start(first);
  ids.forEach((id, i) => {
    forge.repository(repository).issues.set(i + 1, "open");
    submit(id, i + 3, `session-${i}`);
  });
  await hub.chains.idle();
  const code = batch(first);
  const id = hub.chains.batches!.get(code)!.closing_ticket!;
  expect(starts).toHaveLength(4);
  expect(starts.at(-1)?.task).toMatchObject({
    ticket: id, branch: branch(first), batchClose: { pullRequest: null }, session: "session-2",
    issues: [{ number: 1 }, { number: 2 }, { number: 3 }],
  });
  expect(starts.at(-1)?.task.hubVerifies).toBeUndefined();
  expect(starts.at(-1)?.task.integrationBranch).toBeUndefined();
  forge.woodpecker.set(repository, { id: 6, active: true, configFile: "", pipelines: [] });
  return { id, ids, code };
}

it("verifies a combined head once, reports every lane to each topic and deploys the merge once", async () => {
  const { id, ids, code } = await threeLanes();
  const batches = hub.chains.batches!;
  const next = add(4);
  expect(batch(next)).not.toBe(code);
  await start(next);
  expect(read(next).state).toBe("working");
  const head = sha(6);
  const commit = `merge-of-${head}`;
  forge.file(repository, head, deploymentFile, JSON.stringify({
    target: "one", deploy: "deploy {commit}", health: { command: "health" }, rollback: "rollback",
  }));
  await handIn(id, head, "success");
  expect(read(id)).toMatchObject({ state: "merged", verification: { rule: "workflows", mergeCommit: commit } });
  expect(forge.merges).toHaveLength(1);
  expect(forge.calledWith(/pipelines\/1$/)).toHaveLength(1);
  expect([...forge.repository(repository).issues.values()]).toEqual(["closed", "closed", "closed"]);
  batches.resume();
  await hub.verification.poll();
  await hub.chains.idle();
  expect(deployments).toHaveLength(1);
  expect(deployments[0]?.task).toMatchObject({ deploys: true, checkout: { commit } });
  const deploy = deployments[0]!.task.ticket;
  expect(batches.get(code)).toMatchObject({ state: "merged", deployment_ticket: deploy });
  for (const lane of ids) {
    const notices = hub.database.connection.prepare("SELECT prompt FROM conversation_entries WHERE conversation_id = ? AND kind = 'notice'").all(read(lane).conversation!);
    expect(notices).toHaveLength(1);
    const report = String(notices[0]!["prompt"]);
    expect(report).toContain(commit);
    expect(report).toContain("#50");
    expect(report).toContain(title.zh);
    for (const other of ids) expect(report).toContain(ticketReference(read(other)));
  }
  links.get("one")!.receive({ type: "work.event", ticket: deploy, attempt: 1, seq: 1, at: clock.now(),
    event: { kind: "delivered", outcome: "done", commit, text: null, files: [], report: title } });
  await hub.taskTickets.idle();
  await hub.chains.idle();
  expect(batches.get(code)?.state).toBe("deployed");
  for (const lane of ids) expect(read(lane).deployedAt).not.toBeNull();
  await hub.close();
  await boot();
  await hub.chains.idle();
  expect(deployments).toHaveLength(0);
  expect(hub.tickets.list({ limit: 100 }).filter((ticket) => ticket.deploys)).toHaveLength(1);
});

it("routes a failed pipeline to the named session or a fresh worker and rechecks the same batch PR", async () => {
  const { id, ids, code } = await threeLanes();
  await handIn(id, sha(10), "failure");
  const ticket = read(id);
  expect(ticket.verification?.state).toBe("failed");
  expect(hub.chains.batches!.get(code)?.state).toBe("verifying");
  const prompt = hub.database.connection.prepare("SELECT prompt FROM conversation_entries WHERE conversation_id = ? AND kind = 'notice'").get(ticket.conversation!);
  expect(prompt?.["prompt"]).toContain("parser test broke");
  const lane = read(ids[0]!);
  expect(prompt?.["prompt"]).toContain(ticketReference(lane));
  const guide = (lane?: string) => callBrainTool(hub, "guide_ticket", { ticket: ticket.code, guidance: title, lane }, ticket.conversation!);
  expect((await guide(read(add(4)).code)).isError).toBe(true);
  const result = await guide(lane.code);
  expect(result.isError, result.text).toBe(false);
  expect(read(id).machine).toBe(lane.machine);
  expect(starts.at(-1)?.task).toMatchObject({ ticket: id, session: "session-0", branch: `batch/${code}`, batchClose: { pullRequest: 50 } });
  expect(starts.at(-1)?.task.integrationBranch).toBeUndefined();
  await handIn(id, sha(11), "failure");
  expect((await guide()).isError).toBe(false);
  expect(starts.at(-1)?.task.session).toBeNull();
  await handIn(id, sha(12), "success");
  expect(read(id)).toMatchObject({ state: "merged", round: 2 });
  expect(read(lane.id).round).toBe(0);
  expect(forge.merges).toEqual([{ repository, number: 50, sha: sha(12), method: "squash" }]);
  expect(deployments).toHaveLength(0);
});

it("requires all closing references and a current base without charging a guided round", async () => {
  const { id, code } = await threeLanes();
  const pull = forge.pull(repository, 50, sha(8), ["src/app.ts"], `batch/${code}`, [1, 2]);
  await handIn(id, sha(8), "success");
  expect(starts.at(-1)?.task.note).toContain("Closes #3");
  pull.closes.push(3);
  forge.repository(repository).mainline.push(sha(7));
  await handIn(id, sha(9), "success");
  expect(starts.at(-1)?.task.note).toContain(sha(7));
  expect(starts.at(-1)?.task.session).toBe("session-2");
  expect(forge.merges).toHaveLength(0);
  forge.repository(repository).mainline.push(sha(10));
  await handIn(id, sha(11), "success");
  expect(read(id)).toMatchObject({ state: "merged", round: 0 });
});

it("returns a stale base before CI finishes and reports it from the third time in a row", async () => {
  const { id, code } = await threeLanes();
  forge.repository(repository).mainline.push(sha(7));
  const reports = () => hub.database.connection.prepare("SELECT prompt FROM conversation_entries WHERE conversation_id = ? AND prompt LIKE '%times in a row%'").all(read(id).conversation!);
  for (const [index, head] of [sha(8), sha(9), sha(10)].entries()) {
    expect(reports()).toHaveLength(0);
    await handIn(id, head, "running");
    expect(starts.filter((start) => start.task.ticket === id)).toHaveLength(index + 2);
  }
  expect(starts.at(-1)?.task.note).toContain(sha(7));
  expect(forge.calledWith(/pipelines/)).toHaveLength(0);
  expect(reports()).toHaveLength(1);
  expect(String(reports()[0]!["prompt"])).toContain(`3 times in a row`);
  expect(String(reports()[0]!["prompt"])).toContain(`Merge the latest main at ${sha(7)}`);
  expect(read(id)).toMatchObject({ state: "working", round: 0 });
  expect(hub.chains.batches!.get(code)?.state).toBe("closing");
});

it("returns closing work if the default branch advances while CI is running", async () => {
  const { id } = await threeLanes();
  await handIn(id, sha(8), "running");
  expect(read(id).verification?.waiting).toBe("workflows");
  const calls = forge.calledWith(/pipelines/);
  forge.repository(repository).mainline.push(sha(7));
  await hub.verification.poll();
  await hub.chains.idle();
  expect(forge.calledWith(/pipelines/)).toEqual(calls);
  expect(starts.at(-1)?.task.note).toContain(sha(7));
  expect(read(id)).toMatchObject({ state: "working", round: 0 });
});

it("tells at once about a blocked pipeline and accepts guide_ticket for it", async () => {
  const { id } = await threeLanes();
  await handIn(id, sha(10), "blocked");
  const ticket = read(id);
  expect(ticket.verification).toMatchObject({ state: "waiting", waiting: "halted" });
  const notices = hub.database.connection.prepare("SELECT prompt FROM conversation_entries WHERE conversation_id = ? AND prompt LIKE '%is blocked until%'").all(ticket.conversation!);
  expect(notices).toHaveLength(1);
  const result = await callBrainTool(hub, "guide_ticket", { ticket: ticket.code, guidance: title }, ticket.conversation!);
  expect(result.isError, result.text).toBe(false);
  expect(read(id)).toMatchObject({ state: "working", round: 1 });
});

it("returns the combined UI diff for screenshots before verification", async () => {
  const { id } = await threeLanes();
  forge.file(repository, sha(6), uiConfigFile, '{"paths":["src/**"]}');
  await handIn(id, sha(6), "success");
  expect(starts.at(-1)?.task).toMatchObject({ ticket: id, session: "session-2", batchClose: { pullRequest: 50 } });
  expect(starts.at(-1)?.task.note).toContain("screenshots");
  expect(read(id).round).toBe(0);
  expect(forge.merges).toHaveLength(0);
  expect(forge.calledWith(/pipelines/)).toHaveLength(0);
});

it("recovers deployment admission after restart without duplicating a blocked task", async () => {
  const { id, code } = await threeLanes();
  const head = sha(6);
  forge.file(repository, head, deploymentFile, JSON.stringify({
    target: "four", deploy: "deploy {commit}", health: { command: "health" }, rollback: "rollback",
  }));
  await handIn(id, head, "success");
  hub.chains.batches!.resume();
  await hub.chains.idle();
  expect(hub.chains.batches!.get(code)?.error).toContain("four");
  expect(deployments).toHaveLength(0);
  const notices = hub.database.connection.prepare("SELECT prompt FROM conversation_entries WHERE conversation_id = ? AND prompt LIKE '%automatic deployment could not start%'");
  expect(notices.all(read(id).conversation!)).toHaveLength(1);
  hub.machines.add({ name: "four", accessClientId: "four" });
  await hub.close();
  await boot();
  await hub.chains.idle();
  const batch = hub.chains.batches!.get(code)!;
  expect(batch.error).toBeNull();
  expect(read(batch.deployment_ticket!)).toMatchObject({ state: "waiting", requiredMachine: "four", commit: `merge-of-${head}` });
  expect(hub.tickets.list({ limit: 100 }).filter((ticket) => ticket.deploys)).toHaveLength(1);
});

it("keeps integrated issues on the board and checks the original batch on owner moves", async () => {
  const a = add(1);
  const b = add(2);
  const c = add(3, [b]);
  const { snapshot, activity } = createBoard(hub.database, hub.tickets);
  const code = batch(a);
  expect(snapshot().batches[0]).toMatchObject({ stage: "pending", merged: 0, total: 3 });
  await start(a);
  submit(a, 1);
  await hub.chains.idle();
  expect(activity(new Set([a]))).toEqual({ type: "board.activity", changes: [{ id: a, update: title.zh }] });
  expect(snapshot().batches[0]).toMatchObject({ stage: "running", merged: 1, total: 3,
    lanes: [{ id: a, issues: [{ number: 1, merged: true }] }, { id: b }, { id: c, waits: [b] }] });
  const origin = `http://127.0.0.1:${hub.address.port}`;
  const headers = { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json", origin };
  const move = (id: number) => fetch(`${origin}/api/tickets/${id}/next-batch`, { method: "POST", headers, body: JSON.stringify({ batch: code }) });
  expect((await move(b)).status).toBe(409);
  expect((await move(c)).status).toBe(200);
  expect((await move(c)).status).toBe(409);
  expect(snapshot().batches.map((item) => [item.stage, item.total])).toEqual([["running", 2], ["queued", 1]]);
});

const stopReason = { en: "The combined change cannot ship", zh: "合并后的改动不能发布" };

async function pressStart(id: number) {
  const defaults = hub.chains.arranger.state([{
    ticket: id, kind: "feature", issues: read(id).issues.map(({ number }) => ({ number, difficulty: "standard" })), platform: "any", reason: title, ownerEngine: "codex",
  }]);
  expect(defaults).toMatchObject({ ok: true });
  await start(id);
}

function later(number: number, after: number, repo = repository) {
  const ticket = file(number, repo);
  expect(hub.chains.arranger.arrange([{ repository: repo, issues: [number], name: "later", after: [after], afterDeployment: true }])).toMatchObject({ ok: true });
  return ticket.id;
}

const noticesOf = (id: number, words: string) => hub.database.connection.prepare(
  "SELECT body, prompt FROM conversation_entries WHERE conversation_id = ? AND kind = 'notice' AND body LIKE ?",
).all(read(id).conversation!, `%${words}%`).map((row) => ({ body: String(row["body"]), prompt: String(row["prompt"]) }));

const boardBatch = (code: string) => createBoard(hub.database, hub.tickets).snapshot().batches.find((item) => item.code === code)!;

it("deploys a batch once after the repair of its stopped closing ticket and releases what waited for a lane", async () => {
  const { id, ids, code } = await threeLanes();
  const batches = hub.chains.batches!;
  const other = "novan-xu/other-sandbox";
  forge.repository(other).mainline.push(sha(8));
  const follower = add(5, [ids[1]!], false, other);
  await start(follower);
  expect(read(follower).state).toBe("waiting");
  const waiter = later(4, ids[0]!);
  await pressStart(waiter);
  expect(read(waiter).state).toBe("waiting");
  hub.tickets.stop(id, stopReason);
  await hub.chains.idle();
  expect(batches.get(code)?.state).toBe("stopped");
  expect(read(ids[0]!).lane?.undelivered).toBe("stopped");
  expect(boardBatch(code)).toMatchObject({ stage: "stopped", finished: false, blocked: true });
  for (const lane of ids) {
    const [notice, ...others] = noticesOf(lane, "还没进主分支");
    expect(others).toEqual([]);
    expect(notice?.body).toContain(text("board.batch", { n: boardBatch(code).number }));
    for (const other of ids) {
      expect(notice?.body).toContain(read(other).code.toUpperCase());
      expect(notice?.prompt).toContain(ticketReference(read(other)));
    }
    expect(notice?.prompt).toContain("open_repair_ticket");
    expect(notice?.prompt).toContain(ticketReference(read(waiter)));
  }

  await hub.close();
  await boot();
  await hub.chains.idle();
  expect(hub.chains.batches!.get(code)?.state).toBe("stopped");
  expect(noticesOf(ids[0]!, "还没进主分支")).toHaveLength(1);

  const opened = await callBrainTool(hub, "open_repair_ticket", { ticket: read(id).code });
  expect(opened.isError, opened.text).toBe(false);
  await hub.chains.idle();
  const repair = read(id).repairedBy!;
  expect(read(repair)).toMatchObject({ state: "pending", closingBatch: { code }, issues: [{ number: 1 }, { number: 2 }, { number: 3 }] });
  expect(read(id).closingBatch).toBeUndefined();
  expect(read(ids[0]!).lane?.undelivered).toBeUndefined();
  expect(hub.chains.batches!.get(code)).toMatchObject({ state: "closing", closing_ticket: repair });
  expect(boardBatch(code)).toMatchObject({ stage: "closing", finished: false, blocked: false, closer: repair });
  expect(noticesOf(ids[0]!, "还没进主分支")).toHaveLength(1);

  await pressStart(repair);
  expect(starts.at(-1)?.task).toMatchObject({ ticket: repair, branch: `batch/${code}`, batchClose: { pullRequest: null }, session: null, takeover: true });
  expect(starts.at(-1)?.task.note).toContain(ticketReference(read(id)));

  const pull = forge.pull(repository, 50, sha(8), ["src/app.ts"], `batch/${code}`, [1, 2]);
  await handIn(repair, sha(8), "success");
  expect(starts.at(-1)?.task.note).toContain("Closes #3");
  pull.closes.push(3);
  forge.repository(repository).mainline.push(sha(7));
  await handIn(repair, sha(9), "success");
  expect(starts.at(-1)?.task.note).toContain(sha(7));
  expect(forge.merges).toHaveLength(0);

  forge.repository(repository).mainline.push(sha(10));
  const head = sha(11);
  const commit = `merge-of-${head}`;
  forge.file(repository, head, deploymentFile, JSON.stringify({
    target: "one", deploy: "deploy {commit}", health: { command: "health" }, rollback: "rollback",
  }));
  await handIn(repair, head, "success");
  expect(read(repair)).toMatchObject({ state: "merged", round: 0 });
  expect(read(follower).state).toBe("working");
  for (const lane of ids) expect(read(lane).lane?.batchMerged).toBe(true);
  hub.chains.batches!.resume();
  await hub.chains.idle();
  expect(deployments).toHaveLength(1);
  expect(deployments[0]?.task).toMatchObject({ deploys: true, checkout: { commit } });
  expect(read(waiter).state).toBe("waiting");
  links.get(read(deployments[0]!.task.ticket).work!.machine)!.receive({ type: "work.event", ticket: deployments[0]!.task.ticket, attempt: 1, seq: 1, at: clock.now(),
    event: { kind: "delivered", outcome: "done", commit, text: null, files: [], report: title } });
  await hub.taskTickets.idle();
  await hub.chains.idle();
  expect(hub.chains.batches!.get(code)?.state).toBe("deployed");
  for (const lane of ids) expect(read(lane).deployedAt).not.toBeNull();
  expect(read(waiter).state).toBe("working");
  expect(hub.tickets.list({ limit: 100 }).filter((ticket) => ticket.deploys)).toHaveLength(1);
});

it("tells every topic when the owner gives up a closing ticket and lets its repair close the batch", async () => {
  const { id, ids, code } = await threeLanes();
  for (let round = 0; round <= roundCap; round++) {
    await handIn(id, sha(20 + round), "failure");
    if (round < roundCap) {
      expect((await callBrainTool(hub, "guide_ticket", { ticket: read(id).code, guidance: title }, read(id).conversation!)).isError).toBe(false);
    }
  }
  expect(read(id).state).toBe("stuck");
  const origin = `http://127.0.0.1:${hub.address.port}`;
  const answered = await fetch(`${origin}/api/tickets/${id}/answer`, {
    method: "POST", body: JSON.stringify({ at: read(id).stuck!.at, answer: "give-up" }),
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), "content-type": "application/json", origin },
  });
  expect(answered.status).toBe(202);
  await hub.chains.idle();
  const repair = read(id).repairedBy!;
  expect(hub.chains.batches!.get(code)).toMatchObject({ state: "closing", closing_ticket: repair });
  for (const lane of ids) {
    const notices = noticesOf(lane, "还没进主分支");
    expect(notices).toHaveLength(1);
    expect(notices[0]?.body).toContain(text("board.batch", { n: boardBatch(code).number }));
    expect(notices[0]?.body).toContain(read(repair).code.toUpperCase());
    expect(notices[0]?.body).toContain("开始");
    expect(notices[0]?.prompt).toContain("开始");
  }
  await pressStart(repair);
  expect(read(repair).state).toBe("working");
  await handIn(repair, sha(30), "success");
  expect(read(repair).state).toBe("merged");
  expect(hub.chains.batches!.get(code)?.state).toBe("merged");
  expect(boardBatch(code)).toMatchObject({ stage: "merged", finished: true });
});

it("replaces the lanes of an abandoned batch with tickets that can be arranged again", async () => {
  const { id, ids, code } = await threeLanes();
  forge.repository("novan-xu/other-sandbox").mainline.push(sha(8));
  const waiter = later(4, ids[1]!, "novan-xu/other-sandbox");
  await pressStart(waiter);
  expect(read(waiter).state).toBe("waiting");
  expect((await callBrainTool(hub, "abandon_batch", { ticket: read(id).code })).text).toContain("Stop it before");
  hub.tickets.stop(id, stopReason);
  await hub.chains.idle();
  const arrangement = { chains: [{ name: "again", repository, issues: [1, 2], title, summary: title }, { name: "alone", repository, issues: [3] }] };
  const refused = await callBrainTool(hub, "arrange_chains", arrangement);
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain("abandon_batch");

  const scope = read(id).conversation!;
  await callBrainTool(hub, "read_ticket", { ticket: read(waiter).code }, scope);
  const abandoned = await callBrainTool(hub, "abandon_batch", { ticket: read(id).code }, scope);
  expect(abandoned.isError, abandoned.text).toBe(false);
  const fresh = ids.map((lane, index) => hub.tickets.forIssue(repository, index + 1).find((ticket) => ticket.state === "pending" && ticket.id !== lane)!);
  expect(fresh.map((ticket) => ticket.conversation)).toEqual(ids.map((lane) => read(lane).conversation));
  expect(read(waiter).waits).toMatchObject([{ ticket: fresh[1]!.id, deployment: true }]);
  expect(read(ids[0]!).lane?.undelivered).toBe("abandoned");
  expect(boardBatch(code)).toMatchObject({ stage: "stopped", finished: true, blocked: false });
  expect(forge.repository(repository).refs.has(`batch/${code}`)).toBe(true);
  expect((await callBrainTool(hub, "abandon_batch", { ticket: read(id).code })).text).toContain("already abandoned");
  expect((await callBrainTool(hub, "open_repair_ticket", { ticket: read(id).code })).text).toContain("was abandoned");

  const arranged = await callBrainTool(hub, "arrange_chains", arrangement);
  expect(arranged.isError, arranged.text).toBe(false);
  expect(read(waiter)).toMatchObject({ state: "waiting", waits: [{ ticket: fresh[0]!.id, deployment: true, waived: false }] });
  expect(batch(fresh[0]!.id)).not.toBe(code);
  expect(batch(fresh[2]!.id)).toBe(batch(fresh[0]!.id));
});

it("lets waiting work go ahead without the deployment of a stopped batch", async () => {
  const { id, ids } = await threeLanes();
  const waiter = later(4, ids[0]!);
  await pressStart(waiter);
  expect(hub.chains.arranger.proceed(waiter)).toMatchObject({ ok: false });
  hub.tickets.stop(id, stopReason);
  await hub.chains.idle();
  expect(hub.chains.arranger.proceed(waiter)).toMatchObject({ ok: true });
  await hub.chains.idle();
  expect(read(waiter).state).toBe("working");
});

function arrange(number: number, after: number[], afterDeployment = false) {
  return hub.chains.arranger.arrange([{ repository, issues: [number], name: "later", after, afterDeployment }]);
}

it("places a lane that waits for a deferred lane in the next batch and finishes both batches", async () => {
  const a = add(1);
  const b = add(2);
  await start(a);
  const batches = hub.chains.batches!;
  const first = batch(a);
  const next = batches.moveToNext(b);
  const d = add(3, [b]);
  expect(read(d)).toMatchObject({ state: "waiting", lane: { batch: next, late: true } });
  for (const number of [1, 2, 3]) forge.repository(repository).issues.set(number, "open");
  forge.woodpecker.set(repository, { id: 6, active: true, configFile: "", pipelines: [] });
  submit(a, 1);
  await hub.chains.idle();
  expect(batches.get(next)?.state).toBe("open");
  forge.pull(repository, 50, sha(6), ["src/app.ts"], `batch/${first}`, [1]);
  await handIn(batches.get(first)!.closing_ticket!, sha(6), "success");
  expect(batches.get(first)?.state).toBe("merged");
  submit(b, 3);
  await hub.chains.idle();
  submit(b, 4);
  await hub.chains.idle();
  submit(d, 5);
  await hub.chains.idle();
  forge.pull(repository, 51, sha(8), ["src/app.ts"], `batch/${next}`, [2, 3]);
  await handIn(batches.get(next)!.closing_ticket!, sha(8), "success", 51);
  expect(batches.get(next)?.state).toBe("merged");
  expect([a, b, d].map((id) => read(id).state)).toEqual(["merged", "merged", "merged"]);
});

it("moves existing lanes forward when an arrangement makes them wait for a deferred lane", async () => {
  const a = add(1);
  const b = add(2);
  const c = add(3);
  const d = add(4, [c]);
  const first = batch(a);
  const next = hub.chains.batches!.moveToNext(b);
  const moved = await callBrainTool(hub, "arrange_chains", { chains: [{ name: "third", repository, issues: [3], after: [read(b).code] }] });
  expect(moved.isError, moved.text).toBe(false);
  expect(moved.text).toContain(`Moved to the next batch because of what they wait for: ticket ${ticketReference(read(d))}`);
  expect([a, b, c, d].map(batch)).toEqual([first, next, next, next]);
});

it("refuses an arrangement or a move that would make batches wait for each other", async () => {
  const a = add(1);
  const b = add(2);
  const next = hub.chains.batches!.moveToNext(b);
  file(3);
  const refused = arrange(3, [b], true);
  expect(refused).toMatchObject({ ok: false });
  expect(!refused.ok && refused.reason).toContain(`chain later waits for ticket ${ticketReference(read(b))} to deploy`);
  expect(!refused.ok && refused.reason).toContain(`deploys after the next batch of ${repository} closes`);
  const c = add(4, [a]);
  const task = hub.tickets.open({
    form: "task", repository: null, kind: "operation", title, summary: title, issues: [], waitsFor: [a],
  });
  expect(arrange(3, [task.id])).toMatchObject({ ok: true });
  expect(() => hub.chains.batches!.moveToNext(a)).toThrow(/Move dependent lanes first/);
  hub.chains.batches!.moveToNext(c);
  expect(() => hub.chains.batches!.moveToNext(a)).toThrow(/would wait for each other.*waits for the batch of ticket .* to merge/);
  expect(batch(c)).toBe(next);
  expect(batch(a)).not.toBe(next);
});

it("breaks a deployment cycle across repositories by separating the consumer from its prerequisite", () => {
  const other = "novan-xu/other-sandbox";
  const api = file(1);
  const client = file(2, other);
  const consumer = file(3);
  const result = hub.chains.arranger.arrange([
    { name: "consumer", repository, issues: [3], after: ["client"], afterDeployment: true },
    { name: "client", repository: other, issues: [2], after: ["api"], afterDeployment: true },
    { name: "api", repository, issues: [1] },
  ]);
  expect(result).toMatchObject({ ok: true });
  const batches = hub.chains.batches!;
  expect(batches.get(batch(api.id))?.state).toBe("open");
  expect(batches.get(batch(client.id))?.state).toBe("open");
  expect(batches.get(batch(consumer.id))?.state).toBe("queued");
});

it("rolls back a cross-repository deployment cycle when the consumer is already queued", () => {
  const other = "novan-xu/other-sandbox";
  const first = add(1);
  const api = add(2);
  const consumer = add(3);
  const client = file(4, other);
  const batches = hub.chains.batches!;
  const next = batches.moveToNext(api);
  batches.moveToNext(consumer);
  const result = hub.chains.arranger.arrange([
    { name: "consumer", repository, issues: [3], after: ["client"], afterDeployment: true },
    { name: "client", repository: other, issues: [4], after: [api], afterDeployment: true },
  ]);
  expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("chain consumer waits for chain client to deploy") });
  expect(read(client.id).lane).toBeUndefined();
  expect(read(consumer).waits).toEqual([]);
  expect(batches.members(next)).toEqual([api, consumer]);
  expect(batches.get(batch(first))?.state).toBe("open");
});

it("separates cross-repository merge waits and refuses a move that would restore the cycle", () => {
  const other = "novan-xu/other-sandbox";
  const ids = [file(1), file(2), file(3, other), file(4, other)];
  const [first, sibling, deferred, last] = ids.map((ticket) => ticket.id) as [number, number, number, number];
  const lane = (name: string, repo: string, number: number, after: (string | number)[] = []) => ({ name, repository: repo, issues: [number], after });
  expect(hub.chains.arranger.arrange([
    lane("first", repository, 1, ["deferred"]), lane("sibling", repository, 2), lane("deferred", other, 3), lane("last", other, 4, ["sibling"]),
  ])).toMatchObject({ ok: true });
  const batches = hub.chains.batches!;
  expect(batch(first)).toBe(batch(sibling));
  expect(batches.get(batch(last))?.state).toBe("queued");
  expect(() => batches.moveToNext(deferred)).toThrow(/waits for the batch of ticket .* to merge/);
  expect(batches.get(batch(deferred))?.state).toBe("open");
  expect(batches.members(batch(last))).toEqual([last]);
});

it("follows a cross-batch wait even after the prerequisite lane has integrated", async () => {
  const api = add(1);
  const active = add(2);
  await start(api);
  submit(api, 1);
  await hub.chains.idle();
  expect(read(api).state).toBe("merged");
  const client = add(3, [api], false, "novan-xu/other-sandbox");
  const consumer = add(4, [client]);
  expect(batch(consumer)).not.toBe(batch(active));
  expect(hub.chains.batches!.get(batch(consumer))?.state).toBe("queued");
});

it("closes an emptied queued batch so that unrelated work waits for 开始", async () => {
  const a = add(1);
  const b = add(2);
  await start(a);
  const batches = hub.chains.batches!;
  const next = batches.moveToNext(b);
  expect(batches.get(next)?.started_at).not.toBeNull();
  hub.tickets.stop(b, title);
  submit(a, 1);
  await hub.chains.idle();
  expect(batches.get(next)).toMatchObject({ state: "stopped", started_at: null });
  const later = add(3);
  await hub.chains.idle();
  expect(read(later)).toMatchObject({ state: "pending", lane: { late: false } });
  expect(starts.every(({ task }) => task.ticket !== later)).toBe(true);
});

it("does not pass a start on to lanes the owner never started", async () => {
  const a = add(1);
  const b = add(2);
  const c = add(3);
  const batches = hub.chains.batches!;
  const next = batches.moveToNext(b);
  await start(a);
  batches.moveToNext(c);
  hub.tickets.stop(c, title);
  submit(a, 1);
  await hub.chains.idle();
  expect(batches.get(next)).toMatchObject({ state: "open", started_at: null });
  await hub.close();
  await boot();
  await hub.chains.idle();
  expect(read(b).state).toBe("pending");
  const later = add(4);
  expect(read(later)).toMatchObject({ state: "pending", lane: { batch: next, late: false } });
  expect(hub.chains.cards().map((card) => card.ticket.id).sort()).toEqual([b, later].sort());
});
