import { text } from "@super-agent2/catalog";
import type { Conversation } from "@super-agent2/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { startCard, ticket, workStatus } from "../live/fixtures.js";
import { summarize } from "../live/repository-summary.js";
import { initialWaiting } from "../live/waiting.js";
import type { Project } from "../live/workspace-links.js";
import { RepositoryTabs } from "./ProjectTabs.js";

function topic(id: string, repository: string | null, extra: Partial<Conversation> = {}): Conversation {
  return { id, title: id, repository, updatedAt: 1, topicState: "active", state: "idle", provider: null, createdAt: 0, ...extra };
}

it("renders All, Daily and the pinned repositories in the owner's order with their status", () => {
  const running = ticket(1, { repository: "org/running", state: "working", work: workStatus() });
  const pending = ticket(2, { repository: "org/waiting" });
  const waiting = { ...initialWaiting, cards: [startCard(2, { ticket: pending })] };
  const summary = (project: Project) => summarize(project, [], [running, pending], waiting, new Set(), () => 0);
  const html = renderToStaticMarkup(<RepositoryTabs projects={[
    { id: "org/legacy", label: "org/legacy", pinned: true },
    { id: "org/running", label: "Running", pinned: true },
    { id: "org/waiting", label: "org/waiting", pinned: true },
    { id: "org/closed", label: "org/closed", pinned: false },
  ]} summary={summary} selected="org/waiting" select={() => undefined} order={async () => true} pin={async () => true} />);
  expect(html.indexOf(text("workbench.all"))).toBeLessThan(html.indexOf(text("conversation.daily")));
  expect(html.indexOf(text("conversation.daily"))).toBeLessThan(html.indexOf("org/legacy"));
  expect(html.indexOf("org/legacy")).toBeLessThan(html.indexOf("Running"));
  expect(html.indexOf("Running")).toBeLessThan(html.indexOf('data-repository="org/waiting"'));
  expect(html).not.toContain("org/closed");
  expect(html).toContain(`aria-label="${text("workbench.mark.waits")}"`);
  expect(html).toContain(`aria-label="${text("workbench.mark.runs")}"`);
  expect(html).toContain('data-repository="org/waiting" data-attention="waiting"');
  expect(html.match(/repository-tab-close/g)).toHaveLength(3);
  expect(html).toContain(`aria-label="${text("workbench.openRepository")}"`);
});

it("sums unread messages, working and waiting topics over a repository and keeps Daily apart", () => {
  const topics = [
    topic("one", "org/code", { preview: { text: "older", at: 5, incoming: 4, awaitingAnswer: false } }),
    topic("two", "org/code", { state: "working", preview: { text: "newer", at: 9, incoming: 2, awaitingAnswer: false } }),
    topic("asks", "org/code", { pendingQuestions: [{ id: "q" }] as never }),
    topic("gone", "org/code", { topicState: "archived", preview: { text: "archived", at: 20, incoming: 7, awaitingAnswer: false } }),
    topic("home", null, { preview: { text: "personal", at: 3, incoming: 1, awaitingAnswer: false } }),
  ];
  const unread = (item: Conversation) => item.preview?.incoming ?? 0;
  const code = summarize("ORG/CODE", topics, [], initialWaiting, new Set(), unread);
  expect(code).toMatchObject({ unread: 6, working: true, waiting: true, tickets: 0 });
  expect(code.latest?.id).toBe("two");
  expect(summarize(null, topics, [], initialWaiting, new Set(), unread)).toMatchObject({ unread: 1, working: false, waiting: false });
  expect(summarize(undefined, topics, [], initialWaiting, new Set(), unread).unread).toBe(6);
});

it("shows active local projects as fixed tabs with a local mark", () => {
  const html = renderToStaticMarkup(<RepositoryTabs projects={[
    { id: "org/code", label: "org/code", pinned: true },
    { id: "local:rhino", label: "Rhino flows", pinned: true, local: true, fixed: true },
  ]} summary={() => undefined} selected="local:rhino" select={() => undefined} order={async () => true} pin={async () => true} />);
  expect(html.indexOf("org/code")).toBeLessThan(html.indexOf("Rhino flows"));
  expect(html).toContain(`repository-tab-local">${text("workbench.local")}</span>`);
  expect(html).toMatch(/data-repository="local:rhino"[^>]*aria-selected="true"/);
  expect(html.match(/repository-tab-close/g)).toHaveLength(1);
});

it("shows a selected repository that is not pinned as a tab without a close button", () => {
  const html = renderToStaticMarkup(<RepositoryTabs projects={[
    { id: "org/pinned", label: "org/pinned", pinned: true },
    { id: "org/visiting", label: "Visiting", pinned: false },
  ]} summary={() => undefined} selected="ORG/VISITING" select={() => undefined} order={async () => true} pin={async () => true} />);
  expect(html).toMatch(/data-repository="org\/visiting"[^>]*aria-selected="true"/);
  expect(html.match(/repository-tab-close/g)).toHaveLength(1);
});
