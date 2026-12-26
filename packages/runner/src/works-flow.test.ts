import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { flowApprovalText, FlowRunPlan, LocalRunRecord, type FlowGraph } from "@super-agent2/protocol";
import { describe, expect, it, vi } from "vitest";
import type { CommandRunner } from "./local-project-check.js";
import { changeLocalProject, scaffoldLocalProject } from "./local-project-scaffold.js";
import { scratchFolder, taskPaths } from "./task.js";
import { ended, events, finishTurn, home, programs, scratch, start, writingTask } from "./testing/works.js";

const graph: FlowGraph = {
  nodes: [
    { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } },
    { id: "draft", kind: "agent", title: "Draft", prompt: "Draft the report.", inputs: [], outputs: [{ name: "report", kind: "text" }] },
    { id: "polish", kind: "agent", title: "Polish", prompt: "Polish it alone.", separateSession: true, inputs: [{ name: "report", kind: "text" }], outputs: [{ name: "final", kind: "text" }] },
    { id: "pack", kind: "script", title: "Pack", command: "pack", inputs: [{ name: "final", kind: "text" }], outputs: [{ name: "file", kind: "file" }] },
    { id: "verify", kind: "check", title: "Verify", command: "verify", pass: { exitCode: 0 }, inputs: [{ name: "file", kind: "file" }], outputs: [{ name: "file", kind: "file" }] },
    { id: "review", kind: "approval", title: "Review", summary: "Read the report.", inputs: [{ name: "final", kind: "text" }, { name: "file", kind: "file" }], outputs: [{ name: "final", kind: "text" }, { name: "file", kind: "file" }] },
    { id: "tell", kind: "output", title: "Tell", destination: { type: "topic" }, inputs: [{ name: "final", kind: "text" }] },
    { id: "send", kind: "output", title: "Send", destination: { type: "transfer" }, inputs: [{ name: "file", kind: "file" }] },
  ],
  edges: [
    { from: { node: "draft", port: "report" }, to: { node: "polish", port: "report" } },
    { from: { node: "polish", port: "final" }, to: { node: "pack", port: "final" } },
    { from: { node: "pack", port: "file" }, to: { node: "verify", port: "file" } },
    { from: { node: "polish", port: "final" }, to: { node: "review", port: "final" } },
    { from: { node: "verify", port: "file" }, to: { node: "review", port: "file" } },
    { from: { node: "review", port: "final" }, to: { node: "tell", port: "final" } },
    { from: { node: "review", port: "file" }, to: { node: "send", port: "file" } },
  ],
};

const flow = FlowRunPlan.parse({ flow: "00000000-0000-4000-8000-000000000001", revision: 2, project: "owner/reports", definition: { title: "Weekly report", graph } });
const commands: string[] = [];
const runCommand: CommandRunner = async (command, _cwd, env) => {
  commands.push(command);
  if (command === "pack") writeFileSync(env.FLOW_OUTPUT_FILE!, `packed: ${readFileSync(env.FLOW_INPUT_FINAL!, "utf8")}`);
  return { code: 0, output: "" };
};

