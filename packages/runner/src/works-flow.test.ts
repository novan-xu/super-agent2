import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { flowApprovalText, FlowRunPlan, type FlowGraph } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import type { CommandRunner } from "./local-project-check.js";
import { scratchFolder, taskPaths } from "./task.js";
import { ended, events, finishTurn, home, programs, start, writingTask } from "./testing/works.js";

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
  it("gives agent steps one at a time, runs scripts and checks, pauses for approval and delivers the outputs", async () => {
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
    expect(await ended(70)).toMatchObject({ kind: "delivered", outcome: "done", text: "final report", files: [{ name: "send-file-file", size: 20 }] });
    const states = events(70).flatMap(({ event }) => event.kind === "flow.node" ? [`${event.node}:${event.state}`] : []);
    expect(states).toEqual([
      "start:done", "draft:running", "draft:done", "polish:running", "polish:done", "pack:running", "pack:done", "verify:running", "verify:done", "review:waiting",
      "review:approved", "review:done", "tell:done", "send:done",
    ]);
    expect(events(70).some(({ event }) => event.kind === "flow.artifacts")).toBe(true);
    expect(existsSync(join(taskPaths(home, 70).folder, "handback.json"))).toBe(true);
  });
});
