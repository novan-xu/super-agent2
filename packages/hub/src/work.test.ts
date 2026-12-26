import { ticketReference } from "@super-agent2/protocol";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filePartBytes, type RunnerWorkEvent, type StoredWorkEvent, type Ticket, type WorkEvent } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Delivery } from "./conversations.js";
import { type HubDatabase, openDatabase } from "./database.js";
import { createTicketFiles, type StoredFile, type TicketFiles } from "./files.js";
import { TestClock } from "./testing/access.js";
import { testCredentials } from "./testing/commands.js";
import { FakeRunners } from "./testing/runners.js";
import { createTicketService, type TicketService } from "./tickets.js";
import { createWorkService, runWorkstream, type WorkService, workstreamsConflict } from "./work.js";
import { createContributorWaves } from "./contributor.js";

const repository = "novan-xu/super-agent-sandbox";

let dataDir: string;
let clock: TestClock;
let database: HubDatabase;
let tickets: TicketService;
let runners: FakeRunners;
let work: WorkService;
let told: { readonly ticket: number; readonly notice: string; readonly prompt: string }[];
let delivered: Delivery[];
let files: TicketFiles;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-work-"));
  clock = new TestClock();
  database = openDatabase({ dataDir, clock });
  files = createTicketFiles(database);
  runners = new FakeRunners();
  told = [];
  delivered = [];
  let bound: WorkService | undefined;
  tickets = createTicketService({
    database,
    clock,
    work: { begin: (ticket) => bound?.begin(ticket), stop: (ticket) => bound?.stop(ticket), reassign: (ticket) => bound?.reassign(ticket) },
  });
  work = createWorkService({
    database,
    clock,
    tickets,
    runners,
    credentials: testCredentials,
    tell: (ticket, notice, prompt) => told.push({ ticket, notice, prompt }),
    deliver: (delivery) => delivered.push(delivery),
    branchSuffix: () => "beef",
  });
  bound = work;
});

afterEach(() => {
  work.close();
  database.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function working(issues: readonly number[] = [21], machine = "pc", engine: "codex" | "claude" | "dsh" = "codex", service: TicketService = tickets): Ticket {
  const title = { en: "Add a greeting", zh: "加一句问候" };
  const summary = { en: "Print hello", zh: "打印问候" };
  const opened = service.open({
    repository,
    issues: issues.map((number) => ({ repository, number, url: `https://github.com/${repository}/issues/${number}`, title: { en: `Issue ${number}`, zh: `问题 ${number}` }, summary })),
    title,
    summary,
    kind: "feature",
    conversation: "c-1",
  });
  service.change((writes) => {
    writes.choose(opened.id, { machine, engine, model: "gpt-6-luna", effort: "low", by: { machine: "default", engine: "default", model: "default", effort: "default" } });
    writes.move(opened.id, "working");
  });
  const ticket = service.get(opened.id);
  if (ticket === undefined) {
    throw new Error("ticket missing");
  }
  return ticket;
}

async function read(file: StoredFile | undefined): Promise<Buffer> {
  if (file === undefined) {
    throw new Error("no such file");
  }
  const chunks: Buffer[] = [];
  for await (const chunk of file.open()) {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

function part(machine: string, ticket: number, attempt: number, name: string, offset: number, data: Buffer | null, problem: string | null = null): void {
  runners.link?.part(machine, { type: "work.file.part", ticket, attempt, name, offset, data: data === null ? null : data.toString("base64"), problem });
}

function emit(machine: string, ticket: number, attempt: number, seq: number, event: WorkEvent): void {
  const message: RunnerWorkEvent = { type: "work.event", ticket, attempt, seq, at: clock.now(), event };
  runners.link?.event(machine, message);
}

function current(id: number): Ticket {
  const ticket = tickets.get(id);
  if (ticket === undefined) {
    throw new Error("ticket missing");
  }
  return ticket;
}

describe("silent workers", () => {
  const minute = 60_000;
  let tick: () => void;

  function startMonitor(): void {
    work.close();
    work = createWorkService({
      database, clock, tickets, runners, credentials: testCredentials, branchSuffix: () => "beef",
      tell: (ticket, notice, prompt) => told.push({ ticket, notice, prompt }),
      ticker: (run) => {
        tick = run;
        return () => undefined;
      },
    });
    work.resume();
  }

  function advance(minutes: number): void {
    clock.advance(minutes * minute);
    tick();
  }

  beforeEach(() => {
    startMonitor();
    runners.connect("pc", 2);
  });

  it("tells the brain at the threshold and each doubling, and starts over after any new event", () => {
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "phase", phase: "started", detail: "Started" });
    emit("pc", ticket.id, 1, 2, { kind: "text", block: "b", delta: `${"old ".repeat(7_000)}Reading the issue.` });
    emit("pc", ticket.id, 1, 3, { kind: "tool.started", call: "build", name: "shell", input: `pnpm build ${"a".repeat(30_000)}` });
    emit("pc", ticket.id, 1, 4, { kind: "tool.output", call: "build", delta: "Building" });
    const before = current(ticket.id);
    advance(19);
    expect(told).toEqual([]);
    advance(1);
    tick();
    expect(told).toHaveLength(1);
    expect(told[0]?.ticket).toBe(ticket.id);
    expect(told[0]?.prompt).toContain(`[hub] The worker of ticket ${ticketReference(ticket)} (Add a greeting) on pc with codex gpt-6-luna has been silent for 20 minutes.`);
    expect(told[0]?.prompt).toContain('Last worker event: tool.output (shell, input "pnpm build');
    expect(told[0]?.prompt).toContain("characters omitted");
    expect(told[0]?.prompt).toContain('Reading the issue."');
    expect(told[0]?.prompt).not.toContain("old ".repeat(7_000));
    advance(19);
    expect(told).toHaveLength(1);
    advance(1);
    expect(told).toHaveLength(2);
    expect(told.at(-1)?.prompt).toContain("40 minutes");
    advance(40);
    expect(told).toHaveLength(3);
    expect(told.at(-1)?.prompt).toContain("1 hour 20 minutes");
    expect(current(ticket.id)).toEqual(before);
    expect(tickets.rounds(ticket.id)).toEqual([]);
    expect(runners.of("work.stop")).toEqual([]);

    emit("pc", ticket.id, 1, 5, { kind: "session", session: "thread-a" });
    advance(19);
    emit("pc", ticket.id, 1, 5, { kind: "session", session: "thread-a" });
    expect(told).toHaveLength(3);
    advance(1);
    expect(told).toHaveLength(4);
    expect(told.at(-1)?.prompt).toContain("20 minutes");
    expect(told.at(-1)?.prompt).toContain("Last worker event: session.");
  });

  it("checks preparing and running workers and skips finished workers", () => {
    const preparing = working();
    const running = writing();
    work.begin(preparing);
    work.begin(running);
    emit("pc", running.id, 1, 1, { kind: "phase", phase: "started", detail: "Started" });
    advance(20);
    expect(told.find((item) => item.ticket === preparing.id)?.prompt).toContain("still preparing");
    expect(told).toHaveLength(2);
    expect(runners.of("work.stop")).toEqual([]);
    emit("pc", running.id, 1, 2, { ...deliveredEvent, files: [] });
    advance(80);
    expect(current(running.id).work?.state).toBe("finished");
    expect(told.filter(({ prompt, ticket }) => ticket === running.id && prompt.includes("has been silent")).map(({ ticket }) => ticket)).toEqual([running.id]);
  });

  it("keeps a later attempt on its offline machine and warns once after the wait", () => {
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "finished", pullRequest: 5, url: "u", report: ticket.title });
    runners.drop("pc");
    runners.connect("mac", 2);
    const seen = clock.now();
    database.connection.prepare("INSERT INTO machines (name, token_hash, access_client_id, created_at, last_seen_at) VALUES ('pc', 'hash', 'client', ?, ?)").run(seen, seen);
    expect(work.again(ticket.id, "Fix the check").ok).toBe(true);
    expect(current(ticket.id).work).toMatchObject({ state: "queued", attempt: 2, machine: "pc", reason: "Waiting for pc, offline since " + new Date(seen).toISOString() + "." });
    advance(19);
    expect(told).toHaveLength(0);
    advance(1);
    expect(told).toMatchObject([{ ticket: ticket.id, prompt: expect.stringContaining("queued for the machine pc") }]);
    advance(40);
    expect(told).toHaveLength(1);
    runners.connect("pc", 2);
    expect(current(ticket.id).work).toMatchObject({ state: "preparing", machine: "pc", reason: null });
  });

  it("measures from the machine reconnect after a hub restart", () => {
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "phase", phase: "started", detail: "Started" });
    const activity = clock.now();
    advance(20);
    expect(told).toHaveLength(1);

    runners.drop("pc");
    advance(40);
    expect(told).toHaveLength(1);
    database.connection.prepare("UPDATE ticket_work_events SET received_at = NULL WHERE ticket_id = ?").run(ticket.id);
    startMonitor();
    expect(work.lastActivity(ticket.id)).toBe(activity);
    advance(20);
    expect(told).toHaveLength(1);
    runners.connect("pc", 2, [{ ticket: ticket.id, attempt: 1, last: 1, live: true, ended: false }]);
    advance(19);
    expect(told).toHaveLength(1);
    advance(1);
    expect(told).toHaveLength(2);
    expect(told.at(-1)?.prompt).toContain("20 minutes");
    expect(work.lastActivity(ticket.id)).toBe(activity);
  });
});

