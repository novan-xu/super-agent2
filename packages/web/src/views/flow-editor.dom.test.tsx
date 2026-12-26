import { text } from "@super-agent2/catalog";
import { checkFlowDefinition, distilFlowDefinition, type FlowDefinition, type FlowDetail, flowPaletteKinds, type FlowProposalCard, type FlowRevisionSummary, type FlowRun, type ModuleLibraryState, type ModuleManifest, type ModulePromotion, projectEditsOf } from "@super-agent2/protocol";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Answer } from "../hub/api.js";
import type { FlowApi } from "../hub/flow-api.js";
import { loadFlowDraft } from "../live/device-drafts.js";
import { FlowsView } from "./FlowsView.js";
import type { ProjectItem } from "./ProjectTabs.js";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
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
  const runs: FlowRun[] = [];
  const cards: FlowProposalCard[] = [];
  const library: { state: ModuleLibraryState } = { state: { library: null, suggested: "novan-xu/super-agent-modules", modules: [], problems: [], refreshedAt: null } };
  const promotions: ModulePromotion[] = [];
  const detail = (): FlowDetail => {
    const latest = revisions.at(-1)!;
    return {
      id, project: "local:rhino", title: latest.definition.title, description: "", latestRevision: revisions.length, confirmedRevision: confirmed,
      pending: revisions.filter((revision) => revision.state === "pending").length, topic: "topic-1", scheduled: false, triggers: [], createdAt: 1, updatedAt: 1,
      ...(latest.origin === "editor" && latest.basedOn !== null && latest.state === "pending" ? { completion: "pending" as const } : {}),
      revisions: revisions.map((revision, index) => ({
        revision: index + 1, title: revision.definition.title, origin: revision.origin, basedOn: revision.basedOn, proposedAt: 1,
        confirmedAt: revision.state === "confirmed" ? 2 : null, confirmedBy: revision.state === "confirmed" ? "owner@example.com" : null, discardedAt: null, state: revision.state,
      })),
    };
  };
  const ok = <T,>(value: T): Promise<Answer<T>> => Promise.resolve({ ok: true, value });
  const api: FlowApi = {
    peers: () => ok({ peers: [] }),
    sync: () => ok({ peers: [], blocked: 0 }),
    setSync: () => ok({ flow: detail() }),
    flows: () => ok({ flows: revisions.length === 0 ? [] : [detail()] }),
    all: () => ok({ flows: revisions.length === 0 ? [] : [detail()] }),
    act: (_flow, action) => {
      calls.push(`act ${action}`);
      return ok(action === "delete" ? { deleted: true as const } : { flow: detail() });
    },
    legacyProposal: () => ok({ flow: id }),
    conversation: (project) => ok({ topic: project === null ? "daily-topic" : project.toLowerCase() === "local:rhino" ? "topic-1" : "repo-topic" }),
    flow: () => ok({ flow: detail() }),
    layout: (_flow, node, position) => { calls.push(`layout ${node} ${position.x} ${position.y}`); return ok({}); },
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
      const checked = checkFlowDefinition(definition, { sketch: true });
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
    runs: () => ok({ runs: [...runs].reverse() }),
    startRun: (_flow, inputs) => {
      calls.push(`run ${JSON.stringify(inputs)}`);
      const run: FlowRun = {
        ticket: runs.length + 1, reference: `AA-${runs.length + 1}`, flow: id, revision: confirmed ?? 1, state: "working", createdAt: 1, resumeOf: null,
        nodes: {}, notes: {}, approval: null, resumable: false,
      };
      runs.push(run);
      return ok({ run });
    },
    decide: (ticket, approval, decision) => {
      calls.push(`decide ${ticket} ${approval} ${decision.approved} ${decision.comment ?? ""}`);
      const index = runs.findIndex((run) => run.ticket === ticket);
      runs[index] = { ...runs[index]!, approval: { ...runs[index]!.approval!, decision: decision.approved ? "approved" : "rejected", comment: decision.comment ?? null } };
      return ok({ run: runs[index]! });
    },
    resume: (ticket) => {
      calls.push(`resume ${ticket}`);
      return ok({ run: null });
    },
    proposals: () => ok({ proposals: [...cards] }),
    modules: () => ok({ library: library.state }),
    enableModules: (name) => {
      calls.push(`enable ${name}`);
      library.state = { ...library.state, library: name, refreshedAt: 1 };
      return ok({ library: library.state });
    },
    refreshModules: () => ok({ library: library.state }),
    promote: (flow, node) => {
      calls.push(`promote ${node}`);
      const promotion = { flow, node, library: library.state.library!, id: "draft-letter", version: "0.1.0", issue: 3, url: "https://github.com/novan-xu/super-agent-modules/issues/3", createdAt: 1 };
      promotions.push(promotion);
      return ok({ promotion });
    },
    promotions: () => ok({ promotions: [...promotions] }),
    decideProposal: (ticket, index, accept) => {
      calls.push(`proposal ${ticket} ${index} ${accept}`);
      const position = cards.findIndex((card) => card.ticket === ticket && card.index === index);
      cards[position] = { ...cards[position]!, state: accept ? "accepted" : "declined", decidedAt: 2, result: accept ? { ticket: 9, reference: "AA-9", flow: null, revision: null } : null };
      return ok({ proposal: cards[position]! });
    },
  };
  return { api, calls, revisions, runs, cards, library, brain: (definition: FlowDefinition) => revisions.push({ definition, state: "pending", origin: "brain", basedOn: revisions.length }) };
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
const problems = () => host.querySelector(".flows-status .z-badge-variant-destructive-light, .flows-status .z-badge-variant-primary-light:last-of-type")?.textContent;
const selectNode = (node: string) => click(host.querySelector(`.flow-node[data-node='${node}'] .flow-node-head`)!);

it("keeps one project conversation while the selected flow changes and names the flow in focus", async () => {
  const fake = fakeApi();
  const asked: (string | null)[] = [];
  const api: FlowApi = { ...fake.api, conversation: (project) => { asked.push(project); return fake.api.conversation(project); } };
  const topics: (string | null)[] = [];
  await act(async () => root.render(<Page api={api} topics={(topic) => topics.push(topic)} />));
  await settle();
  expect(topics.at(-1)).toBe("topic-1");
  expect(host.querySelector(".flows-topic .topic-stub")).not.toBeNull();
  expect(host.querySelector(".flows-focus")?.textContent).toBe(text("flows.focusNone"));
  await click(button(text("flows.new")));
  expect(host.querySelector(".flows-focus")?.textContent).toBe(text("flows.focus", { flow: text("flows.newTitle") }));
  expect(topics.at(-1)).toBe("topic-1");
  expect(asked).toEqual(["local:rhino"]);
  expect(host.querySelector(".flows")?.getAttribute("data-phone-pane")).toBe("flows");
  await click(button(text("flows.phone.conversation")));
  expect(host.querySelector(".flows")?.getAttribute("data-phone-pane")).toBe("conversation");
  await click(button(text("flows.phone.flows")));
  expect(host.querySelector(".flows")?.getAttribute("data-phone-pane")).toBe("flows");
});

