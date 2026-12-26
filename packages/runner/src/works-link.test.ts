import { appendFileSync, readFileSync, truncateSync } from "node:fs";
import { join } from "node:path";
import type { Attachment } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { attachmentRequests, ended, events, finishTurn, handBack, home, kinds, programs, repository, sent, start, task, writingTask } from "./testing/works.js";
import { taskPaths } from "./task.js";
import { workPaths } from "./workplace.js";
import { overtakeMilliseconds, partLimitMilliseconds, type Works } from "./works.js";

const note: Attachment = { id: "a".repeat(32), name: "note.txt", size: 4, mediaType: "text/plain" };
const material = { name: "note.txt", source: "attached by the owner", text: null, attachment: note };

function clock() {
  const timers = new Set<{ readonly milliseconds: number; readonly run: () => void }>();
  return {
    schedule: (milliseconds: number, run: () => void) => {
      const timer = { milliseconds, run };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
    count: (milliseconds: number) => [...timers].filter((timer) => timer.milliseconds === milliseconds).length,
    fire: (milliseconds: number) => {
      for (const timer of [...timers].filter((entry) => entry.milliseconds === milliseconds)) {
        timers.delete(timer);
        timer.run();
      }
    },
  };
}

function answer(works: Works, text: string): void {
  const asked = attachmentRequests().at(-1);
  if (asked === undefined) throw new Error("nothing was asked for");
  works.receive({ type: "work.attachment.part", ticket: asked.ticket, attempt: asked.attempt, attachment: asked.attachment, offset: asked.offset, data: Buffer.from(text).toString("base64"), problem: null });
}

function messages(ticket: number) {
  return events(ticket).flatMap(({ event }) => event.kind === "message" ? [[event.id, event.waiting === true ? "waiting" : event.delivery]] : []);
}

const asks = (count: number) => sent.until(() => attachmentRequests().length === count);

describe("a message that arrives as a turn ends", () => {
  it("starts a new turn with the message and voids the hand-back check", async () => {
    let refuse: () => void = () => undefined;
    let read: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => { read = resolve; });
    const works = start({
      readPullRequest: async (_repository, number) => {
        await reading;
        return { number, url: `https://github.com/${repository}/pull/${number}`, state: "OPEN", head: "sa2/ticket-60-abcd", closes: [11, 12] };
      },
    });
    works.receive({ type: "work.start", task: task(60) });
    const handle = await programs.prompted(1);
    const steering = new Promise<void>((resolve) => {
      handle.steer = () => {
        resolve();
        return new Promise((settle) => { refuse = () => settle("queued"); });
      };
    });
    works.receive({ type: "work.message", ticket: 60, attempt: 1, id: "m-late", from: "owner", text: "One more thing" });
    await steering;
    handBack(60, 42, [11, 12]);
    handle.emit({ type: "turn.finished", outcome: "completed" });
    await sent.until(() => kinds(60).includes("phase:checking"));
    refuse();
    await programs.prompted(2, handle);
    expect(handle.prompts[1]).toBe("[Message from the owner] One more thing");
    expect(messages(60)).toEqual([["m-late", "steered"]]);
    read();
    await works.idle();
    expect(kinds(60)).not.toContain("finished");
    await finishTurn(works, handle);
    expect((await ended(60)).kind).toBe("finished");
  });

  it("starts a new turn on a late refusal and ignores the previous turn's background completion", async () => {
    const steering = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<"queued">();
    const waiting = Promise.withResolvers<void>();
    const command = Promise.withResolvers<void>();
    const works = start({ backgroundTimer: () => {
      waiting.resolve();
      return () => undefined;
    } });
    works.receive({ type: "work.start", task: task(72) });
    const handle = await programs.prompted(1);
    handle.background = () => ({ ended: command.promise, abandon: () => undefined });
    handle.steer = () => {
      steering.resolve();
      return reply.promise;
    };
    works.receive({ type: "work.message", ticket: 72, attempt: 1, id: "m-build", from: "owner", text: "Stop the build" });
    await steering.promise;
    handle.emit({ type: "turn.finished", outcome: "completed" });
    await waiting.promise;
    reply.resolve("queued");
    await programs.prompted(2, handle);
    handle.background = () => null;
    command.resolve();
    await command.promise;
    await works.idle();
    expect(handle.prompts.slice(1)).toEqual(["[Message from the owner] Stop the build"]);
    expect(messages(72)).toEqual([["m-build", "steered"]]);
    expect(kinds(72).filter((kind) => kind === "phase:checking")).toHaveLength(1);
  });

  it("does not report the message when the work ends instead, so the hub still has it waiting", async () => {
    let refuse: () => void = () => undefined;
    const works = start();
    works.receive({ type: "work.start", task: task(61) });
    const handle = await programs.prompted(1);
    const steering = new Promise<void>((resolve) => {
      handle.steer = () => {
        resolve();
        return new Promise((settle) => { refuse = () => settle("queued"); });
      };
    });
    works.receive({ type: "work.message", ticket: 61, attempt: 1, id: "m-lost", from: "owner", text: "One more thing" });
    await steering;
    handle.emit({ type: "failed", reason: "The program crashed", lostSession: false });
    refuse();
    await works.idle();
    expect((await ended(61)).kind).toBe("failed");
    expect(messages(61)).toEqual([]);
  });

  it("takes a held message again after a restart, and gives a message again when its session was lost", async () => {
    programs.steer = "queued";
    const works = start();
    works.receive({ type: "work.start", task: task(62) });
    const first = await programs.prompted(1);
    first.emit({ type: "session", session: "thread-62" });
    const held = { type: "work.message", ticket: 62, attempt: 1, id: "m-held", from: "owner", text: "Keep it short" } as const;
    works.receive(held);
    await sent.until(() => messages(62).length === 1);
    expect(messages(62)).toEqual([["m-held", "waiting"]]);
    await works.close();
    const again = start();
    again.receive({ type: "work.start", task: task(62) });
    again.receive(held);
    await sent.until(() => messages(62).length === 3);
    const resumed = programs.last();
    expect(resumed).not.toBe(first);
    expect(resumed.prompts[0]).toContain("Keep it short");
    expect(messages(62)).toEqual([["m-held", "waiting"], ["m-held", "waiting"], ["m-held", "steered"]]);
    resumed.emit({ type: "failed", reason: "no rollout found", lostSession: true });
    await programs.changed.until(() => programs.last() !== resumed && programs.last().prompts.length === 1);
    expect(programs.last().prompts[0]).toContain("Keep it short");
  });
});

