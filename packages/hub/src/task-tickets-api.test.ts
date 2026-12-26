import { ticketReference } from "@super-agent2/protocol";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deploymentFile,
  type HubToRunner,
  type MachineReport,
  protocolVersion,
  type StartCard,
  type Ticket,
  WaitingList,
  type WorkEvent,
} from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForState } from "./testing/commands.js";
import { callBrainTool } from "./testing/brain-tools.js";
import { z } from "zod";
import type { CredentialSource } from "./credentials.js";
import type { Hub, HubOptions } from "./hub.js";
import type { LocalInstallation } from "./task-tickets.js";
import type { RunnerLink } from "./runners.js";
import { chainChoicePath, chainStartPath } from "./server.js";
import { assertion, keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { type FakeForge, fakeForge, fakeGitHubBase, fakeWoodpeckerServer } from "./testing/forge.js";
import { startTestHub } from "./testing/http.js";

const repository = "novan-xu/super-agent-sandbox";

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let forge: FakeForge;
let hub: Hub | undefined;

const credentials: CredentialSource = (account) => ({
  ok: true,
  credentials: { GH_TOKEN: `token-of-${account}`, GITHUB_TOKEN: `token-of-${account}`, WOODPECKER_SERVER: fakeWoodpeckerServer, WOODPECKER_TOKEN: "woodpecker-token" },
});

function machine(hostname: string, platform: MachineReport["platform"] = "win32"): MachineReport {
  return {
    hostname,
    platform,
    release: "1",
    arch: "x64",
    user: "owner",
    slots: { total: 2, free: 2 },
    programs: [{ id: "codex", installed: true, path: "codex", version: "1", models: [{ id: "gpt-6.1-terra", efforts: ["high"] }], source: "program", problem: null }],
    allowances: [],
  };
}

const recipe = {
  target: "pc",
  deploy: "node scripts/deploy.mjs",
  health: { command: "node scripts/health.mjs", everySeconds: 5, withinSeconds: 120 },
  rollback: "node scripts/rollback.mjs",
};

const deploymentRequest = {
  title: { en: "Deploy", zh: "部署" },
  summary: { en: "Deploy", zh: "部署" },
  task: "Deploy using the recipe.",
  kind: "operation",
  repository,
  deploy: true,
};

const seqs = new Map<string, number>();

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-task-tickets-"));
  clock = new TestClock();
  key = await signingKey("key-1");
  forge = fakeForge();
  seqs.clear();
  forge.repository(repository).mainline.push("head1");
  forge.tree(repository, "head1", ["src/app.ts"]);
  forge.file(repository, "head1", deploymentFile, JSON.stringify(recipe));
  forge.woodpecker.set(repository, { id: 6, active: true, configFile: "", pipelines: [] });
});

