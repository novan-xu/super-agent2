import { describe, expect, it } from "vitest";
import { FlowTrigger } from "./flows.js";
import { flowWatchKey, nameMatcher, parseTriggerValue, readTriggerValue } from "./flow-watches.js";

describe("folder and flow triggers", () => {
  it("accept a folder pattern for direct children and a source flow", () => {
    expect(FlowTrigger.safeParse({ type: "folder", path: "inputs", pattern: "????-??-??_*", items: "folders" }).success).toBe(true);
    expect(FlowTrigger.safeParse({ type: "folder", path: "inputs", pattern: "*/drawings", items: "folders" }).success).toBe(false);
    expect(FlowTrigger.safeParse({ type: "folder", path: "../outside", pattern: "*", items: "files" }).success).toBe(false);
    expect(FlowTrigger.safeParse({ type: "flow", flow: "00000000-0000-4000-8000-000000000001", on: "end" }).success).toBe(true);
  });

  it("match names with ? and *, case-insensitively where the file system is", () => {
    const dated = nameMatcher("????-??-??_*", false);
    expect(dated("2026-11-29_drawings")).toBe(true);
    expect(dated("2026-11-29")).toBe(false);
    expect(dated("notes")).toBe(false);
    expect(nameMatcher("Plan(1).*", false)("Plan(1).pdf")).toBe(true);
    expect(nameMatcher("plan.pdf", true)("PLAN.PDF")).toBe(true);
    expect(nameMatcher("plan.pdf", false)("PLAN.PDF")).toBe(false);
  });

  it("key a watch by everything that decides what it sees and read trigger values safely", () => {
    const watch = { flow: "00000000-0000-4000-8000-000000000001", node: "when", project: "local:rhino", root: "V:\Rhino", path: "inputs", pattern: "*", items: "both" } as const;
    expect(flowWatchKey(watch)).not.toBe(flowWatchKey({ ...watch, pattern: "????-*" }));
    expect(parseTriggerValue(JSON.stringify({ item: { path: "inputs/a" }, note: { text: "x" } }))).toEqual({ item: { path: "inputs/a" }, note: { text: "x" } });
    expect(parseTriggerValue("not json")).toBeUndefined();
    expect(parseTriggerValue(JSON.stringify({ item: { path: "../Shop DWGs/A-102.dwg" } }))).toEqual({ item: { path: "../Shop DWGs/A-102.dwg" } });
    expect(parseTriggerValue(JSON.stringify({ item: { path: "/escape" } }))).toBeUndefined();
    expect(parseTriggerValue(JSON.stringify({ item: { path: "C:/escape" } }))).toBeUndefined();
    expect(readTriggerValue(JSON.stringify({ item: { path: "/escape" } }))).toMatchObject({ ok: false, problem: expect.stringContaining("item") });
  });
});
