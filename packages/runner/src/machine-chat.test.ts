import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MachineInput, MachineReply, type MachineRequest } from "@super-agent2/protocol";
import { expect, it } from "vitest";
import { createHeavyJobs } from "./heavy-jobs.js";
import { createResident } from "./machine-chat.js";
import { home, programs } from "./testing/works.js";

function input(): MachineInput {
  return MachineInput.parse({
    type: "machine.input", conversation: "pc", turn: randomUUID(), input: randomUUID(), text: "Inspect a setting",
    attachments: [], engine: "codex", model: "model", effort: "medium", session: null, context: "Machine facts", summary: "Prior answer",
  });
}

it("uses a private workspace, streams the turn, steers and posts a repository hand-off", async () => {
  const events: MachineReply["event"][] = [];
  const finished = Promise.withResolvers<void>();
  const taken = Promise.withResolvers<void>();
  const heavy = createHeavyJobs();
  const chat = createResident({
    home, heavy, environment: {}, adapters: programs.factory, findProgram: (name) => name,
    send: (message) => {
      const { event } = MachineReply.parse(message);
      events.push(event);
      if (event.type === "fetch") chat.receive({ ...event, type: "machine.part", data: Buffer.from("test").toString("base64") });
      if (event.type === "turn.finished") finished.resolve();
      if (event.type === "input.taken") taken.resolve();
    },
  });
  const request = input();
  const file = { id: "a".repeat(32), name: "example.png", size: 4, mediaType: "image/png" };
  chat.receive({ ...request, attachments: [file] });
  const handle = await programs.prompted(1);
  expect(heavy.running()).toBe(1);
  expect(handle.options).toMatchObject({ workspace: join(home, "machine-chat", "pc"), session: null, tools: null });
  expect(handle.prompts[0]).toContain("Never change a code repository");
  expect(handle.prompts[0]).toContain("Prior answer");
  expect(readFileSync(handle.images[0]![0]!.path, "utf8")).toBe("test");
  handle.emit({ type: "session", session: "resident" });
  chat.receive({ ...request, input: "second", text: "Change the project" });
  await taken.promise;
  expect(handle.steered).toEqual(["Change the project"]);
  handle.emit({ type: "text", block: "one", delta: "I will hand that to the brain." });
  writeFileSync(join(handle.options.workspace, `handoff-${request.turn}.json`), JSON.stringify({ repository: "owner/project", text: "Change the project" }));
  handle.emit({ type: "turn.finished", outcome: "completed" });
  await finished.promise;
  expect(events.map((event) => event.type)).toEqual(["fetch", "session", "input.taken", "text", "handoff", "turn.finished"]);
  expect(handle.closed).toBe(true);
  expect(chat.busy()).toBe(false);
  expect(heavy.running()).toBe(0);
});

it("resumes a session, recovers lost context once and ignores events after interruption", async () => {
  const events: MachineReply["event"][] = [];
  const chat = createResident({
    home, heavy: createHeavyJobs(), environment: {}, adapters: programs.factory, findProgram: (name) => name,
    send: (message) => events.push(MachineReply.parse(message).event),
  });
  const request = { ...input(), session: "old" };
  chat.receive(request);
  const handle = await programs.prompted(1);
  expect(handle.options.session).toBe("old");
  expect(handle.prompts[0]).not.toContain("Prior answer");
  handle.emit({ type: "failed", reason: "gone", lostSession: true });
  await programs.changed.until(() => programs.handles.length === 2 && programs.last().running);
  const fresh = programs.last();
  expect(fresh.options.session).toBeNull();
  expect(fresh.prompts[0]).toContain("Prior answer");
  const interrupt: MachineRequest = { type: "machine.interrupt", conversation: "pc", turn: request.turn };
  chat.receive(interrupt);
  await chat.stop();
  fresh.emit({ type: "text", block: "late", delta: "ignored" });
  expect(events).toEqual([expect.objectContaining({ type: "session", session: null })]);
  expect(fresh.closed).toBe(true);
});
