import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onSuspectSession } from "../hub/suspicion.js";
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

it("keeps the transfer draft until the hub confirms it, even when sign-in returns HTTP 200", async () => {
  localStorage.setItem("transfer.draft", "unfinished");
  const check = vi.fn();
  const stop = onSuspectSession(check);
  try {
    await act(async () => root.render(<TransferView />));
    const send = () => act(async () => host.querySelector<HTMLButtonElement>(".composer-send")!.click());
    const editor = host.querySelector("textarea")!;
    vi.mocked(fetch).mockResolvedValueOnce(new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } }));
    await send();
    expect(check).toHaveBeenCalledOnce();
    expect(editor.value).toBe("unfinished");
    expect(localStorage.getItem("transfer.draft")).toBe("unfinished");
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: true }, { status: 201 }));
    await send();
    expect(editor.value).toBe("");
    expect(localStorage.getItem("transfer.draft")).toBeNull();
  } finally {
    stop();
    localStorage.removeItem("transfer.draft");
  }
});

describe("a loaded transfer list", () => {
  const entries = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => ({ seq: first + index, text: `entry ${first + index}`, device: "phone", at: 1, files: [] }));

  function serve(stored: { seq: number }[]) {
    const state = { stored, asked: [] as (number | undefined)[], failing: false };
    vi.stubGlobal("fetch", vi.fn(async (address: string) => {
      const before = new URL(address, "http://hub").searchParams.get("before");
      state.asked.push(before === null ? undefined : Number(before));
      if (state.failing) throw new TypeError("offline");
      const older = state.stored.filter(({ seq }) => before === null || seq < Number(before));
      return new Response(JSON.stringify({ items: older.slice(-50), more: older.length > 50 }), { status: 200 });
    }));
    return state;
  }

  const seqs = () => [...host.querySelectorAll<HTMLElement>("[data-seq]")].map((entry) => Number(entry.dataset["seq"]));
  const range = (first: number, last: number) => entries(first, last).map(({ seq }) => seq);
  const older = () => host.querySelector<HTMLButtonElement>(".stream-older");
  const changed = () => act(async () => { window.dispatchEvent(new Event("transfer.changed")); });

  async function openHundred(state: ReturnType<typeof serve>) {
    await act(async () => root.render(<TransferView />));
    await act(async () => older()!.click());
    expect(seqs()).toEqual(range(51, 150));
    state.asked.length = 0;
  }

  it("keeps what is loaded when an entry arrives, and still offers older ones", async () => {
    const state = serve(entries(1, 150));
    await openHundred(state);
    state.stored.push(...entries(151, 151));
    await changed();
    expect(seqs()).toEqual(range(51, 151));
    expect(older()).not.toBeNull();
    state.stored.push(...entries(152, 152));
    await changed();
    expect(seqs()).toEqual(range(51, 152));
  });

  it("leaves no gap after missing more than a page, and drops entries deleted elsewhere", async () => {
    const state = serve(entries(1, 150));
    await openHundred(state);
    state.stored = [...entries(1, 59), ...entries(61, 270)];
    await changed();
    expect(seqs()).toEqual([...range(51, 59), ...range(61, 270)]);
  });

  it("keeps the list when a refresh fails", async () => {
    const state = serve(entries(1, 150));
    await openHundred(state);
    state.failing = true;
    await changed();
    expect(seqs()).toEqual(range(51, 150));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });

  it("falls back to the newest page when everything loaded was deleted", async () => {
    const state = serve(entries(1, 60));
    await act(async () => root.render(<TransferView />));
    expect(seqs()).toEqual(range(11, 60));
    state.stored = entries(1, 10);
    await changed();
    expect(seqs()).toEqual(range(1, 10));
  });
});