describe("work for a started ticket", () => {
  it("sends configured extra MCP servers with a code assignment", () => {
    work.close();
    const extraMcp = [{ name: "Agent_wring", url: "http://mini/mcp", token: "example-secret" }];
    work = createWorkService({ database, clock, tickets, runners, credentials: testCredentials, extraMcp });
    const ticket = working();
    work.begin(ticket);
    runners.connect("pc", 2);
    expect(runners.of("work.start", "pc")[0]?.task.extraMcp).toEqual(extraMcp);
  });
  it("gives a contributor ticket a provisional branch, records the branch it hands back, and puts the next ticket on the open wave", () => {
    work.close();
    const waves = createContributorWaves(database, clock);
    work = createWorkService({ database, clock, tickets, runners, credentials: testCredentials, branchSuffix: () => "beef", contributor: (name) => name === repository, waves });
    const first = working([21]);
    work.begin(first);
    runners.connect("pc", 2);
    expect(runners.of("work.start", "pc")[0]?.task).toMatchObject({ branch: "sa2/aa-2026-11-17-beef", contributor: { pullRequest: null } });
    emit("pc", first.id, 1, 1, { kind: "finished", pullRequest: 77, url: `https://github.com/${repository}/pull/77`, report: { en: "Done", zh: "完成了" }, branch: "feat/greeting" });
    expect(current(first.id)).toMatchObject({ state: "verifying", branch: "feat/greeting", pullRequest: 77 });
    waves.join(repository, "feat/greeting", 77, first.id);
    tickets.move(first.id, "delivered");
    const second = working([22]);
    work.begin(second);
    expect(current(second.id).branch).toBe("feat/greeting");
    expect(runners.of("work.start", "pc").at(-1)?.task).toMatchObject({ ticket: second.id, branch: "feat/greeting", contributor: { pullRequest: 77 } });
  });

  it("queues the first attempt, starts it on the chosen machine with the owner's token, and begins only once", () => {
    const ticket = working([21, 22]);
    work.begin(ticket);
    expect(current(ticket.id)).toMatchObject({ branch: "sa2/aa-2026-11-17-beef", work: { attempt: 1, state: "queued", machine: "pc" } });
    expect(runners.sent).toEqual([]);
    runners.connect("pc", 2);
    const [start] = runners.of("work.start", "pc");
    expect(start?.task).toMatchObject({
      ticket: ticket.id,
      attempt: 1,
      repository,
      account: "novan-xu",
      branch: "sa2/aa-2026-11-17-beef",
      issues: [
        { number: 21, title: "Issue 21" },
        { number: 22, title: "Issue 22" },
      ],
      engine: "codex",
      model: "gpt-6-luna",
      effort: "low",
      session: null,
      note: null,
    });
    expect(Object.keys(start?.task.environment ?? {}).sort()).toEqual(["GH_TOKEN", "GITHUB_TOKEN"]);
    expect(current(ticket.id).work?.state).toBe("preparing");
    work.begin(current(ticket.id));
    work.begin(current(ticket.id));
    expect(runners.of("work.start")).toHaveLength(1);
    expect(current(ticket.id).work?.attempt).toBe(1);
  });

  it("keeps code workers exclusive on the phone and releases it when work ends", () => {
    runners.connect("pc", 2);
    const report = runners.report("pc")!;
    vi.spyOn(runners, "report").mockReturnValue({ ...report, phones: [{ serial: "abc", state: "device", model: null }] });
    const first = working([21]);
    const second = working([22]);
    for (const ticket of [first, second]) {
      tickets.change((writes) => writes.requirements(ticket.id, { phone: true }));
      work.begin(current(ticket.id));
    }
    expect(runners.of("work.start")).toMatchObject([{ task: { ticket: first.id, phoneSerial: "abc" } }]);
    expect(current(second.id).work).toMatchObject({ state: "queued", reason: `The phone is in use by ticket ${ticketReference(first)}` });
    emit("pc", first.id, 1, 1, { kind: "failed", failure: "program", reason: "boom" });
    expect(current(second.id).work).toMatchObject({ state: "preparing", phoneSerial: "abc" });
  });

  it.each(["abc", "other"])("checks the serial %s before ignoring an unreachable phone claim", (serial) => {
    runners.connect("pc", 2);
    const report = runners.report("pc")!;
    vi.spyOn(runners, "report").mockImplementation((machine) => ({ ...report, phones: [{ serial: machine === "pc" ? "abc" : serial, state: "device", model: null }] }));
    const first = working([21]);
    tickets.change((writes) => writes.requirements(first.id, { phone: true }));
    work.begin(current(first.id));
    runners.drop("pc");
    runners.connect("mac", 2);
    const second = working([22], "mac");
    tickets.change((writes) => writes.requirements(second.id, { phone: true }));
    work.begin(current(second.id));
    expect(current(second.id).work?.state).toBe(serial === "abc" ? "preparing" : "queued");
  });

  it("waits for a free slot on a full machine", () => {
    runners.connect("pc", 1);
    const first = working([21]);
    const second = working([22]);
    work.begin(first);
    work.begin(second);
    expect(runners.of("work.start").map((message) => message.task.ticket)).toEqual([first.id]);
    expect(current(second.id).work?.state).toBe("queued");
    emit("pc", first.id, 1, 1, { kind: "failed", failure: "program", reason: "boom" });
    expect(runners.of("work.start").map((message) => message.task.ticket)).toEqual([first.id, second.id]);
  });

  it("stores the worker's output in order, records what ran, the pull request and the report, and moves to verifying", () => {
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    const seen: StoredWorkEvent[] = [];
    work.subscribe((event) => seen.push(event));
    emit("pc", ticket.id, 1, 1, { kind: "phase", phase: "preparing", detail: "Preparing" });
    emit("pc", ticket.id, 1, 2, { kind: "phase", phase: "started", detail: "Started" });
    emit("pc", ticket.id, 1, 3, { kind: "session", session: "thread-1" });
    emit("pc", ticket.id, 1, 3, { kind: "session", session: "thread-duplicate" });
    emit("pc", ticket.id, 1, 5, { kind: "text", block: "b", delta: "skipped ahead" });
    expect(runners.of("work.sync")).toEqual([{ type: "work.sync", ticket: ticket.id, attempt: 1, after: 3 }]);
    emit("pc", ticket.id, 1, 4, { kind: "ran", model: "gpt-6-luna", effort: "low" });
    emit("pc", ticket.id, 1, 5, { kind: "text", block: "b", delta: "done" });
    expect(current(ticket.id)).toMatchObject({ state: "working", work: { state: "running", session: "thread-1", last: 5 }, ran: { machine: "pc", engine: "codex", model: "gpt-6-luna", effort: "low" } });
    emit("pc", ticket.id, 1, 6, { kind: "finished", pullRequest: 77, url: `https://github.com/${repository}/pull/77`, report: { en: "Done", zh: "完成了" } });
    expect(current(ticket.id)).toMatchObject({ state: "verifying", pullRequest: 77, report: { en: "Done", zh: "完成了" }, work: { state: "finished" } });
    expect(work.events(ticket.id).map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(seen.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(work.events(ticket.id, seen[2]?.id ?? 0).map((event) => event.seq)).toEqual([4, 5, 6]);
    expect(told).toEqual([]);
  });

  it("records a worker that ends without a pull request and tells the brain with its output", () => {
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "text", block: "b", delta: "I could not find the file" });
    emit("pc", ticket.id, 1, 2, { kind: "failed", failure: "no-pull-request", reason: "You have not handed back" });
    expect(current(ticket.id)).toMatchObject({ state: "working", work: { state: "failed", failure: "no-pull-request", reason: "You have not handed back" } });
    expect(told).toHaveLength(1);
    expect(told[0]?.ticket).toBe(ticket.id);
    expect(told[0]?.prompt).toContain("ended without a pull request");
    expect(told[0]?.prompt).toContain("I could not find the file");
    expect(work.output(ticket.id)).toContain("I could not find the file");
  });

  it("refuses to start without a token and tells the brain", () => {
    work.close();
    work = createWorkService({
      database,
      clock,
      tickets,
      runners,
      credentials: () => ({ ok: false, reason: "GITHUB_TOKEN_NOVAN_XU is not set" }),
      tell: (ticket, notice, prompt) => told.push({ ticket, notice, prompt }),
    });
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    expect(current(ticket.id).work).toMatchObject({ state: "failed", failure: "prepare", reason: "GITHUB_TOKEN_NOVAN_XU is not set" });
    expect(runners.of("work.start")).toEqual([]);
    expect(told[0]?.prompt).toContain("could not prepare");
  });

  it("passes a message to the running worker, keeps it while the machine is away, and refuses when nothing runs", () => {
    const ticket = working();
    expect(work.message(ticket.id, "hello", "owner")).toEqual({ ok: false, reason: `Ticket ${ticketReference(ticket)} has no running worker` });
    runners.connect("pc", 2);
    work.begin(ticket);
    const sent = work.message(ticket.id, "Also update the README", "brain");
    expect(sent.ok).toBe(true);
    expect(runners.of("work.message")).toEqual([{ type: "work.message", ticket: ticket.id, attempt: 1, id: sent.ok ? sent.id : "", from: "brain", text: "Also update the README" }]);
    runners.drop("pc");
    expect(work.message(ticket.id, "again", "owner")).toMatchObject({ ok: true, delivered: false });
  });

  it("stops the worker and removes its worktree when the ticket stops, or once it merges", () => {
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    tickets.stop(ticket.id, { en: "Not needed", zh: "不需要了" });
    expect(current(ticket.id).work).toMatchObject({ state: "stopped", reason: "Not needed" });
    expect(runners.of("work.stop")).toEqual([{ type: "work.stop", ticket: ticket.id, save: false, remove: true, reportCleanup: true }]);
    const merged = working([30]);
    work.begin(merged);
    emit("pc", merged.id, 1, 1, { kind: "finished", pullRequest: 5, url: "u", report: { en: "Done", zh: "完成" } });
    expect(runners.of("work.stop").filter((message) => message.ticket === merged.id)).toEqual([]);
    tickets.move(merged.id, "merged");
    expect(runners.of("work.stop").filter((message) => message.ticket === merged.id)).toEqual([{ type: "work.stop", ticket: merged.id, save: false, remove: true, reportCleanup: true }]);
  });
});

