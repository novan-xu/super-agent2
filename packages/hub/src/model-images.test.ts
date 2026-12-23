import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerImageEdge } from "@super-agent2/protocol";
import sharp from "sharp";
import { expect, it } from "vitest";
import { modelImage } from "./model-images.js";

it("releases both the original and cached preview for immediate replacement", async () => {
  const directory = mkdtempSync(join(tmpdir(), "model-image-"));
  try {
    const source = join(directory, "photo.png");
    const width = providerImageEdge(1) + 1;
    const png = await sharp({ create: { width, height: 2, channels: 3, background: "blue" } }).png().toBuffer();
    writeFileSync(source, png);
    const preview = await modelImage(source, png.length, "image/png");
    expect(preview.compressed).toBe(true);
    if (typeof preview.source !== "string") throw new Error("Expected a cached preview path.");
    const cached = await modelImage(source, png.length, "image/png");
    expect(cached).toEqual(preview);
    renameSync(source, join(directory, "original.png"));
    renameSync(preview.source, join(directory, "preview.webp"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
