import type { BrainInput, BrainMessage, Provider } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { createBrain } from "./brain.js";
import { FakeProgram } from "./testing/fake.js";

const hour = 3_600_000;

function setup(order: Provider[] = ["gpt", "claude", "deepseek"], maximumOpen = 4) {
  const sent: BrainMessage[] = [];
  const programs = { gpt: new FakeProgram("gpt"), claude: new FakeProgram("claude"), deepseek: new FakeProgram("deepseek") };
  const clock = { current: 1_000_000, now() { return this.current; } };
  let timers: { readonly at: number; readonly callback: () => void }[] = [];
  const brain = createBrain({
    adapters: new Map<Provider, FakeProgram>(Object.entries(programs) as [Provider, FakeProgram][]),
    order,
    clock,
    maximumOpen,
    schedule: (callback, milliseconds) => {
      const timer = { at: clock.current + milliseconds, callback };
      timers.push(timer);
      return () => { timers = timers.filter((item) => item !== timer); };
    },
    transport: {
      send: (message) => sent.push(message),
      prepare: (call) => Promise.resolve({ type: "prepared", request: call.conversation, session: null, history: [], memory: null }),
    },
    tools: { url: "http://hub/brain/mcp", token: "t" },
    workspace: "/tmp/workspace",
  });
  const advance = async (milliseconds: number) => {
    clock.current += milliseconds;
    for (const timer of timers.filter((item) => item.at <= clock.current)) {
      timers = timers.filter((item) => item !== timer);
      timer.callback();
    }
    await brain.settled();
  };
  const say = async (id: string, conversation = "c1", fields: Partial<BrainInput> = {}) => {
    brain.receive({ type: "input", conversation, input: { id, source: "owner", text: id, attachments: [], ...fields } });
    await brain.settled();
  };
  const of = <Type extends BrainMessage["type"]>(type: Type) =>
    sent.filter((message): message is Extract<BrainMessage, { type: Type }> => message.type === type);
  const shown = () => of("providers").at(-1)?.providers ?? brain.status().providers;
  const exhaust = (until: number, ...providers: Provider[]) => {
    for (const provider of providers) brain.providers.markUnavailable(provider, `${provider} limit`, until);
  };
  return { brain, sent, programs, clock, advance, say, of, shown, exhaust };
}