describe("file requests over a link that drops", () => {
  it("sends a request made during a disconnect once the link is back", async () => {
    const works = start();
    works.disconnected();
    works.receive({ type: "work.task", task: writingTask(63, { materials: [material] }) });
    await sent.until(() => kinds(63).includes("phase:preparing"));
    works.connected();
    await asks(1);
    answer(works, "text");
    await programs.prompted(1);
    expect(readFileSync(join(taskPaths(home, 63).worktree, "input", "note.txt"), "utf8")).toBe("text");
  });

  it("continues a materials fetch from its offset after the link drops in the middle", async () => {
    const works = start();
    works.receive({ type: "work.task", task: writingTask(64, { materials: [material] }) });
    await asks(1);
    answer(works, "te");
    await asks(2);
    works.disconnected();
    works.connected();
    await asks(3);
    expect(attachmentRequests().map((request) => request.offset)).toEqual([0, 2, 2]);
    answer(works, "xt");
    await programs.prompted(1);
    expect(kinds(64)).not.toContain("failed");
    expect(readFileSync(join(taskPaths(home, 64).worktree, "input", "note.txt"), "utf8")).toBe("text");
  });

  it("counts the time limit only while linked, and then fails with the reason", async () => {
    const time = clock();
    const works = start({ schedule: time.schedule });
    works.receive({ type: "work.task", task: writingTask(65, { materials: [material] }) });
    await asks(1);
    expect(time.count(partLimitMilliseconds)).toBe(1);
    works.disconnected();
    expect(time.count(partLimitMilliseconds)).toBe(0);
    works.connected();
    time.fire(partLimitMilliseconds);
    expect(await ended(65)).toMatchObject({ kind: "failed", failure: "prepare", reason: "The hub sent nothing for 5 minutes after it was asked for an attachment" });
  });

  it("lets the next message pass one whose file is stuck, and gives the stuck one when its file is there", async () => {
    const time = clock();
    const works = start({ schedule: time.schedule });
    works.receive({ type: "work.start", task: task(66) });
    const handle = await programs.prompted(1);
    works.receive({ type: "work.message", ticket: 66, attempt: 1, id: "m-file", from: "owner", text: "Read this", attachments: [note] });
    await asks(1);
    works.receive({ type: "work.message", ticket: 66, attempt: 1, id: "m-text", from: "owner", text: "And hurry" });
    time.fire(overtakeMilliseconds);
    await sent.until(() => messages(66).length === 1);
    expect(handle.steered).toEqual(["[Message from the owner] And hurry"]);
    answer(works, "text");
    await sent.until(() => messages(66).length === 2);
    expect(messages(66)).toEqual([["m-text", "steered"], ["m-file", "steered"]]);
    expect(handle.steered[1]).toContain("Read this");
  });

  it("closes while a request is pending, and leaves the work to be resumed", async () => {
    const works = start();
    works.receive({ type: "work.task", task: writingTask(67, { materials: [material] }) });
    await asks(1);
    await works.close();
    expect(kinds(67)).not.toContain("failed");
    expect(works.held()).toMatchObject([{ ticket: 67, ended: false }]);
  });

  it("closes while a newer attempt with materials is replacing a running one", async () => {
    const works = start();
    works.receive({ type: "work.task", task: writingTask(71) });
    const handle = await programs.prompted(1);
    let release: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => { release = resolve; });
    handle.close = () => closed;
    works.receive({ type: "work.task", task: writingTask(71, { attempt: 2, materials: [material] }) });
    const closing = works.close();
    release();
    await closing;
    expect(attachmentRequests()).toEqual([]);
    expect(kinds(71, 2)).toEqual([]);
  });

  it("stops a work whose request is pending without calling it a failure", async () => {
    const works = start();
    works.receive({ type: "work.task", task: writingTask(68, { materials: [material] }) });
    await asks(1);
    works.receive({ type: "work.stop", ticket: 68, save: false, remove: false });
    expect((await ended(68)).kind).toBe("stopped");
    await works.idle();
    expect(kinds(68)).not.toContain("failed");
  });
});

