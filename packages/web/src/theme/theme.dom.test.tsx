import { afterEach, expect, it, vi } from "vitest";
import { accentTokens } from "../live/appearance-model.js";

afterEach(() => {
  localStorage.clear();
  document.head.replaceChildren();
  document.documentElement.removeAttribute("style");
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.accent;
  vi.resetModules();
  vi.unstubAllGlobals();
});

it.each([["dark", "teal", "#1a1a1a"], ["light", "#3366ff", "#f5f5f6"]] as const)("applies saved %s appearance before the app starts", async (theme, accent, panelColor) => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  document.head.innerHTML = '<meta name="theme-color"><link rel="icon">';
  localStorage.setItem("superagent2.theme", theme);
  localStorage.setItem("superagent2.accent", accent);
  localStorage.setItem("superagent2.chatFontScale", "extraLarge");

  await import("./theme.js");

  const root = document.documentElement;
  expect(root.style.getPropertyValue("--chat-font-scale")).toBe("1.25");
  expect(root.dataset.theme).toBe(theme);
  expect(root.dataset.accent).toBe(accent);
  expect(document.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe(panelColor);
  expect(document.querySelector('link[rel="icon"]')?.getAttribute("href")).toMatch(/^data:image\/svg\+xml,/);
  for (const [name, value] of Object.entries(accentTokens(accent, theme))) {
    expect(root.style.getPropertyValue(name)).toBe(value);
  }
});
