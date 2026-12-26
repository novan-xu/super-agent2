import { describe, expect, it } from "vitest";
import { RestoreFailed } from "./program-restore.js";
import { explainFailure, UpdateError } from "./update-reason.js";

describe("explainFailure", () => {
  it("keeps the output of a command raw beside the code that says what happened to the previous version", () => {
    expect(explainFailure(new Error("npm ERR! network\nmore"))).toEqual({
      reason: "npm ERR! network; the previous version was kept",
      reasonParts: [{ code: "previousKept" }, { raw: "npm ERR! network" }],
    });
  });

  it("says where the copy is kept when the previous version could not be restored", () => {
    expect(explainFailure(new RestoreFailed(new UpdateError("interrupted"), new Error("locked"), "/tmp/kept"))).toEqual({
      reason: "An earlier update did not finish; the previous version could not be restored and is kept at /tmp/kept",
      reasonParts: [{ code: "restoreFailed", values: { backup: "/tmp/kept" } }, { code: "interrupted" }],
    });
  });
});
