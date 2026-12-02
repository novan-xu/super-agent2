import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { initialWaiting } from "../live/waiting.js";
import { ProjectTabs } from "./ProjectTabs.js";

const chrome = [process.env.CHROME_BIN, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((path): path is string => path !== undefined && existsSync(path));

it.skipIf(chrome === undefined)("keeps the underline tab row inside the header and scrolls only the strip", () => {
  const directory = mkdtempSync(join(process.env.SUPERAGENT2_ARTIFACTS_DIR ?? tmpdir(), "tabs-layout-"));
  const profiles = mkdtempSync(join(tmpdir(), "tabs-chrome-"));
  try {
    const css = ["openbot/tokens.css", "variables.css", "base.css", "openbot/primitives.css", "openbot/sliding-tabs.css", "openbot/sidebar-tabs.css", "components.css", "views.css", "page.css", "shell.css"].map((name) => readFileSync(new URL(`../styles/${name}`, import.meta.url), "utf8")).join("\n");
    const projects = Array.from({ length: 18 }, (_, index) => ({ id: `org/repository-${index}`, label: `org/repository-${index}`, pinned: true }));
    const tabs = renderToStaticMarkup(<ProjectTabs compact projects={projects} tickets={[]} topics={[]} waiting={initialWaiting} selected="org/repository-0" select={() => undefined} pin={async () => true} order={async () => true} />);
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><style>*, *::before, *::after { transition: none !important; }</style></head><body><div id="app"><div class="app"><nav class="side">Super Agent</nav><div class="body"><header class="top top--workbench">${tabs}<div class="top-actions"></div></header><main class="main is-fill"><div class="wb-layout"></div></main></div></div></div><script>
      const tabs = [...document.querySelectorAll('.wb-tab')];
      const header = document.querySelector('.top--workbench');
      const strip = document.querySelector('.wb-tabs-scroll');
      document.querySelector('.is-active .wb-tab-close').focus();
      const name = tabs[3].querySelector('.sidebar-tab-name');
      const result = { viewport: innerWidth, page: document.documentElement.scrollWidth, header: header.getBoundingClientRect().right, headerHeight: header.getBoundingClientRect().height, tabHeights: tabs.map(tab => tab.getBoundingClientRect().height), widths: tabs.map(tab => tab.getBoundingClientRect().width), stripClient: strip.clientWidth, stripScroll: strip.scrollWidth, add: document.querySelector('.wb-add').getBoundingClientRect().right, activeClose: getComputedStyle(document.activeElement).opacity, nameOverflow: getComputedStyle(name).textOverflow };
      document.body.appendChild(document.createElement('pre')).textContent = JSON.stringify(result);
    </script></body></html>`;
    const file = join(directory, "fixture.html");
    writeFileSync(file, html);
    const measure = (width: number, height: number) => {
      const result = spawnSync(chrome!, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${join(profiles, `profile-${width}-${height}`)}`, `--window-size=${width},${height}`, "--dump-dom", `file://${file}`], { encoding: "utf8", timeout: 30000 });
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout.match(/<pre>(.*?)<\/pre>/s)![1]!) as { viewport: number; page: number; header: number; headerHeight: number; tabHeights: number[]; widths: number[]; stripClient: number; stripScroll: number; add: number; activeClose: string; nameOverflow: string };
    };
    const narrow = measure(600, 900);
    const wide = measure(2800, 900);
    for (const result of [narrow, wide]) {
      expect(result.page).toBe(result.viewport);
      expect(result.header).toBeLessThanOrEqual(result.viewport);
      expect(result.add).toBeLessThanOrEqual(result.viewport);
      expect(result.activeClose).toBe("1");
    }
    for (const result of [narrow, wide]) {
      expect(result.widths.every((width) => width > 0 && width <= 200)).toBe(true);
      expect(result.tabHeights.every((height) => Math.abs(height - result.tabHeights[0]!) < 1)).toBe(true);
      expect(result.tabHeights[0]).toBeLessThanOrEqual(result.headerHeight);
    }
    expect(narrow.nameOverflow).toBe("ellipsis");
    expect(narrow.stripScroll).toBeGreaterThan(narrow.stripClient);
    expect(wide.stripScroll - wide.stripClient).toBeLessThan(narrow.stripScroll - narrow.stripClient);
  } finally { rmSync(directory, { recursive: true, force: true }); rmSync(profiles, { recursive: true, force: true }); }
});
