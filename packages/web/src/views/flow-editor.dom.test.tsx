import { text } from "@super-agent2/catalog";
import { checkFlowDefinition, type FlowDefinition, type FlowDetail, flowNodeKinds, type FlowRevisionSummary } from "@super-agent2/protocol";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Answer, FlowApi } from "../hub/api.js";
import { FlowsView } from "./FlowsView.js";
import type { ProjectItem } from "./ProjectTabs.js";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const projects: ProjectItem[] = [{ id: "local:rhino", label: "Rhino", pinned: true, local: true }];
const id = "00000000-0000-4000-8000-000000000001";

interface Stored { readonly definition: FlowDefinition; state: FlowRevisionSummary["state"]; readonly origin: FlowRevisionSummary["origin"]; readonly basedOn: number | null }

function fakeApi() {
  const revisions: Stored[] = [];
  let confirmed: number | null = null;
  const calls: string[] = [];
  const detail = (): FlowDetail => {
    const latest = revisions.at(-1)!;
    return {
      id, project: "local:rhino", title: latest.definition.title, description: "", latestRevision: revisions.length, confirmedRevision: confirmed,
      pending: revisions.filter((revision) => revision.state === "pending").length, topic: "topic-1", createdAt: 1, updatedAt: 1,
      revisions: revisions.map((revision, index) => ({
        revision: index + 1, title: revision.definition.title, origin: revision.origin, basedOn: revision.basedOn, proposedAt: 1,
        confirmedAt: revision.state === "confirmed" ? 2 : null, confirmedBy: revision.state === "confirmed" ? "owner@example.com" : null, discardedAt: null, state: revision.state,
      })),
    };
  };
  const ok = <T,>(value: T): Promise<Answer<T>> => Promise.resolve({ ok: true, value });
  const api: FlowApi = {
    flows: () => ok({ flows: revisions.length === 0 ? [] : [detail()] }),
    flow: () => ok({ flow: detail() }),
    revision: (_flow, revision) => {
      const found = revisions[revision - 1]!;
      return ok({ revision: { ...detail().revisions[revision - 1]!, definition: found.definition, problems: checkFlowDefinition(found.definition, { runnable: true }).problems } });
    },
    create: (project, definition) => {
      calls.push(`create ${project}`);
      revisions.push({ definition: definition as FlowDefinition, state: "pending", origin: "editor", basedOn: null });
      return ok({ flow: detail() });
    },
    propose: (_flow, definition, basedOn) => {
      calls.push(`propose ${basedOn}`);
      const checked = checkFlowDefinition(definition);
      if (!checked.ok) return Promise.resolve({ ok: false, error: "invalid_flow" });
      revisions.push({ definition: checked.definition, state: "pending", origin: "editor", basedOn });
      return ok({ flow: detail(), revision: revisions.length });
    },
    confirm: (_flow, revision) => {
      calls.push(`confirm ${revision}`);
      revisions.forEach((stored, index) => { if (stored.state === "pending" && index + 1 < revision) stored.state = "superseded"; });
      revisions[revision - 1]!.state = "confirmed";
      confirmed = revision;
      return ok({ flow: detail() });
    },
    discard: (_flow, revision) => {
      calls.push(`discard ${revision}`);
      revisions[revision - 1]!.state = "discarded";
      return ok({ flow: detail() });
    },
    importFile: () => ok({ flow: detail(), revision: revisions.length }),
    exportHref: (flow, revision) => `/api/flows/${flow}/revisions/${revision}/export`,
  };
  return { api, calls, revisions, brain: (definition: FlowDefinition) => revisions.push({ definition, state: "pending", origin: "brain", basedOn: revisions.length }) };
}

function Page({ api, topics }: { readonly api: FlowApi; readonly topics: (topic: string | null) => void }) {
  const [flow, setFlow] = useState<string | undefined>(undefined);
  return <FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={flow} selectFlow={(next) => setFlow(next ?? undefined)}
    topicChanged={topics} conversation={<p className="topic-stub">topic</p>} api={api} />;
}

const settle = async () => { for (let index = 0; index < 5; index++) await act(async () => { await Promise.resolve(); }); };
const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent?.includes(label))!;
const click = async (element: Element) => { await act(async () => { (element as HTMLElement).click(); }); await settle(); };
const choose = async (select: HTMLSelectElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
};
const problems = () => host.querySelector(".flows-status .chip--bad, .flows-status .chip--accent:last-of-type")?.textContent;
const selectNode = (node: string) => click(host.querySelector(`.flow-node[data-node='${node}'] .flow-node-head`)!);