describe("work across restarts and lost connections", () => {
  it("marks a worker unreachable while its machine is away, then catches up when it is back", () => {
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "phase", phase: "started", detail: "Started" });
    clock.advance(1000);
    runners.drop("pc");
    expect(current(ticket.id).work).toMatchObject({ state: "running", unreachableSince: clock.now() });
    runners.connect("pc", 2, [{ ticket: ticket.id, attempt: 1, last: 7, live: true, ended: false }]);
    expect(current(ticket.id).work?.unreachableSince).toBeNull();
    expect(runners.of("work.sync").at(-1)).toEqual({ type: "work.sync", ticket: ticket.id, attempt: 1, after: 1 });
    expect(runners.of("work.start")).toHaveLength(1);
  });

  it("resumes the same session when the runner came back without its worker running", () => {
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "phase", phase: "started", detail: "Started" });
    emit("pc", ticket.id, 1, 2, { kind: "session", session: "thread-9" });
    runners.drop("pc");
    runners.connect("pc", 2, [{ ticket: ticket.id, attempt: 1, last: 4, live: false, ended: false }]);
    const starts = runners.of("work.start");
    expect(starts).toHaveLength(2);
    expect(starts[1]?.task).toMatchObject({ attempt: 1, session: "thread-9", note: null });
  });

  it("tells the ticket its worker was lost when the runner comes back without it", () => {
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "phase", phase: "started", detail: "Started" });
    runners.drop("pc");
    runners.connect("pc", 2, []);
    expect(current(ticket.id).work).toMatchObject({ state: "failed", failure: "lost" });
    expect(told[0]?.prompt).toContain("was lost");
  });

  it("sends the start again when the runner never received it", () => {
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    runners.drop("pc");
    runners.connect("pc", 2, []);
    expect(runners.of("work.start")).toHaveLength(2);
    expect(current(ticket.id).work?.state).toBe("preparing");
  });

  it("has a runner drop work for a ticket that has ended while it was away", () => {
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    runners.drop("pc");
    tickets.stop(ticket.id, { en: "Not needed", zh: "不需要了" });
    expect(runners.of("work.stop")).toEqual([]);
    runners.connect("pc", 2, [{ ticket: ticket.id, attempt: 1, last: 3, live: true, ended: false }]);
    expect(runners.of("work.stop")).toEqual([{ type: "work.stop", ticket: ticket.id, save: false, remove: true, reportCleanup: true }]);
  });

  it("marks every running worker unreachable when the hub starts, until its runner says hello", () => {
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "phase", phase: "started", detail: "Started" });
    work.resume();
    expect(current(ticket.id).work?.unreachableSince).toBe(clock.now());
  });
});