it("shows the empty canvas and conversation when there are no flows", async () => {
  const fake = fakeApi();
  await act(async () => root.render(<FlowsView projects={[]} selected={undefined} localProjects={[]} machines={[]} api={fake.api} />));
  await settle();
  expect(host.querySelector(".flows-head [role=tab]")).toBeNull();
  expect(host.textContent).not.toContain(text("flows.noPinned"));
  expect(host.querySelectorAll(".flows-canvas-empty")).toHaveLength(1);
  expect(host.querySelector(".flows-list .empty")).toBeNull();
  expect(host.querySelector(".flows-chat")).not.toBeNull();
  await click(host.querySelector(".flows-empty-new")!);
  expect(fake.calls).toContain("create null");
});

it("saves a node drag without making a revision", async () => {
  const fake = fakeApi();
  await act(async () => root.render(<Page api={fake.api} topics={() => undefined} />));
  await settle();
  await click(button(text("flows.new")));
  const node = host.querySelector(".flow-node[data-node='trigger-1']")!;
  const surface = host.querySelector(".flow-surface")!;
  await act(async () => {
    node.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 24, clientY: 32 }));
    surface.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 150, clientY: 160 }));
    surface.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 150, clientY: 160 }));
  });
  await settle();
  expect(fake.calls).toContain("layout trigger-1 150 152");
  expect(fake.revisions).toHaveLength(1);
  expect(host.textContent).not.toContain(text("flows.unsaved"));
  expect(button(text("flows.save")).disabled).toBe(true);
});

