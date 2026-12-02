import type { Conversation, PageRoute } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { activeTab, editTab, freshWorkspace, openTab, readWorkspace, selectTab, switchLayout, writeWorkspace, type Workspace } from "./workspace.js";
import { followProject, openCanvasTicket, showPage, syncFromPane, togglePaneLink } from "./workspace-links.js";

const repository = "owner/one";
const second = "owner/two";
function topic(id: string, project: string | null, updatedAt: number, topicState: Conversation["topicState"] = "active"): Conversation {
  return { id, title: id, repository: project, updatedAt, topicState, state: "idle", provider: null, createdAt: 0 };
}
const topics = [topic("archived", repository, 9, "archived"), topic("first", repository, 1), topic("latest", repository, 3),
  topic("second", second, 2), topic("personal", null, 4)];

function change(workspace: Workspace, pane: number, route: PageRoute): Workspace {
  const tab = activeTab(workspace, pane)!;
  return syncFromPane(editTab(workspace, tab.id, (old) => ({ ...old, address: { route } })), pane);
}

const routes = (workspace: Workspace) => workspace.panes.map((_, pane) => activeTab(workspace, pane)?.address.route);
const views = (workspace: Workspace) => workspace.panes.map((_, pane) => activeTab(workspace, pane)?.address.route.view ?? null);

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

  it("does not propagate All from or to an unlinked pane", () => {
    let workspace = change(freshWorkspace(), 1, { view: "tickets", repository: null });
    workspace = togglePaneLink(workspace, 0);
    workspace = change(workspace, 0, { view: "code", conversation: "second" });
    expect(routes(workspace)).toEqual([{ view: "code", conversation: "second" }, { view: "tickets", repository: null }]);
    workspace = change(workspace, 1, { view: "tickets" });
    expect(routes(workspace)).toEqual([{ view: "code", conversation: "second" }, { view: "tickets" }]);
  });

  it("keeps the flows page on the shared repository and its trigger filter", () => {
    let workspace = openTab(freshWorkspace(), { route: { view: "flows", filter: "triggers" } }, false);
    workspace = followProject(workspace, second);
    const flows = workspace.panes.flatMap((pane) => pane.tabs).find((tab) => tab.address.route.view === "flows");
    expect(flows?.address.route).toEqual({ view: "flows", filter: "triggers", repository: second });
    expect(routes(workspace)).toEqual([{ view: "code", conversation: null, repository: second }, { view: "tickets", repository: second }]);
    expect(followProject(workspace, second)).toBe(workspace);
  });

  it("stops propagation with either pane unlinked and uses the re-enabled pane's current project", () => {
    const initial = change(freshWorkspace(), 1, { view: "tickets", repository });
    const disconnected = togglePaneLink(initial, 1);
    const changed = change(disconnected, 0, { view: "code", repository: second, conversation: null });
    expect(routes(changed)).toMatchObject([{ view: "code", repository: second }, { view: "tickets", repository }]);
    const reconnected = togglePaneLink(changed, 1);
    expect(routes(reconnected)).toMatchObject([{ view: "code", repository }, { view: "tickets", repository }]);
    const independent = change(togglePaneLink(reconnected, 0), 1, { view: "tickets", repository: null });
    expect(routes(independent)).toMatchObject([{ view: "code", repository }, { view: "tickets", repository: null }]);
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
    const code = activeTab(initial, 0)!;
    const ticket = { id: 7, repository, conversation: "first" };
    const selected = openCanvasTicket(initial, 1, board.id, ticket, topics, true);
    expect(routes(selected)).toEqual([{ view: "code", conversation: "first" }, { view: "tickets" }]);
    expect(activeTab(selected, 1)?.selectedTicket).toBe(7);
    expect(selected.panes[0]?.tabs.map(({ id }) => id)).toEqual([code.id]);
    expect(selected.ticket).toEqual({ origin: "tickets", address: { route: { view: "ticket", ticket: 7 } } });
    expect(selected.panes[1]?.tabs.map(({ id }) => id)).toEqual([board.id]);

    const filtered = change(initial, 1, { view: "tickets", repository });
    const scoped = openCanvasTicket(filtered, 1, board.id, ticket, topics, false);
    expect(routes(scoped)).toEqual([{ view: "code", conversation: "first", repository }, { view: "tickets", repository }]);

    const single = selectTab(switchLayout(initial, "single"), 0, board.id);
    const pending = openCanvasTicket(single, 0, board.id, ticket, topics, false);
    expect(routes(pending)).toEqual([{ view: "tickets" }]);
    expect(activeTab(pending, 0)?.selectedTicket).toBe(7);
    expect(pending.ticket).toBeUndefined();
  });
});

describe("rail page switching", () => {
  it("swaps the page of the only pane", () => {
    let workspace = switchLayout(freshWorkspace(), "single");
    workspace = showPage(workspace, { route: { view: "tickets" } });
    expect(views(workspace)).toEqual(["tickets"]);
    workspace = showPage(workspace, { route: { view: "flows" } });
    expect(views(workspace)).toEqual(["flows"]);
    workspace = showPage(workspace, { route: { view: "daily", conversation: null } });
    expect(routes(workspace)).toEqual([{ view: "daily", conversation: null }]);
    workspace = showPage(workspace, { route: { view: "code", conversation: null } });
    expect(routes(workspace)).toEqual([{ view: "code", conversation: null }]);
    expect(workspace.panes[0]?.tabs.filter((tab) => tab.address.route.view === "code" || tab.address.route.view === "daily")).toHaveLength(1);
  });

  it("focuses a visible page in two panes and opens other pages in the focused pane", () => {
    let workspace = freshWorkspace();
    expect(workspace.focused).toBe(0);
    workspace = showPage(workspace, { route: { view: "tickets" } });
    expect(views(workspace)).toEqual(["code", "tickets"]);
    expect(workspace.focused).toBe(1);
    workspace = showPage(workspace, { route: { view: "todos" } });
    expect(views(workspace)).toEqual(["code", "todos"]);
    workspace = showPage({ ...workspace, focused: 0 }, { route: { view: "flows" } });
    expect(views(workspace)).toEqual(["flows", "todos"]);
    workspace = showPage(workspace, { route: { view: "tickets" } });
    expect(views(workspace)).toEqual(["tickets", "todos"]);
    workspace = showPage(workspace, { route: { view: "todos" } }, true);
    expect(views(workspace)).toEqual(["todos", null]);
  });

  it("opens pages in the focused pane of three panes and carries the shared repository", () => {
    let workspace = switchLayout(freshWorkspace(), "columnsThree");
    expect(views(workspace)).toEqual(["code", "tickets", null]);
    workspace = followProject(workspace, second);
    workspace = showPage({ ...workspace, focused: 2 }, { route: { view: "flows" } });
    expect(routes(workspace)[2]).toEqual({ view: "flows", repository: second });
    expect(workspace.focused).toBe(2);
    workspace = showPage(workspace, { route: { view: "code", conversation: null } });
    expect(workspace.focused).toBe(0);
    expect(views(workspace)).toEqual(["code", "tickets", "flows"]);
    workspace = togglePaneLink(workspace, 2);
    workspace = followProject(workspace, null);
    expect(routes(workspace)).toEqual([{ view: "daily", conversation: null }, { view: "tickets", repository: null }, { view: "flows", repository: second }]);
  });
});
