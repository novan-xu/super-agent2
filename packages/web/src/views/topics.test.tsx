import type { Conversation, OwnerEntry, StreamEntry } from "@super-agent2/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { codeScope, conversationRepositories, dailyScope, scopeOfTopic, workbenchScope } from "../live/topic-scope.js";
import { moveSidebarEntry, sidebarEntries } from "./sidebar-order.js";
import { repositoryOptions } from "./RepositoryFilter.js";
import { ConversationView } from "./ConversationView.js";
import { TopicActionDialog } from "./TopicActionDialog.js";

const now = new Date(2026, 10, 18, 12).getTime();
const topic = (id: string, title: string, repository: string | null, working = false): Conversation =>
  ({ id, title, repository, state: working ? "working" : "idle", topicState: "active", provider: null, createdAt: now, updatedAt: now });
const project = topic("code", "Release notes", "owner/project", true);
const daily = topic("daily", "Weekly planning", null);
const pending = { ...topic("pending", "Investigate a bug", null), needsRepository: true } as const;
const list = [project, daily, pending];
const owner = (id: string, conversation: string, text: string, fields: Partial<OwnerEntry> = {}): OwnerEntry =>
  ({ id, conversation, seq: 1, at: now, kind: "owner", text, attachments: [], taken: true, ...fields });
const item = (position: number, topic: Conversation, entry: OwnerEntry) => ({ position, topic, entry });
const ignore = () => undefined;
const accepted = async () => true;
const topicActions = { rename: accepted, archive: accepted, merge: accepted, undoMerge: accepted, move: accepted };

function renderStream(entries: readonly StreamEntry[]) {
  return renderToStaticMarkup(<ConversationView conversation={null} scope={codeScope} state={null} list={list}
    stream={{ entries, turns: [], before: null, loading: false }} status="open" linked={true} model={null}
    hrefOf={(id) => `/conversations/${id}?scope=code`} open={ignore} streamHref="/conversations?scope=code" openStream={ignore}
    send={accepted} topicActions={topicActions} stop={ignore} loadOlder={ignore} now={now} />);
}

