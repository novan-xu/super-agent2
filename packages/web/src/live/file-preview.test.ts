import { describe, expect, it } from "vitest";
import { addressOf, addressPath } from "../parts/route.js";
import { type ViewFile, mediaView, previewFiles, previewHash } from "./file-preview.js";

const file = { url: "/api/tickets/42/files/%E8%AE%B0%E5%BD%95.txt", name: "记录.txt", size: 32, mime: "text/plain" };
const page = (path: string) => new URL(path, "https://workspace.invalid");

describe("file preview addresses", () => {
  it("keeps the file in the fragment while preserving its source route", () => {
    const address = { route: { view: "ticket", ticket: 42 } as const, preview: { file, standalone: true as const } };
    const path = addressPath(address, false);
    expect(page(path).pathname).toBe("/tickets/42");
    expect(page(path).search).toBe("");
    expect(addressOf(page(path))).toMatchObject(address);
  });

  it("accepts only file endpoints in the source workspace", () => {
    const fromPeer = { ...file, url: "/remote/studio" + file.url };
    const address = addressOf(page("/remote/studio/tickets/42" + previewHash({ file: fromPeer })));
    expect(address?.preview?.file).toEqual(fromPeer);
    for (const url of ["//example.com/files/note.txt", "/api/conversations", "/api/tickets/42/files/%2e%2e", fromPeer.url]) {
      expect(addressOf(page("/tickets/42" + previewHash({ file: { ...file, url } })))?.preview).toBeUndefined();
    }
    expect(previewFiles(file, [file, fromPeer])).toEqual([file]);
  });

  it("restores a group only when it contains the file currently open", () => {
    const other: ViewFile = { ...file, name: "other.txt", url: "/api/tickets/42/files/other.txt" };
    expect(previewFiles(file, [other])).toEqual([file]);
    expect(previewFiles(file, [other, file])).toEqual([other, file]);
  });
});

describe("media popup history", () => {
  const image: ViewFile = { url: "/api/tickets/42/files/cover.png", name: "cover.png", size: 32, mime: "image/png" };
  const video: ViewFile = { url: "/api/tickets/42/files/tour.mp4", name: "tour.mp4", size: 32, mime: "video/mp4" };

  it("keeps only the images and videos of a saved set", () => {
    expect(mediaView({ files: [file, image, video], index: 2 })).toEqual({ files: [image, video], index: 1 });
  });

  it("rejects saved entries that do not point at a media file", () => {
    for (const candidate of [undefined, { files: [image], index: 1 }, { files: [file, image], index: 0 }, { files: [{ ...image, url: "//example.com/cover.png" }], index: 0 }]) {
      expect(mediaView(candidate)).toBeUndefined();
    }
  });
});