function step(ticket: number, node: string, port: string, content: string): void {
  const folder = join(scratchFolder(taskPaths(home, ticket)), "flow", node);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${port}.txt`), content);
  writeFileSync(join(folder, "handback.json"), JSON.stringify({ outcome: "done", report: `${node} done` }));
}

describe("a flow run on the runner", () => {
  it.each(["ended", "expired"])("keeps two prior returns when a background wait has %s", async (result) => {
    let expire = (): void => undefined;
    const works = start({ backgroundTimer: (given) => {
      expire = given;
      return () => undefined;
    } });
    works.receive({ type: "work.task", task: writingTask(74, { light: true, materials: [], flow }) });
    const handle = await programs.prompted(1);
    await finishTurn(works, handle);
    await finishTurn(works, handle);
    await finishTurn(works, handle);
    expect(handle.prompts).toHaveLength(4);
    const command = Promise.withResolvers<void>();
    const clear = () => { handle.background = () => null; };
    handle.background = () => ({ ended: command.promise, abandon: clear });
    await finishTurn(works, handle);
    expect(handle.prompts).toHaveLength(4);
    expect(events(74).at(-1)?.event).toMatchObject({ kind: "phase", detail: expect.stringContaining("Waiting for a command") });
    if (result === "expired") expire();
    else {
      clear();
      command.resolve();
    }
    await programs.prompted(5, handle);
    expect(handle.prompts[4]).toContain("Step draft has not been handed back");
    expect(handle.prompts[4]?.includes("has not ended after 2 hours")).toBe(result === "expired");
    await finishTurn(works, handle);
    expect(events(74).at(-1)?.event).toMatchObject({ kind: "failed", flowLimitReached: true, reason: expect.stringContaining("limit of 3 returns") });
  });

  it("ends on the third failed check with the last output, even across a runner restart", async () => {
    let checks = 0;
    const failing: CommandRunner = async (command, cwd, env) => command === "verify"
      ? { code: 1, output: `Missing heading ${++checks}` }
      : runCommand(command, cwd, env);
    const task = writingTask(72, { light: true, materials: [], flow });
    let works = start({ runCommand: failing });
    works.receive({ type: "work.task", task });
    const main = await programs.prompted(1);
    await finishTurn(works, main);
    step(72, "draft", "report", "first draft");
    await finishTurn(works, main);
    for (let round = 1; round <= 3; round++) {
      step(72, "polish", "final", "final report");
      await finishTurn(works, programs.last());
      expect(checks).toBe(round);
      if (round === 2) {
        await works.close();
        works = start({ runCommand: failing });
        works.receive({ type: "work.task", task });
        await works.idle();
      }
    }
    expect(events(72).at(-1)?.event).toMatchObject({ kind: "failed", flowLimitReached: true, reason: expect.stringContaining("Missing heading 3") });
  });

  it.each(["timeout", "stop"])("shows the running command and kills its process tree on %s", async (cause) => {
    const works = start();
    const command = "node hang.cjs";
    const node = cause === "timeout"
      ? { kind: "script" as const, outputs: [], timeoutMinutes: 2 }
      : { kind: "check" as const, pass: { exitCode: 0 } };
    const plan = FlowRunPlan.parse({ ...flow, definition: { title: "Hang", graph: {
      nodes: [graph.nodes[0], { ...node, id: "hang", title: "Hang", command, inputs: [] }], edges: [],
    } } });
    works.receive({ type: "work.task", task: writingTask(73, { light: true, materials: [], flow: plan }) });
    const handle = await programs.prompted(1);
    const folder = scratchFolder(taskPaths(home, 73));
    const ready = join(folder, "ready");
    writeFileSync(join(folder, "hang.cjs"), `
      const { spawn } = require("node:child_process");
      if (!process.argv[2]) spawn(process.execPath, [__filename, "child"], { stdio: "inherit" });
      else require("node:fs").writeFileSync("ready", JSON.stringify([process.ppid, process.pid]));
      setTimeout(() => process.exit(1), 30000);
    `);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      handle.emit({ type: "turn.finished", outcome: "completed" });
      for (let i = 0; i < 500 && !existsSync(ready); i++) await delay(20);
      expect(events(73).at(-1)?.event).toMatchObject({ kind: "flow.node", node: "hang", state: "running" });
      const pids = JSON.parse(readFileSync(ready, "utf8")) as number[];
      vi.advanceTimersByTime(119_999);
      for (const pid of pids) expect(() => process.kill(pid, 0)).not.toThrow();
      if (cause === "timeout") vi.advanceTimersByTime(1);
      else works.receive({ type: "work.stop", ticket: 73, save: false, remove: false });
      await works.idle();
      expect(events(73).at(-1)?.event).toMatchObject(cause === "timeout"
        ? { kind: "failed", flowLimitReached: true, reason: expect.stringContaining("timed out after 2 minutes") }
        : { kind: "stopped" });
      for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      vi.useRealTimers();
      await works.close();
    }
  });

  it("gives agent steps one at a time, runs scripts and checks, pauses for approval and delivers the outputs", async () => {
    commands.length = 0;
    const works = start({ runCommand });
    works.receive({ type: "work.task", task: writingTask(70, { light: true, engine: "codex", model: "gpt-6-luna", effort: "low", task: "Run the flow.", materials: [], flow }) });
    const main = await programs.prompted(1);
    expect(main.prompts[0]).toContain("This task runs revision 2 of the flow \"Weekly report\" in owner/reports.");
    expect(main.prompts[0]).toContain("2. draft (agent): Draft");
    expect(main.prompts[0]).not.toContain("Hand back by writing the JSON file at");
    main.emit({ type: "session", session: "main-session" });
    await finishTurn(works, main);
    expect(main.prompts[1]).toContain("[flow] Agent step draft \"Draft\" (1 of 2 agent steps");

    step(70, "draft", "report", "first draft");
    await finishTurn(works, main);
    const separate = programs.last();
    expect(separate).not.toBe(main);
    expect(separate.options.session).toBeNull();
    expect(separate.prompts[0]).toContain("[flow] Agent step polish");
    expect(separate.prompts[0]).toContain(`- report (text): ${join(scratchFolder(taskPaths(home, 70)), "flow", "draft", "report.txt")}`);

    step(70, "polish", "final", "final report");
    await finishTurn(works, separate);
    expect(commands).toEqual(["pack", "verify"]);
    const approval = events(70).map(({ event }) => event).find((event) => event.kind === "flow.approval");
    expect(approval).toMatchObject({ kind: "flow.approval", node: "review", title: "Review", summary: "Read the report.\n\nfinal:\nfinal report", images: [] });
    expect(events(70).some(({ event }) => event.kind === "delivered")).toBe(false);

    works.receive({ type: "work.message", ticket: 70, attempt: 1, id: "approve-1", from: "owner", text: flowApprovalText(approval?.kind === "flow.approval" ? approval.id : "", { approved: true }) });
    await works.idle();
    expect(await ended(70)).toMatchObject({ kind: "delivered", outcome: "done", text: "final report", topicFiles: ["flow-result.txt"], files: [{ name: "send-file-file", size: 20 }] });
    const states = events(70).flatMap(({ event }) => event.kind === "flow.node" ? [`${event.node}:${event.state}`] : []);
    expect(states).toEqual([
      "start:done", "draft:running", "draft:done", "polish:running", "polish:done", "pack:running", "pack:done", "verify:running", "verify:done", "review:waiting",
      "review:approved", "review:done", "tell:done", "send:done",
    ]);
    expect(events(70).map(({ event }) => event)).toContainEqual({ kind: "flow.node", node: "draft", state: "done", note: "draft done", outputs: { report: "first draft" } });
    expect(events(70).some(({ event }) => event.kind === "flow.artifacts")).toBe(true);
    expect(existsSync(join(taskPaths(home, 70).folder, "handback.json"))).toBe(true);
  });
});

describe("a flow run in a local project", () => {
  it("records a checked flow with an approved write-back followed by an owner save", async () => {
    const path = join(realpathSync(scratch), "Projects", "rhino");
    mkdirSync(join(path, ".."), { recursive: true });
    const original = join(path, "..", "Report.txt");
    writeFileSync(original, "Earlier report.");
    expect(await scaffoldLocalProject({ id: "local:rhino", name: "Rhino flows", path, workstreams: [{ id: "work", name: "Work", path: "W" }] }, { platform: process.platform })).toMatchObject({ state: "created" });
    expect(await changeLocalProject({ id: "local:rhino", path }, { kind: "set-sources", sources: [{ name: "report", kind: "file", path: "../Report.txt" }] }, { platform: process.platform })).toMatchObject({ state: "changed" });
    const local: FlowGraph = {
      nodes: [
        { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } },
        { id: "draft", kind: "agent", title: "Draft", prompt: "Draft the report.", inputs: [], outputs: [{ name: "report", kind: "text" }] },
        { id: "pack", kind: "script", title: "Pack", command: "pack", inputs: [{ name: "final", kind: "text" }], outputs: [{ name: "file", kind: "file" }] },
        { id: "verify", kind: "check", title: "Verify", command: "verify", pass: { exitCode: 0 }, inputs: [{ name: "file", kind: "file" }], outputs: [{ name: "file", kind: "file" }] },
        { id: "review", kind: "approval", title: "Review", summary: "Read it.", inputs: [{ name: "file", kind: "file" }], outputs: [{ name: "file", kind: "file" }] },
        { id: "deliver", kind: "output", title: "Deliver", destination: { type: "project-path", path: "02_outputs/report.txt" }, inputs: [{ name: "file", kind: "file" }] },
        { id: "replace", kind: "output", title: "Update original", destination: { type: "source-write-back", name: "report" }, inputs: [{ name: "file", kind: "file" }] },
      ],
      edges: [
        { from: { node: "draft", port: "report" }, to: { node: "pack", port: "final" } },
        { from: { node: "pack", port: "file" }, to: { node: "verify", port: "file" } },
        { from: { node: "verify", port: "file" }, to: { node: "review", port: "file" } },
        { from: { node: "review", port: "file" }, to: { node: "deliver", port: "file" } },
        { from: { node: "review", port: "file" }, to: { node: "replace", port: "file" } },
      ],
    };
    const plan = FlowRunPlan.parse({ flow: "00000000-0000-4000-8000-000000000002", revision: 1, project: "local:rhino", definition: { title: "Report", graph: local } });
    const ran: string[] = [];
    const works = start({ runCommand: async (command, _cwd, env) => {
      ran.push(command);
      if (command === "pack") writeFileSync(env.FLOW_OUTPUT_FILE!, `packed: ${readFileSync(env.FLOW_INPUT_FINAL!, "utf8")}`);
      return { code: 0, output: "" };
    } });
    works.receive({ type: "work.task", task: writingTask(71, { light: true, engine: "claude", model: "opus", ticketReference: "aj-2026-11-71", title: "Run the report flow", materials: [], localProject: { id: "local:rhino", path }, flow: plan }) });
    const handle = await programs.prompted(1);
    expect(handle.options.workspace).toBe(path);
    const run = readdirSync(join(path, "W", "02_outputs", "runs"))[0] ?? "";
    const runFolder = join(path, "W", "02_outputs", "runs", run);
    await finishTurn(works, handle);
    expect(handle.prompts[1]).toContain(`${join(runFolder, "flow", "draft", "report.txt")}`);
    mkdirSync(join(runFolder, "flow", "draft"), { recursive: true });
    writeFileSync(join(runFolder, "flow", "draft", "report.txt"), "The report.");
    writeFileSync(join(runFolder, "flow", "draft", "handback.json"), JSON.stringify({ report: "Drafted." }));
    await finishTurn(works, handle);
    expect(ran.filter((command) => command === "pack" || command === "verify")).toEqual(["pack", "verify"]);
    const approval = events(71).map(({ event }) => event).find((event) => event.kind === "flow.approval");
    expect(approval).toMatchObject({ kind: "flow.approval", writeBacks: [{ target: original, size: 19 }] });
    expect(readFileSync(original, "utf8")).toBe("Earlier report.");
    expect(existsSync(join(path, "W", "02_outputs", "report.txt"))).toBe(false);
    works.receive({ type: "work.message", ticket: 71, attempt: 1, id: "approve-71", from: "owner", text: flowApprovalText(approval?.kind === "flow.approval" ? approval.id : "", { approved: true }) });
    await works.idle();
    expect(handle.prompts.at(-1)).toContain("Update W/00_rules/status.md");
    expect(handle.prompts.at(-1)).toContain("append an entry for this run at the end of W/00_rules/log.md");
    expect(readFileSync(original, "utf8")).toBe("packed: The report.");
    expect(readFileSync(join(path, "W", "02_outputs", "report.txt"), "utf8")).toBe("packed: The report.");
    writeFileSync(original, "The owner saved more changes.");
    writeFileSync(join(path, "W", "02_outputs", "report.txt"), "Updated after delivery.");
    writeFileSync(join(path, "W", "00_rules", "status.md"), "# Status\n\nThe report flow ran.\n");
    writeFileSync(join(path, "W", "00_rules", "log.md"), `${readFileSync(join(path, "W", "00_rules", "log.md"), "utf8")}\n## 2026-11-29 09:05 — report\n\nThe report flow ran.\n`);
    await finishTurn(works, handle);
    const last = await ended(71);
    expect(readFileSync(join(path, "W", "02_outputs", "report.txt"), "utf8")).toBe("Updated after delivery.");
    expect(last).toMatchObject({ kind: "delivered", outcome: "done", run: { project: "local:rhino", run } });
    const record = LocalRunRecord.parse(JSON.parse(readFileSync(join(runFolder, "run.json"), "utf8")));
    expect(record.writeBacks).toEqual([{ source: "report", target: original, size: 19, before: expect.stringMatching(/^[a-f0-9]{64}$/), after: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
    expect(readFileSync(original, "utf8")).toBe("The owner saved more changes.");
    expect(record.protectedChanges).toMatchObject([
      { path: original, before: { size: 15, hash: record.writeBacks![0]!.before }, after: { size: 29, hash: expect.any(String) } },
    ]);
    expect(record.protectedChanges?.[0]?.after.hash).not.toBe(record.writeBacks![0]!.after);
    expect(JSON.parse(readFileSync(join(runFolder, "expected.json"), "utf8"))).toEqual({ outputs: [{ path: "flow/draft/report.txt" }, { path: "flow/pack/file" }] });
  });
});