describe("reassigning and trying again", () => {
  it("restarts on the same machine in a new attempt that continues the work", () => {
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "session", session: "thread-1" });
    tickets.change((writes) => writes.choose(ticket.id, { machine: "pc", engine: "codex", model: "gpt-6.1-sol", effort: "high", by: { machine: "owner", engine: "owner", model: "owner", effort: "owner" } }));
    work.reassign(current(ticket.id));
    const starts = runners.of("work.start");
    expect(starts).toHaveLength(2);
    expect(starts[1]?.task).toMatchObject({ attempt: 2, model: "gpt-6.1-sol", effort: "high", session: "thread-1", branch: "sa2/aa-2026-11-17-beef" });
    expect(starts[1]?.task.note).toContain("reassigned");
    expect(current(ticket.id).work).toMatchObject({ attempt: 2, state: "preparing" });
  });

  it("moves to another machine only after the first has saved its work", () => {
    runners.connect("pc", 2);
    runners.connect("mac", 2);
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "session", session: "thread-1" });
    tickets.change((writes) => writes.choose(ticket.id, { machine: "mac", engine: "claude", model: "claude-opus-5-5", effort: "high", by: { machine: "owner", engine: "owner", model: "owner", effort: "owner" } }));
    work.reassign(current(ticket.id));
    expect(runners.of("work.stop", "pc")).toEqual([{ type: "work.stop", ticket: ticket.id, save: true, remove: true, reportCleanup: true }]);
    expect(runners.of("work.start", "mac")).toEqual([]);
    emit("pc", ticket.id, 1, 2, { kind: "stopped", saved: true, detail: "Pushed the branch" });
    const [start] = runners.of("work.start", "mac");
    expect(start?.task).toMatchObject({ attempt: 2, engine: "claude", session: null, branch: "sa2/aa-2026-11-17-beef" });
    expect(start?.task.note).toContain("moved this ticket here from pc");
  });

  it("starts again on the same branch after a pull request, resuming the session, for the rounds to come", () => {
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "session", session: "thread-1" });
    emit("pc", ticket.id, 1, 2, { kind: "finished", pullRequest: 5, url: "u", report: { en: "Done", zh: "完成" } });
    expect(current(ticket.id).state).toBe("verifying");
    const outcome = work.again(ticket.id, "The pipeline failed in the lint step; fix it and push.");
    expect(outcome.ok).toBe(true);
    expect(current(ticket.id)).toMatchObject({ state: "working", work: { attempt: 2 } });
    expect(runners.of("work.start")[1]?.task).toMatchObject({ attempt: 2, session: "thread-1", note: "The pipeline failed in the lint step; fix it and push." });
    expect(work.again(ticket.id, "again")).toEqual({ ok: false, reason: `Ticket ${ticketReference(ticket)} already has a worker` });
  });
});

const byDefault = { machine: "default", engine: "default", model: "default", effort: "default" } as const;

function writing(engine: "antigravity" | "codex" = "antigravity", machine = "pc"): Ticket {
  const opened = tickets.open({
    repository: null,
    issues: [],
    title: { en: "Translate a notice", zh: "翻译一则通知" },
    summary: { en: "Translate the notice into English", zh: "把通知译成英文" },
    kind: "writing",
    conversation: "c-1",
    task: {
      task: "Translate input/notice.txt into English.",
      materials: [
        { name: "notice.txt", source: "pasted by the owner in the conversation", text: "你好，世界。" },
        { name: "glossary", source: "https://example.com/glossary", text: null },
      ],
    },
  });
  tickets.change((writes) => {
    writes.choose(opened.id, { machine, engine, model: "gemini-3.8-flash", effort: "high", by: byDefault });
    writes.move(opened.id, "working");
  });
  return current(opened.id);
}

const deliveredEvent = {
  kind: "delivered",
  text: "Hello, world.\n",
  files: [{ name: "notes.pdf", size: 4, mediaType: "application/pdf" }],
  report: { en: "Translated the notice", zh: "翻译了通知" },
} satisfies WorkEvent;

