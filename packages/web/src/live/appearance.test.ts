import { describe, expect, it } from "vitest";
import * as model from "./appearance-model.js";
import * as script from "../theme/appearance.js";
import { accentChoices, accentKey, appearanceEvent, chatFontKey, readAppearance, themeChoices, themeKey, writeAppearance } from "./appearance.js";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

describe("the appearance kept in the browser", () => {
  it("is read the same way by the page and by the script that runs before the first paint", () => {
    expect(themeKey).toBe(script.themeKey);
    expect(accentKey).toBe(script.accentKey);
    expect(appearanceEvent).toBe(script.appearanceEvent);
    expect(themeChoices).toEqual(script.themeChoices);
    expect(accentChoices).toEqual(script.accentChoices);
  });

  it("falls back to the system and the first accent, and survives a storage that throws", () => {
    expect(readAppearance(memoryStorage())).toEqual({ theme: "system", accent: "orange", chatFont: "standard" });
    expect(readAppearance(memoryStorage({ [themeKey]: "dark", [accentKey]: "teal" }))).toEqual({ theme: "dark", accent: "teal", chatFont: "standard" });
    expect(readAppearance(memoryStorage({ [themeKey]: "neon", [accentKey]: "invalid" }))).toEqual({ theme: "system", accent: "orange", chatFont: "standard" });
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readAppearance(broken)).toEqual({ theme: "system", accent: "orange", chatFont: "standard" });
    expect(writeAppearance(broken, { theme: "dark" })).toBe(false);
    expect(readAppearance(undefined)).toEqual({ theme: "system", accent: "orange", chatFont: "standard" });
  });

  it("persists valid font choices and rejects unknown values", () => {
    const storage = memoryStorage({ [chatFontKey]: "unknown" });
    expect(readAppearance(storage).chatFont).toBe("standard");
    expect(writeAppearance(storage, { chatFont: "extraLarge" })).toBe(true);
    expect(readAppearance(storage).chatFont).toBe("extraLarge");
  });

  it("writes only what changed", () => {
    const storage = memoryStorage();
    expect(writeAppearance(storage, { accent: "rose" })).toBe(true);
    expect([...storage.values.entries()]).toEqual([[accentKey, "rose"]]);
  });

  it("is applied as attributes, with the system's preference when it follows the system", () => {
    expect(script.attributesOf(null, null, true)).toEqual({ theme: "light", accent: "orange", color: "#f5f5f6" });
    expect(script.attributesOf("dark", "blue", true)).toEqual({ theme: "dark", accent: "blue", color: "#1a1a1a" });
    expect(script.attributesOf("system", "amber", false)).toEqual({ theme: "dark", accent: "amber", color: "#1a1a1a" });
    expect(script.concernsAppearance(themeKey)).toBe(true);
    expect(script.concernsAppearance(chatFontKey)).toBe(true);
    expect(script.concernsAppearance(null)).toBe(true);
    expect(script.concernsAppearance("other")).toBe(false);
  });
});

const ground: Record<"light" | "dark", { readonly frame: string; readonly panel: string; readonly surface: string }> = {
  dark: { frame: "#0d0d0d", panel: "#1a1a1a", surface: "#212121" },
  light: { frame: "#e8e8eb", panel: "#f5f5f6", surface: "#ffffff" },
};

function channel(value: number): number {
  const scaled = value / 255;
  return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((index) => channel(parseInt(hex.slice(index, index + 2), 16)));
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

describe("every accent", () => {
  it("keeps derived text and buttons readable in both themes", () => {
    for (const accent of [...accentChoices, "#ff0000", "#000000", "#ffffff", "#123456"] as const) {
      for (const theme of ["dark", "light"] as const) {
        const values = script.accentTokens(accent, theme);
        expect(values).toEqual(model.accentTokens(accent, theme));
        const meta = values["--openbot-accent-text"] ?? "";
        const fill = values["--openbot-accent"] ?? "";
        const on = values["--openbot-text-on-accent"] ?? "";
        expect(contrast(meta, ground[theme].surface), `${accent} ${theme} text`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(meta, ground[theme].panel), `${accent} ${theme} text on the panel`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(meta, ground[theme].frame), `${accent} ${theme} text on the frame`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(fill, on), `${accent} ${theme} button`).toBeGreaterThanOrEqual(4.5);
        expect(values["--openbot-accent-hover"]).toMatch(/^#[0-9a-f]{6}$/);
        expect(values["--openbot-accent-soft"]).toContain(theme === "light" ? "0.12" : "0.16");
        expect(values["--openbot-accent-strong"]).toContain(theme === "light" ? "0.26" : "0.34");
      }
    }
  });

  it("accepts and persists custom colours and rejects invalid values", () => {
    const storage = memoryStorage();
    expect(writeAppearance(storage, { accent: "#ff0000" })).toBe(true);
    expect(readAppearance(storage).accent).toBe("#ff0000");
    expect(script.readAccent("#FF0000")).toBe("#ff0000");
    expect(script.readAccent("#123")).toBe("orange");
  });
});
