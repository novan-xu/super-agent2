import type { Conversation, PageRoute } from "@super-agent2/protocol";
import { describe, expect, it } from "vitest";
import { activeTab, editTab, freshWorkspace, openTab, selectTab, switchLayout, type Workspace } from "./workspace.js";
import { openCanvasTicket, syncFromPane, togglePaneLink } from "./workspace-links.js";

const repository = "owner/one";
const second = "owner/two";
function topic(id: string, project: string | null, updatedAt: number, topicState: Conversation["topicState"] = "active"): Conversation {
  return { id, title: id, repository: project, updatedAt, topicState, state: "idle", provider: null, createdAt: 0 };
}
const topics = [topic("archived", repository, 9, "archived"), topic("first", repository, 1), topic("latest", repository, 3),
  topic("second", second, 2), topic("personal", null, 4)];

function change(workspace: Workspace, pane: number, route: PageRoute): Workspace {
  const tab = activeTab(workspace, pane)!;
  return syncFromPane(editTab(workspace, tab.id, (old) => ({ ...old, address: { route } })), pane, topics);
}

const routes = (workspace: Workspace) => workspace.panes.map((_, pane) => activeTab(workspace, pane)?.address.route);

describe("workspace links", () => {
  it("follows recent active topics and filters the board in both directions", () => {
    let workspace = change(freshWorkspace(), 1, { view: "tickets", repository });
    expect(routes(workspace)).toMatchObject([{ view: "code", repository, conversation: "latest" }, { view: "tickets", repository }]);
    workspace = change(workspace, 1, { view: "tickets" });
    expect(routes(workspace)).toMatchObject([{ view: "code", repository: undefined, conversation: "latest" }, { view: "tickets" }]);
    workspace = change(workspace, 0, { view: "code", repository: second, conversation: "second" });
    expect(routes(workspace)).toMatchObject([{ view: "code", repository: second, conversation: "second" }, { view: "tickets", repository: second }]);
  });

  it("syncs All in both directions even when a code topic has a repository", () => {
    let workspace = change(freshWorkspace(), 1, { view: "tickets", repository: null });
    expect(routes(workspace)).toMatchObject([{ view: "daily" }, { view: "tickets", repository: null }]);
    workspace = change(workspace, 0, { view: "code", conversation: "second" });
    expect(routes(workspace)).toMatchObject([{ view: "code", conversation: "second" }, { view: "tickets", repository: undefined }]);
    workspace = change(workspace, 1, { view: "tickets", repository: null });
    workspace = change(workspace, 1, { view: "tickets" });
    expect(routes(workspace)).toEqual([{ view: "code", conversation: null }, { view: "tickets" }]);
  });

  it("does not propagate All from or to an unlinked pane", () => {
    let workspace = change(freshWorkspace(), 1, { view: "tickets", repository: null });
    workspace = togglePaneLink(workspace, 0, topics);
    workspace = change(workspace, 0, { view: "code", conversation: "second" });
    expect(routes(workspace)).toMatchObject([{ view: "code", conversation: "second" }, { view: "tickets", repository: null }]);
    workspace = change(workspace, 1, { view: "tickets" });
    expect(routes(workspace)).toEqual([{ view: "code", conversation: "second" }, { view: "tickets" }]);
  });

  it("preserves a saved daily conversation and requests a picker for an empty repository", () => {
    const initial = freshWorkspace();
    const daily = openTab(initial, { route: { view: "daily", conversation: "personal" } });
    const code = selectTab(daily, 0, activeTab(initial, 0)!.id);
    const personal = change(code, 1, { view: "tickets", repository: null });
    expect(activeTab(personal, 0)?.id).toBe(activeTab(daily, 0)?.id);
    const empty = change(personal, 1, { view: "tickets", repository: "owner/empty" });
    expect(routes(empty)).toMatchObject([{ view: "code", conversation: null, repository: "owner/empty" }, { view: "tickets", repository: "owner/empty" }]);
    expect(empty.topicPicker).toBe(activeTab(empty, 0)?.id);
    expect(empty.panes[0]?.tabs).toContain(activeTab(personal, 0));
  });

  it("stops propagation with either pane unlinked and uses the re-enabled pane's current project", () => {
    const initial = change(freshWorkspace(), 1, { view: "tickets", repository });
    const disconnected = togglePaneLink(initial, 1, topics);
    const changed = change(disconnected, 0, { view: "code", repository: second, conversation: null });
    expect(routes(changed)).toMatchObject([{ view: "code", repository: second }, { view: "tickets", repository }]);
    const reconnected = togglePaneLink(changed, 1, topics);
    expect(routes(reconnected)).toMatchObject([{ view: "code", repository }, { view: "tickets", repository }]);
    const independent = change(togglePaneLink(reconnected, 0, topics), 1, { view: "tickets", repository: null });
    expect(routes(independent)).toMatchObject([{ view: "code", repository }, { view: "tickets", repository: null }]);
  });

  it("updates the existing conversation when a linked board opens a ticket", () => {
    const initial = freshWorkspace();
    const board = activeTab(initial, 1)!;
    const code = activeTab(initial, 0)!;
    const ticket = { id: 7, repository, conversation: "first" };
    const selected = openCanvasTicket(initial, 1, board.id, ticket, topics, true);
    expect(routes(selected)).toMatchObject([{ view: "code", repository, conversation: "first" }, { view: "tickets" }]);
    expect(activeTab(selected, 1)?.selectedTicket).toBe(7);
    expect(selected.panes[0]?.tabs.map(({ id }) => id)).toEqual([code.id]);
    expect(selected.ticket).toEqual({ origin: "tickets", address: { route: { view: "ticket", ticket: 7 } } });
    expect(selected.panes[1]?.tabs.map(({ id }) => id)).toEqual([board.id]);

    const single = selectTab(switchLayout(initial, "single"), 0, board.id);
    const pending = openCanvasTicket(single, 0, board.id, ticket, topics, false);
    expect(routes(pending)).toEqual([{ view: "tickets" }]);
    expect(activeTab(pending, 0)?.selectedTicket).toBe(7);
    expect(pending.ticket).toBeUndefined();
  });
});
