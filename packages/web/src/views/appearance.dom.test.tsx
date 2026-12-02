import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AppearancePage } from "./settings/AppearancePage.js";

it("shows the selected conversation font size and reports a new choice", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const choose = vi.fn();
  await act(async () => root.render(<AppearancePage appearance={{ theme: "system", accent: "orange", chatFont: "standard" }} choose={choose} />));
  const label = [...host.querySelectorAll<HTMLLabelElement>("label")].find((item) => item.textContent === "对话字号")!;
  const select = host.querySelector<HTMLSelectElement>(`select[id="${label.htmlFor}"]`)!;
  expect([...select.options].map((option) => option.value)).toEqual(["small", "standard", "large", "extraLarge"]);
  expect(select.value).toBe("standard");
  await act(async () => { select.value = "extraLarge"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(choose).toHaveBeenCalledWith({ chatFont: "extraLarge" });
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("marks the chosen accent and reports a preset or custom color", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const choose = vi.fn();
  await act(async () => root.render(<AppearancePage appearance={{ theme: "dark", accent: "teal", chatFont: "standard" }} choose={choose} />));
  const swatches = [...host.querySelectorAll<HTMLButtonElement>(".logo-color-choice")];
  expect(swatches).toHaveLength(7);
  expect(swatches.filter((button) => button.getAttribute("aria-pressed") === "true").map((button) => button.getAttribute("aria-label"))).toEqual(["青绿"]);
  await act(async () => swatches.find((button) => button.getAttribute("aria-label") === "紫")!.click());
  expect(choose).toHaveBeenCalledWith({ accent: "purple" });
  const hex = host.querySelector<HTMLInputElement>('input[aria-label="颜色十六进制值"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(hex, "#ABCDEF");
    hex.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(choose).toHaveBeenLastCalledWith({ accent: "#abcdef" });
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