it("builds a flow with every kind of node, shows and fixes its problems, saves and confirms it", async () => {
  const fake = fakeApi();
  const topics: (string | null)[] = [];
  await act(async () => root.render(<Page api={fake.api} topics={(topic) => topics.push(topic)} />));
  await settle();
  expect(host.textContent).toContain(text("flows.listEmpty"));
  expect(host.querySelectorAll(".flows-canvas-empty")).toHaveLength(1);
  expect(host.querySelector(".flows-chat")).not.toBeNull();

  await click(button(text("flows.new")));
  expect(fake.calls).toEqual(["create local:rhino"]);
  expect(host.querySelector(".flows-item[aria-current='true']")?.textContent).toContain(text("flows.newTitle"));
  expect(topics.at(-1)).toBe("topic-1");
  expect(host.querySelector(".flows-chat")).not.toBeNull();
  expect(host.querySelector(".flows-chat .topic-stub")?.textContent).toBe("topic");
  expect(host.querySelector(".flows-head [role=tab]")?.textContent).toBe(text("flows.newTitle"));
  expect(host.querySelector(".flow-node[data-node='trigger-1']")).not.toBeNull();

  for (const kind of flowPaletteKinds) {
    await click(host.querySelector(".flow-search-hint")!);
    const choice = kind === "output" ? "output lark" : kind;
    await click(host.querySelector(`[data-choice^='${choice}']`)!);
  }
  expect([...host.querySelectorAll(".flow-node")].map((node) => node.getAttribute("data-node"))).toEqual(
    ["trigger-1", "trigger-2", "input-1", "agent-1", "script-1", "check-1", "approval-1", "output-1"]);
  expect(host.textContent).toContain(text("flows.unsaved"));
  expect(problems()).toBe(text("flows.problems", { count: 1 }));
  expect(host.querySelector(".flow-node[data-node='output-1']")?.classList.contains("has-problem")).toBe(true);
  expect(host.querySelector(".flows-problems--all")?.textContent).toContain(text("flows.rule.missing-input"));

  for (const id of ["script-1", "check-1"]) {
    await selectNode(id);
    const chip = host.querySelector(`.flow-node[data-node='${id}'] [data-field=timeoutMinutes]`)!;
    expect(chip.textContent).toContain("30");
    await click(chip);
    const input = host.querySelector<HTMLInputElement>("input[name=timeoutMinutes]")!;
    await act(async () => {
      input.value = "90";
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
  }
  await selectNode("agent-1");
  const inputs = host.querySelector(".flow-node[data-node='agent-1'] .flow-ports--input")!;
  const outputs = host.querySelector(".flow-node[data-node='agent-1'] .flow-ports--output")!;
  await click(inputs.querySelector(".flow-add-port")!);
  await choose(inputs.querySelector("select")!, "file");
  await click(outputs.querySelector(".flow-add-port")!);
  await choose(outputs.querySelector("select")!, "text");
  expect(problems()).toBe(text("flows.problems", { count: 2 }));
  await choose(host.querySelector<HTMLSelectElement>(".flow-node[data-node='agent-1'] select[name='connect-input_1']")!, "input-1.file");
  await settle();
  expect(problems()).toBe(text("flows.problems", { count: 1 }));

  expect(host.querySelector(".flow-node[data-node='output-1'] .flow-node-kind")?.textContent).toBe(text("flows.destination.lark"));
  await selectNode("output-1");
  await click(host.querySelector(".flow-node[data-node='output-1'] .flow-port-name")!);
  await choose(host.querySelector<HTMLSelectElement>(".flow-node[data-node='output-1'] select[name='connect-result']")!, "agent-1.result");
  await settle();
  expect(problems()).toBe(text("flows.valid"));
  expect(host.querySelectorAll("svg .flow-edge")).toHaveLength(2);
  const agent = host.querySelector(".flow-node[data-node='agent-1']")!;
  expect(agent.querySelectorAll(".flow-ports--input .flow-port")).toHaveLength(1);
  expect(agent.querySelectorAll(".flow-ports--output .flow-port")).toHaveLength(2);

  expect(loadFlowDraft(id)?.base).toBe(1);
  await click(button(text("flows.save")));
  expect(loadFlowDraft(id)).toBeNull();
  expect(fake.calls.at(-1)).toBe("propose 1");
  for (const id of ["script-1", "check-1"]) expect(fake.revisions.at(-1)?.definition.graph.nodes.find((node) => node.id === id)).toMatchObject({ timeoutMinutes: 90 });
  expect(fake.revisions).toHaveLength(2);
  expect(host.textContent).not.toContain(text("flows.unsaved"));
  await click(button(text("flows.confirm", { revision: 2 })));
  expect(fake.calls.at(-1)).toBe("confirm 2");
  expect(host.textContent).toContain(text("flows.runnable", { revision: 2 }));
  expect([...host.querySelectorAll(".flows-revision .z-badge")].map((chip) => chip.textContent)).toEqual([
    text("flows.state.confirmed"), text("flows.origin.editor"), text("flows.state.superseded"), text("flows.origin.editor"),
  ]);
});

it("reloads a completed sketch, highlights the brain's edits and keeps the owner's wording visible", async () => {
  const fake = fakeApi();
  const start = { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } } as const;
  await fake.api.create("local:rhino", { title: "Flow", graph: { nodes: [start], edges: [] } });
  await fake.api.confirm(id, 1);
  const step = { id: "plan", kind: "agent", title: "", prompt: "", description: "整理模型", inputs: [], outputs: [{ name: "summary", kind: "untyped" }] } as const;
  await fake.api.propose(id, { title: "Flow", graph: { nodes: [start, step], edges: [] } }, 1);
  const props = { projects, selected: "local:rhino", localProjects: [], machines: [], flow: id, api: fake.api };
  await act(async () => root.render(<FlowsView {...props} />));
  await settle();
  expect(host.querySelector(".flows-status")?.textContent).toContain(text("flows.completing"));
  expect(button(text("flows.confirm", { revision: 2 })).disabled).toBe(true);
  fake.brain({ title: "Flow", graph: { nodes: [start, { ...step, title: "整理", prompt: "Organize the model.", inputs: [], outputs: [{ name: "summary", kind: "text" }] }], edges: [] } });
  await act(async () => root.render(<FlowsView {...props} update={{ type: "flows.changed", project: props.selected, flow: id }} />));
  await settle();
  const node = host.querySelector(".flow-node[data-node='plan']")!;
  expect(node.classList.contains("is-changed")).toBe(true);
  expect(node.querySelector(".flow-node-description")?.textContent).toBe(step.description);
  expect(host.querySelector(".flows-status")?.textContent).not.toContain(text("flows.completing"));
  await click(button(text("flows.confirm", { revision: 3 })));
  expect(fake.calls.at(-1)).toBe("confirm 3");
});

it("shows the revision and the flows it missed after a reconnection", async () => {
  const fake = fakeApi();
  const definition: FlowDefinition = { title: "Flow", graph: { nodes: [{ id: "step", kind: "agent", title: "Plan", prompt: "Plan.", inputs: [], outputs: [] }], edges: [] } };
  await fake.api.create("local:rhino", definition);
  let reachable = true;
  let lists = 0;
  let runs = 0;
  const api: FlowApi = {
    ...fake.api,
    all: async () => { lists += 1; return fake.api.all(); },
    runs: async (...args) => { runs += 1; return fake.api.runs(...args); },
    flow: async (...args) => reachable ? fake.api.flow(...args) : { ok: false, error: "network" },
  };
  const props = { projects, selected: "local:rhino", localProjects: [], machines: [], flow: id, api };
  await act(async () => root.render(<FlowsView {...props} connections={1} />));
  await settle();
  expect(host.textContent).toContain(text("flows.confirm", { revision: 1 }));
  const before = { lists, runs };
  fake.brain({ ...definition, title: "Completed" });
  reachable = false;
  await act(async () => root.render(<FlowsView {...props} connections={2} />));
  await settle();
  expect(host.textContent).toContain(text("flows.confirm", { revision: 1 }));
  reachable = true;
  await act(async () => root.render(<FlowsView {...props} connections={3} />));
  await settle();
  expect(host.textContent).toContain(text("flows.confirm", { revision: 2 }));
  expect({ lists, runs }).toEqual({ lists: before.lists + 2, runs: before.runs + 2 });
});

it("preserves a local edit made while a live revision is loading", async () => {
  const fake = fakeApi();
  const definition: FlowDefinition = { title: "Flow", graph: { nodes: [{ id: "step", kind: "agent", title: "Plan", prompt: "Plan.", inputs: [], outputs: [] }], edges: [] } };
  await fake.api.create("local:rhino", definition);
  const paused = Promise.withResolvers<void>();
  let slow = false;
  const api: FlowApi = { ...fake.api, flow: async (...args) => {
    if (slow) await paused.promise;
    return fake.api.flow(...args);
  } };
  const props = { projects, selected: "local:rhino", localProjects: [], machines: [], flow: id, api };
  await act(async () => root.render(<FlowsView {...props} />));
  await settle();
  slow = true;
  fake.brain({ ...definition, title: "Completed" });
  await act(async () => root.render(<FlowsView {...props} update={{ type: "flows.changed", project: props.selected, flow: id }} />));
  const field = host.querySelector<HTMLTextAreaElement>("textarea.flow-node-content")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Also list changes.");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => paused.resolve());
  await settle();
  expect(field.value).toBe("Also list changes.");
  expect(host.querySelector(".flows-status")?.textContent).toContain(text("flows.unsaved"));
  expect(host.querySelector(".flows-reload")?.textContent).toContain(text("flows.newerRevision", { revision: 2 }));
  await act(async () => root.render(null));
  await act(async () => root.render(<FlowsView {...props} />));
  await settle();
  expect(host.querySelector<HTMLTextAreaElement>("textarea.flow-node-content")?.value).toBe("Also list changes.");
  expect(host.textContent).toContain(text("flows.restored"));
  expect(host.textContent).toContain(text("flows.draftBase", { revision: 1 }));
  expect(button(text("flows.save")).disabled).toBe(true);
  await click(host.querySelector<HTMLButtonElement>(".flows-reload")!);
  expect(host.querySelector<HTMLTextAreaElement>("textarea.flow-node-content")?.value).toBe("Plan.");
  expect(host.textContent).not.toContain(text("flows.restored"));
});

it("reads each confirmed revision once, then only new and pending ones", async () => {
  const fake = fakeApi();
  const start = { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } } as const;
  const sketch = (title: string): FlowDefinition => ({ title, graph: { nodes: [start], edges: [] } });
  await fake.api.create("local:rhino", sketch("Flow 1"));
  await fake.api.confirm(id, 1);
  for (let revision = 2; revision <= 10; revision++) {
    await fake.api.propose(id, sketch(`Flow ${revision}`), revision - 1);
    await fake.api.confirm(id, revision);
  }
  const read: number[] = [];
  const api: FlowApi = { ...fake.api, revision: (flow, revision) => { read.push(revision); return fake.api.revision(flow, revision); } };
  const props = { projects, selected: "local:rhino", localProjects: [], machines: [], flow: id, api };
  const change = async () => {
    read.length = 0;
    await act(async () => root.render(<FlowsView {...props} update={{ type: "flows.changed", project: props.selected, flow: id }} />));
    await settle();
  };
  await act(async () => root.render(<FlowsView {...props} />));
  await settle();
  expect(read).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  fake.brain(sketch("Flow 11"));
  await change();
  expect(read).toEqual([11]);
  await change();
  expect(read).toEqual([11]);
  await fake.api.confirm(id, 11);
  await change();
  expect(read).toEqual([11]);
  await change();
  expect(read).toEqual([]);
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
  expect(host.querySelector(".flows-revision .z-badge")?.textContent).toBe(text("flows.state.discarded"));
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

it("starts a run with the owner's inputs, shows node states on the canvas and sends the owner's approval", async () => {
  const fake = fakeApi();
  const graph = {
    nodes: [
      { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } },
      { id: "brief", kind: "input", title: "Brief", source: { type: "owner", ask: "What should it say?" }, outputs: [{ name: "brief", kind: "text" }] },
      { id: "draft", kind: "agent", title: "Draft", prompt: "Draft it.", inputs: [{ name: "brief", kind: "text" }], outputs: [{ name: "draft", kind: "text" }] },
      { id: "review", kind: "approval", title: "Review", summary: "Read it.", inputs: [{ name: "draft", kind: "text" }], outputs: [{ name: "draft", kind: "text" }] },
    ],
    edges: [
      { from: { node: "brief", port: "brief" }, to: { node: "draft", port: "brief" } },
      { from: { node: "draft", port: "draft" }, to: { node: "review", port: "draft" } },
    ],
  } satisfies FlowDefinition["graph"];
  await fake.api.create("local:rhino", { title: "Letter", graph });
  await act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  expect(host.querySelector<HTMLButtonElement>(".flows-run-start")?.disabled).toBe(true);
  expect(host.textContent).toContain(text("flows.run.none"));
  await click(button(text("flows.confirm", { revision: 1 })));
  await click(host.querySelector(".flows-run-start")!);
  const field = host.querySelector<HTMLTextAreaElement>(".flows-run-form textarea[name='run-brief']")!;
  expect(host.querySelector(".flows-run-form")?.textContent).toContain("What should it say?");
  expect(host.querySelector<HTMLButtonElement>(".flows-run-form button[type=submit]")?.disabled).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Thank the gardener.");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { host.querySelector<HTMLFormElement>(".flows-run-form")!.requestSubmit(); });
  await settle();
  expect(fake.calls.at(-1)).toBe('run {"brief":"Thank the gardener."}');
  expect(host.querySelector(".flows-run-form")).toBeNull();
  expect(host.querySelector(".flows-run[aria-current='true']")?.textContent).toContain("AA-1");

  fake.runs[0] = { ...fake.runs[0]!, nodes: { start: "done", brief: "done", draft: "done", review: "waiting" }, notes: { draft: "Drafted the reply." }, outputs: { draft: { draft: "Dear gardener" } },
    approval: { id: "00000000-0000-4000-8000-0000000000aa", node: "review", title: "Review", writeBacks: [{ target: "/share/Report.xlsx", size: 123 }], summary: "Read it.\n\ndraft:\nDear gardener", images: [{ name: "a.png", data: "data:image/png;base64,iVBORw==" }], decision: null, comment: null } };
  await act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={fake.api}
    update={{ type: "flows.changed", flow: id, project: "local:rhino" }} />));
  await settle();
  expect(host.querySelector(".flow-node[data-node='draft']")?.classList.contains("run-done")).toBe(true);
  expect(host.querySelector(".flow-node[data-node='draft'] .flow-node-note")?.textContent).toBe("Drafted the reply.");
  await selectNode("draft");
  expect(host.querySelectorAll(".flow-edge title")[1]?.textContent).toContain("Dear gardener");
  expect(host.querySelector(".flow-node[data-node='review']")?.classList.contains("run-waiting")).toBe(true);
  expect(host.querySelector(".flow-node[data-node='review'] .flow-node-run")?.textContent).toBe(text("flows.run.node.waiting"));
  fake.runs.push({ ...fake.runs[0]!, ticket: 2, reference: "AC-2", state: "stopped", nodes: { review: "failed" }, approval: null, resumable: true });
  await act(async () => root.render(<FlowsView key="reopened" projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  expect(host.querySelector(".flows-run[aria-current=true]")?.textContent).toContain("AA-1");
  expect(host.querySelector<HTMLButtonElement>(".flows-run-start")?.disabled).toBe(true);
  expect(host.querySelector<HTMLButtonElement>(".flows-resume")?.disabled).toBe(true);
  await click(host.querySelector(".flows-run[data-state=stopped]")!);
  expect(host.querySelector(".flows-run[aria-current=true]")?.textContent).toContain("AC-2");
  expect(host.querySelector(".flows-run[aria-current=true] + ul")?.textContent).toContain(`Review · ${text("flows.run.node.failed")}`);
  expect(host.querySelector(".flow-node[data-node=review]")?.classList.contains("run-waiting")).toBe(true);
  expect(host.querySelector(".flows-active-run")?.textContent).toContain("AA-1");
  await click(host.querySelector(".flows-active-run")!);
  expect(host.querySelector(".flows-activity")?.getAttribute("data-open")).toBe("true");
  expect(host.querySelector(".flows-run[aria-current=true]")?.textContent).toContain("AA-1");
  await click(host.querySelector(".flows-run[data-state=stopped]")!);
  const approval = host.querySelector(".flows-approval")!;
  expect(approval.textContent).toContain("Dear gardener");
  expect(approval.textContent).toContain("/share/Report.xlsx · 123 字节");
  expect(approval.querySelector("img")?.getAttribute("src")).toBe("/api/tickets/1/approvals/00000000-0000-4000-8000-0000000000aa/images/0");
  const comment = approval.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(comment, "Warmer, please.");
    comment.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(approval.querySelector(".flows-reject")!);
  expect(fake.calls.at(-1)).toBe("decide 1 00000000-0000-4000-8000-0000000000aa false Warmer, please.");
  expect(host.querySelector(".flows-approval")).toBeNull();
  expect(host.querySelector(".flows-active-run")?.textContent).toBe(text("flows.run.active", { reference: "AA-1" }));
  expect(host.querySelector(".flows-run[aria-current=true]")?.textContent).toContain(text("flows.run.decided.rejected", { comment: "Warmer, please." }));

  fake.runs.pop();
  fake.runs[0] = { ...fake.runs[0]!, state: "stopped", resumable: true };
  await act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={fake.api}
    update={{ type: "flows.changed", flow: id, project: "local:rhino" }} />));
  await settle();
  await click(host.querySelector(".flows-resume")!);
  expect(fake.calls.at(-1)).toBe("resume 1");
});

