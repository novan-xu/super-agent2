import type { PageRoute } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { freshWorkspace, restoreAddress, readWorkspace, writeWorkspace, type Workspace } from "./workspace.js";
import { followProject, openCanvasTicket, showPage, syncFromPane } from "./workspace-links.js";

const repository = "owner/one";
const second = "owner/two";
function change(workspace: Workspace, pane: number, route: PageRoute): Workspace {
  return syncFromPane(restoreAddress(workspace, { route }), pane);
}

const routes = (workspace: Workspace) => [workspace.conversation.address.route, workspace[workspace.preset].address.route];

function storage() {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    key: (index: number) => [...values.keys()][index] ?? null,
    clear: () => { values.clear(); },
  } satisfies Storage;
}

describe("workspace links", () => {
  it("shows the selected repository's stream and filters the board in both directions", () => {
    let workspace = change(freshWorkspace(), 1, { view: "tickets", repository });
    expect(routes(workspace)).toEqual([{ view: "code", conversation: null, repository }, { view: "tickets", repository }]);
    expect(workspace.repository).toBe(repository);
    workspace = change(workspace, 1, { view: "tickets" });
    expect(routes(workspace)).toEqual([{ view: "code", conversation: null }, { view: "tickets" }]);
    expect(workspace.repository).toBeUndefined();
    workspace = change(workspace, 0, { view: "code", repository: second, conversation: "second" });
    expect(routes(workspace)).toEqual([{ view: "code", repository: second, conversation: "second" }, { view: "tickets", repository: second }]);
  });

  it("syncs All and Daily in both directions", () => {
    let workspace = change(freshWorkspace(), 1, { view: "tickets", repository: null });
    expect(routes(workspace)).toEqual([{ view: "daily", conversation: null }, { view: "tickets", repository: null }]);
    expect(workspace.repository).toBeNull();
    workspace = change(workspace, 0, { view: "code", conversation: "second" });
    expect(routes(workspace)).toEqual([{ view: "code", conversation: "second" }, { view: "tickets" }]);
    workspace = change(workspace, 1, { view: "tickets", repository: null });
    workspace = change(workspace, 1, { view: "tickets" });
    expect(routes(workspace)).toEqual([{ view: "code", conversation: null }, { view: "tickets" }]);
  });

  it("remembers the shared repository across reloads", () => {
    const cache = storage();
    const workspace = change(freshWorkspace(), 1, { view: "tickets", repository: second });
    writeWorkspace("", workspace, cache);
    expect(readWorkspace("", cache)?.repository).toBe(second);
    const daily = followProject(workspace, null);
    writeWorkspace("", daily, cache);
    expect(readWorkspace("", cache)?.repository).toBeNull();
  });

  it.each([false, true])("keeps the conversation and project when selecting a ticket (detail=%s)", (detail) => {
    const initial = change(freshWorkspace(), 0, { view: "code", conversation: "first", repository });
    const selected = openCanvasTicket(initial, 1, "tickets", 7, detail);
    expect(selected.conversation).toBe(initial.conversation);
    expect(selected.repository).toBe(repository);
    expect(selected.tickets).toEqual({ ...initial.tickets, selectedTicket: 7 });
    expect(selected.ticket).toEqual(detail ? { origin: "tickets", address: { route: { view: "ticket", ticket: 7 } } } : undefined);
  });

  it("keeps flow filters independent of the shared project", () => {
    const selected = followProject(freshWorkspace(), repository);
    const flows = showPage(selected, { route: { view: "flows" } });
    expect(flows.flows.address.route).toEqual({ view: "flows" });
    const filtered = change(flows, 1, { view: "flows", repository: second });
    expect(filtered.repository).toBe(repository);
    expect(followProject(filtered, null).flows.address.route).toEqual({ view: "flows", repository: second });
    expect(showPage(flows, { route: { view: "todos" } }).conversation).toBe(selected.conversation);
  });
});
