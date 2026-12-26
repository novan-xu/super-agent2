import { afterEach, describe, expect, it } from "vitest";
import { watchShellUpdates } from "./shell-update.js";

function setup() {
  const sent: unknown[] = [];
  let listener: ((event: { readonly data: unknown }) => void) | undefined;
  let reloads = 0;
  const watch = watchShellUpdates({
    worker: {
      ready: Promise.resolve({ active: { postMessage: (message: unknown) => sent.push(message) } }),
      addEventListener: (_type, next) => { listener = next; },
      removeEventListener: () => { listener = undefined; },
    },
    page: document,
    entry: "/assets/index-a.js",
    reload: () => { reloads += 1; },
  });
  const show = async (state: "visible" | "hidden") => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
  };
  return { watch, sent, show, reloads: () => reloads, stale: () => listener?.({ data: { type: "shell.stale" } }) };
}

let stop = () => {};

afterEach(() => {
  stop();
  document.body.innerHTML = "";
});

describe("a new version waiting for an open page", () => {
  it("is asked for when the page is hidden or shown", async () => {
    const page = setup();
    stop = page.watch.stop;
    await page.show("hidden");
    await page.show("visible");
    expect(page.sent).toEqual([{ type: "shell.check", entry: "/assets/index-a.js" }, { type: "shell.check", entry: "/assets/index-a.js" }]);
    expect(page.reloads()).toBe(0);
  });

  it("is applied only when a hidden page becomes visible again", async () => {
    const page = setup();
    stop = page.watch.stop;
    page.stale();
    expect(page.reloads()).toBe(0);
    await page.show("hidden");
    expect(page.reloads()).toBe(0);
    await page.show("visible");
    expect(page.reloads()).toBe(1);
  });

  it.each([
    ["typed text", "<textarea>draft</textarea>"],
    ["a filled field", '<input value="name">'],
    ["an attached file", '<div class="composer-attachment"></div>'],
    ["an open dialog", "<dialog open></dialog>"],
  ])("waits while the page holds %s", async (_name, markup) => {
    const page = setup();
    stop = page.watch.stop;
    document.body.innerHTML = markup;
    page.stale();
    await page.show("hidden");
    await page.show("visible");
    expect(page.reloads()).toBe(0);
    document.body.innerHTML = "<textarea></textarea>";
    await page.show("hidden");
    await page.show("visible");
    expect(page.reloads()).toBe(1);
  });
});
