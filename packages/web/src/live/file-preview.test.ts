import { describe, expect, it } from "vitest";
import { addressOf, addressPath } from "../parts/route.js";
import { type ViewFile, previewFiles, previewHash } from "./file-preview.js";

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
