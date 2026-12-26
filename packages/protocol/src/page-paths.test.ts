import { describe, expect, it } from "vitest";
import { isPagePath, pageViews } from "./page-paths.js";
import { pageRoute } from "./page.js";

describe("page paths", () => {
  it("covers every path the page routes", () => {
    const paths = ["/", "/transfer", "/memory", "/tickets/12", "/code/topic-1", "/daily/topic-1", "/settings/machines", ...pageViews.map((view) => `/${view}`), ...pageViews.map((view) => `/${view}/`)];
    for (const path of paths) expect([path, pageRoute(path) !== undefined, isPagePath(path)]).toEqual([path, true, true]);
  });

  it("leaves every other path out", () => {
    for (const path of ["/api/session", "/ws", "/sw.js", "/assets/index.js", "/remote/laptop/", "/remote/laptop/tickets", "/runner/install", "/brain/mcp", "/mcp", "/cdn-cgi/access/authorized"]) {
      expect([path, isPagePath(path)]).toEqual([path, false]);
    }
  });
});
