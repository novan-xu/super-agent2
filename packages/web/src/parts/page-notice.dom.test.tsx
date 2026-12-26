import { text } from "@super-agent2/catalog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageCache } from "../hub/page-cache.js";
import type { SocketStatus } from "../hub/socket.js";
import { suspectSession } from "../hub/suspicion.js";
import { PageNotice } from "./PageNotice.js";
import { useShell } from "./useShell.js";

let host: HTMLDivElement;
let root: Root;
let session: () => Response;
const cache = new PageCache();

function Page({ status }: { readonly status: SocketStatus }) {
  const { notice, act: press } = useShell(status, cache);
  return <><PageNotice kind={notice} act={press} /><textarea defaultValue="" /></>;
}

const redirected = () => Object.defineProperty(new Response(null), "type", { value: "opaqueredirect" });
const notice = () => host.querySelector<HTMLElement>(".page-notice");
const render = (status: SocketStatus) => act(async () => root.render(<Page status={status} />));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  session = () => Response.json({ build: "0123456789abcdef" });
  vi.stubGlobal("fetch", vi.fn(async () => session()));
  document.head.innerHTML = '<meta name="page-build" content="0123456789abcdef">';
  sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.head.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the page notice", () => {
  it("names an expired sign-in, keeps the draft and leaves only when asked", async () => {
    const leave = vi.spyOn(window.location, "replace").mockImplementation(() => undefined);
    const suspend = vi.spyOn(cache, "suspend");
    await render("open");
    host.querySelector("textarea")!.value = "half a thought";
    session = redirected;
    await act(async () => suspectSession());
    expect(notice()?.textContent).toBe(text("page.notice.expired") + text("page.signIn"));
    expect(host.querySelector("textarea")!.value).toBe("half a thought");
    expect(suspend).toHaveBeenCalledOnce();
    expect(leave).not.toHaveBeenCalled();
    await act(async () => notice()!.querySelector("button")!.click());
    expect(new URL(String(leave.mock.calls[0]![0])).searchParams.get("sign-in")).toBe("1");
  });

  it("withdraws the expired sign-in once the page connects again", async () => {
    session = redirected;
    await render("closed");
    expect(notice()?.dataset["kind"]).toBe("expired");
    session = () => Response.json({});
    await render("open");
    expect(notice()).toBeNull();
  });

  it("checks for an expired sign-in on return even if the socket stayed open", async () => {
    await render("open");
    session = redirected;
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(notice()?.dataset["kind"]).toBe("expired");
  });

  it("says that the connection is lost only after a few seconds", async () => {
    session = () => new Response(null, { status: 502 });
    await render("open");
    await render("connecting");
    await act(async () => vi.advanceTimersByTime(4_000));
    expect(notice()).toBeNull();
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(notice()?.textContent).toBe(text("page.notice.lost"));
    await render("open");
    expect(notice()).toBeNull();
  });

  it("reloads an idle page for a new build once, and then offers the button", async () => {
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
    await render("open");
    expect(reload).not.toHaveBeenCalled();
    session = () => Response.json({ build: "fedcba9876543210" });
    await render("closed");
    expect(reload).toHaveBeenCalledOnce();
    expect(notice()).toBeNull();
    await render("open");
    expect(reload).toHaveBeenCalledOnce();
    expect(notice()?.textContent).toBe(text("page.notice.updated") + text("page.refresh"));
  });

  it("offers the button instead of reloading while a draft is open", async () => {
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
    await render("open");
    host.querySelector("textarea")!.value = "half a thought";
    session = () => Response.json({ build: "fedcba9876543210" });
    await render("closed");
    expect(reload).not.toHaveBeenCalled();
    await act(async () => notice()!.querySelector("button")!.click());
    expect(reload).toHaveBeenCalledOnce();
  });
});