describe("work for a task ticket", () => {
  it("waits for Pen capability and sends the requirement with the task", () => {
    runners.connect("pc", 2);
    const title = { en: "Draw", zh: "画图" };
    const ticket = tickets.open({ repository: null, issues: [], title, summary: title, kind: "operation", conversation: "c-1",
      form: "task", task: { task: "Edit layout.pen.", materials: [] } });
    tickets.change((writes) => {
      writes.choose(ticket.id, { machine: "pc", engine: "codex", model: "gpt-6-luna", effort: "low", by: byDefault });
      writes.move(ticket.id, "working");
    });
    work.begin(current(ticket.id));
    expect(runners.of("work.task")).toHaveLength(0);
    const report = runners.report("pc")!;
    vi.spyOn(runners, "report").mockReturnValue({ ...report, pen: true });
    runners.connect("pc", 2);
    expect(runners.of("work.task")).toMatchObject([{ task: { ticket: ticket.id, pen: true } }]);
  });

  it("starts the worker with the task and material, with no repository, branch or token", () => {
    runners.connect("pc", 2);
    const ticket = writing();
    work.begin(ticket);
    expect(runners.of("work.start")).toEqual([]);
    expect(runners.of("work.task")).toEqual([
      {
        type: "work.task",
        task: {
          ticket: ticket.id,
          ticketReference: "AA-2026-11-17",
          attempt: 1,
          title: "Translate a notice",
          task: "Translate input/notice.txt into English.",
          materials: [
            { name: "notice.txt", source: "pasted by the owner in the conversation", text: "你好，世界。" },
            { name: "glossary", source: "https://example.com/glossary", text: null },
          ],
          checkout: null,
          deploys: false,
          engine: "antigravity",
          model: "gemini-3.8-flash",
          effort: "high",
          session: null,
          note: null,
          takeover: false,
          environment: {},
        },
      },
    ]);
    expect(current(ticket.id)).toMatchObject({ branch: null, repository: null, pullRequest: null, work: { attempt: 1, state: "preparing", engine: "antigravity" } });
    work.begin(current(ticket.id));
    expect(runners.of("work.task")).toHaveLength(1);
  });

  it("fetches the files from the runner, then delivers the text and files into the conversation, and becomes delivered with no pull request", async () => {
    runners.connect("pc", 2);
    const ticket = writing();
    work.begin(ticket);
    const seen: StoredWorkEvent[] = [];
    work.subscribe((event) => seen.push(event));
    emit("pc", ticket.id, 1, 1, { kind: "phase", phase: "started", detail: "Started" });
    emit("pc", ticket.id, 1, 2, deliveredEvent);
    expect(current(ticket.id)).toMatchObject({ state: "working", work: { state: "running" } });
    expect(runners.of("work.file")).toEqual([{ type: "work.file", ticket: ticket.id, attempt: 1, name: "notes.pdf", offset: 0, length: 4 }]);
    runners.link?.part("pc", { type: "work.file.part", ticket: ticket.id, attempt: 1, name: "notes.pdf", offset: 0, data: Buffer.from([1, 2, 3, 4]).toString("base64"), problem: null });
    expect(current(ticket.id)).toMatchObject({
      state: "delivered",
      pullRequest: null,
      branch: null,
      report: { en: "Translated the notice", zh: "翻译了通知" },
      work: { state: "finished" },
    });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({
      ticket: ticket.id,
      title: { en: "Translate a notice", zh: "翻译一则通知" },
      text: "Hello, world.\n",
      files: [{ name: "notes.pdf", size: 4 }],
    });
    expect(delivered[0]?.prompt).toContain("Hello, world.");
    expect(delivered[0]?.prompt).toContain("Nothing was verified");
    expect(files.list(ticket.id)).toEqual([{ name: "notes.pdf", size: 4, mediaType: "application/pdf", attempt: 1 }]);
    expect(files.get(ticket.id, "notes.pdf")).toMatchObject({ mediaType: "application/pdf", size: 4 });
    expect(await read(files.get(ticket.id, "notes.pdf"))).toEqual(Buffer.from([1, 2, 3, 4]));
    const stored = work.events(ticket.id).at(-1)?.event;
    expect(stored).toEqual({ kind: "delivered", text: "Hello, world.\n", files: [{ name: "notes.pdf", size: 4, mediaType: "application/pdf" }], report: { en: "Translated the notice", zh: "翻译了通知" } });
    expect(JSON.stringify(seen)).not.toContain(Buffer.from([1, 2, 3, 4]).toString("base64"));
    expect(runners.of("work.stop")).toEqual([{ type: "work.stop", ticket: ticket.id, save: false, remove: true, reportCleanup: true }]);
    expect(told).toEqual([]);
  });

  it("fetches a file larger than one part in parts, and an empty file without asking", async () => {
    runners.connect("pc", 2);
    const ticket = writing();
    work.begin(ticket);
    const big = Buffer.alloc(filePartBytes * 2 + 5, 7);
    big[filePartBytes] = 1;
    emit("pc", ticket.id, 1, 1, {
      kind: "delivered",
      text: null,
      files: [
        { name: "film.mp4", size: big.length, mediaType: "application/octet-stream" },
        { name: "empty.txt", size: 0, mediaType: "text/plain" },
      ],
      report: { en: "Done", zh: "做好了" },
    });
    for (const offset of [0, filePartBytes, filePartBytes * 2]) {
      const asked = runners.of("work.file").at(-1);
      expect(asked).toEqual({ type: "work.file", ticket: ticket.id, attempt: 1, name: "film.mp4", offset, length: Math.min(filePartBytes, big.length - offset) });
      part("pc", ticket.id, 1, "film.mp4", offset, big.subarray(offset, offset + (asked?.length ?? 0)));
    }
    expect(runners.of("work.file")).toHaveLength(3);
    expect(current(ticket.id).state).toBe("delivered");
    expect((await read(files.get(ticket.id, "film.mp4"))).equals(big)).toBe(true);
    expect(await read(files.get(ticket.id, "empty.txt"))).toEqual(Buffer.alloc(0));
    expect(delivered[0]?.files).toEqual([
      { name: "film.mp4", size: big.length },
      { name: "empty.txt", size: 0 },
    ]);
  });

  it("goes on from what it already has when the runner comes back, and ignores a part it did not ask for", () => {
    runners.connect("pc", 2);
    const ticket = writing();
    work.begin(ticket);
    const data = Buffer.alloc(filePartBytes + 3, 2);
    emit("pc", ticket.id, 1, 1, { kind: "delivered", text: "Hi", files: [{ name: "a.bin", size: data.length, mediaType: "application/octet-stream" }], report: { en: "Done", zh: "做好了" } });
    part("pc", ticket.id, 1, "a.bin", 0, data.subarray(0, filePartBytes));
    part("pc", ticket.id, 1, "a.bin", 0, data.subarray(0, 3));
    runners.drop("pc");
    runners.connect("pc", 2, [{ ticket: ticket.id, attempt: 1, last: 1, live: false, ended: true }]);
    expect(runners.of("work.file").at(-1)).toEqual({ type: "work.file", ticket: ticket.id, attempt: 1, name: "a.bin", offset: filePartBytes, length: 3 });
    part("pc", ticket.id, 1, "a.bin", filePartBytes, data.subarray(filePartBytes));
    expect(current(ticket.id).state).toBe("delivered");
    expect(files.list(ticket.id)).toEqual([{ name: "a.bin", size: data.length, mediaType: "application/octet-stream", attempt: 1 }]);
  });

  it("records the attempt as lost when the runner can no longer send a file", () => {
    runners.connect("pc", 2);
    const ticket = writing();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "delivered", text: null, files: [{ name: "a.bin", size: 10, mediaType: "application/octet-stream" }], report: { en: "Done", zh: "做好了" } });
    part("pc", ticket.id, 1, "a.bin", 0, null, "there is no such file");
    expect(current(ticket.id)).toMatchObject({ state: "working", work: { state: "failed", failure: "lost" } });
    expect(told[0]?.prompt).toContain("there is no such file");
    expect(delivered).toEqual([]);
  });

  it("records a failure with its output and tells the brain, and keeps the ticket working", () => {
    runners.connect("pc", 2);
    const ticket = writing();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "text", block: "b", delta: "I could not read the glossary" });
    emit("pc", ticket.id, 1, 2, { kind: "failed", failure: "program", reason: "resource exhausted" });
    expect(current(ticket.id)).toMatchObject({ state: "working", work: { state: "failed", failure: "program", reason: "resource exhausted" } });
    expect(delivered).toEqual([]);
    expect(told).toHaveLength(1);
    expect(told[0]?.prompt).toContain("resource exhausted");
    expect(told[0]?.prompt).toContain("I could not read the glossary");
    expect(told[0]?.prompt).not.toContain("branch");
  });

  it("restarts the same attempt on a runner that came back without it, and lets the owner reassign it to another engine", () => {
    const ticket = writing();
    work.begin(ticket);
    runners.connect("pc", 2);
    emit("pc", ticket.id, 1, 1, { kind: "session", session: "agy-conversation" });
    runners.drop("pc");
    runners.connect("pc", 2, [{ ticket: ticket.id, attempt: 1, last: 1, live: false, ended: false }]);
    expect(runners.of("work.task")).toHaveLength(2);
    expect(runners.of("work.task")[1]?.task).toMatchObject({ attempt: 1, session: "agy-conversation" });
    tickets.change((writes) => writes.choose(ticket.id, { machine: "pc", engine: "codex", model: "gpt-6-luna", effort: "low", by: byDefault }));
    work.reassign(current(ticket.id));
    expect(runners.of("work.task")[2]?.task).toMatchObject({ attempt: 2, engine: "codex", session: null });
  });

  it("refuses to run code work on Antigravity", () => {
    const ticket = working([21], "pc", "dsh");
    tickets.change((writes) => writes.choose(ticket.id, { machine: "pc", engine: "antigravity", model: "gemini-3.8-flash", effort: "high", by: byDefault }));
    expect(() => work.begin(current(ticket.id))).toThrow(/Antigravity never runs a code ticket/);
    expect(runners.sent).toEqual([]);
  });

  it("ignores a delivery for a code ticket", () => {
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, deliveredEvent);
    expect(current(ticket.id).state).toBe("working");
    expect(delivered).toEqual([]);
    expect(files.list(ticket.id)).toEqual([]);
  });
});

