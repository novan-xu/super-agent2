import { text } from "@super-agent2/catalog";
import type { LocalProject, MachineStatus } from "@super-agent2/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Answer } from "../hub/api.js";
import { initialWaiting } from "../live/waiting.js";
import { type NewProjectActions, NewLocalProjectDialog, NewRepositoryDialog } from "./NewProjectDialogs.js";
import { type ProjectItem, ProjectTabs } from "./ProjectTabs.js";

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

const projects: ProjectItem[] = [
  { id: "org/running", label: "Running", pinned: true },
  { id: "org/closed", label: "Closed", pinned: false },
  { id: "local:garden", label: "Garden", pinned: false, local: true },
];

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const submit = (form: HTMLFormElement) => act(async () => { form.requestSubmit(); });

function actions(overrides: Partial<NewProjectActions> = {}): NewProjectActions & { readonly requests: unknown[] } {
  const requests: unknown[] = [];
  return {
    requests,
    addRepository: async (request) => {
      requests.push(request);
      return { ok: true, value: { repository: "repository" in request ? request.repository : `${request.account}/${request.name}`, account: "novan-xu", created: !("repository" in request), settings: {} as never } };
    },
    createLocal: async (request) => {
      requests.push(request);
      return { ok: true, value: { project: { id: "local:made", name: request.name, path: request.path, machines: null, active: true, createdAt: 1, updatedAt: 1 }, scaffold: { machine: "mac-mini", state: "created", commit: "0123456789abcdef" } } };
    },
    ...overrides,
  };
}

it("offers the creation entries beside the unpinned projects of both kinds", async () => {
  const opened: string[] = [];
  await act(async () => root.render(<ProjectTabs projects={projects} daily={false} tickets={[]} topics={[]} waiting={initialWaiting} selected={undefined} select={() => undefined}
    pin={async () => true} order={async () => true}
    creations={[{ key: "repository", label: text("flows.newRepository"), open: () => opened.push("repository") }, { key: "local", label: text("flows.newLocal"), open: () => opened.push("local") }]} />));
  expect(host.querySelector(".wb-repo-menu")).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>(".wb-add")!.click());
  expect([...host.querySelectorAll(".wb-repo-options .wb-repo-option")].map((option) => option.textContent)).toEqual(["Closed", `Garden${text("workbench.local")}`]);
  const creations = [...host.querySelectorAll<HTMLButtonElement>(".wb-repo-creations .wb-repo-option")];
  expect(creations.map((entry) => entry.textContent)).toEqual([text("flows.newRepository"), text("flows.newLocal")]);
  await act(async () => creations[1]!.click());
  expect(opened).toEqual(["local"]);
  expect(host.querySelector(".wb-repo-menu")).toBeNull();
});

it("pins a project from the menu and closes a tab", async () => {
  const pin = vi.fn(async () => true);
  const select = vi.fn();
  await act(async () => root.render(<ProjectTabs projects={projects} daily={false} tickets={[]} topics={[]} waiting={initialWaiting} selected="org/running" select={select} pin={pin} order={async () => true} />));
  await act(async () => host.querySelector<HTMLButtonElement>(".wb-add")!.click());
  await act(async () => host.querySelectorAll<HTMLButtonElement>(".wb-repo-options .wb-repo-option")[1]!.click());
  expect(pin).toHaveBeenCalledWith("local:garden", true);
  expect(select).toHaveBeenCalledWith("local:garden");
  await act(async () => host.querySelector<HTMLButtonElement>(".wb-tab-close")!.click());
  expect(pin).toHaveBeenCalledWith("org/running", false);
  expect(select).toHaveBeenLastCalledWith(undefined);
});

it("links an existing repository by owner and name, and shows why it failed", async () => {
  const done = vi.fn();
  const close = vi.fn();
  const missing = actions({ addRepository: async (): Promise<Answer<never>> => ({ ok: false, error: "not_found", reason: "No connected GitHub account can see org/none." }) });
  await act(async () => root.render(<NewRepositoryDialog open close={close} actions={missing} done={done} />));
  const button = host.querySelector<HTMLButtonElement>(".flows-form button[type=submit]")!;
  expect(button.disabled).toBe(true);
  await type(host.querySelector<HTMLInputElement>("input[name=repository]")!, "org/none");
  expect(button.disabled).toBe(false);
  await submit(host.querySelector<HTMLFormElement>(".flows-form")!);
  expect(host.querySelector("[role=alert]")?.textContent).toContain(text("flows.form.failedNotFound"));
  expect(done).not.toHaveBeenCalled();
  const working = actions();
  await act(async () => root.render(<NewRepositoryDialog open close={close} actions={working} done={done} />));
  await submit(host.querySelector<HTMLFormElement>(".flows-form")!);
  expect(working.requests).toEqual([{ repository: "org/none" }]);
  expect(done).toHaveBeenCalledWith("org/none");
  expect(close).toHaveBeenCalled();
});

