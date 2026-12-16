import { callBrainTool } from "./testing/brain-tools.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HubToRunner, protocolVersion, startingEngineTable } from "@super-agent2/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Hub } from "./hub.js";
import type { RunnerLink } from "./runners.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { testCredentials } from "./testing/commands.js";
import { type FakeForge, fakeForge, fakeGitHubBase } from "./testing/forge.js";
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
let requests: string[];
let loseResponse: boolean;
let race: boolean;
let publishing: number;
let maximum: number;
const sha = (n: number) => n.toString(16).padStart(40, "0");

async function boot() {
  hub = await startTestHub({
    config: testConfig(dir), keySource: staticKeySource(keySet(key)), clock, credentials: testCredentials,
    gitHubBase: fakeGitHubBase,
    forgeFetch: async (input, init) => {
      const path = decodeURIComponent(new URL(input instanceof Request ? input.url : String(input)).pathname);
      requests.push(path);
      if (path.includes("/compare/")) {
        const [base, head] = path.split("/compare/")[1]!.split("...");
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
  for (const name of ["one", "two", "three"]) {
    const machine = hub.machines.get(name) ?? hub.machines.add({ name, accessClientId: name }).machine;
    const link = hub.runners.attach(machine, { send: (message) => {
      if (message.type === "work.start") starts.push(message);
    }, close: () => undefined });
    const codex = startingEngineTable.codex.standard;
    link.receive({ type: "hello", protocol: protocolVersion, works: [], machine: {
      hostname: name, platform: "darwin", arch: "arm64", release: "1", user: "owner", slots: { total: 1, free: 1 }, allowances: [],
      programs: [{ id: "codex", installed: true, path: null, version: null, source: "configuration", problem: null, models: [{ id: codex.model, efforts: [codex.effort] }] }],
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

function add(number: number, after: number[] = [], urgent = false) {
  const ticket = file(number);
  expect(hub.chains.arranger.arrange([{ repository, issues: [number], name: "lane", after, urgent }])).toMatchObject({ ok: true });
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

function submit(id: number, commit: number) {
  const ticket = read(id);
  expect(ticket.work?.state).toBe("preparing");
  forge.repository(repository).refs.set(ticket.branch!, sha(commit));
  links.get(ticket.work!.machine)!.receive({
    type: "work.event", ticket: id, attempt: ticket.work!.attempt, seq: 1, at: clock.now(),
    event: { kind: "lane", report: title, head: sha(commit), decisions: [] },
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
  expect(starts).toHaveLength(0);
});

it("retries a rejected push and defers an active lane until the next integration branch", async () => {
  const a = add(1);
  const b = add(2);
  await start(a);
  const batches = hub.chains.batches!;
  const next = batches.moveToNext(b);
  expect(batches.get(next)?.state).toBe("queued");
  submit(b, 3);
  race = true;
  submit(a, 1);
  await hub.chains.idle();
  expect(starts.at(-1)?.task.note).toContain(sha(7));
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
  expect(entries.some((entry) => String(entry["body"]).includes(batch(first)))).toBe(true);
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
});
