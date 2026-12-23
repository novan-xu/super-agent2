import { randomUUID } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { isNativeImage, type ModelImage, providerImageBytes, providerImageEdge } from "@super-agent2/protocol";
import sharp from "sharp";
import type { AttachmentStore } from "./attachments.js";

export async function modelImage(source: string | Buffer, size: number, type: string, count = 1) {
  const decoder = sharp(typeof source === "string" ? await readFile(source) : source);
  const metadata = await decoder.metadata();
  const mimeType = `image/${metadata.format}`;
  if (mimeType !== type.toLowerCase()) throw new Error("The image format does not match its type.");
  const originalDimensions = { width: metadata.width, height: metadata.pageHeight ?? metadata.height };
  const longest = Math.max(originalDimensions.width, originalDimensions.height);
  const maxEdge = providerImageEdge(count);
  if (size <= providerImageBytes && longest <= maxEdge) {
    return { source, size, mimeType, originalDimensions, returnedDimensions: originalDimensions, frames: metadata.pages ?? 1, compressed: false };
  }

  const suffix = `.model-${maxEdge}.webp`;
  const cached = typeof source === "string" ? source + suffix : undefined;
  if (cached !== undefined && typeof source === "string") {
    const file = await stat(cached).catch(() => undefined);
    if (file && file.size <= providerImageBytes && file.mtimeMs >= (await stat(source)).mtimeMs) {
      const { width, height } = await sharp(await readFile(cached)).metadata();
      return { source: cached, size: file.size, mimeType: "image/webp", originalDimensions, returnedDimensions: { width, height }, frames: 1, compressed: true };
    }
  }

  let edge = Math.min(longest, maxEdge);
  for (;;) {
    const { data, info } = await decoder.clone().autoOrient().resize(edge, edge, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 88 }).toBuffer({ resolveWithObject: true });
    if (data.length <= providerImageBytes) {
      if (cached !== undefined) {
        const temporary = `${cached}.${randomUUID()}`;
        try {
          await writeFile(temporary, data, { flag: "wx" });
          await rename(temporary, cached);
        } finally {
          await rm(temporary, { force: true });
        }
      }
      return { source: cached ?? data, size: data.length, mimeType: "image/webp", originalDimensions,
        returnedDimensions: { width: info.width, height: info.height }, frames: 1, compressed: true };
    }
    edge = Math.max(1, Math.floor(edge * Math.sqrt(providerImageBytes / data.length) * 0.98));
  }
}

export async function attachmentPreviews(store: AttachmentStore, images: readonly string[]) {
  const previews: Record<string, ModelImage | null> = {};
  for (const id of new Set(images)) {
    try {
      const attachment = store.get(id);
      if (!attachment || !isNativeImage(attachment.mediaType)) continue;
      const path = store.path(attachment);
      const image = await modelImage(path, attachment.size, attachment.mediaType, images.length);
      if (image.compressed && typeof image.source === "string") {
        previews[id] = {
          path: store.relative(attachment) + image.source.slice(path.length), size: image.size, mediaType: "image/webp",
          originalDimensions: image.originalDimensions, returnedDimensions: image.returnedDimensions,
        };
      }
    } catch {
      previews[id] = null;
    }
  }
  return previews;
}