interface Replayed {
  readonly arrived: number;
  readonly commits: number;
  readonly rows: unknown[];
  readonly attempts: unknown[];
  readonly tickets: unknown[];
  readonly announced: unknown[];
  readonly ticketStates: Record<number, string[]>;
  readonly sent: unknown[];
  readonly told: unknown[];
}

const burstStart = Date.parse("2026-11-20T21:31:10Z");

function burst(a: number, b: number, c: number): RunnerWorkEvent[] {
  const next = new Map<number, number>();
  const messages: RunnerWorkEvent[] = [];
  const add = (ticket: number, event: WorkEvent, seq = (next.get(ticket) ?? 0) + 1, at: number = burstStart + messages.length) => {
    next.set(ticket, Math.max(next.get(ticket) ?? 0, seq));
    messages.push({ type: "work.event", ticket, attempt: 1, seq, at, event });
  };
  for (const ticket of [a, b, c]) {
    add(ticket, { kind: "phase", phase: "started", detail: "Started" });
  }
  add(a, { kind: "session", session: "thread-a" });
  add(b, { kind: "session", session: "thread-b" });
  add(c, { kind: "tool.started", call: "c-1", name: "shell", input: "pnpm test" });
  for (let index = 0; index < 30; index += 1) {
    add(a, { kind: "text", block: "a", delta: `a${index} ` });
    add(b, { kind: "tool.output", call: "b-1", delta: `b${index}\n` });
    add(c, { kind: "tool.output", call: "c-1", delta: `c${index}\n` });
  }
  add(b, { kind: "text", block: "b", delta: "a duplicate" }, next.get(b));
  const skipped = (next.get(c) ?? 0) + 1;
  add(c, { kind: "text", block: "c", delta: "ahead" }, skipped + 1);
  add(c, { kind: "text", block: "c", delta: "resent" }, skipped);
  add(c, { kind: "text", block: "c", delta: "ahead" }, skipped + 1);
  add(a, { kind: "finished", pullRequest: 77, url: `https://github.com/${repository}/pull/77`, report: { en: "Done", zh: "完成了" } });
  for (let index = 0; index < 10; index += 1) {
    add(b, { kind: "text", block: "b", delta: `after a ${index} ` });
    add(c, { kind: "text", block: "c", delta: `after a ${index} ` });
  }
  add(b, { kind: "failed", failure: "program", reason: "boom" });
  const broken = (next.get(c) ?? 0) + 1;
  add(c, { kind: "text", block: "c", delta: "unstorable" }, broken, "later" as unknown as number);
  add(c, { kind: "text", block: "c", delta: "lost one" }, broken + 1);
  add(c, { kind: "text", block: "c", delta: "lost two" }, broken + 2);
  add(c, { kind: "text", block: "c", delta: "stored again" }, broken);
  add(c, { kind: "text", block: "c", delta: "lost one" }, broken + 1);
  add(c, { kind: "text", block: "c", delta: "lost two" }, broken + 2);
  for (let index = 0; index < 5; index += 1) {
    add(c, { kind: "text", block: "c", delta: ` tail ${index}` });
  }
  return messages;
}