it("creates a private repository under the chosen account", async () => {
  const done = vi.fn();
  const working = actions();
  await act(async () => root.render(<NewRepositoryDialog open close={() => undefined} actions={working} done={done} />));
  await act(async () => host.querySelectorAll<HTMLButtonElement>(".ui-sliding-tabs-trigger")[1]!.click());
  expect(host.textContent).toContain(text("flows.form.repoPrivate"));
  await act(async () => {
    const select = host.querySelector<HTMLSelectElement>("select[name=account]")!;
    select.value = "nuofan-island";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await type(host.querySelector<HTMLInputElement>("input[name=name]")!, "garden/flows");
  expect(host.querySelector<HTMLButtonElement>(".flows-form button[type=submit]")!.disabled).toBe(true);
  await type(host.querySelector<HTMLInputElement>("input[name=name]")!, "garden-flows");
  await submit(host.querySelector<HTMLFormElement>(".flows-form")!);
  expect(working.requests).toEqual([{ account: "nuofan-island", name: "garden-flows" }]);
  expect(done).toHaveBeenCalledWith("nuofan-island/garden-flows");
});

const created: LocalProject = { id: "local:made", name: "Rhino", path: "V:\\Rhino", machines: null, active: true, createdAt: 1, updatedAt: 1 };

it("creates a local project with the scaffold and lists the machines that reach it", async () => {
  const done = vi.fn();
  const working = actions();
  const machines = [{ name: "mac-mini", online: true, report: { localProjects: [{ id: "local:made", path: "V:\\Rhino", reachable: true }] } }] as unknown as MachineStatus[];
  const render = (known: LocalProject[]) => act(async () => root.render(<NewLocalProjectDialog open close={() => undefined} actions={working} machines={machines} projects={known} done={done} />));
  await render([]);
  expect(host.querySelector<HTMLInputElement>("input[name=scaffold]")!.checked).toBe(true);
  await type(host.querySelector<HTMLInputElement>("input[name=name]")!, "Rhino");
  await type(host.querySelector<HTMLInputElement>("input[name=path]")!, "V:\\Rhino");
  await submit(host.querySelector<HTMLFormElement>(".flows-form")!);
  expect(working.requests).toEqual([{ name: "Rhino", path: "V:\\Rhino", scaffold: true }]);
  expect(done).toHaveBeenCalledWith("local:made");
  expect(host.textContent).toContain(text("flows.form.created"));
  expect(host.textContent).toContain(text("flows.form.scaffoldCreated", { commit: "01234567" }));
  await render([created]);
  expect(host.querySelector(".flows-reach")?.textContent).toContain("mac-mini");
});

it("registers a local project without the scaffold when the box is cleared", async () => {
  const working = actions();
  await act(async () => root.render(<NewLocalProjectDialog open close={() => undefined} actions={working} machines={[]} projects={[]} done={() => undefined} />));
  await act(async () => host.querySelector<HTMLInputElement>("input[name=scaffold]")!.click());
  await type(host.querySelector<HTMLInputElement>("input[name=name]")!, "Rhino");
  await type(host.querySelector<HTMLInputElement>("input[name=path]")!, "V:\\Rhino");
  await submit(host.querySelector<HTMLFormElement>(".flows-form")!);
  expect(working.requests).toEqual([{ name: "Rhino", path: "V:\\Rhino" }]);
});

it("keeps the form and shows the reason when the folder structure is refused", async () => {
  const done = vi.fn();
  const refused = actions({ createLocal: async (): Promise<Answer<never>> => ({ ok: false, error: "refused", reason: "The folder is not empty." }) });
  await act(async () => root.render(<NewLocalProjectDialog open close={() => undefined} actions={refused} machines={[]} projects={[]} done={done} />));
  await type(host.querySelector<HTMLInputElement>("input[name=name]")!, "Rhino");
  await type(host.querySelector<HTMLInputElement>("input[name=path]")!, "V:\\Rhino");
  await submit(host.querySelector<HTMLFormElement>(".flows-form")!);
  expect(host.querySelector("[role=alert]")?.textContent).toBe(text("flows.form.failedRefused", { reason: "The folder is not empty." }));
  expect(done).not.toHaveBeenCalled();
  expect(host.querySelector("input[name=path]")).not.toBeNull();
});
