import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AppearanceSection } from "./SettingsView.js";

it("shows the selected conversation font size and reports a new choice", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const choose = vi.fn();
  await act(async () => root.render(<AppearanceSection appearance={{ theme: "system", accent: "orange", chatFont: "standard" }} choose={choose} />));
  const radios = host.querySelectorAll<HTMLButtonElement>('[aria-labelledby="chat-font-title"] [role="radio"]');
  expect(radios).toHaveLength(4);
  expect(radios[1]?.getAttribute("aria-checked")).toBe("true");
  await act(async () => radios[3]?.click());
  expect(choose).toHaveBeenCalledWith({ chatFont: "extraLarge" });
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
