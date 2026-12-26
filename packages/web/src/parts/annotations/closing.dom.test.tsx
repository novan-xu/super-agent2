import { text } from "@super-agent2/catalog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readTray, writeTray, type ImageGroup, type PageGroup } from "../../live/annotations.js";
import type { ViewFile } from "../../live/file-preview.js";
import { ImageEditor } from "./ImageEditor.js";
import { PagePicker } from "./PagePicker.js";

const file: ViewFile = { url: `/api/attachments/${"a".repeat(32)}`, name: "garden.png", size: 3, mime: "image/png" };
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("png", { headers: { "content-type": "image/png" } })));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  writeTray("topic:one", []);
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")]
  .find((item) => item.textContent === label || item.getAttribute("aria-label") === label)!;

const pointer = (type: string, target: Element, x: number, y: number) =>
  target.dispatchEvent(new (target.ownerDocument.defaultView!.PointerEvent)(type, { bubbles: true, cancelable: true, isPrimary: true, button: 0, pointerId: 1, pointerType: "mouse", clientX: x, clientY: y }));

async function note(value: string) {
  const field = document.querySelector<HTMLTextAreaElement>(".ann-note textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { field.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}

async function edit(existing?: ImageGroup) {
  const close = vi.fn();
  const saved = vi.fn();
  await act(async () => root.render(<ImageEditor file={file} draftKey="topic:one" existing={existing} close={close} saved={saved} />));
  const image = document.querySelector<HTMLImageElement>(".ann-photo img")!;
  Object.defineProperties(image, { naturalWidth: { value: 100 }, naturalHeight: { value: 80 } });
  await act(async () => { image.dispatchEvent(new Event("load")); });
  const canvas = document.querySelector("canvas")!;
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 80));
  canvas.setPointerCapture = () => undefined;
  return { canvas, close, saved };
}

async function draw(canvas: Element, words: string) {
  await act(async () => { pointer("pointerdown", canvas, 10, 10); });
  await act(async () => { pointer("pointerup", canvas, 40, 30); });
  await note(words);
}

it.each(["the close button", "Escape"])("keeps drawn marks in the pending annotations on %s, as 完成 would", async (way) => {
  const { canvas, close, saved } = await edit();
  await draw(canvas, "Move the path");
  await act(async () => {
    if (way === "Escape") document.querySelector("dialog")!.dispatchEvent(new Event("cancel", { cancelable: true }));
    else button(text("annotation.close")).click();
  });
  expect(readTray("topic:one")).toMatchObject([{ kind: "image", source: file.url, original: "a".repeat(32), marks: [{ note: "Move the path" }] }]);
  expect(saved).toHaveBeenCalledWith(1);
  expect(close).not.toHaveBeenCalled();
});

it("closes without saving when nothing was drawn or changed", async () => {
  const { close, saved } = await edit();
  await act(async () => button(text("annotation.close")).click());
  expect(close).toHaveBeenCalledOnce();
  expect(saved).not.toHaveBeenCalled();
  expect(readTray("topic:one")).toEqual([]);
});

it("can still be closed after the marks could not be saved", async () => {
  const { canvas, close, saved } = await edit();
  await draw(canvas, "Move the path");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => undefined);
  const elsewhere: ViewFile = { ...file, url: "/api/tickets/1/files/plan.png" };
  await act(async () => root.render(<ImageEditor file={elsewhere} draftKey="topic:one" close={close} saved={saved} />));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
  await act(async () => button(text("annotation.close")).click());
  await vi.waitFor(() => expect(document.querySelector(".ann-error")).not.toBeNull());
  expect(close).not.toHaveBeenCalled();
  await act(async () => button(text("annotation.close")).click());
  expect(close).toHaveBeenCalledOnce();
});

it("keeps page annotations when picking is left or the preview goes away", async () => {
  const frame = document.createElement("iframe");
  frame.srcdoc = "<h1>Care plan</h1>";
  document.body.append(frame);
  const doc = frame.contentDocument!;
  const heading = doc.querySelector("h1")!;
  HTMLElement.prototype.showPopover ??= () => undefined;
  const surface = { doc, frame, name: "plan.html", url: "https://hub.example.com/plan" };
  const saved = vi.fn();
  const picked = () => (readTray("topic:one")[0] as PageGroup | undefined)?.marks.map((mark) => mark.note) ?? [];
  const pick = async (words: string) => {
    await act(async () => button(text("annotation.action")).click());
    await act(async () => { pointer("pointerdown", heading, 1, 1); });
    await act(async () => { pointer("pointerup", heading, 1, 1); });
    await note(words);
  };
  await act(async () => root.render(<PagePicker surface={surface} draftKey="topic:one" saved={saved} />));
  await pick("Larger title");
  expect(picked()).toEqual([]);
  await act(async () => { window.dispatchEvent(new PopStateEvent("popstate")); });
  expect(picked()).toEqual(["Larger title"]);
  await pick("Green title");
  await act(async () => button(text("annotation.exit")).click());
  expect(picked()).toEqual(["Larger title", "Green title"]);
  await pick("Centred title");
  await act(async () => root.render(null));
  expect(picked()).toEqual(["Larger title", "Green title", "Centred title"]);
  expect(saved.mock.calls).toEqual([[1], [1], [1]]);
});