describe("an event file with an incomplete last line", () => {
  it.each(["torn", "missing its line end"])("continues with consecutive numbers when the line is %s", async (damage) => {
    const works = start();
    works.receive({ type: "work.start", task: task(69) });
    await programs.prompted(1);
    await works.close();
    const last = events(69).at(-1)?.seq ?? 0;
    const file = join(workPaths(home, repository, 69).folder, "events-1.jsonl");
    if (damage === "torn") appendFileSync(file, `{"seq":${last + 1},"at":1,"ev`);
    else truncateSync(file, readFileSync(file).length - 1);
    const again = start();
    expect(again.held()).toMatchObject([{ ticket: 69, last }]);
    const before = programs.handles.length;
    again.receive({ type: "work.start", task: task(69) });
    await programs.changed.until(() => programs.handles.length > before && programs.last().prompts.length === 1);
    sent.items.splice(0);
    again.receive({ type: "work.sync", ticket: 69, attempt: 1, after: 0 });
    const seqs = events(69).map((message) => message.seq);
    expect(seqs.length).toBeGreaterThan(last);
    expect(seqs).toEqual(seqs.map((_, index) => index + 1));
  });

  it("keeps the hub's sequence number when sync precedes resuming a work after restart", async () => {
    const works = start();
    works.receive({ type: "work.start", task: task(70) });
    await programs.prompted(1);
    await works.close();
    const last = events(70).at(-1)?.seq ?? 0;
    sent.items.splice(0);
    const again = start();
    again.receive({ type: "work.sync", ticket: 70, attempt: 1, after: last + 3 });
    again.receive({ type: "work.start", task: task(70) });
    await again.idle();
    expect(events(70)[0]?.seq).toBe(last + 4);
  });
});