it("builds a flow with every kind of node, shows and fixes its problems, saves and confirms it", async () => {
  const fake = fakeApi();
  const topics: (string | null)[] = [];
  await act(async () => root.render(<Page api={fake.api} topics={(topic) => topics.push(topic)} />));
  await settle();
  expect(host.textContent).toContain(text("flows.listEmpty"));

  await click(button(text("flows.new")));
  expect(fake.calls).toEqual(["create local:rhino"]);
  expect(host.querySelector(".flows-item[aria-current='true']")?.textContent).toContain(text("flows.newTitle"));
  expect(topics.at(-1)).toBe("topic-1");
  expect(host.querySelector(".flow-node[data-node='trigger-1']")).not.toBeNull();

  for (const kind of flowNodeKinds) await click(host.querySelector(`.flows-add--${kind}`)!);
  expect([...host.querySelectorAll(".flow-node")].map((node) => node.getAttribute("data-node"))).toEqual(
    ["trigger-1", "trigger-2", "input-1", "agent-1", "script-1", "check-1", "approval-1", "output-1"]);
  expect(host.textContent).toContain(text("flows.unsaved"));
  expect(problems()).toBe(text("flows.problems", { count: 1 }));
  expect(host.querySelector(".flow-node[data-node='output-1']")?.classList.contains("has-problem")).toBe(true);
  expect(host.querySelector(".flows-problems--all")?.textContent).toContain(text("flows.rule.missing-input"));

  await selectNode("agent-1");
  const inputs = host.querySelectorAll<HTMLFieldSetElement>(".flows-inspector .flows-ports-edit")[0]!;
  await click([...inputs.querySelectorAll("button")].find((item) => item.textContent === text("flows.addPort"))!);
  await selectNode("agent-1");
  const outputs = host.querySelectorAll<HTMLFieldSetElement>(".flows-inspector .flows-ports-edit")[1]!;
  await click([...outputs.querySelectorAll("button")].find((item) => item.textContent === text("flows.addPort"))!);
  expect(problems()).toBe(text("flows.problems", { count: 2 }));
  await choose(host.querySelector<HTMLSelectElement>(".flows-inspector select[name='connect-input_1']")!, "input-1.file");
  await settle();
  expect(problems()).toBe(text("flows.problems", { count: 1 }));

  await selectNode("output-1");
  await choose(host.querySelector<HTMLSelectElement>(".flows-inspector select[name='connect-result']")!, "agent-1.result");
  await settle();
  expect(problems()).toBe(text("flows.valid"));
  expect(host.querySelectorAll("svg .flow-edge")).toHaveLength(2);
  const agent = host.querySelector(".flow-node[data-node='agent-1']")!;
  expect(agent.querySelectorAll(".flow-ports--input .flow-port")).toHaveLength(1);
  expect(agent.querySelectorAll(".flow-ports--output .flow-port")).toHaveLength(2);

  await click(button(text("flows.save")));
  expect(fake.calls.at(-1)).toBe("propose 1");
  expect(fake.revisions).toHaveLength(2);
  expect(host.textContent).not.toContain(text("flows.unsaved"));
  await click(button(text("flows.confirm", { revision: 2 })));
  expect(fake.calls.at(-1)).toBe("confirm 2");
  expect(host.textContent).toContain(text("flows.runnable", { revision: 2 }));
  expect([...host.querySelectorAll(".flows-revision .chip")].map((chip) => chip.textContent)).toEqual([
    text("flows.state.confirmed"), text("flows.origin.editor"), text("flows.state.superseded"), text("flows.origin.editor"),
  ]);
});

it("shows a brain revision as pending with its changes highlighted until the owner discards it", async () => {
  const fake = fakeApi();
  const graph = { nodes: [{ id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } }], edges: [] } satisfies FlowDefinition["graph"];
  await fake.api.create("local:rhino", { title: "Flow", graph });
  await fake.api.confirm(id, 1);
  fake.brain({ title: "Flow", graph: { nodes: [...graph.nodes, { id: "plan", kind: "agent", title: "Plan", prompt: "Plan it.", inputs: [], outputs: [] }], edges: [] } });
  await act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  expect(host.querySelector(".flow-node[data-node='plan']")?.classList.contains("is-added")).toBe(true);
  expect(host.querySelector(".flow-node[data-node='start']")?.classList.contains("is-added")).toBe(false);
  expect(host.textContent).toContain(text("flows.pendingNotice", { revision: 2, origin: text("flows.origin.brain") }));
  expect(host.querySelector(".flows-revision")?.textContent).toContain(text("flows.diff", { added: 1, removed: 0, changed: 0, edgesAdded: 0, edgesRemoved: 0 }));
  await click(button(text("flows.discard", { revision: 2 })));
  expect(fake.calls.at(-1)).toBe("discard 2");
  expect(host.querySelector(".flows-revision .chip")?.textContent).toBe(text("flows.state.discarded"));
});

it("lists the steps of a flow in run order for the read-only phone view", async () => {
  const fake = fakeApi();
  await fake.api.create("local:rhino", {
    title: "Flow",
    graph: {
      nodes: [
        { id: "tell", kind: "output", title: "Tell", destination: { type: "topic" }, inputs: [{ name: "plan", kind: "text" }] },
        { id: "plan", kind: "agent", title: "Plan", prompt: "Plan it.", inputs: [], outputs: [{ name: "plan", kind: "text" }] },
      ],
      edges: [{ from: { node: "plan", port: "plan" }, to: { node: "tell", port: "plan" } }],
    },
  });
  await act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  const steps = [...host.querySelectorAll(".flows-steps .flows-step")];
  expect(steps.map((step) => step.querySelector("strong")?.textContent)).toEqual(["Plan", "Tell"]);
  expect(steps[0]?.textContent).toContain(`plan (${text("flows.port.text")})`);
});
