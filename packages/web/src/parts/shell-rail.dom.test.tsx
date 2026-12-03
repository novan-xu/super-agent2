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
  expect(links).toHaveLength(7);
  expect(links.every((link) => link.hasAttribute("title") && link.hasAttribute("aria-label"))).toBe(true);
  expect(host.querySelector(".side .rail-badge")?.textContent).toBe("3");
  expect(host.querySelector(".rail-brand button, .side .nav-label")).toBeNull();
  expect(localStorage.getItem("sidebar.collapsed")).toBe("false");
  localStorage.removeItem("sidebar.collapsed");
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