it("opens the active run after another tab wins a start or resume", async () => {
  const fake = fakeApi();
  await fake.api.create("local:rhino", { title: "Letter", graph: { nodes: [{ id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } }], edges: [] } });
  await fake.api.confirm(id, 1);
  await fake.api.startRun(id, {});
  const first = fake.runs[0]!;
  fake.runs[0] = { ...first, state: "stopped", resumable: true };
  const conflict = async () => {
    fake.runs.push({ ...first, ticket: 2, reference: "AB-2", state: "waiting" });
    return { ok: false, error: "conflict", reason: "Run AB-2 is already active for this flow." } as const;
  };
  const api = { ...fake.api, startRun: conflict, resume: conflict };
  for (const selector of [".flows-run-start", ".flows-resume"]) {
    fake.runs.splice(1);
    await act(async () => root.render(<FlowsView key={selector} projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={api} />));
    await settle();
    await click(host.querySelector(selector)!);
    expect(host.querySelector(".flows-active-run")?.textContent).toContain("AB-2");
    expect(host.querySelector(".flows-run[aria-current=true]")?.textContent).toContain("AB-2");
    expect(host.querySelector(".flows-message")).toBeNull();
  }
});

it("keeps the new active run when an earlier history refresh arrives late", async () => {
  const fake = fakeApi();
  await fake.api.create("local:rhino", { title: "Letter", graph: { nodes: [{ id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } }], edges: [] } });
  await fake.api.confirm(id, 1);
  await fake.api.startRun(id, {});
  const stopped = { ...fake.runs[0]!, state: "stopped", resumable: true };
  fake.runs[0] = stopped;
  const pending = Promise.withResolvers<Awaited<ReturnType<FlowApi["runs"]>>>();
  const runs = vi.fn(fake.api.runs);
  const api = { ...fake.api, runs };
  const refresh = () => act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={api}
    update={{ type: "flows.changed", flow: id, project: "local:rhino" }} />));
  await refresh();
  expect(host.querySelector(".flows-run[aria-current=true]")?.textContent).toContain(stopped.reference);
  runs.mockReturnValueOnce(pending.promise);
  await refresh();
  await fake.api.startRun(id, {});
  await refresh();
  await act(async () => pending.resolve({ ok: true, value: { runs: [stopped] } }));
  expect(host.querySelector(".flows-run[aria-current=true]")?.textContent).toContain("AA-2");
  expect(host.querySelector<HTMLButtonElement>(".flows-run-start")?.disabled).toBe(true);
});

