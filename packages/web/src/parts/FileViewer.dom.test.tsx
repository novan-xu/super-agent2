import { act } from "react";
import { HTML_PREVIEW_BYTES, TEXT_BYTES, text } from "@super-agent2/catalog";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { FileViewer } from "./FileViewer.js";

it("renders a sandboxed HTML document and switches to its original source", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = '<!doctype html><html><head><style>body { color: red }</style></head><body><img src="data:image/png;base64,aGVsbG8="><script>parent.compromised = true</script></body></html>';
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(source)));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(<FileViewer files={[{ name: "page.html", mime: "text/html", size: source.length, url: "/page" }]} index={0} onSelect={() => undefined} />); });
    const frame = host.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("src")).toBe("/page/render");
    expect(frame.hasAttribute("srcdoc")).toBe(false);
    await act(async () => host.querySelector<HTMLButtonElement>(".fv-toggle")!.click());
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.querySelector("pre")?.textContent).toBe(source);
    await act(async () => host.querySelector<HTMLButtonElement>(".fv-toggle")!.click());
    expect(host.querySelector("iframe")?.getAttribute("sandbox")).toBe("");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each([
  { name: "article.html", mime: "text/html", size: HTML_PREVIEW_BYTES, preview: "iframe" },
  { name: "article.html", mime: "text/html", size: HTML_PREVIEW_BYTES + 1, preview: ".fv-fallback a[download]" },
  { name: "notes.txt", mime: "text/plain", size: TEXT_BYTES, preview: "pre" },
  { name: "notes.txt", mime: "text/plain", size: TEXT_BYTES + 1, preview: ".fv-fallback a[download]" },
])("shows $preview for $name of $size bytes", async ({ name, mime, size, preview }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetchFile = vi.fn(async () => new Response("Saved text"));
  vi.stubGlobal("fetch", fetchFile);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<FileViewer files={[{ name, mime, size, url: "/file" }]} index={0} onSelect={() => undefined} />));
    expect(host.querySelector(preview)).not.toBeNull();
    expect(fetchFile).toHaveBeenCalledTimes(preview === "pre" ? 1 : 0);
    expect(host.querySelector(".fv-toggle")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("says an Office file is converting, then says in Chinese that the conversion failed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let answer: (response: Response) => void = () => undefined;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<FileViewer files={[{ name: "plan.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 10, url: "/plan" }]} index={0} onSelect={() => undefined} />));
    expect(host.querySelector("[role=status]")?.textContent).toBe(text("viewer.converting"));
    await act(async () => answer(new Response(JSON.stringify({ message: "soffice exited with code 1" }), { status: 502 })));
    expect(host.querySelector(".fv-fallback")?.textContent).toContain(text("viewer.conversionFailed"));
    expect(host.textContent).not.toContain(text("viewer.converting"));
    expect(host.textContent).not.toContain("soffice");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
