import { text } from "@super-agent2/catalog";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const build = vi.hoisted(() => "https://hub.example/assets/index-old.js");

let reload: ReturnType<typeof vi.fn<() => void>>;
const mounted: (() => Promise<void>)[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  reload = vi.fn<() => void>();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  window.sessionStorage.clear();
});

afterEach(async () => {
  for (const unmount of mounted.splice(0)) await unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function loadPage() {
  vi.resetModules();
  const { act, StrictMode } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const lazy = await import("./lazy.js");
  const open = async (importer: () => Promise<() => React.ReactNode>) => {
    const source = lazy.chunk(importer);
    const View = lazy.lazyView(source, <div className="view-pending" />);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push(async () => {
      await act(async () => root.unmount());
      host.remove();
    });
    await act(async () => root.render(<StrictMode><View /></StrictMode>));
    await act(() => source.load());
    return host;
  };
  return { lazy, open };
}

const gone = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module"));

it("shows the view once its chunk arrives", async () => {
  const { open } = await loadPage();
  const host = await open(async () => () => <p>todos</p>);
  expect(host.textContent).toBe("todos");
  expect(reload).not.toHaveBeenCalled();
});

it("reloads the page once when the chunk is gone and then offers a button instead of a blank view", async () => {
  const first = await loadPage();
  const before = await first.open(gone);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(before.querySelector(".view-pending")).not.toBeNull();

  const reloaded = await loadPage();
  const after = await reloaded.open(gone);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(after.querySelector("[role=alert]")?.textContent).toContain(text("page.chunkFailed"));
  after.querySelector("button")!.click();
  expect(reload).toHaveBeenCalledTimes(2);
});

it("may reload again for a later build", async () => {
  const old = await loadPage();
  expect(old.lazy.reloadOnce(build)).toBe(true);
  const same = await loadPage();
  expect(same.lazy.reloadOnce(build)).toBe(false);
  expect(same.lazy.reloadOnce("https://hub.example/assets/index-new.js")).toBe(true);
  expect(reload).toHaveBeenCalledTimes(2);
});

it("offers a manual reload when another pane holds a draft and a chunk is gone", async () => {
  const draft = document.createElement("textarea");
  draft.value = "Unsent message";
  document.body.append(draft);
  try {
    const { open } = await loadPage();
    const host = await open(gone);
    expect(reload).not.toHaveBeenCalled();
    expect(host.querySelector("[role=alert] button")).not.toBeNull();
    expect(draft.value).toBe("Unsent message");
  } finally {
    draft.remove();
  }
});

it("does not reload while offline", async () => {
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
  const { open } = await loadPage();
  const host = await open(gone);
  expect(reload).not.toHaveBeenCalled();
  expect(host.querySelector("[role=alert]")).not.toBeNull();
});

it("leaves the page alone when a chunk fails before anything opens it", async () => {
  const { lazy } = await loadPage();
  const source = lazy.chunk(gone);
  await source.load();
  expect(source.read().status).toBe("failed");
  expect(reload).not.toHaveBeenCalled();
});
