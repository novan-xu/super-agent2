import { describe, expect, it } from "vitest";
import { pagePath, pageRoute } from "./page.js";

describe("pageRoute", () => {
  it("reads every view of the page", () => {
    expect(pageRoute("/")).toEqual({ view: "home" });
    expect(pageRoute("/workbench")).toEqual({ view: "workbench" });
    expect(pageRoute("/history")).toEqual({ view: "history" });
    expect(pageRoute("/schedules")).toEqual({ view: "schedules" });
    expect(pageRoute("/flows")).toEqual({ view: "flows" });
    expect(pagePath({ view: "flows" })).toBe("/flows");
    expect(pageRoute("/flows/extra")).toBeUndefined();
    expect(pageRoute("/settings/")).toEqual({ view: "settings" });
    expect(pageRoute("/more")).toEqual({ view: "more" });
    expect(pagePath({ view: "more" })).toBe("/more");
    expect(pageRoute("/settings/machines")).toEqual({ view: "settings", section: "machines" });
    expect(pageRoute("/settings/connections/")).toEqual({ view: "settings", section: "connections" });
    expect(pageRoute("/conversations")).toEqual({ view: "conversations", conversation: null });
    expect(pageRoute("/conversations/abc-123")).toEqual({ view: "conversations", conversation: "abc-123" });
    expect(pageRoute("/conversations", "?scope=code")).toEqual({ view: "conversations", conversation: null, scope: { kind: "code" } });
    expect(pageRoute("/conversations", "?scope=daily")).toEqual({ view: "conversations", conversation: null, scope: { kind: "daily" } });
    expect(pagePath({ view: "conversations", conversation: null, scope: { kind: "daily" } })).toBe("/conversations?scope=daily");
    const scoped = pageRoute("/conversations/abc-123", "?repository=owner%2Fproject");
    expect(scoped).toEqual({ view: "conversations", conversation: "abc-123", scope: { kind: "repository", repository: "owner/project" } });
    expect(pagePath(scoped!)).toBe("/conversations/abc-123?repository=owner%2Fproject");
    expect(pageRoute("/transfer")).toEqual({ view: "transfer" });
    expect(pagePath({ view: "transfer" })).toBe("/transfer");
    expect(pageRoute("/tickets/12")).toEqual({ view: "ticket", ticket: 12 });
  });

  it("round trips canonical pane pages with scope and entry links", () => {
    const pages = [
      ["/tickets", { view: "tickets" }],
      ["/tickets?scope=daily", { view: "tickets", repository: null }],
      ["/tickets?repository=owner%2Fproject", { view: "tickets", repository: "owner/project" }],
      ["/code/topic?repository=owner%2Fproject&entry=entry-id", { view: "code", conversation: "topic", repository: "owner/project", entry: "entry-id" }],
      ["/daily/topic?entry=entry-id", { view: "daily", conversation: "topic", entry: "entry-id" }],
      ["/code?repository=owner%2Fproject&stream=1", { view: "code", conversation: null, repository: "owner/project", stream: true }],
      ["/daily?stream=1", { view: "daily", conversation: null, stream: true }],
      ["/daily/topic?stream=1", { view: "daily", conversation: "topic", stream: true }],
      ["/code/topic?repository=owner%2Fproject&stream=1", { view: "code", conversation: "topic", repository: "owner/project", stream: true }],
      ["/flows?repository=owner%2Fproject", { view: "flows", repository: "owner/project" }],
      ["/flows?scope=daily", { view: "flows", repository: null }],
      ["/flows?filter=triggers&repository=owner%2Fproject", { view: "flows", filter: "triggers", repository: "owner/project" }],
      ["/flows?flow=00000000-0000-4000-8000-000000000002&scope=daily", { view: "flows", flow: "00000000-0000-4000-8000-000000000002", repository: null }],
    ] as const;
    for (const [path, expected] of pages) {
      const url = new URL(path, "https://example.test");
      expect(pageRoute(url.pathname, url.search)).toEqual(expected);
      expect(pagePath(expected)).toBe(path);
    }
    expect(pageRoute("/conversations", "?scope=transfer")).toEqual({ view: "transfer" });
  });

  it("links to a settings detail page and drops an empty or oversized detail", () => {
    const route = { view: "settings", section: "repositories", detail: "owner/project" } as const;
    expect(pagePath(route)).toBe("/settings/repositories?detail=owner%2Fproject");
    expect(pageRoute("/settings/repositories", "?detail=owner%2Fproject")).toEqual(route);
    expect(pageRoute("/settings/machines", "?detail=")).toEqual({ view: "settings", section: "machines" });
    expect(pageRoute("/settings/machines", `?detail=${"x".repeat(201)}`)).toEqual({ view: "settings", section: "machines" });
    expect(pageRoute("/settings", "?detail=mac")).toEqual({ view: "settings" });
  });

  it("reads the legacy Memory URL as the Memory settings section", () => {
    for (const path of ["/memory", "/memory/"]) {
      const route = pageRoute(path);
      expect(route).toEqual({ view: "settings", section: "memory" });
      expect(pagePath(route!)).toBe("/settings/memory");
    }
  });

  it("links directly to a pending schedule card", () => {
    const proposal = "00000000-0000-4000-8000-000000000001";
    expect(pagePath({ view: "schedules", proposal })).toBe(`/schedules?proposal=${proposal}`);
    expect(pageRoute("/schedules", `?proposal=${proposal}`)).toEqual({ view: "schedules", proposal });
    expect(pageRoute("/schedules", "?proposal=invalid")).toEqual({ view: "schedules" });
  });

  it("links to the to-do page and its built-in views and lists", () => {
    const list = "00000000-0000-4000-8000-000000000001";
    expect(pageRoute("/todos")).toEqual({ view: "todos" });
    expect(pagePath({ view: "todos", selection: "today" })).toBe("/todos");
    for (const selection of ["planned", "inbox", "completed"] as const) {
      expect(pageRoute("/todos", `?view=${selection}`)).toEqual({ view: "todos", selection });
      expect(pagePath({ view: "todos", selection })).toBe(`/todos?view=${selection}`);
    }
    expect(pageRoute("/todos", `?list=${list}`)).toEqual({ view: "todos", selection: { list } });
    expect(pagePath({ view: "todos", selection: { list } })).toBe(`/todos?list=${list}`);
    expect(pageRoute("/todos", `?todo=${list}`)).toEqual({ view: "todos", todo: list });
    expect(pagePath({ view: "todos", todo: list })).toBe(`/todos?todo=${list}`);
    expect(pageRoute("/todos", "?todo=invalid")).toEqual({ view: "todos" });
    expect(pageRoute("/todos", "?list=invalid")).toEqual({ view: "todos" });
    expect(pageRoute("/todos/invalid")).toBeUndefined();
  });

  it("refuses paths the page does not have", () => {
    for (const path of ["", "/api", "/assets/index.js", "/ws", "/health", "/conversations/a/b", "/memory/x", "/conversations/a.b", "/Workbench", "/tickets/0", "/tickets/012", "/tickets/x", "/tickets/1/2", "/tickets/12345678901234567", "/settings/rules", "/settings/machines/x", "/settings/Machines"]) {
      expect(pageRoute(path)).toBeUndefined();
    }
  });

  it("writes the path it reads", () => {
    for (const path of ["/", "/workbench", "/conversations", "/conversations/abc", "/tickets/7", "/history", "/settings", "/settings/machines", "/settings/repositories", "/settings/models", "/settings/appearance", "/settings/connections", "/settings/history", "/settings/memory"]) {
      const route = pageRoute(path);
      expect(route).toBeDefined();
      if (route !== undefined) {
        expect(pagePath(route)).toBe(path);
      }
    }
  });
});