afterEach(async () => {
  await hub?.close();
  hub = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

interface Started {
  readonly running: Hub;
  readonly runners: Map<string, { readonly link: RunnerLink; readonly sent: HubToRunner[] }>;
  readonly conversation: string;
}

function connect(running: Hub, report: MachineReport): { readonly link: RunnerLink; readonly sent: HubToRunner[] } {
  const name = report.hostname;
  if (running.machines.get(name) === undefined) running.machines.add({ name, accessClientId: `${name}.access` });
  const found = running.machines.get(name);
  if (found === undefined) throw new Error(`Missing machine ${name}`);
  const sent: HubToRunner[] = [];
  const link = running.runners.attach(found, { send: (message) => void sent.push(message), close: () => undefined });
  link.receive({ type: "hello", protocol: protocolVersion, machine: report, works: [] });
  return { link, sent };
}

async function start(reports = [machine("pc"), machine("mac")], localInstallation?: LocalInstallation, commands?: Pick<HubOptions, "targets" | "gate">): Promise<Started> {
  const running = await startTestHub({
    config: testConfig(dataDir),
    keySource: staticKeySource(keySet(key)),
    clock,
    credentials,
    forgeFetch: forge.fetch,
    gitHubBase: fakeGitHubBase,
    ...(localInstallation === undefined ? {} : { localInstallation }),
    ...commands,
  });
  hub = running;
  const runners = new Map<string, { readonly link: RunnerLink; readonly sent: HubToRunner[] }>();
  for (const report of reports) {
    runners.set(report.hostname, connect(running, report));
  }
  return { running, runners, conversation: running.conversations.create().id };
}

function current(running: Hub, id: number): Ticket {
  const ticket = running.tickets.get(id);
  if (ticket === undefined) {
    throw new Error(`ticket ${id} missing`);
  }
  return ticket;
}

function event(link: RunnerLink, ticket: number, attempt: number, body: WorkEvent): void {
  const key = `${ticket}:${attempt}`;
  const seq = (seqs.get(key) ?? 0) + 1;
  seqs.set(key, seq);
  link.receive({ type: "work.event", ticket, attempt, seq, at: clock.now(), event: body });
}

function base(running: Hub): string {
  return `http://127.0.0.1:${running.address.port}`;
}

async function ownerPost(running: Hub, path: string, body: unknown): Promise<Response> {
  return fetch(`${base(running)}${path}`, {
    method: "POST",
    headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }), origin: base(running), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function cards(running: Hub): Promise<StartCard[]> {
  const response = await fetch(`${base(running)}/api/waiting`, { headers: { "Cf-Access-Jwt-Assertion": await assertion({ key, clock }) } });
  return WaitingList.parse(await response.json()).cards.flatMap((card) => (card.kind === "start" ? [card] : []));
}

function chain(running: Hub, conversation: string, issue: number): Ticket {
  forge.repository(repository).issues.set(issue, "open");
  const summary = { en: `Do step ${issue}`, zh: `做第 ${issue} 步` };
  return running.tickets.open({
    repository,
    issues: [{ repository, number: issue, url: `https://github.com/${repository}/issues/${issue}`, title: { en: `Step ${issue}`, zh: `第 ${issue} 步` }, summary }],
    title: { en: `Step ${issue}`, zh: `第 ${issue} 步` },
    summary,
    kind: "feature",
    conversation,
  });
}

async function stated(running: Hub, tickets: readonly Ticket[]): Promise<void> {
  const answer = await callBrainTool(running, "choose_defaults", {
    chains: tickets.map((ticket) =>
      ticket.form === "task"
        ? { ticket: ticket.code, kind: "operation", difficulty: "standard", reason: { en: "A known procedure", zh: "已知的步骤" }, platform: "any", engine: "codex" }
        : { ticket: ticket.code, kind: "feature", issues: ticket.issues.map((issue) => ({ number: issue.number, difficulty: "standard" })), reason: { en: "Bounded work", zh: "有边界的工作" }, platform: "any", engine: "codex" },
    ),
  });
  expect(answer.isError, answer.text).toBe(false);
}

async function merge(running: Hub, runners: Started["runners"], ticket: Ticket, pull: number, head: string): Promise<void> {
  const branch = current(running, ticket.id).branch ?? "";
  const link = runners.get(current(running, ticket.id).machine ?? "")?.link;
  if (link === undefined) {
    throw new Error("the chain runs on no machine of the test");
  }
  forge.pull(repository, pull, head, ["src/app.ts"], branch, ticket.issues.map((issue) => issue.number));
  forge.tree(repository, head, ["src/app.ts", ".woodpecker/check.yaml", deploymentFile]);
  forge.woodpecker.get(repository)?.pipelines.push({
    number: pull,
    commit: head,
    ref: `refs/pull/${pull}/merge`,
    event: "pull_request",
    status: "success",
    workflows: [{ name: "check", state: "success", steps: [{ id: 900 + pull, name: "test", state: "success", exitCode: 0 }] }],
    config: ["check"],
  });
  event(link, ticket.id, 1, { kind: "phase", phase: "started", detail: "Started" });
  event(link, ticket.id, 1, { kind: "finished", pullRequest: pull, url: `https://github.com/${repository}/pull/${pull}`, closes: ticket.issues.map((issue) => issue.number), report: { en: "Done", zh: "做完了" } });
  await running.verification.idle();
  await running.chains.idle();
}

const DeliveryRow = z.object({ body: z.string() });

function deliveries(running: Hub, conversation: string): unknown[] {
  return running.database.connection
    .prepare("SELECT body FROM conversation_entries WHERE conversation_id = ? AND kind = 'delivery' ORDER BY seq")
    .all(conversation)
    .map((row) => JSON.parse(DeliveryRow.parse(row).body) as unknown);
}

function tasksSent(sent: readonly HubToRunner[], ticket: number): Extract<HubToRunner, { readonly type: "work.task" }>[] {
  return sent.flatMap((message) => (message.type === "work.task" && message.task.ticket === ticket ? [message] : []));
}

describe("phone task defaults", () => {
  async function phoneTask(running: Hub, conversation: string) {
    const opened = await callBrainTool(running, "open_task_ticket", {
      title: { en: "Capture a post", zh: "截取帖子" }, summary: { en: "Capture a post in the app", zh: "在应用内截取帖子" },
      task: "Capture the requested post.", project: repository, kind: "operation", platform: "android",
    }, conversation);
    expect(opened.isError, opened.text).toBe(false);
    const ticket = running.tickets.list()[0]!;
    const defaults = await callBrainTool(running, "choose_defaults", { chains: [{
      ticket: ticket.code, kind: "operation", difficulty: "standard", platform: "android", reason: ticket.summary,
    }] });
    expect(defaults.isError, defaults.text).toBe(false);
    const card = (await cards(running))[0]!;
    return { ticket, card };
  }

  it("queues on battery, handles assignments crossing unplug and drains the last file before disconnect", async () => {
    const available = machine("phone", "android");
    const battery: MachineReport = { ...available, phoneAdmission: "battery", slots: { total: 1, free: 0 } };
    const { running, conversation, runners } = await start([available]);
    const unplug = (link: RunnerLink) => {
      link.receive({ type: "report", machine: battery });
      link.receive({ type: "phone.disconnect" });
    };
    unplug(runners.get("phone")!.link);
    expect(running.runners.statuses()).toMatchObject([{ online: false, report: { phoneAdmission: "battery" } }]);
    const { ticket, card } = await phoneTask(running, conversation);
    expect(card.choice.machine).toBe("phone");
    expect((await ownerPost(running, chainStartPath, { chains: [{ ticket: ticket.id, fingerprint: card.fingerprint }] })).status).toBe(202);
    await running.chains.idle();
    const queued = { state: "queued", attempt: 1, reason: "phone is offline on battery." };
    expect(current(running, ticket.id).work).toMatchObject(queued);
    const first = connect(running, available);
    expect(tasksSent(first.sent, ticket.id)).toHaveLength(1);
    unplug(first.link);
    expect(current(running, ticket.id).work).toMatchObject(queued);
    const second = connect(running, available);
    expect(tasksSent(second.sent, ticket.id)).toHaveLength(1);
    event(second.link, ticket.id, 1, { kind: "phase", phase: "started", detail: "Started" });
    second.link.receive({ type: "report", machine: battery });
    event(second.link, ticket.id, 1, { kind: "delivered", text: null, files: [{ name: "post.txt", size: 3, mediaType: "text/plain" }], report: ticket.summary });
    second.link.receive({ type: "phone.disconnect" });
    expect(running.runners.statuses()[0]?.online).toBe(true);
    expect(second.sent.at(-1)).toMatchObject({ type: "work.file", name: "post.txt" });
    second.link.receive({ type: "work.file.part", ticket: ticket.id, attempt: 1, name: "post.txt", offset: 0, data: "YWJj", problem: null });
    expect(current(running, ticket.id).state).toBe("delivered");
    expect(running.runners.statuses()).toMatchObject([{ online: false, report: { phoneAdmission: "battery" } }]);
  });

  it("accepts Android for a visible app task and waits for a phone", async () => {
    const { running, conversation } = await start();
    const { ticket, card } = await phoneTask(running, conversation);
    expect(card.choice.missing).toEqual(["machine"]);
    expect((await ownerPost(running, chainStartPath, { chains: [{ ticket: ticket.id, fingerprint: card.fingerprint }] })).status).toBe(202);
    expect(current(running, ticket.id).state).toBe("waiting");
    const available = machine("phone", "android");
    const reserved = { ...available, phoneAdmission: "travel" as const, slots: { total: 1, free: 0 } };
    const phone = connect(running, reserved);
    await running.chains.idle();
    expect(tasksSent(phone.sent, ticket.id)).toHaveLength(0);
    phone.link.receive({ type: "report", machine: available });
    await running.chains.idle();
    expect(tasksSent(phone.sent, ticket.id)).toHaveLength(1);
    phone.link.receive({ type: "report", machine: reserved });
    phone.link.receive({ type: "work.deferred", ticket: ticket.id, attempt: 1 });
    expect(current(running, ticket.id).work).toMatchObject({ state: "queued", attempt: 1, reason: "phone is in travel mode." });
    expect(tasksSent(phone.sent, ticket.id)).toHaveLength(1);
    phone.link.receive({ type: "report", machine: available });
    expect(tasksSent(phone.sent, ticket.id)).toHaveLength(2);
    phone.link.closed();
    const reconnected = connect(running, reserved);
    expect(tasksSent(reconnected.sent, ticket.id)).toHaveLength(0);
    expect(current(running, ticket.id).work).toMatchObject({ state: "queued", attempt: 1 });
    reconnected.link.receive({ type: "report", machine: available });
    expect(tasksSent(reconnected.sent, ticket.id)).toHaveLength(1);
    const reason = "Stopped by the owner on the phone to use it locally";
    event(reconnected.link, ticket.id, 1, { kind: "failed", failure: "program", reason });
    expect(current(running, ticket.id).work).toMatchObject({ state: "failed", reason });
  });
});

describe("a deployment arranged with the work it deploys", () => {
  it("starts with the chain's one 开始, begins at the chain's final merge commit once merged, and marks it deployed when done", async () => {
    const { running, runners, conversation } = await start();
    const pc = runners.get("pc");
    if (pc === undefined) {
      throw new Error("no pc");
    }
    const first = chain(running, conversation, 7);
    const opened = await callBrainTool(
      running,
      "open_task_ticket",
      {
        title: { en: "Deploy the sandbox", zh: "部署沙盒" },
        summary: { en: "Deploy the merged step", zh: "部署合并后的改动" },
        task: "Deploy the repository by its deployment file, check health, roll back if it does not come up.",
        kind: "operation",
        repository,
        deploy: true,
        after: [first.code],
      },
      conversation,
    );
    expect(opened.isError, opened.text).toBe(false);
    expect(opened.text).toContain("names the machine pc");
    expect(opened.text).toContain("do not ask for a second start");
    const deployment = running.tickets.list({ open: true }).find((ticket) => ticket.form === "task");
    if (deployment === undefined) {
      throw new Error("no task ticket");
    }
    expect(deployment).toMatchObject({ kind: "operation", repository, requiredMachine: "pc", commitRef: "merged", commit: null, deploys: true, waitsFor: [first.id] });
    const later = chain(running, conversation, 8);
    const arranged = await callBrainTool(running, "arrange_chains", {
      chains: [
        { name: "first", repository, issues: [7] },
        { name: "later", repository, issues: [8], after: ["first"], after_deployment: true },
      ],
    });
    expect(arranged.isError, arranged.text).toBe(false);
    await stated(running, [current(running, first.id), current(running, deployment.id), current(running, later.id)]);

    const shown = await cards(running);
    const deploymentCard = shown.find((card) => card.ticket.id === deployment.id);
    expect(deploymentCard).toMatchObject({ startable: false, choice: { machine: "pc", engine: "codex", missing: [] } });
    expect(deploymentCard?.machines.map((entry) => entry.name)).toEqual(["pc"]);
    expect((await ownerPost(running, chainChoicePath, { ticket: deployment.id, machine: "mac" })).status).toBe(422);
    expect(current(running, deployment.id).ownerChoice.machine).toBeNull();

    const firstCard = (await cards(running)).find((card) => card.ticket.id === first.id);
    expect((await ownerPost(running, chainStartPath, { chains: [{ ticket: first.id, fingerprint: firstCard?.fingerprint }] })).status).toBe(202);
    expect(current(running, first.id).state).toBe("working");
    expect(current(running, deployment.id)).toMatchObject({ state: "waiting", machine: "pc" });
    expect(current(running, later.id).state).toBe("waiting");

    await merge(running, runners, current(running, first.id), 21, "aaa111");
    expect(current(running, first.id)).toMatchObject({ state: "merged", deployedAt: null });
    expect(current(running, deployment.id)).toMatchObject({ state: "working", commit: "merge-of-aaa111" });
    expect(current(running, later.id).state).toBe("waiting");
    const assignment = tasksSent(pc.sent, deployment.id)[0]?.task;
    expect(assignment).toMatchObject({
      attempt: 1,
      deploys: true,
      checkout: { repository, account: "novan-xu", commit: "merge-of-aaa111", ref: null },
      environment: { GH_TOKEN: "token-of-novan-xu", GITHUB_TOKEN: "token-of-novan-xu" },
      engine: "codex",
    });
    const merged = running.database.connection.prepare("SELECT prompt FROM conversation_entries WHERE conversation_id = ? AND kind = 'notice' ORDER BY seq").all(conversation);
    expect(JSON.stringify(merged)).toContain(`task ticket ${ticketReference(deployment)} deploys it`);

    event(pc.link, deployment.id, 1, { kind: "phase", phase: "started", detail: "Started" });
    event(pc.link, deployment.id, 1, {
      kind: "delivered",
      outcome: "done",
      commit: "merge-of-aaa111",
      text: null,
      files: [],
      report: { en: "Deployed merge-of-aaa111; the health check passed.", zh: "部署好了，健康检查通过。" },
    });
    await running.taskTickets.idle();
    await running.chains.idle();
    expect(current(running, deployment.id)).toMatchObject({ state: "delivered", report: { zh: "部署好了，健康检查通过。" } });
    expect(current(running, deployment.id).deployedAt).not.toBeNull();
    expect(current(running, first.id).deployedAt).not.toBeNull();
    expect(current(running, later.id).state).toBe("working");
    expect(deliveries(running, conversation)).toEqual([
      { ticket: deployment.id, title: { en: "Deploy the sandbox", zh: "部署沙盒" }, text: null, report: { en: "Deployed merge-of-aaa111; the health check passed.", zh: "部署好了，健康检查通过。" }, files: [] },
    ]);
  });

  it("is a failed ticket when its worker hands back failed, guided by the brain like any failure", async () => {
    const { running, runners, conversation } = await start();
    const pc = runners.get("pc");
    if (pc === undefined) {
      throw new Error("no pc");
    }
    const opened = await callBrainTool(running, "open_task_ticket", { title: { en: "Deploy main", zh: "部署主分支" }, summary: { en: "Deploy it", zh: "部署" }, task: "Deploy main.", kind: "operation", repository, deploy: true, commit: "main" }, conversation);
    expect(opened.isError, opened.text).toBe(false);
    const ticket = running.tickets.list({ open: true })[0];
    if (ticket === undefined) {
      throw new Error("no ticket");
    }
    expect(ticket).toMatchObject({ commitRef: "main", requiredMachine: "pc" });
    await stated(running, [ticket]);
    const card = (await cards(running)).find((entry) => entry.ticket.id === ticket.id);
    expect((await ownerPost(running, chainStartPath, { chains: [{ ticket: ticket.id, fingerprint: card?.fingerprint }] })).status).toBe(202);
    await running.chains.idle();
    expect(tasksSent(pc.sent, ticket.id)[0]?.task.checkout).toEqual({ repository, account: "novan-xu", commit: "head1", ref: null });
    event(pc.link, ticket.id, 1, { kind: "phase", phase: "started", detail: "Started" });
    event(pc.link, ticket.id, 1, { kind: "delivered", outcome: "failed", commit: "head1", text: null, files: [{ name: "deploy.log", size: 3, mediaType: "text/plain" }], report: { en: "The service did not come up; rolled back.", zh: "服务没起来，已回滚。" } });
    expect(current(running, ticket.id)).toMatchObject({ state: "working", commit: "head1", report: { zh: "服务没起来，已回滚。" }, work: { state: "failed", failure: "task-failed", reason: "The service did not come up; rolled back." } });
    expect(pc.sent.filter((message) => message.type === "work.file")).toEqual([]);
    expect(deliveries(running, conversation)).toEqual([]);
    const told = running.database.connection.prepare("SELECT prompt FROM conversation_entries WHERE conversation_id = ? AND kind = 'notice' ORDER BY seq").all(conversation);
    expect(JSON.stringify(told)).toContain("the worker handed back that its task failed");
    const guided = await callBrainTool(running, "guide_ticket", { ticket: ticket.code, guidance: { en: "Check the port before deploying.", zh: "部署前先检查端口。" } }, conversation);
    expect(guided.isError, guided.text).toBe(false);
    expect(current(running, ticket.id)).toMatchObject({ state: "working", round: 1, work: { attempt: 2 } });
    expect(tasksSent(pc.sent, ticket.id)[1]?.task).toMatchObject({ attempt: 2, checkout: { commit: "head1" } });
    expect(tasksSent(pc.sent, ticket.id)[1]?.task.note).toContain("Check the port before deploying.");
  });
});

describe("ordering deployment tasks", () => {
  const first = "1".repeat(40);
  const second = "2".repeat(40);
  const third = "3".repeat(40);

  async function deploy({ running, conversation }: Started, commit: string, repo = repository) {
    const opened = await running.taskTickets.open({ ...deploymentRequest, kind: "operation", repository: repo, materials: [], commit, conversation });
    if (!opened.ok) throw new Error(opened.reason);
    const ticket = opened.ticket;
    await stated(running, [ticket]);
    const card = running.chains.cards().find((item) => item.ticket.id === ticket.id)!;
    expect(await running.chains.starter.start({ assertion: await assertion({ key, clock }), chains: [{ ticket: ticket.id, fingerprint: card.fingerprint }] })).toMatchObject({ ok: true });
    await running.chains.idle();
    return current(running, ticket.id);
  }

  async function finish({ running, runners }: Started, ticket: Ticket) {
    const active = current(running, ticket.id);
    expect(active.work?.state).toBe("preparing");
    event(runners.get(active.machine!)!.link, ticket.id, 1, { kind: "delivered", commit: active.commit!, text: null, files: [], report: ticket.summary });
    await running.taskTickets.idle();
    await running.chains.idle();
    await running.taskTickets.idle();
  }

  it("delivers a contained merge without a worker, releases after_deployment and keeps the newer baseline after restart", async () => {
    const started = await start();
    const { running, runners, conversation } = started;
    const history = forge.repository(repository).mainline;
    const before = chain(running, conversation, 11);
    const after = chain(running, conversation, 12);
    const request = await running.taskTickets.open({ ...deploymentRequest, kind: "operation", materials: [], after: [before.id], conversation });
    if (!request.ok) throw new Error(request.reason);
    const task = request.ticket;
    expect(running.chains.arranger.arrange([
      { name: "before", repository, issues: [11] },
      { name: "after", repository, issues: [12], after: ["before"], afterDeployment: true },
    ])).toMatchObject({ ok: true });
    await stated(running, [before, after, task]);
    const card = running.chains.cards().find((item) => item.ticket.id === before.id)!;
    expect(await running.chains.starter.start({ assertion: await assertion({ key, clock }), chains: [{ ticket: before.id, fingerprint: card.fingerprint }] })).toMatchObject({ ok: true });
    history.push("merge-of-feature", second, third);
    await finish(started, await deploy(started, third));
    expect(current(running, after.id).state).toBe("waiting");
    forge.file(repository, "feature", deploymentFile, JSON.stringify(recipe));
    await merge(running, runners, before, 51, "feature");
    await running.taskTickets.idle();
    await running.chains.idle();
    expect(current(running, before.id).deployedAt).not.toBeNull();
    expect(current(running, task.id)).toMatchObject({ state: "delivered", work: null, deployedAt: expect.any(Number), report: { zh: expect.stringContaining("跳过") } });
    expect(running.tickets.moves(task.id).at(-1)).toMatchObject({ from: "waiting", to: "delivered", reason: { zh: expect.stringContaining("已包含") } });
    expect(current(running, after.id).state).toBe("working");
    for (const { sent } of runners.values()) expect(tasksSent(sent, task.id)).toHaveLength(0);
    await running.close();
    const rebooted = await start();
    expect(await deploy(rebooted, second)).toMatchObject({ state: "delivered", work: null });
    expect(await deploy(rebooted, third)).toMatchObject({ state: "delivered", work: null });
  });

  it("runs the containing queued commit first and only then delivers its ancestor", async () => {
    const started = await start();
    const { running, runners } = started;
    forge.repository(repository).mainline.push(first, second, third);
    const active = await deploy(started, first);
    const older = await deploy(started, second);
    const newer = await deploy(started, third);
    expect([older.state, newer.state]).toEqual(["waiting", "waiting"]);
    await finish(started, active);
    expect(current(running, newer.id)).toMatchObject({ state: "working", commit: third });
    expect(current(running, older.id)).toMatchObject({ state: "waiting", deployedAt: null, work: null });
    await finish(started, newer);
    expect(current(running, older.id)).toMatchObject({ state: "delivered", deployedAt: expect.any(Number), work: null });
    expect(tasksSent(runners.get("pc")!.sent, older.id)).toHaveLength(0);
  });

  it("keeps repositories independent and reconsiders a covered ticket when the newer deployment stops", async () => {
    const started = await start();
    const { running } = started;
    forge.repository(repository).mainline.push(first, second, third);
    const active = await deploy(started, first);
    const other = await deploy(started, first, "novan-xu/other");
    expect(other.work?.state).toBe("preparing");
    await finish(started, other);
    const older = await deploy(started, second);
    const newer = await deploy(started, third);
    await finish(started, active);
    expect(running.tickets.stop(newer.id, newer.title)).toMatchObject({ ok: true });
    await running.chains.idle();
    expect(current(running, older.id)).toMatchObject({ state: "working", deployedAt: null, commit: second });
  });

  it.each([
    ["unknown", "无法确认", "GitHub could not confirm the deployment order"],
    ["diverged", "历史分叉", "commits have diverged"],
  ])("waits and notifies the brain on an %s GitHub comparison", async (relation, reason, message) => {
    if (relation === "diverged") {
      const original = forge.fetch;
      vi.spyOn(forge, "fetch").mockImplementation((input, init) => String(input).includes("/compare/")
        ? Promise.resolve(Response.json({ status: relation })) : original(input, init));
    }
    const started = await start();
    const { running, conversation } = started;
    forge.repository(repository).mainline.push(first);
    await finish(started, await deploy(started, first));
    const blocked = await deploy(started, second);
    expect(blocked).toMatchObject({ state: "waiting", work: null, startBlock: { zh: expect.stringContaining(reason) } });
    expect(JSON.stringify(running.database.connection.prepare("SELECT prompt FROM conversation_entries WHERE conversation_id = ?").all(conversation))).toContain(message);
  });
});

describe("a deployment with several eligible machines", () => {
  const targets = ["mac-mini", "macbook-air", "pc"];
  const pc = { ...machine("pc"), slots: { total: 8, free: 8 } };
  const mini = machine("mac-mini", "darwin");
  const air = machine("macbook-air", "darwin");
  const outside = { ...machine("outside"), slots: { total: 16, free: 16 } };

  async function open({ running, conversation }: Started): Promise<Ticket> {
    forge.file(repository, "head1", deploymentFile, JSON.stringify({ ...recipe, target: targets }));
    const opened = await callBrainTool(running, "open_task_ticket", {
      title: { en: "Deploy main", zh: "部署主分支" }, summary: { en: "Deploy it", zh: "部署" },
      task: "Deploy using the recipe.", kind: "operation", platform: "macos", repository, deploy: true,
    }, conversation);
    expect(opened.isError, opened.text).toBe(false);
    expect(opened.text).toContain("allows this deployment on mac-mini, macbook-air, pc");
    const ticket = running.tickets.list({ open: true })[0]!;
    expect(ticket).toMatchObject({ requiredMachine: null, deploymentTargets: targets, platform: "any" });
    return ticket;
  }

  async function state(running: Hub, ticket: Ticket, machine?: string) {
    return callBrainTool(running, "choose_defaults", { chains: [{
      ticket: ticket.code, kind: "operation", difficulty: "standard", reason: { en: "A known procedure", zh: "已知的步骤" },
      platform: "macos", ...(machine === undefined ? {} : { machine }),
    }] });
  }

  async function approve(running: Hub, ticket: Ticket): Promise<void> {
    const card = (await cards(running)).find((entry) => entry.ticket.id === ticket.id);
    expect((await ownerPost(running, chainStartPath, { chains: [{ ticket: ticket.id, fingerprint: card?.fingerprint }] })).status).toBe(202);
    await running.chains.idle();
  }

  function loadPc(link: RunnerLink): void {
    for (let index = 0; index < 9; index++) {
      link.receive({ type: "report", machine: { ...pc, load: { cpuPercent: 85, ownCpuPercent: 36, gpuPercent: 97, sampledAt: clock.now() } } });
      clock.advance(15_000);
    }
  }

  it.each(targets)("lets the owner choose %s from the card and excludes unlisted machines", async (name) => {
    const started = await start([pc, mini, air, outside]);
    const { running, runners } = started;
    const ticket = await open(started);
    expect(await state(running, ticket, outside.hostname)).toMatchObject({ isError: true, text: expect.stringContaining("mac-mini, macbook-air, pc") });
    expect((await state(running, ticket)).isError).toBe(false);
    const card = (await cards(running)).find((entry) => entry.ticket.id === ticket.id);
    expect(card?.ticket.platform).toBe("any");
    expect(card?.machines.map((entry) => entry.name).sort()).toEqual([...targets].sort());
    expect((await ownerPost(running, chainChoicePath, { ticket: ticket.id, machine: outside.hostname })).status).toBe(422);
    expect((await ownerPost(running, chainChoicePath, { ticket: ticket.id, machine: name })).status).toBe(202);
    await approve(running, ticket);
    expect(tasksSent(runners.get(name)!.sent, ticket.id)).toHaveLength(1);
  });

  it("dispatches to the brain's credentialed target even when another listed machine has more slots", async () => {
    const started = await start([pc, mini, air, outside]);
    const { running, runners } = started;
    const ticket = await open(started);
    const select = (machine: string) => callBrainTool(running, "choose_defaults", { chains: [{
      ticket: ticket.code, kind: "operation", difficulty: "standard", reason: ticket.summary, platform: "any",
      machine, machineConstraint: "hard", machineReason: { en: "Only this Mac has NAS access.", zh: "只有这台 Mac 能访问 NAS。" },
    }] });
    expect((await select("outside")).isError).toBe(true);
    expect((await select("mac-mini")).isError).toBe(false);
    await approve(running, ticket);
    expect(tasksSent(runners.get("mac-mini")!.sent, ticket.id)).toHaveLength(1);
    expect(current(running, ticket.id)).toMatchObject({ machine: "mac-mini", chosenBy: { machine: "brain" } });
  });

  it("prefers a listed, normal-load machine that offers the requested engine and model", async () => {
    const started = await start([pc, mini, { ...air, programs: [] }, outside]);
    const { running, runners } = started;
    const ticket = await open(started);
    expect((await state(running, ticket)).isError).toBe(false);
    expect((await cards(running)).find((entry) => entry.ticket.id === ticket.id)?.choice.machine).toBe("pc");
    loadPc(runners.get("pc")!.link);
    expect((await cards(running)).find((entry) => entry.ticket.id === ticket.id)?.choice.machine).toBe("mac-mini");
    await approve(running, ticket);
    expect(tasksSent(runners.get("mac-mini")!.sent, ticket.id)).toHaveLength(1);
  });

  it("moves a queued automatic choice to a free listed machine and keeps an owner choice", async () => {
    const started = await start([pc, { ...air, programs: [] }, outside]);
    const { running, runners } = started;
    const pcRunner = runners.get("pc")!;
    loadPc(pcRunner.link);
    const automatic = await open(started);
    expect((await state(running, automatic)).isError).toBe(false);
    await approve(running, automatic);
    expect(current(running, automatic.id).work).toMatchObject({ machine: "pc", state: "queued", reason: expect.stringContaining("under high load") });
    const manual = await open(started);
    expect((await state(running, manual)).isError).toBe(false);
    expect((await ownerPost(running, chainChoicePath, { ticket: manual.id, machine: "pc" })).status).toBe(202);
    await approve(running, manual);
    const airRunner = runners.get("macbook-air")!;
    airRunner.link.receive({ type: "report", machine: air });
    expect(current(running, automatic.id)).toMatchObject({ machine: "macbook-air", work: { machine: "macbook-air", state: "preparing", attempt: 1, reason: null } });
    expect(tasksSent(airRunner.sent, automatic.id)).toHaveLength(1);
    expect(tasksSent(airRunner.sent, manual.id)).toHaveLength(0);
    expect(tasksSent(pcRunner.sent, automatic.id)).toHaveLength(0);
    expect(current(running, manual.id)).toMatchObject({ machine: "pc", state: "waiting", work: null, startBlock: { deployment: true } });
  });
});

describe("opening a task ticket", () => {
  it("holds new code and task attempts on a loaded machine without interrupting work", async () => {
    const { running, runners, conversation } = await start();
    const pc = runners.get("pc")!;
    const mac = runners.get("mac")!;
    const pcReport = { ...machine("pc"), slots: { total: 8, free: 8 } };
    const sample = (gpuPercent: number) => {
      pc.link.receive({ type: "report", machine: { ...pcReport, load: { cpuPercent: 85, ownCpuPercent: 36, gpuPercent, sampledAt: clock.now() } } });
      clock.advance(15_000);
    };
    const startTicket = async (ticket: Ticket) => {
      const card = (await cards(running)).find((entry) => entry.ticket.id === ticket.id);
      expect((await ownerPost(running, chainStartPath, { chains: [{ ticket: ticket.id, fingerprint: card?.fingerprint }] })).status).toBe(202);
    };
    sample(15);
    const active = chain(running, conversation, 10);
    await stated(running, [active]);
    await startTicket(active);
    event(pc.link, active.id, 1, { kind: "phase", phase: "started", detail: "Started" });
    expect(current(running, active.id)).toMatchObject({ work: { machine: "pc", state: "running" } });
    const later = chain(running, conversation, 11);
    const pinned = chain(running, conversation, 12);
    const opened = await callBrainTool(running, "open_task_ticket", {
      title: { en: "Check the PC", zh: "检查 PC" }, summary: { en: "Check settings", zh: "核对设置" }, task: "Read the configuration.", project: repository, kind: "operation",
    }, conversation);
    expect(opened.isError, opened.text).toBe(false);
    const task = running.tickets.list().find((ticket) => ticket.form === "task")!;
    await stated(running, [task]);
    expect((await ownerPost(running, chainChoicePath, { ticket: task.id, machine: "pc" })).status).toBe(202);
    for (let index = 0; index < 9; index++) sample(97);
    expect(running.chains.arranger.state([later, pinned].map((ticket) => ({
      ticket: ticket.id, kind: "feature", issues: ticket.issues.map((issue) => ({ number: issue.number, difficulty: "standard" })),
      reason: ticket.summary, platform: "any", ownerEngine: "codex", ...(ticket === pinned ? { machine: "pc" } : {}),
    })))).toMatchObject({ ok: true });
    await startTicket(task);
    expect(mac.sent).toContainEqual(expect.objectContaining({ type: "work.start", task: expect.objectContaining({ ticket: later.id }) }));
    for (const ticket of [pinned, task]) {
      expect(current(running, ticket.id)).toMatchObject({ work: { state: "queued", machine: "pc", reason: expect.stringContaining("pc is under high load") } });
    }
    expect(pc.sent.filter((message) => message.type === "work.start" || message.type === "work.task" || message.type === "work.stop")).toMatchObject([{ type: "work.start", task: { ticket: active.id } }]);
    const allowance = await callBrainTool(running, "read_allowance", {});
    expect(allowance.text).toContain("Machine pc (win32), 8 free slot(s), CPU 85% (own 36%), GPU 97%, loaded since");
    expect(allowance.text).toContain("Machine mac (win32), 2 free slot(s), CPU unknown (own unknown), GPU unknown");
    const detail = await callBrainTool(running, "read_ticket", { ticket: pinned.code }, conversation);
    expect(detail.text).toContain("pc is under high load");
    for (let index = 0; index < 20; index++) sample(15);
    expect(current(running, pinned.id).work?.state).toBe("queued");
    sample(15);
    expect(current(running, pinned.id)).toMatchObject({ work: { state: "preparing", machine: "pc", reason: null, attempt: 1 } });
    expect(tasksSent(pc.sent, task.id)).toMatchObject([{ task: { ticket: task.id, attempt: 1 } }]);
    expect(current(running, active.id).work?.state).toBe("running");
  });

  it("places operations under their project and starts them in scratch", async () => {
    const { running, runners, conversation } = await start();
    const args = {
      title: { en: "Check service configuration", zh: "检查服务配置" },
      summary: { en: "Check the service settings", zh: "检查服务设置" },
      task: "Check the sandbox service configuration.",
      kind: "operation",
      project: repository,
    };
    expect(running.conversations.get(conversation)?.repository).toBeNull();
    const opened = await callBrainTool(running, "open_task_ticket", args, conversation);
    expect(opened.isError, opened.text).toBe(false);
    const first = running.tickets.list()[0]!;
    expect(first).toMatchObject({ project: repository, repository: null, conversation, commit: null });
    expect(running.conversations.get(conversation)?.repository).toBeNull();

    const next = await callBrainTool(running, "open_task_ticket", { ...args, project: repository.toUpperCase() }, conversation);
    expect(next.isError, next.text).toBe(false);
    expect(running.tickets.list()[0]?.conversation).toBe(conversation);
    expect(running.conversations.get(conversation)?.repository).toBeNull();
    expect((await callBrainTool(running, "set_topic_repository", { repository: "owner/other" }, conversation)).isError).toBe(false);

    await stated(running, [first]);
    const card = (await cards(running)).find((candidate) => candidate.ticket.id === first.id);
    expect(card?.ticket.project).toBe(repository);
    expect((await ownerPost(running, chainStartPath, { chains: [{ ticket: first.id, fingerprint: card?.fingerprint }] })).status).toBe(202);
    const sent = [...runners.values()].flatMap((runner) => tasksSent(runner.sent, first.id));
    expect(sent).toMatchObject([{ task: { checkout: null, deploys: false, environment: {} } }]);
  });

  it("refuses what does not hold together, opening nothing", async () => {
    const { running } = await start();
    const base = { title: { en: "Do it", zh: "做" }, summary: { en: "Do it", zh: "做" }, task: "Do it.", kind: "operation" };
    const refusals = [
      [{ ...base, deploy: true }, "needs the repository"],
      [{ ...base, project: repository, deploy: true }, "needs the repository"],
      [{ ...base, project: repository, commit: "main" }, "needs the repository"],
      [{ ...base, project: repository, repository }, "without a checkout"],
      [{ ...base, commit: "main" }, "needs the repository"],
      [{ ...base, repository, commit: "merged" }, "name that chain's ticket in after"],
      [{ ...base, repository, after: ["zz"] }, "There is no ticket ZZ"],
      [{ ...base, kind: "writing", repository, deploy: true }, "a deployment is an operation"],
      [{ ...base, kind: "fix" }, "not valid"],
    ] as const;
    for (const [args, reason] of refusals) {
      const answer = await callBrainTool(running, "open_task_ticket", args);
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain(reason);
    }
    forge.file(repository, "head1", deploymentFile, JSON.stringify({ ...recipe, target: "hub" }));
    const invalid = await callBrainTool(running, "open_task_ticket", { ...base, repository, deploy: true });
    expect(invalid.isError).toBe(true);
    expect(invalid.text).toContain("names no work machine");
    expect(running.tickets.list({})).toEqual([]);
  });

  it("keeps the brain's commands in the hub's container", async () => {
    const { running } = await start();
    const answer = await callBrainTool(running, "run_command", { target: "pc", command: "echo hi" });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("Nothing was run: pc is not where your commands run");
    expect(running.commands.list()).toEqual([]);
  });
});

describe("deployment eligibility in this installation", () => {
  const superAgent = "novan-xu/super-agent2";
  const superAgentTargets = ["mac-mini", "macbook-air", "pc"];

  function setRecipe(name: string, target: string | string[]): void {
    const commit = "deployment-head";
    forge.repository(name).mainline.push(commit);
    forge.file(name, commit, deploymentFile, JSON.stringify({ ...recipe, target }));
  }

  it("refuses Super Agent's NAS deployment when the only registered machine is local", async () => {
    const { running, conversation } = await start([machine("local")]);
    setRecipe(superAgent, superAgentTargets);
    const answer = await callBrainTool(running, "open_task_ticket", { ...deploymentRequest, repository: superAgent }, conversation);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("deployment targets: mac-mini, macbook-air, pc.");
    expect(answer.text).toContain("This installation's registered machines: local.");
    expect(answer.text).toContain("This deployment belongs to another installation. Tell the owner it must be arranged there.");
    expect(running.tickets.list()).toEqual([]);
  });

  it.each([
    { name: superAgent, target: superAgentTargets, constraints: { deploymentTargets: superAgentTargets, requiredMachine: null } },
    { name: "novan-xu/loom", target: "mac-mini", constraints: { requiredMachine: "mac-mini" } },
    { name: "novan-xu/Agent_wring", target: "mac-mini", constraints: { requiredMachine: "mac-mini" } },
  ])("opens the NAS deployment for $name with a registered target offline", async ({ name, target, constraints }) => {
    const { running, conversation } = await start([machine("outside")]);
    running.machines.add({ name: "mac-mini", accessClientId: "mac-mini.access", system: "macos" });
    setRecipe(name, target);
    const answer = await callBrainTool(running, "open_task_ticket", { ...deploymentRequest, repository: name }, conversation);
    expect(answer.isError, answer.text).toBe(false);
    expect(running.tickets.list()).toMatchObject([{ repository: name, deploys: true, ...constraints }]);
  });

  it("excludes revoked machines and reports an empty installation", async () => {
    const { running } = await start([]);
    running.machines.add({ name: "pc", accessClientId: "pc.access" });
    running.machines.revoke("pc");
    const answer = await callBrainTool(running, "open_task_ticket", deploymentRequest);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("deployment targets: pc.");
    expect(answer.text).toContain("This installation's registered machines: none.");
    expect(running.tickets.list()).toEqual([]);
  });

  it.each([
    { failure: "missing", note: "has no .superagent2/deployment.json on its default branch yet" },
    { failure: "unreadable", note: "GitHub could not be read" },
  ])("uses the requested platform when the manifest is $failure", async ({ failure, note }) => {
    const { running } = await start([machine("local")]);
    if (failure === "missing") forge.tree(repository, "head1", ["src/app.ts"]);
    else forge.failing = /\/contents\/\.superagent2\/deployment\.json/;
    const answer = await callBrainTool(running, "open_task_ticket", { ...deploymentRequest, platform: "macos" });
    expect(answer.isError, answer.text).toBe(false);
    expect(answer.text).toContain(note);
    expect(running.tickets.list()).toMatchObject([{ requiredMachine: null, deploys: true, commitRef: null, platform: "macos" }]);
  });
});

describe("building the local installation", () => {
  const previous = "a".repeat(40);
  const target = "merge-of-local-update";
  const installation = (commit: string, restart: (commit: string) => void): LocalInstallation => ({
    repository, checkout: dataDir, commit, restart,
  });

  async function localTick(running: Hub): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await running.taskTickets.idle();
  }

  function notices(running: Hub, conversation: string): string {
    return JSON.stringify(running.database.connection.prepare("SELECT body FROM conversation_entries WHERE conversation_id = ? AND kind = 'notice' ORDER BY seq").all(conversation));
  }

  it.each(["finishes", "keeps running", "is held"])("handles a hub command that %s during a local update", async (scenario) => {
    const restarted: string[] = [];
    const end = Promise.withResolvers<{ exitCode: number; signal: null }>();
    const finish = () => end.resolve({ exitCode: 0, signal: null });
    const { running, runners, conversation } = await start([machine("local")], installation(previous, (commit) => restarted.push(commit)), {
      targets: [{ name: "hub", run: () => ({ ended: end.promise, stop: async () => finish() }) }],
      gate: (_, control) => {
        if (scenario !== "is held") return { kind: "allow" };
        control.hold("Waiting for approval");
        return new Promise(() => undefined);
      },
    });
    running.taskTickets.ready();
    const opened = await callBrainTool(running, "open_task_ticket", deploymentRequest, conversation);
    expect(opened.isError, opened.text).toBe(false);
    const build = running.tickets.list()[0]!;
    await stated(running, [build]);
    const card = (await cards(running))[0]!;
    expect((await ownerPost(running, chainStartPath, { chains: [{ ticket: build.id, fingerprint: card.fingerprint }] })).status).toBe(202);
    const { id } = running.commands.start({ target: "hub", command: "check" });
    await waitForState(running.commands, id, scenario === "is held" ? "held" : "running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const local = runners.get("local")!;
      event(local.link, build.id, 1, { kind: "delivered", commit: target, text: null, files: [], report: build.summary });
      await localTick(running);
      if (scenario !== "is held") {
        expect(restarted).toEqual([]);
        if (scenario === "finishes") {
          finish();
          await running.commands.finished(id);
        } else {
          await vi.advanceTimersByTimeAsync(120_000);
        }
        await localTick(running);
      }
      expect(restarted).toEqual([target]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["target", "previous"])("requests one restart after active work drains and checks the %s commit after boot", async (boot) => {
    const restarted: string[] = [];
    const restart = (commit: string) => { restarted.push(commit); };
    const { running, runners, conversation } = await start([machine("local")], installation(previous, restart));
    running.taskTickets.ready();
    const first = chain(running, conversation, 21);
    const request = { ...deploymentRequest, title: { en: "Build the local edition", zh: "构建本地版" }, after: [first.code] };
    const opened = await callBrainTool(running, "open_task_ticket", request, conversation);
    expect(opened.isError, opened.text).toBe(false);
    expect(opened.text).toContain(`currently runs ${previous}`);
    const repeat = await callBrainTool(running, "open_task_ticket", request, conversation);
    expect(repeat.isError, repeat.text).toBe(false);
    const builds = running.tickets.list().filter((ticket) => ticket.form === "task");
    expect(builds).toMatchObject([{ requiredMachine: "local", commitRef: "merged", deploys: true, waitsFor: [first.id] }]);
    const build = builds[0]!;
    const follow = await callBrainTool(running, "open_task_ticket", {
      ...deploymentRequest, title: { en: "Check the local edition", zh: "检查本地版" }, deploy: false, after: [build.code],
    }, conversation);
    expect(follow.isError, follow.text).toBe(false);
    const dependent = running.tickets.list().find((ticket) => ticket.form === "task" && ticket.id !== build.id)!;
    await stated(running, [first, build, dependent]);
    const card = (await cards(running)).find((entry) => entry.ticket.id === first.id);
    expect((await ownerPost(running, chainStartPath, { chains: [{ ticket: first.id, fingerprint: card?.fingerprint }] })).status).toBe(202);
    await merge(running, runners, first, 75, "local-update");
    const local = runners.get("local")!;
    expect(tasksSent(local.sent, build.id)).toMatchObject([{
      task: { deploys: true, localBuild: true, checkout: { commit: target, ref: null } },
    }]);
    local.link.receive({ type: "report", machine: { ...machine("local"), slots: { total: 2, free: 1 } } });
    event(local.link, build.id, 1, { kind: "delivered", commit: target, text: null, files: [], report: { en: "Built", zh: "已构建" } });
    await localTick(running);
    expect(restarted).toEqual([]);
    expect(current(running, first.id).deployedAt).toBeNull();
    expect(notices(running, conversation)).toContain("等当前工作完成");
    local.link.receive({ type: "report", machine: machine("local") });
    await localTick(running);
    expect(restarted).toEqual([target]);
    expect(current(running, build.id)).toMatchObject({ state: "delivered", deployedAt: null });
    expect(current(running, dependent.id).state).toBe("waiting");
    expect(notices(running, conversation)).toContain("本地版正在重启");
    await running.close();

    const rebooted = (await start([machine("local")], installation(boot === "target" ? target : previous, restart))).running;
    rebooted.taskTickets.ready();
    await localTick(rebooted);
    await rebooted.chains.idle();
    expect(restarted).toEqual([target]);
    if (boot === "target") {
      expect(current(rebooted, first.id).deployedAt).not.toBeNull();
      expect(current(rebooted, build.id).deployedAt).not.toBeNull();
      expect(current(rebooted, dependent.id).state).toBe("working");
      expect(notices(rebooted, conversation)).toContain(`本地版正在运行 ${target}`);
    } else {
      expect(current(rebooted, first.id).deployedAt).toBeNull();
      expect(current(rebooted, build.id).deployedAt).toBeNull();
      expect(current(rebooted, dependent.id).state).toBe("waiting");
      expect(notices(rebooted, conversation)).toContain("更新失败，本地版当前运行");
    }
  });
});