describe("the conversation page", () => {
  it("scopes a workbench panel to its selected repository or daily stream", () => {
    expect(workbenchScope("owner/project")).toEqual({ kind: "repository", repository: "owner/project" });
    expect(workbenchScope(null)).toEqual(dailyScope);
    expect(workbenchScope(undefined)).toEqual(codeScope);
  });

  it("shows only scoped topics with repository labels, reply context and possible matches", () => {
    const entries = [
      item(1, project, owner("first", project.id, "Review the migration")),
      item(2, daily, owner("daily-message", daily.id, "An everyday message")),
      item(3, pending, owner("pending-reply", pending.id, "Confirm the migration", { possibleMatch: project.id, quotedMessage: "first" })),
    ];
    const html = renderStream(entries);
    expect(html).toContain('href="/conversations/code?scope=code"');
    expect(html).toContain("owner/project");
    expect(html).toContain("待定仓库");
    expect(html).toContain("正在回答");
    expect(html).toContain("移到 Release notes");
    expect(html).toContain("Release notes的话题操作");
    expect(html).toContain('aria-label="移到…"');
    expect(html).toContain('class="sent-quote ui-text-truncate">Review the migration');
    expect(html).not.toContain("Weekly planning");
    expect(html).not.toContain("An everyday message");
  });

  it("offers a one-tap new topic beside the latest joined message's topic label", () => {
    const opened = item(1, pending, owner("opened", pending.id, "Opened by routing", { placement: "router-opened" }));
    const joined = item(2, project, owner("joined", project.id, "Joined by routing", { seq: 2, placement: "router-joined" }));
    const another = item(3, pending, owner("another", pending.id, "Latest in another topic", { seq: 2, placement: "owner" }));
    const later = item(4, project, owner("later", project.id, "Latest in the same topic", { seq: 3, placement: "owner" }));
    const button = '<button class="topic-split" type="button">新话题</button>';
    const html = renderStream([opened, joined, another]);
    expect(html.split(button)).toHaveLength(2);
    expect(html).toContain(`${button}</span><a class="topic-label`);
    expect(html).toMatch(/class="topic-split-slot">.*Joined by routing/);
    expect(renderStream([opened, joined, another, later])).not.toContain(button);
    expect(renderStream([opened, { ...joined, latestOwner: false }])).not.toContain(button);
    expect(renderStream([opened, { ...joined, entry: { ...joined.entry, placement: "owner" } }])).not.toContain(button);
  });

  it("offers a new topic in the move dialog even if there are no existing destinations", () => {
    const render = (topics: readonly Conversation[]) => renderToStaticMarkup(
      <TopicActionDialog edit={{ source: project.id, message: "direct" }} list={topics} actions={topicActions} done={ignore} now={now} awaiting={new Set()} />,
    );
    expect(render([project])).toContain("<strong>新话题</strong>");
    const html = render([project, daily]);
    expect(html).toContain("<strong>新话题</strong>");
    expect(html).toContain('data-topic="daily"');
    expect(html).not.toContain('data-topic="code"');
  });

  it("offers undo in the destination topic's actions when it has a recorded merge", () => {
    const render = (topic: Conversation) => renderToStaticMarkup(
      <TopicActionDialog edit={{ topic }} list={list} actions={topicActions} done={ignore} now={now} awaiting={new Set()} />,
    );
    expect(render(project)).not.toContain("撤销合并");
    expect(render({ ...project, mergedSources: [{ id: "old", title: "Old topic" }] })).toContain("撤销合并");
    expect(render({ ...project, mergePending: true, mergedSources: [{ id: "old", title: "Old topic" }] })).not.toContain("撤销合并");
  });

  it("puts pinned repositories first with their aliases and includes other known repositories", () => {
    const account = { account: "novan-xu", chosen: false } as const;
    expect(repositoryOptions([
      { ...account, repository: "org/free", alias: "A free project", pinned: false },
      { ...account, repository: "org/second", alias: "Second", pinned: true, pinnedOrder: 2 },
      { ...account, repository: "org/first", alias: "First", pinned: true, pinnedOrder: 1 },
    ], [], ["ORG/SECOND", "org/new"])).toEqual([
      { repository: "org/first", label: "First" },
      { repository: "org/second", label: "Second" },
      { repository: "org/free", label: "A free project" },
      { repository: "org/new", label: "org/new" },
    ]);
  });

  it("orders mixed sidebar entries, omits missing pins and appends new entries", () => {
    const machine: Conversation = { ...daily, id: "pc", machine: { name: "PC", online: false, engines: [], engine: null, pinned: false } };
    const projects = [
      { id: "org/new", pinned: true, label: "New" },
      { id: "org/closed", pinned: false, label: "Hidden" },
      { id: "org/one", pinned: true, label: "One" },
      { id: "local:garden", pinned: true, label: "Garden", local: true },
    ];
    const order = ["local:garden", "ORG/ONE", "org/closed", "machine:pc", "machine:gone"];
    const ids = sidebarEntries(projects, [...list, machine], order).map((entry) => entry.id);
    expect(moveSidebarEntry(ids, 0, 2)).toEqual(["org/one", "machine:pc", "local:garden", "org/new"]);
    expect(moveSidebarEntry(ids, 2, 0)).toEqual(["machine:pc", "local:garden", "org/one", "org/new"]);
    expect(moveSidebarEntry(ids, 0, -1)).toBeUndefined();
    expect(moveSidebarEntry(ids, 2, 2)).toBeUndefined();
    expect(moveSidebarEntry(ids, 1, 4)).toBeUndefined();
    expect(ids).toEqual(["local:garden", "org/one", "machine:pc", "org/new"]);
  });

  it("derives topic scope for direct links", () => {
    expect(scopeOfTopic(project)).toEqual({ kind: "repository", repository: "owner/project" });
    expect(scopeOfTopic(undefined)).toEqual(codeScope);
    expect(scopeOfTopic(project, codeScope)).toBe(codeScope);
    expect(conversationRepositories(["OWNER/PROJECT", "owner/other"], list, codeScope)).toEqual(["owner/other", "owner/project"]);
  });
});