it("lists every flow on the all tab with its triggers, filters by trigger and pauses and deletes a scheduled flow", async () => {
  const fake = fakeApi();
  await fake.api.create("local:rhino", { title: "Weekly", graph: { nodes: [{ id: "when", kind: "trigger", title: "When", trigger: { type: "cron", cron: "0 9 * * 1" } }], edges: [] } });
  const triggered: FlowDetail = {
    ...((await fake.api.flow(id)) as { ok: true; value: { flow: FlowDetail } }).value.flow,
    project: null, scheduled: true, triggers: [{ node: "when", trigger: { type: "cron", cron: "0 9 * * 1" }, state: "active", nextAt: Date.UTC(2026, 10, 30, 9) }],
  };
  const plain: FlowDetail = { ...triggered, id: "00000000-0000-4000-8000-000000000002", title: "Manual", scheduled: false, triggers: [] };
  const api: FlowApi = { ...fake.api, all: () => Promise.resolve({ ok: true, value: { flows: [triggered, plain] } }), flow: () => Promise.resolve({ ok: true, value: { flow: triggered } }) };
  await act(async () => root.render(<FlowsView projects={projects} selected={undefined} localProjects={[]} machines={[]} flow={id} api={api} selectFlow={() => undefined} />));
  await settle();
  const items = [...host.querySelectorAll(".flows-item")];
  expect(items.map((item) => item.querySelector("strong")?.textContent)).toEqual(["Weekly", "Manual"]);
  expect(items[0]?.closest("section")?.querySelector("h3")?.textContent).toBe(text("flows.daily"));
  expect(items[0]?.querySelector(".flows-trigger")?.textContent).toContain(text("flows.trigger.label.cron", { cron: "0 9 * * 1" }));
  await click(host.querySelector(".flows-filter")!);
  expect([...host.querySelectorAll(".flows-item strong")].map((item) => item.textContent)).toEqual(["Weekly"]);
  expect(host.querySelector(".flows-run-start")).toBeNull();
  await click(host.querySelector(".flows-pause")!);
  expect(fake.calls.at(-1)).toBe("act pause");
  await click(host.querySelector(".flows-delete-flow")!);
  expect(fake.calls.at(-1)).toBe("act pause");
  expect(host.querySelector(".flows-delete-flow")?.textContent).toBe(text("flows.deleteConfirm"));
  await click(host.querySelector(".flows-delete-flow")!);
  expect(fake.calls.at(-1)).toBe("act delete");
});

it("adds the consolidation flow to a local project and lets the owner accept or decline each proposal", async () => {
  const fake = fakeApi();
  await act(async () => root.render(<Page api={fake.api} topics={() => undefined} />));
  await settle();
  await click(host.querySelector(".flows-add-menu")!);
  await click(document.querySelector(".flows-new-distil")!);
  expect(fake.calls).toEqual(["create local:rhino"]);
  expect(fake.revisions[0]?.definition).toEqual(distilFlowDefinition());
  expect(host.querySelector(".flows-proposals")?.textContent).toContain(text("flows.proposals.none"));

  const evidence = { runs: ["20261101-0900_survey", "20261102-0900_survey"], excerpts: ["sentences failed twice"] };
  const status = { kind: "status" as const, title: "Shorter status", content: "# Status\n\nThe survey is done.\n", evidence };
  const check = {
    kind: "check" as const, title: "Check sentences early", failure: "sentences | 00_rules/status.md:# two sentences on one line", name: "sentences-early",
    command: "node 00_rules/checks/sentences-early.mjs", script: { path: "00_rules/checks/sentences-early.mjs", content: "process.exitCode = 0;\n" }, rule: "Documents are checked for one sentence per line before a run ends.", evidence,
  };
  for (const [index, proposal] of [status, check].entries()) {
    fake.cards.push({ ticket: 7, reference: "AA-7", index, proposal, edits: projectEditsOf(proposal) ?? [], state: "pending", decidedAt: null, result: null });
  }
  await act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  const cards = host.querySelectorAll(".flows-proposal");
  expect(cards).toHaveLength(2);
  expect(cards[1]?.textContent).toContain("00_rules/checks/sentences-early.mjs");
  expect(cards[1]?.textContent).toContain(text("flows.proposals.evidence", { runs: evidence.runs.join("，") }));
  await click(cards[0]!.querySelector(".flows-proposal-decline")!);
  await click(host.querySelectorAll(".flows-proposal")[1]!.querySelector(".flows-proposal-accept")!);
  expect(fake.calls.slice(-2)).toEqual(["proposal 7 0 false", "proposal 7 1 true"]);
  expect([...host.querySelectorAll(".flows-proposal .card-actions .z-badge")].map((chip) => chip.textContent)).toEqual([text("flows.proposals.declined"), text("flows.proposals.accepted")]);
  expect(host.textContent).toContain(text("flows.proposals.resultRun", { reference: "AA-9" }));
  expect(host.querySelectorAll(".flows-proposal-accept")).toHaveLength(0);
});

