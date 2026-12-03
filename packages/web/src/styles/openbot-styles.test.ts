import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = fileURLToPath(new URL("..", import.meta.url));
const styles = fileURLToPath(new URL(".", import.meta.url));

function files(directory: string, pattern: RegExp): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return files(path, pattern);
    return pattern.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const css = files(styles, /\.css$/);
const markup = files(source, /\.tsx?$/);
const entry = readFileSync(join(source, "main.tsx"), "utf8");
const imported = [...entry.matchAll(/^import "\.\/styles\/(.+\.css)";$/gm)].map((match) => match[1]!);

function rules(text: string, selector: string): string[] {
  const found: string[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of text.matchAll(pattern)) {
    if (match[1]!.trim() === selector || match[1]!.split(",").some((part) => part.trim() === selector)) found.push(match[2]!);
  }
  return found;
}

function reducedMotion(text: string): string {
  const start = text.indexOf("@media (prefers-reduced-motion: reduce)");
  if (start < 0) return "";
  let depth = 0;
  for (let index = text.indexOf("{", start); index < text.length; index += 1) {
    if (text[index] === "{") depth += 1;
    if (text[index] === "}") depth -= 1;
    if (depth === 0) return text.slice(start, index + 1);
  }
  return "";
}

describe("the OpenBot style layer", () => {
  it("leaves the Open Design prototype and Material sheets out", () => {
    expect(existsSync(join(styles, "prototype.css"))).toBe(false);
    expect(existsSync(join(styles, "material.css"))).toBe(false);
    expect(imported).not.toContain("prototype.css");
    expect(imported).not.toContain("material.css");
  });

  it("loads the OpenBot tokens first and the ported primitives before any page sheet", () => {
    expect(imported[0]).toBe("openbot/tokens.css");
    const primitives = imported.indexOf("openbot/primitives.css");
    expect(primitives).toBeGreaterThan(0);
    for (const page of ["components.css", "views.css", "page.css", "shell.css", "topics.css", "workspace.css", "utility-pages.css", "todos.css"]) expect(imported.indexOf(page)).toBeGreaterThan(primitives);
    for (const name of imported) expect(existsSync(join(styles, name)), name).toBe(true);
  });

  it("has no od- class anywhere in markup or styles", () => {
    const offenders = [
      ...css.filter((path) => /\.od-[a-z]/.test(readFileSync(path, "utf8"))),
      ...markup.filter((path) => /\bod-[a-z][a-z-]*/.test(readFileSync(path, "utf8").replace(/\b(?:method|period|good|food|mood|wood|hood)-/g, ""))),
    ];
    expect(offenders).toEqual([]);
  });

  it("has none of the retired prototype control classes", () => {
    const retired = /(?:^|[\s"'`{(])(?:btn|btn-primary|btn-ghost|btn-sm|btn-danger|icon-btn|chip|chip--[a-z]+|field|field--sm|seg|dlg)(?=[\s"'`)}])/;
    const offenders = markup.filter((path) => [...readFileSync(path, "utf8").matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)].some((match) => retired.test(` ${match[1] ?? match[2] ?? ""} `)));
    expect(offenders).toEqual([]);
    expect(css.filter((path) => /\.(?:btn|icon-btn|chip|field|seg|dlg)(?![\w-])/.test(readFileSync(path, "utf8")))).toEqual([]);
  });

  it("slides tab pills and shapes on the OpenBot timing and stops them under reduced motion", () => {
    const tabs = readFileSync(join(styles, "openbot/sliding-tabs.css"), "utf8");
    expect(rules(tabs, ".ui-sliding-tabs").join("")).toContain("--sliding-tabs-duration: 250ms");
    expect(rules(tabs, ".ui-sliding-tabs").join("")).toContain("--sliding-tabs-ease: cubic-bezier(0.22, 1, 0.36, 1)");
    expect(rules(tabs, ".ui-sliding-tabs-pill:is([data-initializing], [data-resizing])").join("")).toContain("transition: none");
    const calm = reducedMotion(tabs);
    for (const part of [".ui-sliding-tabs-pill", ".ui-sliding-tabs-trigger", ".ui-sliding-tabs-content"]) expect(calm).toContain(part);
    expect(calm).toContain("transition: none");
    const shape = readFileSync(join(styles, "openbot/tab-shape.css"), "utf8");
    expect(rules(shape, ".tab-shape").join("")).toContain("var(--openbot-duration-overlay) var(--openbot-ease-out) var(--tab-shape-start-delay, 0ms)");
    expect(reducedMotion(shape)).toMatch(/\.tab-shape\s*\{\s*transition: none;/);
  });

  it("keeps the OpenBot motion tokens", () => {
    const tokens = rules(readFileSync(join(styles, "openbot/tokens.css"), "utf8"), ":root").join("");
    for (const [name, value] of [["hover", "0ms"], ["fast", "120ms"], ["dialog", "100ms"], ["normal", "160ms"], ["slow", "200ms"], ["overlay", "240ms"]] as const) expect(tokens).toContain(`--openbot-duration-${name}: ${value};`);
    expect(tokens).toContain("--openbot-ease-out: cubic-bezier(0.23, 1, 0.32, 1);");
  });

  it("lays Settings out on the OpenBot settings page and leaves the old settings layout out", () => {
    const sheet = readFileSync(join(styles, "openbot/settings.css"), "utf8");
    expect(imported.indexOf("openbot/settings.css")).toBeGreaterThan(imported.indexOf("openbot/primitives.css"));
    expect(imported.indexOf("settings.css")).toBeGreaterThan(imported.indexOf("openbot/settings.css"));
    expect(rules(sheet, ":root").join("")).toContain("--acc-collapse: 250ms");
    expect(rules(sheet, ".settings-page").join("")).toContain("grid-template-columns: max(var(--left-panel-width, 280px), 220px) minmax(0, 1fr)");
    expect(rules(sheet, ".settings-modal-tab-panel").join("")).toContain("animation: settings-modal-tab-in");
    expect(reducedMotion(sheet)).toContain(".settings-modal-tab-panel");
    const retired = ["settings", "set-nav", "set-body", "set-group", "set-group-title", "set-title", "set-back", "set-back-row", "rows", "srow", "srow-text", "srow-title", "srow-help", "srow-ctl", "mcard", "theme-opt", "accent-opt", "usage-table", "repository-card", "ticktick-sync-log", "load-fields"];
    const selector = new RegExp(`\\.(?:${retired.join("|")})(?![\\w-])`);
    expect(css.filter((path) => selector.test(readFileSync(path, "utf8")))).toEqual([]);
    const settingsMarkup = markup.filter((path) => /[/\\](?:SettingsView\.tsx|settings[/\\][^/\\]+\.tsx|Settings\.tsx|App\.tsx|MoreView\.tsx)$/.test(path));
    expect(settingsMarkup.length).toBeGreaterThan(8);
    const offenders = settingsMarkup.filter((path) => [...readFileSync(path, "utf8").matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)]
      .some((match) => (match[1] ?? match[2] ?? "").split(/\s+/).some((name) => retired.includes(name))));
    expect(offenders).toEqual([]);
  });

  it("fades the chat stream on its scroll timeline only where the browser supports it", () => {
    const sheet = readFileSync(join(styles, "views.css"), "utf8");
    const start = sheet.indexOf("@supports (animation-timeline: scroll())");
    expect(start).toBeGreaterThan(0);
    expect(rules(sheet.slice(0, start), ".conv-main > .stream").join("")).not.toContain("mask-image");
    const stream = rules(sheet.slice(start), ".conv-main > .stream").join("");
    expect(stream).toContain("mask-image: linear-gradient(to bottom, transparent, #000 var(--stream-fade-start), #000 calc(100% - var(--stream-fade-end)), transparent)");
    expect(stream).toContain("animation-timeline: scroll(self block), scroll(self block)");
    expect(stream).toContain("animation-range: 0 var(--stream-fade-size), calc(100% - var(--stream-fade-size)) 100%");
    for (const edge of ["start", "end"]) expect(sheet).toContain(`@property --stream-fade-${edge} { syntax: "<length>"; inherits: false; initial-value: 0px; }`);
  });

  it("closes every rule in every sheet so no selector runs into the next imported sheet", () => {
    for (const path of css) {
      const text = readFileSync(path, "utf8");
      expect([...text].filter((character) => character === "{").length, path).toBe([...text].filter((character) => character === "}").length);
      expect(text.trimEnd().endsWith("}"), path).toBe(true);
      expect(text, path).not.toMatch(/,\s*\n\s*(\n|$)/);
    }
  });
});
