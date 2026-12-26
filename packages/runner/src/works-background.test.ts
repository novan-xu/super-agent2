import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { task, programs, start, events, ended, handBack, finishTurn, writingTask, type FakeHandle } from "./testing/works.js";

function runCommand(handle: FakeHandle) {
  const child = spawn(process.execPath, ["-e", "process.stdin.resume(); process.stdin.on('end', () => process.exit(0));"], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
  const exited = once(child, "exit").then(() => undefined);
  const command = { abandoned: false, running: () => child.exitCode === null, finish: async () => {
    child.stdin.end();
    await exited;
  } };
  handle.background = () => command.running() && !command.abandoned
    ? { ended: exited, abandon: () => { command.abandoned = true; } }
    : null;
  return command;
}

const waiting = (ticket: number) => events(ticket).filter(({ event }) => event.kind === "phase" && event.detail.startsWith("Waiting for a command"));

describe("a worker that ends its turn while a command still runs", () => {
  it("is not prompted until the command exits, and the turn does not count", async () => {
    const works = start();
    works.receive({ type: "work.start", task: task(90) });
    const handle = await programs.prompted(1);
    const command = runCommand(handle);
    await finishTurn(works, handle);
    expect(command.running()).toBe(true);
    expect(handle.prompts).toHaveLength(1);
    expect(waiting(90)).toHaveLength(1);
    await command.finish();
    await programs.prompted(2, handle);
    expect(handle.prompts[1]).toContain("You have not handed in a pull request");
    await finishTurn(works, handle);
    await finishTurn(works, handle);
    expect(handle.prompts).toHaveLength(4);
    await finishTurn(works, handle);
    expect(await ended(90)).toMatchObject({ kind: "failed", failure: "no-pull-request" });
  });

  it("is prompted once the wait runs out, and is not waited for again for the same command", async () => {
    let expire = (): void => undefined;
    const works = start({ backgroundTimer: (given) => {
      expire = given;
      return () => undefined;
    } });
    works.receive({ type: "work.start", task: task(91) });
    const handle = await programs.prompted(1);
    const command = runCommand(handle);
    await finishTurn(works, handle);
    expire();
    await programs.prompted(2, handle);
    expect(command.abandoned).toBe(true);
    expect(handle.prompts[1]).toContain("has not ended after 2 hours");
    await finishTurn(works, handle);
    expect(handle.prompts).toHaveLength(3);
    expect(waiting(91)).toHaveLength(1);
    await command.finish();
  });

  it("hands in at once when the hand-back is already there", async () => {
    const works = start();
    works.receive({ type: "work.start", task: task(92) });
    const handle = await programs.prompted(1);
    const command = runCommand(handle);
    handBack(92, 41, [11, 12]);
    await finishTurn(works, handle);
    expect(await ended(92)).toMatchObject({ kind: "finished", pullRequest: 41 });
    await command.finish();
  });

  it("takes a message while it waits, and drops the earlier wait", async () => {
    const works = start();
    works.receive({ type: "work.start", task: task(93) });
    const handle = await programs.prompted(1);
    const command = runCommand(handle);
    await finishTurn(works, handle);
    works.receive({ type: "work.message", ticket: 93, attempt: 1, id: "while-waiting", from: "owner", text: "Stop that build." });
    await programs.prompted(2, handle);
    expect(handle.prompts[1]).toBe("[Message from the owner] Stop that build.");
    await command.finish();
    await works.idle();
    expect(handle.prompts).toHaveLength(2);
  });

  it("waits the same way on a task ticket", async () => {
    const works = start();
    works.receive({ type: "work.task", task: writingTask(94) });
    const handle = await programs.prompted(1);
    const command = runCommand(handle);
    await finishTurn(works, handle);
    expect(handle.prompts).toHaveLength(1);
    await command.finish();
    await programs.prompted(2, handle);
  });
});
