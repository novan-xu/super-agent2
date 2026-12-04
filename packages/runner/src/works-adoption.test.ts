import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { adoptionDecisionText, type AdoptionPlan, type WorkEvent } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { outputFolder, taskPaths } from "./task.js";
import { ended, events, home, programs, scratch, sent, start, summary, writingTask } from "./testing/works.js";

function folder(): string {
  const root = join(realpathSync(scratch), "Jobs", "MET agent");
  const write = (path: string, content: string | Buffer) => {
    const file = join(root, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  write("Plan.md", "# Plan\nCheck the stone surfaces.\n");
  write("model.3dm", Buffer.alloc(4096, 7));
  write("model.3dmbak", Buffer.alloc(4096, 7));
  write("scripts/check.py", "print('checked')\n");
  return root;
}

function snapshot(root: string): string[] {
  const entries: string[] = [];
  const visit = (relative: string) => {
    for (const name of readdirSync(relative === "" ? root : join(root, relative))) {
      const path = relative === "" ? name : `${relative}/${name}`;
      const full = join(root, ...path.split("/"));
      if (statSync(full).isDirectory()) {
        entries.push(`${path}/`);
        visit(path);
      } else entries.push(`${path} ${createHash("sha256").update(readFileSync(full)).digest("hex")}`);
    }
  };
  visit("");
  return entries.sort();
}

const plan = (deleteBackup: boolean): AdoptionPlan => ({
  summary: { en: "One stone workstream.", zh: "一条石材工作线。" },
  workstreams: [{ id: "stone", name: "Stone surfaces", path: "02_Stone" }],
  moves: [
    { from: "model.3dm", to: "02_Stone/archive/model.3dm" },
    { from: "scripts/check.py", to: "02_Stone/tools/check.py" },
    ...(deleteBackup ? [] : [{ from: "model.3dmbak", to: "02_Stone/archive/model.3dmbak" }]),
  ],
  replaced: [{ from: "Plan.md", into: ["docs/status.md"], reason: "The plan is the status of the job." }],
  deletions: deleteBackup ? [{ path: "model.3dmbak", reason: "A stray Rhino backup of model.3dm." }] : [],
  documents: [],
  sources: [],
  absolutePaths: [],
});

const adoptionTask = (ticket: number, root: string) => writingTask(ticket, {
  engine: "claude", model: "opus", ticketReference: `bc-2026-12-${ticket}`, title: "Adopt MET agent as a local project", materials: [],
  task: "Adopt the existing folder as the local project MET facade.", adoption: { id: "local:met", name: "MET facade", path: root },
});

function planEvent(ticket: number, count: number): Extract<WorkEvent, { kind: "adoption.plan" }> {
  const found = events(ticket).filter(({ event }) => event.kind === "adoption.plan")[count - 1]?.event;
  if (found?.kind !== "adoption.plan") throw new Error("no plan event");
  return found;
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "safe.directory=*", ...args], { cwd: root, encoding: "utf8" }).trim();
}

