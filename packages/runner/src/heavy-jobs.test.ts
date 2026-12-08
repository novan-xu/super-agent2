import { expect, it } from "vitest";
import { createHeavyJobs } from "./heavy-jobs.js";

const gate = () => Promise.withResolvers<void>();

it("runs one job at a time and starts the next one when the first finishes", async () => {
  const heavy = createHeavyJobs();
  const order: string[] = [];
  const first = gate();
  const one = heavy.run(undefined, async () => { order.push("one start"); await first.promise; order.push("one end"); });
  const two = heavy.run(undefined, async () => { order.push("two start"); });
  await Promise.resolve();
  expect(order).toEqual(["one start"]);
  expect(heavy.running()).toBe(1);
  expect(heavy.waiting()).toBe(1);
  first.resolve();
  await Promise.all([one, two]);
  expect(order).toEqual(["one start", "one end", "two start"]);
  expect(heavy.running()).toBe(0);
});

it("lets a failed job pass its turn on", async () => {
  const heavy = createHeavyJobs();
  const failed = heavy.run(undefined, async () => { throw new Error("failed"); });
  const next = heavy.run(undefined, async () => "next");
  await expect(failed).rejects.toThrow("failed");
  await expect(next).resolves.toBe("next");
});

it("takes a cancelled job out of the queue", async () => {
  const heavy = createHeavyJobs();
  const hold = gate();
  const running = heavy.run(undefined, () => hold.promise);
  const controller = new AbortController();
  const waiting = heavy.run(controller.signal, async () => "never");
  controller.abort();
  await expect(waiting).rejects.toThrow("cancelled");
  expect(heavy.waiting()).toBe(0);
  hold.resolve();
  await running;
  expect(heavy.running()).toBe(0);
});

it("admits waiting jobs when the limit is raised", async () => {
  const heavy = createHeavyJobs(1);
  const hold = gate();
  const started: number[] = [];
  const jobs = [1, 2, 3].map((id) => heavy.run(undefined, async () => { started.push(id); await hold.promise; }));
  await Promise.resolve();
  expect(started).toEqual([1]);
  heavy.setLimit(2);
  await Promise.resolve();
  expect(started).toEqual([1, 2]);
  hold.resolve();
  await Promise.all(jobs);
  expect(started).toEqual([1, 2, 3]);
});
