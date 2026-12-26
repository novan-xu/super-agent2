import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type BuiltChunk, checkScriptBudget } from "./size-budget.js";

let directory: string;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "size-budget-"));
  for (const [name, bytes] of [["index.js", 60], ["shared.js", 30], ["deeper.js", 20], ["view.js", 500]] as const) writeFileSync(join(directory, name), "x".repeat(bytes));
});

afterAll(() => rmSync(directory, { recursive: true, force: true }));

const chunk = (name: string, imports: readonly string[] = [], isEntry = false): BuiltChunk => ({ type: "chunk", name, fileName: `${name}.js`, isEntry, imports });
const chunks = [chunk("index", ["shared.js"], true), chunk("shared", ["deeper.js"]), chunk("deeper", ["shared.js"]), chunk("view", ["shared.js"])];

it("accepts a build within both budgets and ignores chunks loaded on demand", () => {
  expect(() => checkScriptBudget(directory, chunks, { entry: 60, firstLoad: 110 })).not.toThrow();
});

it("fails on an oversized entry", () => {
  expect(() => checkScriptBudget(directory, chunks, { entry: 59, firstLoad: 110 })).toThrow("index.js is 60 bytes");
});

it("counts every script the entry imports before the first screen", () => {
  expect(() => checkScriptBudget(directory, chunks, { entry: 60, firstLoad: 109 })).toThrow("loads 110 bytes");
});

it("fails when the entry is not in the build", () => {
  expect(() => checkScriptBudget(directory, chunks.slice(1), { entry: 60, firstLoad: 110 })).toThrow("no index entry");
});
