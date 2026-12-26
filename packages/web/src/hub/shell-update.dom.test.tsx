import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchShellUpdates } from "./shell-update.js";

let stop = () => {};

function show(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new Event("visibilitychange"));
}

function setup({ worker = false, reloads = true } = {}) {
  const sent: unknown[] = [];
  const offers: boolean[] = [];
  let listener: ((event: { readonly data: unknown }) => void) | undefined;
  const reload = vi.fn(() => reloads);
  const updates = watchShellUpdates({
    worker: worker ? {
      controller: { postMessage: (message) => sent.push(message) },
      addEventListener: (_type, next) => { listener = next; },
      removeEventListener: () => { listener = undefined; },
    } : undefined,
    page: document,
    build: "old",
    schedule: (run, delay) => {
      const timer = setTimeout(run, delay);
      return () => clearTimeout(timer);
    },
    reload,
    offer: (offered) => offers.push(offered),
  });
  stop = updates.stop;
  return { updates, sent, offers, reload, stale: () => listener?.({ data: { type: "shell.stale" } }) };
}

beforeEach(() => {
  vi.useFakeTimers();
  show("visible");
});

afterEach(() => {
  stop();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("a page older than the deployed build", () => {
  it("does nothing while the builds match", () => {
    const { updates, offers, reload } = setup();
    updates.deployed("old");
    expect(reload).not.toHaveBeenCalled();
    expect(offers).toEqual([false]);
  });

  it("reloads at once when the owner has not touched it since it was shown", () => {
    const { updates, reload } = setup();
    updates.deployed("new");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("waits until the worker holds the new build, asking again if the worker could not fetch it", () => {
    const { updates, sent, reload, stale } = setup({ worker: true });
    updates.deployed("new");
    vi.advanceTimersByTime(60_000);
    expect(sent).toEqual([{ type: "shell.check", entry: "old" }, { type: "shell.check", entry: "old" }]);
    expect(reload).not.toHaveBeenCalled();
    stale();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("offers the button while the owner is using it and reloads after five idle minutes", () => {
    const { updates, offers, reload } = setup();
    document.dispatchEvent(new Event("pointerdown"));
    updates.deployed("new");
    expect(offers).toEqual([true]);
    vi.advanceTimersByTime(4 * 60_000);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("reloads a hidden page only when it is shown again", () => {
    const { updates, reload } = setup();
    show("hidden");
    updates.deployed("new");
    vi.advanceTimersByTime(10 * 60_000);
    expect(reload).not.toHaveBeenCalled();
    show("visible");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("only offers the button when a reload has not helped before", () => {
    const { updates, offers } = setup({ reloads: false });
    updates.deployed("new");
    expect(offers).toEqual([true]);
  });

  it("withdraws the button when the deployment is rolled back to this build", () => {
    const { updates, offers } = setup({ reloads: false });
    updates.deployed("new");
    updates.deployed("old");
    expect(offers).toEqual([true, false]);
  });

  it.each([
    ["typed text", "<textarea>draft</textarea>"],
    ["a filled field", '<input value="name">'],
    ["an attached file", '<div class="composer-attachment"></div>'],
    ["an open dialog", "<dialog open></dialog>"],
    ["unsaved edits", '<div data-unsaved=""></div>'],
    ["a chosen answer", '<div class="question-card"><input type="radio" checked></div>'],
    ["an open HTML preview", "<iframe></iframe>"],
  ])("offers the button while the page holds %s", (_name, markup) => {
    document.body.innerHTML = markup;
    const { updates, offers, reload } = setup();
    updates.deployed("new");
    show("hidden");
    show("visible");
    expect(reload).not.toHaveBeenCalled();
    expect(offers.at(-1)).toBe(true);
    document.body.innerHTML = "<textarea></textarea>";
    vi.advanceTimersByTime(60_000);
    expect(reload).toHaveBeenCalledOnce();
  });
});