it("enables the module library, adds a pinned module from the palette, upgrades it with the differences shown, and promotes a saved step", async () => {
  const fake = fakeApi();
  const graph = {
    nodes: [
      { id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } },
      { id: "draft", kind: "agent", title: "Draft", prompt: "Draft it.", inputs: [], outputs: [{ name: "draft", kind: "text" }] },
    ],
    edges: [],
  } satisfies FlowDefinition["graph"];
  await fake.api.create("local:rhino", { title: "Flow", graph });
  await act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  await click(host.querySelector(".flows-module-enable")!);
  expect(fake.calls.at(-1)).toBe("enable novan-xu/super-agent-modules");
  expect(host.textContent).toContain(text("flows.modules.none"));

  const manifest = (version: string, extra: Partial<ModuleManifest> = {}): ModuleManifest => ({
    schema: 1, id: "sheet", version, title: "Spreadsheet", description: "Builds a sheet.", node: { kind: "script", script: "scripts/run.mjs" },
    inputs: [{ name: "facts", kind: "json", required: false }], outputs: [{ name: "sheet", kind: "file" }], parameters: [{ name: "sheet", kind: "string", default: "Facts" }], ...extra,
  });
  const commit = (digit: string) => digit.repeat(40);
  fake.library.state = { ...fake.library.state, modules: [{ library: "novan-xu/super-agent-modules", id: "sheet", versions: [{ version: "1.0.0", commit: commit("a"), manifest: manifest("1.0.0") }] }] };
  await click(host.querySelector(".flows-module-refresh")!);
  await click(host.querySelector(".flow-search-hint")!);
  await click(host.querySelector("[data-choice='module sheet']")!);
  const added = fake.revisions.length === 1 ? host.querySelector(".flow-node[data-node='module-1']") : null;
  expect(added).not.toBeNull();
  expect(host.querySelector(".flows-module-pin")?.textContent).toBe(text("flows.modules.pinned", { id: "sheet", version: "1.0.0", library: "novan-xu/super-agent-modules" }));
  expect(host.textContent).toContain(text("flows.modules.latest"));

  fake.library.state = {
    ...fake.library.state,
    modules: [{
      library: "novan-xu/super-agent-modules", id: "sheet",
      versions: [
        { version: "1.1.0", commit: commit("b"), manifest: manifest("1.1.0", { outputs: [{ name: "sheet", kind: "file" }, { name: "log", kind: "text" }], parameters: [{ name: "sheet", kind: "string", default: "Facts" }, { name: "units", kind: "string", default: "mm" }] }) },
        { version: "1.0.0", commit: commit("a"), manifest: manifest("1.0.0") },
      ],
    }],
  };
  await click(host.querySelector(".flows-module-refresh")!);
  await selectNode("module-1");
  expect(host.querySelector(".flows-module-diff")?.textContent).toContain(text("flows.modules.diffOutputs", { changes: "+log" }));
  expect(host.querySelector(".flows-module-diff")?.textContent).toContain(text("flows.modules.diffParameters", { changes: "+units" }));
  await click(host.querySelector(".flows-module-upgrade-button")!);
  expect(host.querySelector(".flows-module-pin")?.textContent).toContain("1.1.0");
  expect(host.querySelectorAll(".flow-node[data-node='module-1'] .flow-ports--output .flow-port")).toHaveLength(2);

  await selectNode("draft");
  expect(host.querySelector<HTMLButtonElement>(".flows-module-promote")?.disabled).toBe(true);
  await click(button(text("flows.save")));
  await selectNode("draft");
  expect(host.querySelector<HTMLButtonElement>(".flows-module-promote")?.disabled).toBe(false);
  await click(host.querySelector(".flows-module-promote")!);
  expect(fake.calls.at(-1)).toBe("promote draft");
  expect(host.querySelector(".flows-module-promotion")?.textContent).toContain("#3");
});

it("keeps a node selected when the browser sends the click of a node press to the canvas that captured the pointer", async () => {
  const fake = fakeApi();
  await fake.api.create("local:rhino", { title: "Flow", graph: { nodes: [{ id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } }], edges: [] } });
  await act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  const head = host.querySelector(".flow-node[data-node='start'] .flow-node-head")!;
  const surface = host.querySelector(".flow-surface")!;
  await act(async () => { head.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })); });
  await act(async () => {
    surface.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0 }));
    surface.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(host.querySelector(".flow-node[data-node='start']")?.classList.contains("is-selected")).toBe(true);
  await act(async () => { surface.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 })); });
  await act(async () => {
    surface.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0 }));
    surface.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(host.querySelector(".flow-node.is-selected")).toBeNull();
});

