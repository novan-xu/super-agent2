import { text } from "@super-agent2/catalog";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { startCard, ticket, workStatus } from "../live/fixtures.js";
import { initialWaiting } from "../live/waiting.js";
import { ProjectTabs } from "./ProjectTabs.js";

it("renders fixed tabs, counts and status in persistent opening order", () => {
  const running = ticket(1, { repository: "org/running", state: "working", work: workStatus() });
  const pending = ticket(2, { repository: "org/waiting" });
  const html = renderToStaticMarkup(<ProjectTabs projects={[
    { id: "org/legacy", label: "org/legacy", pinned: true },
    { id: "org/running", label: "Running", pinned: true },
    { id: "org/waiting", label: "org/waiting", pinned: true },
    { id: "org/closed", label: "org/closed", pinned: false },
  ]} tickets={[running, pending]} topics={[]} waiting={{ ...initialWaiting, cards: [startCard(2, { ticket: pending })] }} selected="org/waiting" select={() => undefined} order={async () => true} pin={async () => true} />);
  expect(html.indexOf(text("workbench.all"))).toBeLessThan(html.indexOf(text("conversation.daily")));
  expect(html.indexOf(text("conversation.daily"))).toBeLessThan(html.indexOf("org/legacy"));
  expect(html.indexOf("org/legacy")).toBeLessThan(html.indexOf("org/running"));
  expect(html.indexOf("org/running")).toBeLessThan(html.indexOf("org/waiting"));
  expect(html).not.toContain("org/closed");
  expect(html).toContain(`aria-label="${text("workbench.mark.waits")}"`);
  expect(html).toContain(`aria-label="${text("workbench.mark.runs")}"`);
  expect(html).toContain('sidebar-tab-count num">1</span>');
  expect(html.match(/wb-tab-close/g)).toHaveLength(3);
});

it("shows active local projects next to the repositories with a local mark", () => {
  const task = ticket(3, { form: "task", repository: null, project: "local:rhino", state: "working", work: workStatus() });
  const html = renderToStaticMarkup(<ProjectTabs projects={[
    { id: "org/code", label: "org/code", pinned: true },
    { id: "local:rhino", label: "Rhino flows", pinned: true, local: true, fixed: true },
  ]}
    tickets={[task]} topics={[]} waiting={initialWaiting} selected="local:rhino" select={() => undefined} order={async () => true} pin={async () => true} />);
  expect(html.indexOf("org/code")).toBeLessThan(html.indexOf("Rhino flows"));
  expect(html).toContain(`wb-tab-local">${text("workbench.local")}</span>`);
  expect(html).toContain('data-repository="local:rhino" class="wb-tab is-active"');
  expect(html).not.toContain("Old flows");
  expect(html.match(/wb-tab-close/g)).toHaveLength(1);
  expect(html).toContain('sidebar-tab-count num">1</span>');
});

it("shows a selected repository that is not pinned as a tab without a close button", () => {
  const html = renderToStaticMarkup(<ProjectTabs projects={[
    { id: "org/pinned", label: "org/pinned", pinned: true },
    { id: "org/visiting", label: "Visiting", pinned: false },
  ]} tickets={[]} topics={[]} waiting={initialWaiting} selected="ORG/VISITING" select={() => undefined} order={async () => true} pin={async () => true} />);
  expect(html).toContain('data-repository="org/visiting" class="wb-tab is-active"');
  expect(html).toContain('aria-selected="true"');
  expect(html.match(/wb-tab-close/g)).toHaveLength(1);
});
