import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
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
const onDemand = markup.flatMap((path) => [...readFileSync(path, "utf8").matchAll(/^import "(?:\.\.\/)+styles\/(.+\.css)";$/gm)].map((match) => match[1]!));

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

type Rgb = readonly [number, number, number];

function declarations(blocks: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const block of blocks) for (const match of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) found.set(match[1]!, match[2]!.trim());
  return found;
}

function theme(name: "dark" | "light"): Map<string, string> {
  const tokens = readFileSync(join(styles, "openbot/tokens.css"), "utf8");
  const variables = readFileSync(join(styles, "variables.css"), "utf8");
  const light = ':root[data-theme="light"]';
  return declarations([...rules(tokens, ":root"), ...rules(variables, ":root"), ...(name === "light" ? [...rules(tokens, light), ...rules(variables, light)] : [])]);
}

function colour(values: Map<string, string>, name: string, ground?: Rgb): Rgb {
  const value = values.get(name) ?? "";
  const reference = /^var\((--[\w-]+)\)$/.exec(value);
  if (reference !== null) return colour(values, reference[1]!, ground);
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex !== null) return [0, 2, 4].map((index) => parseInt(hex[1]!.slice(index, index + 2), 16)) as unknown as Rgb;
  const rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(value);
  if (rgba === null || ground === undefined) throw new Error(`${name} is not a solid colour: ${value}`);
  const alpha = Number(rgba[4]);
  return [1, 2, 3].map((index, channel) => Number(rgba[index]) * alpha + ground[channel]! * (1 - alpha)) as unknown as Rgb;
}

function mix(top: Rgb, share: number, bottom: Rgb): Rgb {
  return top.map((value, channel) => value * share + bottom[channel]! * (1 - share)) as unknown as Rgb;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((value) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: Rgb, b: Rgb): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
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
    for (const page of ["components.css", "views.css", "page.css", "shell.css", "topics.css", "workspace.css", "utility-pages.css"]) expect(imported.indexOf(page)).toBeGreaterThan(primitives);
    for (const name of [...imported, ...onDemand]) expect(existsSync(join(styles, name)), name).toBe(true);
  });

  it("imports every sheet once, either for the first screen or with the view that needs it", () => {
    expect([...imported, ...onDemand].sort()).toEqual(css.map((path) => relative(styles, path).split(sep).join("/")).sort());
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
    expect(imported).not.toContain("openbot/settings.css");
    expect(onDemand.indexOf("settings.css")).toBeGreaterThan(onDemand.indexOf("openbot/settings.css"));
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

  it("steps the frame, the panel and the surface the way OpenBot does and keeps text readable on each", () => {
    const variables = rules(readFileSync(join(styles, "variables.css"), "utf8"), ":root").join("");
    expect(variables).toContain("--frame: var(--openbot-bg-frame);");
    expect(variables).toContain("--panel: var(--openbot-bg-canvas);");
    expect(variables).toContain("--surface: var(--openbot-bg-surface);");
    const sidebar = readFileSync(join(styles, "openbot/sidebar.css"), "utf8");
    expect(rules(sidebar, ':root[data-theme="light"] .sidebar').join("")).toContain("--sidebar-row-selected: color-mix(in srgb, var(--openbot-text-primary) 10%, var(--openbot-bg-sidebar));");
    expect(rules(sidebar, ".agent-row-active").join("")).toContain("background: var(--openbot-bg-surface);");
    for (const name of ["dark", "light"] as const) {
      const values = theme(name);
      const [frame, panel, surface] = ["--frame", "--panel", "--surface"].map((level) => colour(values, level));
      expect(luminance(frame!), name).toBeLessThan(luminance(panel!));
      expect(luminance(panel!), name).toBeLessThan(luminance(surface!));
      const selected = name === "light" ? mix(colour(values, "--openbot-text-primary"), 0.1, colour(values, "--openbot-bg-sidebar")) : colour(values, "--openbot-bg-surface");
      const grounds = { frame, panel, surface, selected, sunk: colour(values, "--sunk"), active: colour(values, "--openbot-bg-control-active") };
      for (const [ground, rgb] of Object.entries(grounds)) {
        for (const text of ["--openbot-text-primary", "--openbot-text-secondary", "--openbot-text-muted", "--openbot-text-readable"]) {
          expect(contrast(colour(values, text, rgb!), rgb!), `${name} ${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("draws the desktop as one frame with a single panel below the tab rows", () => {
    for (const path of css) expect(readFileSync(path, "utf8"), path).not.toMatch(/var\(--(?:bg|canvas)\)/);
    const workspace = readFileSync(join(styles, "workspace.css"), "utf8");
    const panel = rules(workspace, ".workspace-pane > .workspace-content::before").join("");
    for (const part of ["inset: calc(var(--shell-header) - 1px) 0 0;", "border: 1px solid var(--openbot-border);", "border-radius: var(--radius-card);", "background: var(--panel);"]) expect(panel).toContain(part);
    expect(rules(workspace, ".desktop-workspace").join("")).not.toContain("background");
    expect(rules(workspace, ".workspace-divider::after").join("")).toContain("inset-inline: calc(50% - 0.5px);");
    expect(rules(workspace, ".workspace-divider--columns::before").join("")).toContain("background: var(--panel);");
    const topics = readFileSync(join(styles, "topics.css"), "utf8");
    const tabRow = rules(topics, ".pane-tab-row").join("");
    expect(tabRow).toContain("background: transparent;");
    expect(tabRow).not.toContain("border-bottom");
    expect(rules(topics, ".pane-tab-row > .tab-shape").join("")).toContain("--tab-shape-fill: var(--panel);");
    expect(rules(topics, ".topic-browser > .sidebar-topbar").join("")).toContain("border-bottom: 0;");
    expect(rules(topics, ".topic-browser.sidebar::after").join("")).toContain("inset-block: var(--shell-header) 0;");
    const page = readFileSync(join(styles, "page.css"), "utf8");
    expect(rules(page, ".chat-message.msg--brain .msg-text").join("")).toContain("background: var(--surface);");
    expect(rules(page, ".chat-message.msg--me .msg-text").join("")).toContain("background: var(--accent);");
    expect(page).not.toContain(':root[data-theme="light"] .chat-message.msg--brain');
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
