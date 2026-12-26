import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { publishSourceCopy } from "./local-project-sources.js";

it.each([false, true])("retries a locked source copy on Windows and checks for a competing copy (%s)", async (competing) => {
  const root = mkdtempSync(join(tmpdir(), "publish-source-"));
  const partial = join(root, "copy.partial");
  const target = join(root, "copy");
  try {
    mkdirSync(partial);
    let attempts = 0;
    const result = publishSourceCopy(partial, target, "copy", () => {
      if (++attempts === 1) {
        if (competing) mkdirSync(target);
        throw Object.assign(new Error("locked"), { code: "EPERM" });
      }
      renameSync(partial, target);
    }, "win32");
    if (competing) await expect(result).rejects.toThrow("copy already exists.");
    else await result;
    expect(attempts).toBe(competing ? 1 : 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
