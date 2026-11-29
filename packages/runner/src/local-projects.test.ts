import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLocalProjectReaches, type PathProbe, reachOf, systemPathProbe } from "./local-projects.js";

describe("local project reach on a runner", () => {
  it("reports each target with its problem and tells the link when the reach changes", async () => {
    const answers = new Map<string, Awaited<ReturnType<PathProbe>>>([["V:\\Rhino", undefined], ["V:\\Missing", "not-found"]]);
    let changes = 0;
    const reaches = createLocalProjectReaches({ platform: "win32", probe: async (path) => answers.get(path), changed: () => { changes += 1; } });
    expect(reaches.report()).toEqual([]);
    await reaches.set([{ id: "local:rhino", path: "V:\\Rhino" }, { id: "local:missing", path: "V:\\Missing" }, { id: "local:relative", path: "Rhino" }]);
    expect(reaches.report()).toEqual([
      { id: "local:rhino", path: "V:\\Rhino", reachable: true },
      { id: "local:missing", path: "V:\\Missing", reachable: false, problem: "not-found" },
      { id: "local:relative", path: "Rhino", reachable: false, problem: "not-absolute" },
    ]);
    expect(changes).toBe(1);
    await reaches.refresh();
    expect(changes).toBe(1);
    answers.set("V:\\Rhino", "unreachable");
    await reaches.refresh();
    expect(reaches.report()[0]).toEqual({ id: "local:rhino", path: "V:\\Rhino", reachable: false, problem: "unreachable" });
    expect(changes).toBe(2);
    await reaches.set([]);
    expect(reaches.report()).toEqual([]);
  });

  it("treats a Windows drive path as relative on macOS", async () => {
    expect(await reachOf({ id: "local:rhino", path: "V:\\Rhino" }, "darwin", async () => undefined)).toEqual({ id: "local:rhino", path: "V:\\Rhino", reachable: false, problem: "not-absolute" });
    expect(await reachOf({ id: "local:rhino", path: "/Volumes/Rhino" }, "darwin", async () => undefined)).toEqual({ id: "local:rhino", path: "/Volumes/Rhino", reachable: true });
  });

  it("probes real folders without writing to them", async () => {
    const root = mkdtempSync(join(tmpdir(), "runner-local-project-"));
    try {
      const file = join(root, "file.txt");
      writeFileSync(file, "x");
      const probe = systemPathProbe(600_000);
      expect(await probe(root)).toBeUndefined();
      expect(await probe(join(root, "missing"))).toBe("not-found");
      expect(await probe(file)).toBe("not-directory");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
