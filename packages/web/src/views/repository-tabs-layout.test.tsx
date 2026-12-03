import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { RepositoryTabs } from "./ProjectTabs.js";

const chrome = [process.env.CHROME_BIN, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((path): path is string => path !== undefined && existsSync(path));
const sheets = ["openbot/tokens.css", "variables.css", "base.css", "openbot/primitives.css", "openbot/action-menu.css", "openbot/sliding-tabs.css", "openbot/sidebar-tabs.css", "openbot/sidebar.css",
  "openbot/thread-tabs.css", "openbot/conversation-header.css", "openbot/tab-shape.css", "components.css", "views.css", "page.css", "shell.css", "topics.css"];

it.skipIf(chrome === undefined)("keeps the repository tabs inside the conversation header and scrolls only the strip", () => {
  const directory = mkdtempSync(join(process.env.SUPERAGENT2_ARTIFACTS_DIR ?? tmpdir(), "tabs-layout-"));
  const profiles = mkdtempSync(join(tmpdir(), "tabs-chrome-"));
  try {
    const css = sheets.map((name) => readFileSync(new URL(`../styles/${name}`, import.meta.url), "utf8")).join("\n");
    const projects = [...Array.from({ length: 18 }, (_, index) => ({ id: `org/repository-with-a-long-name-${index}`, label: `repository-with-a-long-name-${index}`, pinned: true })), { id: "org/spare", label: "spare", pinned: false },
      { id: "local:greenhouse", label: "Greenhouse controls", pinned: true, local: true }, { id: "local:nursery", label: "Nursery plans", pinned: true, local: true }];
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(projects.map((project) => `repo:${project.id}`)) });
    const tabs = renderToStaticMarkup(<RepositoryTabs projects={projects} summary={() => undefined} selected="org/repository-with-a-long-name-0" select={() => undefined} pin={async () => true} />);
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><style>*, *::before, *::after { transition: none !important; animation: none !important; }</style></head><body><div class="conv conv--topics" data-panel="closed" style="height:200px"><div class="conv-main"><header class="conv-bar conversation-header tab-shape-row"><div class="conversation-heading-group">${tabs}</div><div class="conversation-header-actions"><button class="ui-button ui-button-variant-ghost ui-button-size-sm topic-picker-button">话题</button></div></header></div></div><script>
      const tabs = [...document.querySelectorAll('.repository-tab')];
      const header = document.querySelector('.conversation-header');
      const strip = document.querySelector('.agent-threads-tabs');
      const name = tabs[3].querySelector('.agent-threads-tab-title');
      const localTitles = [...document.querySelectorAll('.repository-tab:has(.repository-tab-local) .agent-threads-tab-title')].map(title => title.getBoundingClientRect().width);
      const result = { viewport: innerWidth, page: document.documentElement.scrollWidth, header: header.getBoundingClientRect().right, headerHeight: header.getBoundingClientRect().height, tabHeights: tabs.map(tab => tab.getBoundingClientRect().height), widths: tabs.map(tab => tab.getBoundingClientRect().width), stripClient: strip.clientWidth, stripScroll: strip.scrollWidth, add: document.querySelector('.project-add').getBoundingClientRect().right, topics: document.querySelector('.topic-picker-button').getBoundingClientRect().right, nameOverflow: getComputedStyle(name).textOverflow, localTitles };
      document.body.appendChild(document.createElement('pre')).textContent = JSON.stringify(result);
    </script></body></html>`;
    const file = join(directory, "fixture.html");
    writeFileSync(file, html);
    const measure = (width: number, height: number) => {
      const result = spawnSync(chrome!, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${join(profiles, `profile-${width}-${height}`)}`, `--window-size=${width},${height}`, "--dump-dom", `file://${file}`], { encoding: "utf8", timeout: 30000 });
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout.match(/<pre>(.*?)<\/pre>/s)![1]!) as { viewport: number; page: number; header: number; headerHeight: number; tabHeights: number[]; widths: number[]; stripClient: number; stripScroll: number; add: number; topics: number; nameOverflow: string; localTitles: number[] };
    };
    const narrow = measure(600, 900);
    const wide = measure(2800, 900);
    for (const result of [narrow, wide]) {
      expect(result.page).toBe(result.viewport);
      expect(result.header).toBeLessThanOrEqual(result.viewport);
      expect(result.add).toBeLessThanOrEqual(result.viewport);
      expect(result.topics).toBeLessThanOrEqual(result.viewport);
      expect(result.headerHeight).toBe(38);
      expect(result.widths.every((width) => width > 0 && width <= 160)).toBe(true);
      expect(result.tabHeights.every((height) => Math.abs(height - result.tabHeights[0]!) < 1)).toBe(true);
      expect(result.tabHeights[0]).toBeLessThanOrEqual(result.headerHeight);
      expect(result.localTitles).toHaveLength(2);
      expect(result.localTitles.every((width) => width >= 28)).toBe(true);
    }
    expect(narrow.nameOverflow).toBe("ellipsis");
    expect(narrow.stripScroll).toBeGreaterThan(narrow.stripClient);
    expect(wide.stripScroll - wide.stripClient).toBeLessThan(narrow.stripScroll - narrow.stripClient);
  } finally { vi.unstubAllGlobals(); rmSync(directory, { recursive: true, force: true }); rmSync(profiles, { recursive: true, force: true }); }
});