describe("a message while no provider is available", () => {
  it("waits for the earliest recovery and then starts", async () => {
    const { brain, programs, clock, advance, say, of, exhaust } = setup();
    const until = clock.now() + hour;
    exhaust(until + hour, "gpt", "deepseek");
    exhaust(until, "claude");
    await say("i1");
    expect(of("turn.started")).toMatchObject([{ provider: "claude", inputs: ["i1"] }]);
    expect(of("turn.waiting")).toMatchObject([{ until }]);
    expect(of("turn.finished")).toEqual([]);
    await advance(hour - 1);
    expect(programs.claude.handles).toHaveLength(0);
    await advance(1);
    const resumed = await programs.claude.next();
    expect(resumed.text).toContain("i1");
    expect(of("turn.waiting").at(-1)).toMatchObject({ until: null });
    resumed.handle.finish("hi");
    await brain.settled();
    expect(of("turn.finished")).toMatchObject([{ outcome: "completed" }]);
    await brain.close();
  });

  it("updates the displayed time and timer when a provider revises its reset", async () => {
    const { brain, programs, clock, advance, say, of, exhaust } = setup(["gpt", "claude"]);
    const until = clock.now() + hour;
    exhaust(until + hour, "gpt", "claude");
    await say("i1");
    exhaust(until, "claude");
    expect(of("turn.waiting").map((message) => message.until)).toEqual([until + hour, until]);
    await advance(hour);
    expect(programs.claude.handles).toHaveLength(1);
    expect(programs.gpt.handles).toHaveLength(0);
    await brain.close();
  });

  it("waits after the last provider runs out during the turn, although another failed for no known time", async () => {
    const { brain, programs, clock, advance, say, of } = setup(["gpt", "deepseek"]);
    const until = clock.now() + hour;
    await say("i1");
    (await programs.gpt.next()).handle.emit({ type: "unavailable", reason: "usage limit", until });
    const fallback = (await programs.deepseek.next()).handle;
    fallback.emit({ type: "text", block: "a", delta: "Started" });
    fallback.emit({ type: "unavailable", reason: "no balance", until: null });
    await brain.settled();
    expect(of("turn.waiting")).toMatchObject([{ until }]);
    expect(of("turn.finished")).toEqual([]);
    expect(programs.deepseek.handles).toHaveLength(1);
    await advance(hour);
    const resumed = await programs.gpt.next();
    expect(resumed.text).toContain("Continue");
    expect(of("provider.changed").at(-1)).toMatchObject({ from: "deepseek", to: "gpt" });
    resumed.handle.finish("done");
    await brain.settled();
    expect(of("turn.finished")).toMatchObject([{ outcome: "completed" }]);
    await brain.close();
  });

  it("fails with each reason when no recovery time is known", async () => {
    const { brain, programs, say, of } = setup(["gpt", "deepseek"]);
    await say("i1");
    (await programs.gpt.next()).handle.emit({ type: "failed", reason: "authentication failed", lostSession: false });
    (await programs.deepseek.next()).handle.emit({ type: "unavailable", reason: "quota exhausted", until: null });
    await brain.settled();
    expect(of("turn.waiting")).toEqual([]);
    expect(of("turn.finished")).toMatchObject([{ outcome: "failed", reason: "gpt: authentication failed; deepseek: quota exhausted" }]);
    await brain.close();
  });

  it("does not start a cancelled message later, including one sent while waiting", async () => {
    const { brain, programs, clock, advance, say, of, exhaust } = setup(["gpt"]);
    exhaust(clock.now() + hour, "gpt");
    await say("i1");
    await say("i2");
    expect(of("input.taken")).toMatchObject([{ input: "i2" }]);
    brain.receive({ type: "interrupt", conversation: "c1" });
    expect(of("turn.finished")).toMatchObject([{ outcome: "interrupted" }]);
    await advance(2 * hour);
    expect(programs.gpt.handles).toHaveLength(0);
    expect(brain.running()).toEqual([]);
    await brain.close();
  });

  it("withdraws a waiting message", async () => {
    const { brain, programs, clock, advance, say, of, exhaust } = setup(["gpt"]);
    exhaust(clock.now() + hour, "gpt");
    await say("i1");
    brain.receive({ type: "input.withdraw", conversation: "c1", input: "i1" });
    await advance(2 * hour);
    expect(of("input.withdrawn")).toMatchObject([{ input: "i1" }]);
    expect(programs.gpt.handles).toHaveLength(0);
    await brain.close();
  });

  it("tries the model the owner picks for the waiting message", async () => {
    const { brain, programs, clock, say, of, exhaust } = setup(["gpt", "claude"]);
    exhaust(clock.now() + hour, "gpt", "claude");
    await say("i1");
    brain.receive({ type: "turn.retry", conversation: "c1", choice: { provider: "claude", model: "small", effort: "low" } });
    const retried = await programs.claude.next();
    expect(retried.handle.options.selection).toEqual({ model: "small", effort: "low" });
    expect(retried.text).toContain("i1");
    retried.handle.emit({ type: "unavailable", reason: "still limited", until: clock.now() + 2 * hour });
    await brain.settled();
    expect(of("turn.waiting").at(-1)).toMatchObject({ until: clock.now() + hour });
    expect(programs.claude.handles).toHaveLength(1);
    await brain.close();
  });

  it("tries the model picked with a message sent while waiting", async () => {
    const { brain, programs, clock, say, exhaust } = setup(["gpt", "claude"]);
    exhaust(clock.now() + hour, "gpt", "claude");
    await say("i1");
    await say("i2", "c1", { brainChoice: { provider: "claude", model: "small", effort: "low" } });
    const retried = await programs.claude.next();
    expect(retried.text).toContain("i1");
    expect(retried.text).toContain("i2");
    await brain.close();
  });

  it("starts early when another provider joins the order", async () => {
    const { brain, programs, clock, say, exhaust } = setup(["gpt"]);
    exhaust(clock.now() + hour, "gpt");
    await say("i1");
    brain.receive({ type: "order", order: ["gpt", "claude"] });
    expect((await programs.claude.next()).text).toContain("i1");
    await brain.close();
  });

  it("ends a waiting message when its topic is merged, also when the merge was asked first", async () => {
    const { brain, programs, clock, say, of, exhaust } = setup(["gpt"]);
    const pending = [{ merge: "m1", source: "c1", destination: "c2" }];
    await say("i1");
    const running = (await programs.gpt.next()).handle;
    brain.receive({ type: "topic.gates", pending, merged: [] });
    running.emit({ type: "unavailable", reason: "usage limit", until: clock.now() + hour });
    await brain.settled();
    expect(of("turn.waiting")).toEqual([]);
    expect(of("turn.finished")).toMatchObject([{ outcome: "interrupted" }]);
    expect(of("topic.paused").map((message) => message.conversation).sort()).toEqual(["c1", "c2"]);
    brain.receive({ type: "topic.gates", pending: [], merged: [] });
    exhaust(clock.now() + hour, "gpt");
    await say("i2", "c3");
    brain.receive({ type: "topic.gates", pending: [{ merge: "m2", source: "c3", destination: "c4" }], merged: [] });
    await brain.settled();
    expect(of("turn.finished")).toHaveLength(2);
    expect(of("topic.paused").map((message) => message.conversation)).toContain("c3");
    await brain.close();
  });

  it("holds no program slot while waiting", async () => {
    const { brain, programs, clock, say, exhaust } = setup(["claude", "gpt"], 1);
    exhaust(clock.now() + hour, "gpt", "claude");
    await say("i1");
    await say("i2", "c2");
    brain.receive({ type: "turn.retry", conversation: "c2", choice: { provider: "gpt", model: "small", effort: "low" } });
    const other = await programs.gpt.next();
    expect(other.text).toContain("i2");
    brain.providers.markAvailable("claude");
    expect(programs.claude.handles).toHaveLength(0);
    other.handle.finish("done");
    const resumed = await programs.claude.next();
    expect(resumed.text).toContain("i1");
    await brain.close();
  });
});

describe("reported availability", () => {
  it("keeps a provider available after one ordinary failure, and uses it next", async () => {
    const { brain, programs, say, shown, of } = setup(["gpt", "claude"]);
    await say("i1");
    (await programs.gpt.next()).handle.emit({ type: "failed", reason: "overloaded", lostSession: false });
    (await programs.claude.next()).handle.finish("hi");
    await brain.settled();
    expect(shown()).toMatchObject([{ provider: "gpt", available: true, until: null, failed: true }, { provider: "claude", available: true }]);
    await say("i2");
    expect(of("turn.started").at(-1)).toMatchObject({ provider: "gpt" });
    await brain.close();
  });

  it("reports a provider as unavailable until its recovery time and not after", async () => {
    const { brain, clock, exhaust } = setup(["gpt"]);
    const until = clock.now() + hour;
    exhaust(until, "gpt");
    expect(brain.status().providers).toMatchObject([{ available: false, until }]);
    brain.providers.markUnavailable("gpt", "crashed", null);
    expect(brain.status().providers).toMatchObject([{ available: false, until }]);
    clock.current = until;
    expect(brain.status().providers).toMatchObject([{ available: true, until: null }]);
    await brain.close();
  });
});