function replay(batched: boolean): Replayed {
  const directory = mkdtempSync(join(tmpdir(), "hub-work-burst-"));
  const replayClock = new TestClock();
  const store = openDatabase({ dataDir: directory, clock: replayClock });
  const fake = new FakeRunners();
  const notices: { readonly ticket: number; readonly notice: string; readonly prompt: string }[] = [];
  const drains: (() => void)[] = [];
  let bound: WorkService | undefined;
  const service = createTicketService({
    database: store,
    clock: replayClock,
    work: { begin: (ticket) => bound?.begin(ticket), stop: (ticket) => bound?.stop(ticket), reassign: (ticket) => bound?.reassign(ticket) },
  });
  const worker = createWorkService({
    database: store,
    clock: replayClock,
    tickets: service,
    runners: fake,
    credentials: testCredentials,
    tell: (ticket, notice, prompt) => notices.push({ ticket, notice, prompt }),
    branchSuffix: () => "beef",
    ...(batched ? { schedule: (drain: () => void) => void drains.push(drain) } : {}),
  });
  bound = worker;
  try {
    fake.connect("pc", 3);
    const [a, b, c] = [21, 22, 23].map((issue) => {
      const ticket = working([issue], "pc", "codex", service);
      worker.begin(ticket);
      return ticket.id;
    });
    if (a === undefined || b === undefined || c === undefined) {
      throw new Error("tickets missing");
    }
    const announced: unknown[] = [];
    worker.subscribe((event) => announced.push({ id: event.id, ticket: event.ticket, seq: event.seq, kind: event.event.kind }));
    const ticketStates: Record<number, string[]> = {};
    service.subscribe((ticket) => {
      const states = (ticketStates[ticket.id] ??= []);
      const state = `${ticket.state}/${ticket.work?.state ?? "none"}`;
      if (states.at(-1) !== state) {
        states.push(state);
      }
    });
    const sentBefore = fake.sent.length;
    const exec = vi.spyOn(store.connection, "exec");
    const messages = burst(a, b, c);
    for (const message of messages) {
      fake.link?.event("pc", message);
    }
    expect(drains).toHaveLength(batched ? 1 : 0);
    expect(store.connection.prepare("SELECT COUNT(*) AS count FROM ticket_work_events").get()).toEqual({ count: batched ? 0 : 128 });
    for (const drain of drains.splice(0)) {
      drain();
    }
    const commits = exec.mock.calls.filter(([sql]) => sql === "COMMIT").length;
    exec.mockRestore();
    return {
      arrived: messages.length,
      commits,
      rows: store.connection.prepare("SELECT id, ticket_id, attempt, seq, at, event FROM ticket_work_events ORDER BY id").all(),
      attempts: store.connection.prepare("SELECT ticket_id, attempt, state, last_seq, session, failure, reason, ended_at FROM ticket_attempts ORDER BY ticket_id, attempt").all(),
      tickets: [a, b, c].map((id) => {
        const ticket = service.get(id);
        return { state: ticket?.state, pullRequest: ticket?.pullRequest, report: ticket?.report, work: ticket?.work };
      }),
      announced,
      ticketStates,
      sent: fake.sent.slice(sentBefore),
      told: notices,
    };
  } finally {
    worker.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("a burst of work events", () => {
  it("is written in a few transactions with the same rows, sequence numbers, announcements and outcomes as one transaction per event", () => {
    const one = replay(false);
    const batched = replay(true);
    expect(one.commits).toBe(one.arrived);
    expect(batched.commits).toBe(5);
    expect({ ...batched, commits: 0 }).toEqual({ ...one, commits: 0 });
  });

  it("finishes and fails tickets in the middle of the burst, asks again after a gap or an unstorable event, and keeps the other tickets' events", () => {
    const batched = replay(true);
    const rows = batched.rows as { readonly ticket_id: number; readonly seq: number }[];
    const seqs = (ticket: number) => rows.filter((row) => row.ticket_id === ticket).map((row) => row.seq);
    expect(seqs(1)).toEqual(Array.from({ length: 33 }, (_, index) => index + 1));
    expect(seqs(2)).toEqual(Array.from({ length: 43 }, (_, index) => index + 1));
    expect(seqs(3)).toEqual(Array.from({ length: 52 }, (_, index) => index + 1));
    expect(batched.attempts).toMatchObject([
      { ticket_id: 1, state: "finished", last_seq: 33, session: "thread-a" },
      { ticket_id: 2, state: "failed", last_seq: 43, session: "thread-b", failure: "program", reason: "boom" },
      { ticket_id: 3, state: "running", last_seq: 52 },
    ]);
    expect(batched.tickets).toMatchObject([{ state: "verifying", pullRequest: 77 }, { state: "working" }, { state: "working" }]);
    expect(batched.ticketStates).toEqual({
      1: ["working/running", "verifying/finished"],
      2: ["working/running", "working/failed"],
      3: ["working/running"],
    });
    expect(batched.sent).toEqual([
      { machine: "pc", message: { type: "work.sync", ticket: 3, attempt: 1, after: 32 } },
      { machine: "pc", message: { type: "work.sync", ticket: 3, attempt: 1, after: 44 } },
      { machine: "pc", message: { type: "work.sync", ticket: 3, attempt: 1, after: 44 } },
    ]);
    expect(batched.told).toHaveLength(1);
    expect(batched.told[0]).toMatchObject({ ticket: 2 });
    expect((batched.told[0] as { readonly prompt: string }).prompt).toContain("after a 9");
  });

  it("writes the queued events before it handles the runner's next hello", () => {
    work.close();
    const drains: (() => void)[] = [];
    work = createWorkService({ database, clock, tickets, runners, credentials: testCredentials, branchSuffix: () => "beef", schedule: (drain) => void drains.push(drain) });
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "phase", phase: "started", detail: "Started" });
    emit("pc", ticket.id, 1, 2, { kind: "text", block: "b", delta: "Reading" });
    expect(work.events(ticket.id)).toEqual([]);
    runners.connect("pc", 2, [{ ticket: ticket.id, attempt: 1, last: 2, live: true, ended: false }]);
    expect(work.events(ticket.id).map((stored) => stored.seq)).toEqual([1, 2]);
    expect(runners.of("work.sync")).toEqual([{ type: "work.sync", ticket: ticket.id, attempt: 1, after: 2 }]);
    for (const drain of drains.splice(0)) {
      drain();
    }
    expect(work.events(ticket.id).map((stored) => stored.seq)).toEqual([1, 2]);
  });
});

