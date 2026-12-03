import type { Conversation, PageRoute } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { activeTab, freshWorkspace, restoreAddress, readWorkspace, writeWorkspace, type Workspace } from "./workspace.js";
import { followProject, openCanvasTicket, showPage, syncFromPane } from "./workspace-links.js";

const repository = "owner/one";
const second = "owner/two";
function topic(id: string, project: string | null, updatedAt: number, topicState: Conversation["topicState"] = "active"): Conversation {
  return { id, title: id, repository: project, updatedAt, topicState, state: "idle", provider: null, createdAt: 0 };
}
const topics = [topic("archived", repository, 9, "archived"), topic("first", repository, 1), topic("latest", repository, 3),
  topic("second", second, 2), topic("personal", null, 4)];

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

  it("updates the existing conversation when a linked board opens a ticket", () => {
    const initial = freshWorkspace();
    const board = activeTab(initial, 1)!;
    const ticket = { id: 7, repository, conversation: "first" };
    const selected = openCanvasTicket(initial, 1, board.id, ticket, topics, true);
    expect(routes(selected)).toEqual([{ view: "code", conversation: "first", repository }, { view: "tickets", repository }]);
    expect(activeTab(selected, 1)?.selectedTicket).toBe(7);
    expect(selected.ticket).toEqual({ origin: "tickets", address: { route: { view: "ticket", ticket: 7 } } });
    const flows = showPage(selected, { route: { view: "flows" } });
    expect(flows.flows.address.route).toEqual({ view: "flows" });
    const filtered = change(flows, 1, { view: "flows", repository: second });
    expect(filtered.repository).toBe(repository);
    expect(followProject(filtered, null).flows.address.route).toEqual({ view: "flows", repository: second });
    expect(showPage(flows, { route: { view: "todos" } }).conversation).toBe(selected.conversation);
  });
});
