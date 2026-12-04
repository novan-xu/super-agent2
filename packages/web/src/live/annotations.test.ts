import { afterEach, describe, expect, it, vi } from "vitest";
import { annotationMessage, imagePoint, nextNumber, readTray, replaceGroup, type ImageGroup, type Mark } from "./annotations.js";

const start = { x: 30, y: 80 }, end = { x: 10, y: 20 };
const marks: Mark[] = ["ellipse", "rect", "arrow", "pen"].map((tool, index) => ({
  tool: tool as Mark["tool"], number: index + 1, note: `Note ${index + 1}`,
  points: tool === "pen" ? [start, { x: 80, y: 5 }, end] : [start, end],
}));
const group: ImageGroup = { kind: "image", source: "/api/tickets/42/files/photo.jpg", name: "photo.jpg", mime: "image/jpeg", width: 100, height: 200, original: "a".repeat(32), marks };

afterEach(() => vi.unstubAllGlobals());

describe("image annotations", () => {
  it("maps a scaled surface to original pixels and clips captured drags to the image", () => {
    const rect = { left: 20, top: 40, width: 50, height: 100 } as DOMRect;
    expect(imagePoint({ x: 35, y: 80 }, rect, 100, 200)).toEqual(start);
    expect(imagePoint({ x: 90, y: 24 }, rect, 100, 200)).toEqual({ x: 100, y: 0 });
  });

  it("exports each mark's geometry in the same numbered list as the owner's text", () => {
    expect(annotationMessage(" Overall note ", [group])).toBe([
      "Overall note", "", "图片 photo.jpg（100×200）", "1. 圈 x=10,y=20,w=20,h=60 — Note 1",
      "2. 框 x=10,y=20,w=20,h=60 — Note 2", "3. 箭头 (30,80)→(10,20) — Note 3",
      "4. 画笔 bbox x=10,y=5,w=70,h=75 — Note 4",
    ].join("\n"));
    expect(nextNumber([group], [])).toBe(5);
  });

  it("recovers only the selected topic's tray on reload and drops a source with no marks", async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
    replaceGroup("topic:first", group);
    expect(readTray("topic:second")).toEqual([]);
    vi.resetModules();
    const reloaded = await import("./annotations.js");
    expect(reloaded.readTray("topic:first")).toEqual([group]);
    reloaded.replaceGroup("topic:first", { ...group, marks: [] });
    expect(reloaded.readTray("topic:first")).toEqual([]);
    expect(storage.size).toBe(0);
  });
});