it("edits the four drawing-set settings and saves schema and value edits together", async () => {
  const fake = fakeApi();
  const schema = {
    type: "object", required: ["drawing_set", "set_tag"], properties: {
      drawing_set: { type: "string", format: "folder-path", title: "Drawing folder", description: "Folder containing the drawings." },
      set_tag: { type: "string", description: "Drawing set tag", enum: ["draft", "final"] },
      rows: { type: "integer", minimum: 1, maximum: 20, description: "Rows per sheet" },
      run_name: { type: "string" },
    },
  };
  await fake.api.create(null, { title: "STN surfaces", graph: { nodes: [
    { id: "settings", title: "Run settings", kind: "input", source: { type: "parameters", schema, value: { drawing_set: "<yyyy-mm-dd>", rows: 2, run_name: "December" } }, outputs: [{ name: "settings", kind: "json", schema }] },
  ], edges: [] } });
  await act(async () => root.render(<FlowsView projects={[]} selected={null} localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  const card = host.querySelector(".flow-node[data-node=settings]")!;
  const form = card.querySelector(".flow-parameters")!;
  const field = (name: string) => form.querySelector<HTMLInputElement>(`input[name='${name}']`)!;
  const fill = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  expect(card.getAttribute("title")).toContain("Run settings");
  expect(card.textContent).not.toContain("Run settings");
  expect(form.textContent).not.toMatch(/JSON|properties|\{/u);
  expect([...form.querySelectorAll("label")].map((item) => item.textContent)).toEqual(["Drawing folder *", "Drawing set tag *", "Rows per sheet", "run_name"]);
  expect(form.textContent).toContain("Folder containing the drawings.");
  expect(field("drawing_set").placeholder).toBe(text("flows.setting.path"));
  expect(form.textContent).toContain(text("flows.setting.placeholder"));
  expect(form.textContent).toContain(text("flows.setting.required"));
  await fill(field("drawing_set"), "inputs/December");
  await choose(form.querySelector("select")!, "1");
  await fill(field("rows"), "25");
  expect(field("rows").getAttribute("aria-invalid")).toBe("true");
  await fill(field("rows"), "8");
  expect(field("rows").getAttribute("aria-invalid")).toBe("false");
  await click(form.querySelector(".flow-add-setting")!);
  await fill(form.querySelector(".flow-setting-add input")!, "Sheet size");
  await act(async () => form.querySelector("form")!.requestSubmit());
  expect(field("Sheet size").value).toBe("");
  await click(form.querySelectorAll(".flow-remove")[1]!);
  await click(button(text("flows.save")));
  const node = fake.revisions.at(-1)?.definition.graph.nodes[0];
  if (node?.kind !== "input" || node.source.type !== "parameters") throw new Error("Expected saved settings");
  expect(node.source.value).toEqual({ drawing_set: "inputs/December", rows: 8, run_name: "December", "Sheet size": "" });
  expect(node.source.schema.required).toEqual(["drawing_set"]);
  expect(node.source.schema.properties).toEqual({ drawing_set: schema.properties.drawing_set, rows: schema.properties.rows, run_name: schema.properties.run_name, "Sheet size": { type: "string", title: "Sheet size" } });
  expect(node.outputs[0]?.schema).toEqual(node.source.schema);
});

it("edits folder and flow-completion triggers on the node", async () => {
  const fake = fakeApi();
  await fake.api.create("local:rhino", { title: "Flow", graph: { nodes: [{ id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } }], edges: [] } });
  await act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  await selectNode("start");
  const chip = (name: string) => host.querySelector(`.flow-node[data-node=start] [data-field='${name}']`)!;
  const chooseChip = async (name: string, value: string) => {
    await click(chip(name));
    await choose(host.querySelector<HTMLSelectElement>(`.flow-node select[name='${name}']`)!, value);
  };
  expect(host.querySelector(".flow-node[data-node=start]")?.getAttribute("title")).toBe("Start");
  await chooseChip("trigger", "cron");
  await settle();
  await click(chip("trigger-cron"));
  const cron = host.querySelector<HTMLInputElement>(".flow-node input[name='trigger-cron']")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(cron, "30 17 * * *");
    cron.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { cron.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
  await settle();
  expect(chip("trigger-cron").textContent).toContain("每天 17:30");
  expect(host.querySelector<HTMLTextAreaElement>(".flow-node-content")?.placeholder).toContain("每天 17:30");
  await click(button(text("flows.save")));
  expect(fake.revisions.at(-1)?.definition.graph.nodes[0]).toMatchObject({ trigger: { type: "cron", cron: "30 17 * * *" } });
  await selectNode("start");
  await chooseChip("trigger", "folder");
  await settle();
  expect(chip("trigger-pattern").textContent).toContain("????-??-??_*");
  expect(host.querySelectorAll(".flow-node[data-node='start'] .flow-ports--output .flow-port")).toHaveLength(1);
  await chooseChip("trigger-items", "both");
  await settle();
  await chooseChip("trigger", "flow");
  await settle();
  expect(chip("trigger-on")).not.toBeNull();
  expect(chip("trigger-flow")).not.toBeNull();
  await click(button(text("flows.save")));
  expect(fake.revisions.at(-1)?.definition.graph.nodes[0]).toMatchObject({ trigger: { type: "flow", on: "success" }, outputs: [{ name: "item", kind: "folder" }] });
});


it("shows the title of a source flow in another project", async () => {
  const fake = fakeApi();
  const source = "00000000-0000-4000-8000-000000000002";
  await fake.api.create("local:rhino", { title: "Flow", graph: { nodes: [{ id: "start", kind: "trigger", title: "Start", trigger: { type: "flow", flow: source, on: "end" } }], edges: [] } });
  const current = await fake.api.flow(id);
  if (!current.ok) throw new Error("Missing flow");
  const other = { ...current.value.flow, id: source, project: "local:other", title: "Source flow" };
  const api: FlowApi = { ...fake.api, all: () => Promise.resolve({ ok: true, value: { flows: [current.value.flow, other] } }) };
  await act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={api} />));
  await settle();
  expect(host.querySelector<HTMLTextAreaElement>(".flow-node-content")?.placeholder).toContain("「Source flow」结束后");
  await selectNode("start");
  await click(host.querySelector(".flow-node [data-field=trigger-flow]")!);
  expect(host.querySelector<HTMLSelectElement>("select[name='trigger-flow']")?.selectedOptions[0]?.textContent).toBe("Source flow");
});

it("groups and searches flows, remembers tabs and follows their topics without deleting a flow", async () => {
  const fake = fakeApi();
  await fake.api.create(null, { title: "Weekly", graph: { nodes: [], edges: [] } });
  const answer = await fake.api.flow(id);
  if (!answer.ok) throw new Error(answer.error);
  const flows = [answer.value.flow, { ...answer.value.flow, id: "other", title: "Daily notes", topic: "daily-topic", project: null },
    { ...answer.value.flow, id: "repo", title: "Publish", topic: "repo-topic", project: "Org/Repo" }];
  const api: FlowApi = { ...fake.api, all: async () => ({ ok: true, value: { flows } }),
    flow: async (chosen) => ({ ok: true, value: { flow: flows.find((item) => item.id === chosen)! } }) };
  function Workspace() {
    const [flow, setFlow] = useState<string | null>(null);
    const [topic, setTopic] = useState<string | null>(null);
    return <FlowsView api={api} selected={undefined} localProjects={[]} machines={[]} projects={[...projects, { id: "org/repo", label: "Website", pinned: true }]}
      flow={flow ?? undefined} selectFlow={setFlow} topicChanged={setTopic} conversation={<p>{topic}</p>} />;
  }
  const render = () => act(async () => root.render(<Workspace />));
  const tabs = () => [...host.querySelectorAll<HTMLElement>(".flows-head [role=tab]")];
  await render();
  expect([...host.querySelectorAll(".flows-group h3")].map((item) => item.textContent)).toEqual(["Rhino", text("flows.daily"), "Website"]);
  const search = host.querySelector<HTMLInputElement>(".flows-list input[type=search]")!;
  for (const value of ["website", ""]) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, value);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelectorAll(".flows-item")).toHaveLength(value ? 1 : 3);
  }
  const rows = host.querySelectorAll(".flows-item");
  await click(rows[0]!);
  await click(rows[1]!);
  expect(host.querySelector(".flows-topic")?.textContent).toBe("daily-topic");
  await click(tabs()[0]!);
  expect(host.querySelector(".flows-topic")?.textContent).toBe("topic-1");
  await act(async () => root.render(null));
  await render();
  expect(tabs().map((tab) => tab.textContent)).toEqual(["Weekly", "Daily notes"]);
  await click(tabs()[0]!);
  await click(tabs()[0]!.querySelector(".pane-tab-close")!);
  expect(host.querySelector(".flows-topic")?.textContent).toBe("daily-topic");
  await act(async () => root.render(null));
  await render();
  expect(tabs().map((tab) => tab.textContent)).toEqual(["Daily notes"]);
  expect(host.querySelectorAll(".flows-item")).toHaveLength(3);
  expect(fake.calls).not.toContain("act delete");
});

it("box-selects by direction, extends and subtracts, moves the group and deletes it in one undo", async () => {
  const fake = fakeApi();
  await fake.api.create(null, { title: "Flow", graph: { nodes: ["a", "b"].map((id, index) => ({
    id, kind: "trigger", title: id, trigger: { type: "manual" }, position: { x: 50 + index * 300, y: 50 },
  })), edges: [] } });
  await act(async () => root.render(<FlowsView projects={[]} selected={null} localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  const viewport = host.querySelector(".flow-viewport")!;
  const drag = async (target: Element, x: number, y: number, endX: number, endY: number, modifier: MouseEventInit = {}) => {
    await act(async () => {
      target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: x, clientY: y, ...modifier }));
      viewport.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: endX, clientY: endY, ...modifier }));
      viewport.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: endX, clientY: endY, ...modifier }));
    });
  };
  const selected = () => [...host.querySelectorAll<HTMLElement>(".flow-node.is-selected")].map((node) => node.dataset.node);
  await drag(viewport, 0, 0, 400, 250);
  expect(selected()).toEqual(["a"]);
  await drag(viewport, 650, 0, 560, 100, { shiftKey: true });
  expect(selected()).toEqual(["a", "b"]);
  await drag(viewport, 0, 0, 300, 250, { ctrlKey: true });
  expect(selected()).toEqual(["b"]);
  await drag(viewport, 5, 5, 600, 250);
  await drag(host.querySelector(".flow-node[data-node=a]")!, 55, 55, 75, 65);
  expect(fake.calls).toContain("layout a 70 60");
  expect(fake.calls).toContain("layout b 370 60");
  await act(async () => { viewport.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Delete" })); });
  expect(host.querySelectorAll(".flow-node")).toHaveLength(0);
  await act(async () => { viewport.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "z", ctrlKey: true })); });
  expect(host.querySelectorAll(".flow-node")).toHaveLength(2);
});

