import { expect, it } from "vitest";
import { failureExcerpt } from "./failure-excerpt.js";

const summary = "Check summary:\n  test: failed\n  build: passed\n  layout: not run: build failed";
const noise = Array.from({ length: 2_000 }, (_, index) => `building module ${index}`).join("\n");

it("keeps a short log whole", () => {
  expect(failureExcerpt(summary, 1_000)).toBe(summary);
});

it("keeps the failed test names of the cut part and the summary at the end, within the limit", () => {
  const log = [
    " \u001b[31m×\u001b[39m adds two numbers 3ms",
    noise,
    " FAIL  src/sum.test.ts > adds two numbers",
    "not ok 3 - reads the file",
    "FAILED tests/test_sum.py::test_adds",
    "--- FAIL: TestSum (0.00s)",
    "test sum::adds ... FAILED",
    " FAIL  src/sum.test.ts > adds two numbers",
    noise,
    summary,
  ].join("\n");
  const cut = failureExcerpt(log, 4_000);
  expect(cut.length).toBeLessThanOrEqual(4_000);
  for (const name of [" × adds two numbers 3ms", "not ok 3 - reads the file", "FAILED tests/test_sum.py::test_adds", "--- FAIL: TestSum (0.00s)", "test sum::adds ... FAILED"]) {
    expect(cut).toContain(name);
  }
  expect(cut.split(" FAIL  src/sum.test.ts > adds two numbers")).toHaveLength(2);
  expect(cut.endsWith(summary)).toBe(true);
  const again = failureExcerpt(cut, 2_000);
  expect(again.length).toBeLessThanOrEqual(2_000);
  expect(again).toContain("not ok 3 - reads the file");
  expect(again.endsWith(summary)).toBe(true);
});

it("keeps only the end when the cut part names no failure, and counts the names that do not fit", () => {
  const plain = failureExcerpt(`${noise}\n${summary}`, 4_000);
  expect(plain).toContain("characters are cut; this is the end");
  expect(plain.length).toBeLessThanOrEqual(4_000);
  const many = Array.from({ length: 500 }, (_, index) => `not ok ${index} - case`).join("\n");
  const cut = failureExcerpt(`${many}\n${noise}`, 4_000);
  expect(cut).toMatch(/\(and \d+ more\)/);
  expect(cut.length).toBeLessThanOrEqual(4_000);
});
