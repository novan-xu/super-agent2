import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HeaderSlot } from "./header-slot.js";
import { TransferView } from "./TransferView.js";

let root: Root;
let host: HTMLDivElement;
let header: HTMLSpanElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: [], more: false }), { status: 200, headers: { "content-type": "application/json" } })));
  host = document.createElement("div");
  header = document.createElement("span");
  document.body.append(header, host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  header.remove();
  vi.unstubAllGlobals();
});

describe("transfer dates", () => {
  it("are written in Chinese whatever the browser's language is", async () => {
    const at = Date.UTC(2026, 10, 19, 8, 30);
    const file = { id: "a".repeat(32), name: "plan.txt", size: 3, mediaType: "text/plain" };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [{ seq: 1, text: "hello", device: "phone", at, files: [file] }], more: false })));
    const local = Date.prototype.toLocaleString;
    const spy = vi.spyOn(Date.prototype, "toLocaleString").mockImplementation(function (this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      return local.call(this, locales ?? "en-US", options);
    });
    await act(async () => root.render(<HeaderSlot.Provider value={header}><TransferView /></HeaderSlot.Provider>));
    await act(async () => header.querySelector<HTMLButtonElement>(".transfer-files-button")!.click());
    const chinese = local.call(new Date(at), "zh-CN");
    expect(host.querySelector(".msg-who time")?.textContent).toBe(chinese);
    expect(host.querySelector(".transfer-file-row time")?.textContent).toBe(chinese);
    spy.mockRestore();
  });
});

describe("the transfer page top", () => {
  it("puts the recent files button in the conversation header row and adds no bar of its own", async () => {
    await act(async () => root.render(<HeaderSlot.Provider value={header}><TransferView /></HeaderSlot.Provider>));
    expect(host.querySelector(".conv--transfer .conv-bar")).toBeNull();
    expect(host.querySelector(".conv--transfer .conv-main > .stream")).not.toBeNull();
    const button = header.querySelector<HTMLButtonElement>(".transfer-files-button");
    expect(button?.getAttribute("aria-haspopup")).toBe("dialog");
    await act(async () => button!.click());
    expect(host.querySelector<HTMLDialogElement>("dialog")?.open).toBe(true);
  });

  it("keeps its own bar with the recent files button where there is no header row", async () => {
    await act(async () => root.render(<TransferView />));
    expect(host.querySelector(".conv--transfer .conv-main > .conv-bar .transfer-files-button")).not.toBeNull();
    expect(header.childElementCount).toBe(0);
  });
});
