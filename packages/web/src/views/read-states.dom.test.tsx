import { text } from "@super-agent2/catalog";
import type { FlowDefinition, FlowDetail, FlowsUpdate } from "@super-agent2/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Answer } from "../hub/api.js";
import type { FlowApi } from "../hub/flow-api.js";
import { newNode } from "../live/flow-editor.js";
import { FlowsView } from "./FlowsView.js";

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

const id = "00000000-0000-4000-8000-000000000001";
const definition: FlowDefinition = { title: "Weekly report", graph: { nodes: [newNode("trigger", "trigger-1", { x: 24, y: 24 }, "Start")], edges: [] } };
const detail: FlowDetail = {
  id, project: null, title: definition.title, description: "", latestRevision: 1, confirmedRevision: 1, pending: 0, topic: null, scheduled: false, triggers: [], createdAt: 1, updatedAt: 1,
  revisions: [{ revision: 1, title: definition.title, origin: "editor", basedOn: null, proposedAt: 1, confirmedAt: 2, confirmedBy: "owner@example.com", discardedAt: null, state: "confirmed" }],
};
const refused = { ok: false, error: "network" } as const;
const ok = <T,>(value: T): Promise<Answer<T>> => Promise.resolve({ ok: true, value });

function server() {
  const down = { list: false, flow: false, revision: false, empty: false };
  const api = {
    all: () => down.list ? Promise.resolve(refused) : ok({ flows: down.empty ? [] : [detail] }),
    flow: () => down.flow ? Promise.resolve(refused) : ok({ flow: detail }),
    revision: () => down.revision ? Promise.resolve(refused) : ok({ revision: { revision: 1, definition } }),
    peers: () => ok({ peers: [] }),
    conversation: () => ok({ topic: null }),
    runs: () => ok({ runs: [] }),
    proposals: () => ok({ proposals: [] }),
    promotions: () => ok({ promotions: [] }),
    modules: () => Promise.resolve(refused),
    exportHref: () => "/export",
  } as unknown as FlowApi;
  return { api, down };
}

const view = (api: FlowApi, flow?: string, update?: FlowsUpdate) =>
  <FlowsView projects={[]} selected={undefined} localProjects={[]} machines={[]} flow={flow} update={update} api={api} />;
const retries = () => [...host.querySelectorAll("button")].filter((button) => button.textContent === text("read.retry"));

it("says the flow list could not be read instead of saying there are no flows", async () => {
  const { api, down } = server();
  down.list = true;
  await act(async () => root.render(view(api)));
  expect(host.querySelector(".flows-list")?.textContent).toContain(text("read.failed"));
  expect(host.querySelector(".flows-canvas-empty")?.textContent).toContain(text("read.failed"));
  expect(host.textContent).not.toContain(text("flows.listEmpty"));
  down.list = false;
  await act(async () => retries()[0]!.click());
  expect(host.querySelector(".flows-item")?.textContent).toContain("Weekly report");
  expect(host.textContent).not.toContain(text("read.failed"));
});

it("says there are no flows only after an empty list was read", async () => {
  const { api, down } = server();
  down.empty = true;
  await act(async () => root.render(view(api)));
  expect(host.querySelector(".flows-list")?.textContent).toContain(text("flows.listEmpty"));
  expect(host.textContent).not.toContain(text("read.failed"));
});

it("keeps the list and the canvas when a later read fails", async () => {
  const { api, down } = server();
  await act(async () => root.render(view(api, id)));
  expect(host.querySelector(".flow-node")).not.toBeNull();
  down.list = down.flow = true;
  await act(async () => root.render(view(api, id, { type: "flows.changed", flow: id, project: null })));
  expect(host.querySelector(".flow-node")).not.toBeNull();
  expect(host.querySelector(".flows-item")).not.toBeNull();
  expect(host.textContent).not.toContain(text("read.failed"));
});

it.each(["flow", "revision"] as const)("offers a retry when the %s cannot be read", async (part) => {
  const { api, down } = server();
  down[part] = true;
  await act(async () => root.render(view(api, id)));
  expect(host.querySelector(".flows-canvas-empty")?.textContent).toContain(text("read.failed"));
  expect(host.querySelector(".flows-item")).not.toBeNull();
  expect(host.querySelector(".flow-node")).toBeNull();
  down[part] = false;
  await act(async () => retries()[0]!.click());
  expect(host.querySelector(".flow-node")).not.toBeNull();
});
