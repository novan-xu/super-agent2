import { text } from "@super-agent2/catalog";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { startCard, ticket, workStatus } from "../live/fixtures.js";
import { initialWaiting } from "../live/waiting.js";
import { RepositoryTabs } from "./RepositoryTabs.js";

it("renders fixed tabs, counts and status in persistent opening order", () => {
  const running = ticket(1, { repository: "org/running", state: "working", work: workStatus() });
  const pending = ticket(2, { repository: "org/waiting" });
  const html = renderToStaticMarkup(<RepositoryTabs repositories={[
    { repository: "org/waiting", account: "novan-xu", chosen: false, pinned: true, pinnedOrder: 2 },
    { repository: "org/running", account: "novan-xu", chosen: false, pinned: true, pinnedOrder: 1, alias: "Running" },
    { repository: "org/legacy", account: "novan-xu", chosen: false, pinned: true },
    { repository: "org/closed", account: "novan-xu", chosen: false, pinned: false },
  ]} tickets={[running, pending]} topics={[]} waiting={{ ...initialWaiting, cards: [startCard(2, { ticket: pending })] }} selected="org/waiting" select={() => undefined} order={async () => true} pin={async () => true} />);
  expect(html.indexOf(text("workbench.all"))).toBeLessThan(html.indexOf(text("conversation.daily")));
  expect(html.indexOf(text("conversation.daily"))).toBeLessThan(html.indexOf("org/legacy"));
  expect(html.indexOf("org/legacy")).toBeLessThan(html.indexOf("org/running"));
  expect(html.indexOf("org/running")).toBeLessThan(html.indexOf("org/waiting"));
  expect(html).not.toContain("org/closed");
  expect(html).toContain(`aria-label="${text("workbench.mark.waits")}"`);
  expect(html).toContain(`aria-label="${text("workbench.mark.runs")}"`);
  expect(html).toContain('class="count">1</span>');
  expect(html.match(/wb-tab-close/g)).toHaveLength(3);
});

it("shows active local projects next to the repositories with a local mark", () => {
  const task = ticket(3, { form: "task", repository: null, project: "local:rhino", state: "working", work: workStatus() });
  const local = { path: "V:\Rhino", machines: null, createdAt: 1, updatedAt: 1 };
  const html = renderToStaticMarkup(<RepositoryTabs repositories={[{ repository: "org/code", account: "novan-xu", chosen: false, pinned: true, pinnedOrder: 1 }]}
    localProjects={[{ ...local, id: "local:rhino", name: "Rhino flows", active: true }, { ...local, id: "local:old", name: "Old flows", active: false }]}
    tickets={[task]} topics={[]} waiting={initialWaiting} selected="local:rhino" select={() => undefined} order={async () => true} pin={async () => true} />);
  expect(html.indexOf("org/code")).toBeLessThan(html.indexOf("Rhino flows"));
  expect(html).toContain(`<span class="wb-tab-local">${text("workbench.local")}</span>`);
  expect(html).toContain('data-repository="local:rhino" class="wb-tab is-active"');
  expect(html).not.toContain("Old flows");
  expect(html.match(/wb-tab-close/g)).toHaveLength(1);
  expect(html).toContain('class="count">1</span>');
});