describe("an adoption ticket", () => {
  it("takes stock, waits for approval, redrafts after a decline and adopts the folder after approval", async () => {
    const root = folder();
    const before = snapshot(root);
    const works = start();
    works.receive({ type: "work.task", task: adoptionTask(80, root) });
    const planner = await programs.prompted(1);
    const prompt = planner.prompts[0] ?? "";
    const output = outputFolder(taskPaths(home, 80));
    expect(prompt).toContain(`You adopt the existing folder ${root} as the local project MET facade (local:met)`);
    expect(prompt).toContain(`Write the plan as JSON to ${join(output, "adoption-plan.json")}`);
    expect(planner.options.boundary?.writeRoots.some((path) => path.toLowerCase() === root.toLowerCase())).toBe(false);
    const inventory = JSON.parse(readFileSync(join(output, "..", "input", "inventory.json"), "utf8"));
    expect(inventory.files).toHaveLength(4);

    writeFileSync(join(output, "adoption-plan.json"), JSON.stringify({ ...plan(true), moves: plan(true).moves.slice(1) }));
    planner.emit({ type: "turn.finished", outcome: "completed" });
    await programs.prompted(2, planner);
    expect(planner.prompts[1]).toContain("model.3dm is not in the plan");

    writeFileSync(join(output, "adoption-plan.json"), JSON.stringify(plan(true)));
    planner.emit({ type: "turn.finished", outcome: "completed" });
    await sent.until(() => events(80).some(({ event }) => event.kind === "adoption.plan"));
    const first = planEvent(80, 1);
    expect(first.counts).toMatchObject({ files: 4, moved: 2, deleted: 1, replaced: 1 });

    works.receive({ type: "work.message", ticket: 80, attempt: 1, id: "decline-1", from: "owner", text: adoptionDecisionText(first.id, { approved: false, comment: "Keep the backup in the archive." }) });
    await programs.prompted(3, planner);
    expect(planner.prompts[2]).toContain("The owner declined the migration plan with this comment: Keep the backup in the archive.");
    expect(snapshot(root)).toEqual(before);

    writeFileSync(join(output, "adoption-plan.json"), JSON.stringify(plan(false)));
    planner.emit({ type: "turn.finished", outcome: "completed" });
    await sent.until(() => events(80).filter(({ event }) => event.kind === "adoption.plan").length === 2);
    const second = planEvent(80, 2);
    expect(snapshot(root)).toEqual(before);

    works.receive({ type: "work.message", ticket: 80, attempt: 1, id: "approve-1", from: "owner", text: adoptionDecisionText(second.id, { approved: true }) });
    await programs.changed.until(() => programs.handles.length === 2 && (programs.handles[1]?.prompts.length ?? 0) === 1);
    const executor = programs.last();
    expect(planner.closed).toBe(true);
    expect(executor.prompts[0]).toContain("The owner approved the migration plan");
    expect(executor.options.boundary?.writeRoots.some((path) => path.toLowerCase() === root.toLowerCase())).toBe(true);
    expect(existsSync(join(root, "02_Stone", "archive", "model.3dmbak"))).toBe(true);
    expect(existsSync(join(root, "Plan.md"))).toBe(true);

    rmSync(join(root, "Plan.md"));
    writeFileSync(join(root, "docs", "status.md"), "# Status\n\nThe stone surfaces are being checked.\n");
    writeFileSync(taskPaths(home, 80).handback, JSON.stringify({ report: summary }));
    executor.emit({ type: "turn.finished", outcome: "completed" });
    const last = await ended(80);
    expect(last).toMatchObject({ kind: "delivered", outcome: "done" });
    const adopted = events(80).find(({ event }) => event.kind === "adoption.adopted")?.event;
    expect(adopted).toMatchObject({ kind: "adoption.adopted", project: "local:met", commit: git(root, "rev-parse", "HEAD") });
    expect(git(root, "rev-list", "--count", "HEAD")).toBe("1");
    expect(existsSync(join(root, ".superagent2-adoption"))).toBe(false);
    expect(existsSync(join(root, "02_Stone", "tools", "check.py"))).toBe(true);
  });

  it("restores the folder and registers nothing when the execution loses a file", async () => {
    const root = folder();
    const before = snapshot(root);
    const works = start();
    works.receive({ type: "work.task", task: adoptionTask(81, root) });
    const planner = await programs.prompted(1);
    writeFileSync(join(outputFolder(taskPaths(home, 81)), "adoption-plan.json"), JSON.stringify(plan(true)));
    planner.emit({ type: "turn.finished", outcome: "completed" });
    await sent.until(() => events(81).some(({ event }) => event.kind === "adoption.plan"));
    works.receive({ type: "work.message", ticket: 81, attempt: 1, id: "approve-1", from: "owner", text: adoptionDecisionText(planEvent(81, 1).id, { approved: true }) });
    await programs.changed.until(() => programs.handles.length === 2 && (programs.handles[1]?.prompts.length ?? 0) === 1);
    const executor = programs.last();
    rmSync(join(root, "02_Stone", "archive", "model.3dm"));
    writeFileSync(join(root, "docs", "status.md"), "# Status\n\nDone.\n");
    writeFileSync(taskPaths(home, 81).handback, JSON.stringify({ report: summary }));
    executor.emit({ type: "turn.finished", outcome: "completed" });
    const last = await ended(81);
    expect(last).toMatchObject({ kind: "failed", failure: "task-failed" });
    expect(last.kind === "failed" ? last.reason : "").toContain("model.3dm is missing: it should be at 02_Stone/archive/model.3dm.");
    expect(last.kind === "failed" ? last.reason : "").toContain("restored");
    expect(events(81).some(({ event }) => event.kind === "adoption.adopted")).toBe(false);
    expect(snapshot(root)).toEqual(before);
  });

  it("changes nothing when the owner stops it while the plan waits", async () => {
    const root = folder();
    const before = snapshot(root);
    const works = start();
    works.receive({ type: "work.task", task: adoptionTask(82, root) });
    const planner = await programs.prompted(1);
    writeFileSync(join(outputFolder(taskPaths(home, 82)), "adoption-plan.json"), JSON.stringify(plan(true)));
    planner.emit({ type: "turn.finished", outcome: "completed" });
    await sent.until(() => events(82).some(({ event }) => event.kind === "adoption.plan"));
    works.receive({ type: "work.stop", ticket: 82, save: false, remove: false });
    await sent.until(() => events(82).some(({ event }) => event.kind === "stopped"));
    expect(snapshot(root)).toEqual(before);
  });
});
