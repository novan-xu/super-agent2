import { text } from "@super-agent2/catalog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StreamEntry } from "../views/Entries.js";
import { copyText } from "./CopyButton.js";
import { highlight } from "./highlight.js";
import { Markdown } from "./Markdown.js";
import { csvCell } from "./MarkdownBlocks.js";

vi.mock("./highlight.js", { spy: true });

let root: Root;
let host: HTMLDivElement;
const writeText = vi.fn(async (_value: string) => undefined);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  writeText.mockClear();
});

async function click(label: string) {
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click());
}

it("highlights a settled block and copies only its exact content", async () => {
  const code = "  const x = '<script>';  \n";
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => root.render(<Markdown text={"~~~ts\n" + code + "\n~~~"} />));
  expect(host.querySelector(".markdown-header")?.textContent).toContain("ts");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(160);
    await vi.dynamicImportSettled();
  });
  expect(highlight).toHaveBeenCalledExactlyOnceWith("ts", code);
  await act(async () => { await vi.mocked(highlight).mock.results[0]!.value; });
  vi.useRealTimers();
  expect(host.querySelector(".hljs-keyword")?.textContent).toBe("const");
  expect(host.querySelector("code")?.textContent).toBe(code);
  expect(host.querySelector("script")).toBeNull();
  await click(text("transfer.copy"));
  expect(writeText).toHaveBeenCalledWith(code);
  expect(host.querySelector(".markdown-copy")?.textContent).toBe(text("machine.copied"));
});

it("copies only the GFM table or its visible CSV cells", async () => {
  const table = '| A | B |\n| :- | -: |\n| **x,y** | "z" |';
  await act(async () => root.render(<Markdown text={"Before\n\n" + table + "\n\nAfter"} />));
  expect(host.querySelector("td:last-child")?.getAttribute("style")).toContain("right");
  await click(text("markdown.copyMarkdown"));
  expect(writeText).toHaveBeenLastCalledWith(table);
  await click(text("markdown.copyCsv"));
  expect(writeText).toHaveBeenLastCalledWith('A,B\r\n"x,y","""z"""');
  expect(csvCell("a\nb")).toBe('"a\nb"');
});

it("copies a live brain reply as Markdown", async () => {
  const entry = { kind: "text", text: "**hello**\n\n~~~\ncode", id: "1", conversation: "a", at: 1, seq: 1, turn: "b" } as const;
  await act(async () => root.render(<StreamEntry thisYear={2026} item={{ kind: "entry", entry, lead: true, live: true, key: "a" }} />));
  expect(host.querySelector(".cursor .markdown-header")?.textContent).toContain(text("markdown.plain"));
  await click(text("markdown.copyMessage"));
  expect(writeText).toHaveBeenCalledWith(entry.text);
});

it("selects a temporary field without the Clipboard API and restores focus", async () => {
  vi.stubGlobal("navigator", {});
  host.tabIndex = 0;
  host.focus();
  const copy = vi.fn(() => (document.activeElement as HTMLTextAreaElement).value === "hello");
  Object.defineProperty(document, "execCommand", { configurable: true, value: copy });
  try {
    expect(await copyText("hello")).toBe(true);
    expect(copy).toHaveBeenCalledWith("copy");
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(host);
  } finally {
    Reflect.deleteProperty(document, "execCommand");
  }
});

it("keeps open fences as code and displays a closed SVG only as an image", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>';
  const render = async (value: string) => act(async () => root.render(<Markdown text={value} />));
  await render("~~~~mermaid\nflowchart LR\nA-->B\n~~~");
  expect(host.querySelector("code")?.textContent).toContain("A-->B");
  expect(host.querySelector("img")).toBeNull();
  await render("~~~svg\n" + svg + "\n~~~\n\nAfter");
  expect(host.querySelector(".diagram-preview img")?.getAttribute("src")).toContain("data:image/svg+xml");
  expect(host.querySelector("script,svg[onload]")).toBeNull();
  await click(text("transfer.copy"));
  expect(writeText).toHaveBeenCalledWith(svg);
  const toggle = host.querySelector<HTMLButtonElement>(".markdown-header button")!;
  await act(async () => toggle.click());
  expect(host.querySelector("code")?.textContent).toBe(svg);
  await act(async () => toggle.click());
  expect(host.querySelector(".diagram-preview")).toBeTruthy();
  await render("~~~svg\n" + "字".repeat(70000) + "\n~~~\n\nAfter");
  expect(host.textContent).toContain(text("markdown.failed"));
  expect(host.querySelector("p")?.textContent).toBe("After");
});

it("loads Mermaid only after the fence closes and keeps the diagram across later chunks", async () => {
  const initialize = vi.fn();
  const render = vi.fn(async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
  const load = vi.fn(() => ({ default: { initialize, render } }));
  vi.doMock("mermaid", load);
  try {
    const code = "flowchart LR\nA-->B";
    const update = async (suffix: string) => act(async () => {
      root.render(<Markdown text={"~~~mermaid\n" + code + suffix} />);
    });
    await update("");
    expect(host.querySelector("code")?.textContent).toBe(code);
    expect(load).not.toHaveBeenCalled();
    await update("\n~~~");
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      expect(host.querySelector(".diagram-preview")).toBeTruthy();
    });
    expect(initialize).toHaveBeenCalledWith(expect.objectContaining({ securityLevel: "strict", startOnLoad: false, htmlLabels: false }));
    await update("\n~~~\n\nLater");
    expect(render).toHaveBeenCalledTimes(1);
    await click(text("transfer.copy"));
    expect(writeText).toHaveBeenCalledWith(code);
  } finally {
    vi.doUnmock("mermaid");
  }
});
