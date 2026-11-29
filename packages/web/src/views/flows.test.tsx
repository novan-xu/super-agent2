import { text } from "@super-agent2/catalog";
import type { LocalProject, MachineStatus } from "@super-agent2/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { startCard, ticket, workStatus } from "../live/fixtures.js";
import { initialWaiting } from "../live/waiting.js";
import { FlowsView } from "./FlowsView.js";
import { reachRows } from "./NewProjectDialogs.js";
import { type ProjectItem, ProjectTabs } from "./ProjectTabs.js";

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

it("renders pinned projects of both kinds as closable tabs, with no 日常 tab", () => {
  const running = ticket(1, { repository: "org/running", state: "working", work: workStatus() });
  const html = renderToStaticMarkup(<ProjectTabs projects={projects} daily={false} tickets={[running]} topics={[]} waiting={{ ...initialWaiting, cards: [startCard(2, { ticket: ticket(2, { repository: "org/running" }) })] }}
    selected="local:rhino" select={() => undefined} pin={async () => true} order={async () => true} />);
  expect(html).toContain(text("workbench.all"));
  expect(html).not.toContain(text("conversation.daily"));
  expect(html.indexOf("Running")).toBeLessThan(html.indexOf("Rhino flows"));
  expect(html).toContain(`<span class="wb-tab-local">${text("workbench.local")}</span>`);
  expect(html).toContain('data-repository="local:rhino" class="wb-tab is-active"');
  expect(html).not.toContain("Closed");
  expect(html.match(/wb-tab-close/g)).toHaveLength(2);
});

it("shows the flow list, the canvas and the conversation with empty states", () => {
  const html = renderToStaticMarkup(<FlowsView projects={projects} selected="org/running" localProjects={[local]} machines={[]} />);
  for (const key of ["flows.list", "flows.canvas", "flows.conversation"] as const) expect(html).toContain(`aria-label="${text(key)}"`);
  for (const key of ["flows.listEmpty", "flows.canvasEmpty", "flows.conversationEmpty"] as const) expect(html).toContain(text(key));
  expect(html).toContain(text("flows.kind.repository"));
  expect(html).not.toContain(text("flows.machines"));
});

it("explains the all tab and an empty page", () => {
  expect(renderToStaticMarkup(<FlowsView projects={projects} selected={undefined} localProjects={[]} machines={[]} />)).toContain(text("flows.allHint"));
  expect(renderToStaticMarkup(<FlowsView projects={[]} selected={undefined} localProjects={[]} machines={[]} />)).toContain(text("flows.noPinned"));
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