describe("work events the hub drops or fails on", () => {
  let lines: string[];
  let drains: (() => void)[];

  const logging = (deferred: boolean, tell?: (ticket: number, notice: string, prompt: string) => void) => {
    work.close();
    lines = [];
    drains = [];
    work = createWorkService({
      database,
      clock,
      tickets,
      runners,
      credentials: testCredentials,
      branchSuffix: () => "beef",
      log: (line) => void lines.push(line),
      ...(deferred ? { schedule: (drain: () => void) => void drains.push(drain) } : {}),
      ...(tell === undefined ? {} : { tell }),
    });
  };

  it("logs an event that failed and was rolled back, with its identifiers and not its content", () => {
    logging(false);
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    emit("pc", ticket.id, 1, 1, { kind: "text", block: "b", delta: "fine" });
    runners.link?.event("pc", { type: "work.event", ticket: ticket.id, attempt: 1, seq: 2, at: "later" as unknown as number, event: { kind: "text", block: "b", delta: "secret output" } });
    expect(work.events(ticket.id).map((stored) => stored.seq)).toEqual([1]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`Work event dropped, it failed and was rolled back (machine pc, ticket ${ticket.id}, attempt 1, seq 2, kind text): `);
    expect(lines[0]).toContain("cannot store TEXT value in INTEGER column");
    expect(lines[0]).not.toContain("secret output");
  });

  it("logs a batch whose transaction failed, with the range of each attempt and the error's first line", () => {
    logging(true);
    runners.connect("pc", 2);
    const first = working([21]);
    const second = working([22]);
    work.begin(first);
    work.begin(second);
    emit("pc", first.id, 1, 1, { kind: "text", block: "b", delta: "one" });
    emit("pc", first.id, 1, 2, { kind: "text", block: "b", delta: "two" });
    emit("pc", second.id, 1, 1, { kind: "text", block: "b", delta: "three" });
    const exec = database.connection.exec.bind(database.connection);
    const failing = vi.spyOn(database.connection, "exec").mockImplementation((sql: string) => {
      if (sql === "COMMIT") {
        throw new Error(`disk I/O error\nsecond line ${"x".repeat(10)}`);
      }
      exec(sql);
    });
    for (const drain of drains.splice(0)) {
      drain();
    }
    failing.mockRestore();
    expect(work.events(first.id)).toEqual([]);
    expect(work.events(second.id)).toEqual([]);
    expect(lines).toEqual([
      `Work events dropped, 3 in a batch whose transaction failed (ticket ${first.id} attempt 1 seq 1-2; ticket ${second.id} attempt 1 seq 1-1): Error: disk I/O error`,
    ]);
  });

  it("logs an after-commit step that failed, and still runs the later events' steps", () => {
    logging(false, () => {
      throw new Error("the brain is away");
    });
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    const seen: number[] = [];
    work.subscribe((stored) => seen.push(stored.seq));
    emit("pc", ticket.id, 1, 1, { kind: "failed", failure: "program", reason: "boom" });
    expect(current(ticket.id).work?.state).toBe("failed");
    expect(seen).toEqual([1]);
    expect(lines).toEqual([`Work event stored, but its after-commit step failed (machine pc, ticket ${ticket.id}, attempt 1, seq 1, kind failed): Error: the brain is away`]);
  });

  it("logs once how many events were still queued when the work service closed", () => {
    logging(true);
    runners.connect("pc", 2);
    const ticket = working();
    work.begin(ticket);
    for (const seq of [1, 2, 3]) {
      emit("pc", ticket.id, 1, seq, { kind: "text", block: "b", delta: `part ${seq}` });
    }
    work.close();
    work.close();
    for (const drain of drains.splice(0)) {
      drain();
    }
    expect(work.events(ticket.id)).toEqual([]);
    expect(lines).toEqual([`Work events dropped, 3 still queued when the work service closed (ticket ${ticket.id} attempt 1 seq 1-3); runners resend them through work.sync`]);
  });
});

describe("workstream queueing", () => {
  it("holds only tasks of the same workstream and treats the former project level as an unknown workstream", () => {
    expect(workstreamsConflict("eps", "stn")).toBe(false);
    expect(workstreamsConflict("eps", "eps")).toBe(true);
    expect(workstreamsConflict("eps", null)).toBe(true);
    expect(runWorkstream("project")).toBeNull();
    expect(runWorkstream("eps")).toBe("eps");
    expect(workstreamsConflict("project", "eps")).toBe(true);
  });
});

describe("a worktree that could not be removed", () => {
  const minute = 60_000;
  const failure = { kind: "cleanup", state: "failed", path: "C:\\worktrees\\t1", reason: "Directory not empty" } as const;
  let tick: () => void;
  let notices: string[];

  beforeEach(() => {
    work.close();
    notices = [];
    work = createWorkService({
      database, clock, tickets, runners, credentials: testCredentials, branchSuffix: () => "beef",
      cleanupFailed: (ticket, machine, event) => () => notices.push(`${ticket.id} ${machine} ${event.path}`),
      ticker: (run) => {
        tick = run;
        return () => undefined;
      },
    });
    work.resume();
    runners.connect("pc", 2);
  });

  const removals = (machine = "pc") => runners.of("work.stop", machine).filter((message) => message.remove);
  const advance = (minutes: number) => {
    clock.advance(minutes * minute);
    tick();
  };

  function ended(): Ticket {
    const ticket = working();
    work.begin(ticket);
    tickets.move(ticket.id, "verifying");
    tickets.move(ticket.id, "merged");
    expect(removals()).toEqual([{ type: "work.stop", ticket: ticket.id, save: false, remove: true, reportCleanup: true }]);
    return ticket;
  }

  it("records the reason, tells the owner once and asks again a bounded number of times", () => {
    const ticket = ended();
    emit("pc", ticket.id, 1, 1, failure);
    expect(work.events(ticket.id).at(-1)?.event).toEqual(failure);
    expect(work.output(ticket.id)).toContain("Directory not empty");
    expect(notices).toEqual([`${ticket.id} pc ${failure.path}`]);
    tick();
    expect(removals()).toHaveLength(1);
    advance(1);
    expect(removals()).toHaveLength(2);
    advance(60);
    expect(removals()).toHaveLength(2);
    emit("pc", ticket.id, 1, 2, failure);
    advance(10);
    emit("pc", ticket.id, 1, 3, failure);
    advance(60);
    expect(removals()).toHaveLength(4);
    emit("pc", ticket.id, 1, 4, failure);
    advance(600);
    expect(removals()).toHaveLength(4);
    expect(notices).toHaveLength(1);

    runners.drop("pc");
    runners.connect("pc", 2, [{ ticket: ticket.id, attempt: 1, last: 4, live: false, ended: true }]);
    expect(removals()).toHaveLength(5);
    emit("pc", ticket.id, 1, 5, failure);
    expect(notices).toHaveLength(1);
    advance(1);
    expect(removals()).toHaveLength(6);
  });

  it.each([
    { kind: "phase", phase: "removed", detail: "Removed the worktree" },
    { kind: "cleanup", state: "reused", path: failure.path, reason: "Another ticket works in this folder now" },
  ] as const)("stops asking once the runner reports $kind", (settled) => {
    const ticket = ended();
    emit("pc", ticket.id, 1, 1, failure);
    emit("pc", ticket.id, 1, 2, settled);
    advance(600);
    expect(removals()).toHaveLength(1);
  });

  it("asks the earlier machine again after a move, and no longer once the ticket is back there", () => {
    runners.connect("mac", 2);
    const ticket = working();
    work.begin(ticket);
    const move = (machine: string) => {
      tickets.change((writes) => writes.choose(ticket.id, { machine, engine: "codex", model: "gpt-6-luna", effort: "low", by: { machine: "owner", engine: "owner", model: "owner", effort: "owner" } }));
      work.reassign(current(ticket.id));
    };
    move("mac");
    emit("pc", ticket.id, 1, 1, { kind: "stopped", saved: true, detail: "Pushed the branch" });
    emit("pc", ticket.id, 1, 2, failure);
    advance(1);
    expect(removals().map((message) => message.save)).toEqual([true, false]);
    emit("pc", ticket.id, 1, 3, failure);
    move("pc");
    advance(600);
    expect(removals()).toHaveLength(2);
    tickets.move(ticket.id, "verifying");
    tickets.move(ticket.id, "merged");
    expect(removals()).toHaveLength(3);
  });
});