it("pans with the right button, zooms at the cursor and inserts a searched subtype at the original world point", async () => {
  const fake = fakeApi();
  await fake.api.create(null, { title: "Flow", graph: { nodes: [], edges: [] } });
  await act(async () => root.render(<FlowsView projects={[]} selected={null} localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  const viewport = host.querySelector(".flow-viewport")!;
  const surface = host.querySelector<HTMLElement>(".flow-surface")!;
  await act(async () => {
    viewport.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2, clientX: 5, clientY: 5 }));
    viewport.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 15, clientY: 25 }));
    viewport.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 2, clientX: 15, clientY: 25 }));
  });
  expect(surface.style.transform).toBe("translate(10px, 20px) scale(1)");
  await act(async () => { viewport.dispatchEvent(Object.assign(new MouseEvent("wheel", { clientX: 110, clientY: 120 }), { deltaY: -25 })); });
  const scale = Math.exp(0.15);
  expect(surface.style.transform).toBe(`translate(${110 - 100 * scale}px, ${120 - 100 * scale}px) scale(${scale})`);
  const open = async () => { await act(async () => { viewport.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 110, clientY: 120 })); }); };
  await open();
  expect(document.activeElement).toBe(host.querySelector(".flow-node-search input"));
  await act(async () => { document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
  expect(host.querySelector(".flow-node-search")).toBeNull();
  await open();
  const input = host.querySelector<HTMLInputElement>(".flow-node-search input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "trigger");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" })); });
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })); });
  await click(button(text("flows.save")));
  expect(fake.revisions.at(-1)?.definition.graph.nodes[0]).toMatchObject({ kind: "trigger", trigger: { type: "cron" }, position: { x: -12, y: 55 } });
});

it("allows only navigation on a coarse pointer, including pan, pinch and continuing with one finger", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("pointer: coarse") }));
  const fake = fakeApi();
  await fake.api.create(null, { title: "Flow", graph: { nodes: [{ id: "a", title: "A", kind: "trigger", trigger: { type: "manual" } }], edges: [] } });
  await act(async () => root.render(<FlowsView projects={[]} selected={null} localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  const node = host.querySelector(".flow-node")!;
  const viewport = host.querySelector(".flow-viewport")!;
  const surface = host.querySelector<HTMLElement>(".flow-surface")!;
  const touch = async (type: string, pointerId: number, clientX: number) => {
    await act(async () => { node.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch", pointerId, clientX, clientY: 50 })); });
  };
  await touch("pointerdown", 1, 50);
  await touch("pointermove", 1, 60);
  expect(surface.style.transform).toBe("translate(10px, 0px) scale(1)");
  await touch("pointerdown", 2, 80);
  await touch("pointermove", 2, 100);
  expect(surface.style.transform).toBe("translate(-40px, -50px) scale(2)");
  await touch("pointerup", 2, 100);
  await touch("pointermove", 1, 70);
  expect(surface.style.transform).toBe("translate(-30px, -50px) scale(2)");
  await touch("pointerup", 1, 70);
  await act(async () => {
    viewport.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    viewport.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Delete" }));
  });
  expect(host.querySelector(".flow-search-hint, .flow-node-search, .flows-save, .flow-inspector-overlay")).toBeNull();
  expect(host.querySelector(".flows-review-confirm")).not.toBeNull();
  expect(host.querySelectorAll(".flow-node")).toHaveLength(1);
  expect(fake.calls.some((call) => call.startsWith("layout"))).toBe(false);
});

it("opts a single flow into sync and shows an offline request from the list", async () => {
  const fake = fakeApi();
  const created = await fake.api.create("local:rhino", { title: "Report", graph: { nodes: [], edges: [] } });
  if (!created.ok) throw new Error("Could not create a flow");
  let flow = created.value.flow;
  const peers = [{ name: "NAS", status: "offline" as const }];
  const api: FlowApi = {
    ...fake.api,
    all: async () => ({ ok: true, value: { flows: [flow], peers } }),
    sync: async (peer) => { fake.calls.push(`sync ${peer}`); return { ok: true, value: { peers, blocked: 0 } }; },
    setSync: async (id, enabled, peer) => {
      fake.calls.push(`set ${id} ${enabled} ${peer}`);
      flow = { ...flow, sync: { peer, enabled, unknownProject: false, lastSynced: null, refusal: "那边已删除这个流程" } };
      return { ok: true, value: { flow } };
    },
  };
  await act(async () => root.render(<Page api={api} topics={() => undefined} />));
  await settle();
  const toggle = host.querySelector<HTMLInputElement>('.flows-list input[role="switch"]')!;
  expect(toggle.checked).toBe(false);
  await click(toggle);
  expect(fake.calls.at(-1)).toBe(`set ${flow.id} true NAS`);
  expect(toggle.checked).toBe(true);
  expect(host.querySelector(".flows-list .flows-sync-refusal")?.textContent).toBe(text("flows.sync.notReceived", { reason: "那边已删除这个流程" }));
  await click(button(text("flows.sync")));
  expect(fake.calls.at(-1)).toBe("sync NAS");
  const status = host.querySelector('.flows-sync-bar [role="status"]')?.textContent;
  expect(status).toContain(text("flows.sync.queued"));
  expect(status).toContain(text("flows.sync.offline", { peer: "NAS" }));
});

it("marks every flow that waits for approval, selected or not", async () => {
  const fake = fakeApi();
  fake.brain({ title: "Flow", graph: { nodes: [{ id: "start", kind: "trigger", title: "Start", trigger: { type: "manual" } }], edges: [] } });
  const stored = await fake.api.flow(id);
  if (!stored.ok) throw new Error(stored.error);
  const ids = [1, 2, 3].map((index) => `00000000-0000-4000-8000-00000000000${index}`);
  const flows = ids.map((flow, index) => ({ ...stored.value.flow, id: flow, title: `Flow ${index + 1}` }));
  fake.api.all = () => Promise.resolve({ ok: true, value: { flows } });
  await act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} api={fake.api} awaiting={new Set(ids.slice(0, 2))} />));
  await settle();
  expect([...host.querySelectorAll(".flows-item")].map((row) => row.textContent?.includes(text("flows.run.node.waiting")))).toEqual([true, true, false]);
});

it("commits a focused workstream field to the draft on page hide", async () => {
  const fake = fakeApi();
  await fake.api.create("local:rhino", { title: "Flow", graph: { nodes: [], edges: [] } });
  await act(async () => root.render(<FlowsView projects={projects} selected="local:rhino" localProjects={[]} machines={[]} flow={id} api={fake.api} />));
  await settle();
  const field = host.querySelector<HTMLInputElement>('[name="flow-workstream"]')!;
  await act(async () => {
    field.focus();
    field.value = "weekly";
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(loadFlowDraft(id)?.definition.workstream).toBe("weekly");
});
