import { text } from "@super-agent2/catalog";
import type { LocalProject, MachineStatus } from "@super-agent2/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { FlowsView } from "./FlowsView.js";
import { reachRows } from "./NewProjectDialogs.js";
import type { ProjectItem } from "./ProjectTabs.js";

const projects: ProjectItem[] = [
  { id: "org/running", label: "Running", pinned: true },
  { id: "local:rhino", label: "Rhino flows", pinned: true, local: true },
  { id: "org/closed", label: "Closed", pinned: false },
  { id: "local:garden", label: "Garden", pinned: false, local: true },
];

const local: LocalProject = { id: "local:rhino", name: "Rhino flows", path: "V:\\Rhino", machines: null, active: true, createdAt: 1, updatedAt: 1 };

function machine(name: string, online: boolean, reaches: NonNullable<NonNullable<MachineStatus["report"]>["localProjects"]>): MachineStatus {
  return { name, online, report: { localProjects: reaches } } as unknown as MachineStatus;
}

it("shows the shared repository in the floating bar instead of a tab row", () => {
  const html = renderToStaticMarkup(<FlowsView projects={projects} selected="local:rhino" selectProject={() => undefined} localProjects={[local]} machines={[]} />);
  expect(html).toContain('class="flows-bar canvas-hud"');
  expect(html).toContain(`aria-label="${text("projects.current", { project: "Rhino flows" })}"`);
  expect(html).not.toContain('role="tab"');
  expect(html).toContain("V:\\Rhino");
});

it("shows one empty state without a conversation pane", () => {
  const html = renderToStaticMarkup(<FlowsView projects={projects} selected="org/running" localProjects={[local]} machines={[]} />);
  for (const key of ["flows.list", "flows.canvas"] as const) expect(html).toContain(`aria-label="${text(key)}"`);
  expect(html).toContain(text("flows.listEmpty"));
  expect(html).not.toContain(`aria-label="${text("flows.conversation")}"`);
  expect(html).toContain('title="org/running">org/running</span>');
  expect(html).not.toContain(text("flows.machines"));
});

it("keeps only the repository picker in the bar on the all and daily choices", () => {
  for (const selected of [undefined, null]) {
    const html = renderToStaticMarkup(<FlowsView projects={projects} selected={selected} selectProject={() => undefined} localProjects={[]} machines={[]} />);
    expect(html).toContain(`aria-label="${text("projects.current", { project: text(selected === null ? "conversation.daily" : "workbench.all") })}"`);
    expect(html).not.toContain("badge-mono");
  }
  expect(renderToStaticMarkup(<FlowsView projects={[]} selected={undefined} localProjects={[]} machines={[]} />)).toContain('<div class="flows-bar canvas-hud"></div>');
});

it("lists the machines that reach a local project's folder and why others do not", () => {
  const machines = [
    machine("mac-mini", true, [{ id: "local:rhino", path: "V:\\Rhino", reachable: true }]),
    machine("laptop", true, [{ id: "local:rhino", path: "V:\\Rhino", reachable: false, problem: "not-found" }]),
    machine("offline", false, [{ id: "local:rhino", path: "V:\\Rhino", reachable: true }]),
    machine("moved", true, [{ id: "local:rhino", path: "W:\\Elsewhere", reachable: true }]),
  ];
  expect(reachRows(local, machines)).toEqual([
    { machine: "mac-mini", reachable: true, problem: null },
    { machine: "laptop", reachable: false, problem: text("flows.problem.not-found") },
    { machine: "moved", reachable: false, problem: null },
  ]);
  const html = renderToStaticMarkup(<FlowsView projects={projects} selected="local:rhino" localProjects={[local]} machines={machines} />);
  expect(html).toContain("V:\\Rhino");
  expect(html).toContain("mac-mini");
  expect(html).toContain(text("flows.problem.not-found"));
  expect(renderToStaticMarkup(<FlowsView projects={projects} selected="local:rhino" localProjects={[local]} machines={[]} />)).toContain(text("flows.machinesNone"));
});
