import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Shell, type ShellProps } from "./Shell.js";

it("renders labelled icon destinations even with an old sidebar preference", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("sidebar.collapsed", "false");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const props: ShellProps = {
    route: { view: "tickets" }, navigate: () => undefined,
    destinationOf: (view) => view === "code" || view === "daily" || view === "conversations" ? { view, conversation: null } : view === "tickets" ? { view } : view === "flows" ? { view } : { view },
    hrefOf: (view) => `/${view}`,
    fill: true, toast: null, waiting: 3,
  };
  await act(async () => root.render(<Shell {...props} />));
  const links = [...host.querySelectorAll(".side a")];
  expect(links).toHaveLength(4);
  expect(links.every((link) => link.hasAttribute("title") && link.hasAttribute("aria-label"))).toBe(true);
  expect(host.querySelector(".side .rail-badge")?.textContent).toBe("3");
  expect(host.querySelector(".rail-brand button, .side .nav-label")).toBeNull();
  expect(localStorage.getItem("sidebar.collapsed")).toBe("false");
  localStorage.removeItem("sidebar.collapsed");
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("opens and dismisses the phone drawer and carries pending counts into navigation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const navigate = vi.fn();
  try {
    await act(async () => root.render(<Shell phone route={{ view: "tickets" }} navigate={navigate}
      destinationOf={(view) => view === "code" || view === "daily" || view === "conversations" ? { view, conversation: null }
        : view === "tickets" ? { view } : view === "flows" ? { view } : { view }}
      hrefOf={(view) => `/${view}`} fill={false} toast={null} waiting={3} flowsWaiting={1} settingsCount={2}
      peers={[{ name: "mini", online: true }]} />));
    const menu = host.querySelector<HTMLButtonElement>(".phone-menu-button")!;
    const drawer = host.querySelector<HTMLDialogElement>(".phone-drawer")!;
    const settings = drawer.querySelector<HTMLAnchorElement>('a[href="/settings"]')!;
    expect(drawer.open).toBe(false);
    expect(menu.getAttribute("aria-label")).toBe("主导航 5");
    expect(menu.querySelector(".phone-menu-dot")).not.toBeNull();
    expect(drawer.querySelector('a[href="/tickets"][aria-current="page"] .phone-drawer-badge')?.textContent).toBe("3");
    expect(drawer.querySelector('a[href="/flows"] .phone-drawer-badge')?.textContent).toBe("1");
    expect(settings.querySelector(".phone-drawer-badge")?.textContent).toBe("2");
    expect(drawer.querySelector('a[href="/remote/mini/"]')).not.toBeNull();
    const open = async () => {
      menu.focus();
      await act(async () => menu.click());
      expect(drawer.open).toBe(true);
      expect(menu.getAttribute("aria-expanded")).toBe("true");
    };
    await open();
    await act(async () => drawer.click());
    expect(drawer.open).toBe(false);
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    await open();
    await act(async () => drawer.dispatchEvent(new Event("cancel", { cancelable: true })));
    expect(drawer.open).toBe(false);
    expect(document.activeElement).toBe(menu);
    await open();
    await act(async () => settings.click());
    expect(drawer.open).toBe(false);
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ view: "settings" });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
