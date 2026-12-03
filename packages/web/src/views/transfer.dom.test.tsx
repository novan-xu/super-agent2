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
