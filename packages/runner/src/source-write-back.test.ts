import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { localProjectFile, localProjectFileFor } from "@super-agent2/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { copySource } from "./local-project-sources.js";
import { applyWriteBack, planWriteBack, WriteBackFile, type WriteBackContext } from "./source-write-back.js";

let base: string;
let share: string;
let edits: string;
let context: WriteBackContext;

function write(folder: string, name: string, value: string) {
  mkdirSync(dirname(join(folder, name)), { recursive: true });
  writeFileSync(join(folder, name), value);
}

function read(folder: string, name: string) {
  return readFileSync(join(folder, name), "utf8");
}

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "source-write-back-")));
  const root = join(base, "project");
  share = join(base, "share");
  edits = join(root, "run", "edits");
  const source = { name: "models", path: "../share", kind: "folder" as const, include: "*.3dm" };
  write(root, localProjectFile, JSON.stringify({ ...localProjectFileFor({ id: "local:models", name: "Models" }), sources: [source] }));
  for (const name of ["a.3dm", "floor/b.3dm", "same.3dm", "notes.txt"]) write(share, name, "original");
  for (const name of ["a.3dm", "floor/b.3dm"]) write(edits, name, "updated");
  write(edits, "same.3dm", "original");
  const copy = await copySource(root, "W", source, new Date());
  if (!copy.ok) throw new Error(copy.reason);
  context = { root, run: "20261205-0900_review", sources: [copy.use], receipts: join(base, "runner") };
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

const plan = () => planWriteBack(context, "models", edits, "folder", "review");

it("replaces originals without keeping rollback files, retains untouched files and can replay a completed batch", async () => {
  const files = await plan();
  const unchanged = statSync(join(share, "same.3dm"));
  const records = await applyWriteBack(context, files);
  expect(records.map(({ target }) => target)).toEqual(["a.3dm", "floor/b.3dm"].map((path) => join(share, path)));
  for (const file of records) {
    expect(file).not.toHaveProperty("backup");
    expect(readdirSync(dirname(file.target)).some((name) => name.startsWith(".sa2-write-"))).toBe(false);
    expect(readFileSync(file.target, "utf8")).toBe("updated");
  }
  expect(statSync(join(share, "same.3dm")).mtimeMs).toBe(unchanged.mtimeMs);
  expect(read(share, "notes.txt")).toBe("original");
  write(share, "a.3dm", "saved again by the owner");
  write(share, "same.3dm", "also saved by the owner");
  const restored = files.map((file) => WriteBackFile.parse(JSON.parse(JSON.stringify(file))));
  expect(await applyWriteBack(context, restored)).toEqual(records);
  expect(read(share, "a.3dm")).toBe("saved again by the owner");
  expect(read(share, "same.3dm")).toBe("also saved by the owner");
});

it("refuses a later conflicting file before replacing the first, even with matching metadata", async () => {
  const files = await plan();
  const target = join(share, "floor/b.3dm");
  const before = statSync(target);
  writeFileSync(target, "external");
  utimesSync(target, before.atime, before.mtime);
  await expect(applyWriteBack(context, files)).rejects.toThrow(target);
  expect(read(share, "a.3dm")).toBe("original");
  expect(read(share, "floor/b.3dm")).toBe("external");
});

it("refuses a changed artifact, an excluded name and a forged copy manifest", async () => {
  const files = await plan();
  write(edits, "floor/b.3dm", "different after review");
  await expect(applyWriteBack(context, files)).rejects.toThrow("Approved input changed");
  expect(read(share, "a.3dm")).toBe("original");
  write(edits, "notes.txt", "unselected");
  await expect(plan()).rejects.toThrow("outside the copied file list");
  const copy = join(context.root, context.sources[0]!.copy);
  const record = JSON.parse(read(copy, "source.json"));
  record.files.push({ ...record.files[0], path: "notes.txt" });
  write(copy, "source.json", JSON.stringify(record));
  await expect(plan()).rejects.toThrow("conflicting copy manifest");
});

it("fails when the bytes installed at write time differ from the approved replacement", async () => {
  const files = await plan();
  const active = () => {
    const stage = readdirSync(share).find((name) => name.startsWith(".sa2-write-"))!;
    write(share, `${stage}/replacement`, "altered");
    return true;
  };
  await expect(applyWriteBack({ ...context, active }, files)).rejects.toThrow("Write-back verification failed");
  expect(read(share, "floor/b.3dm")).toBe("original");
  const folder = readdirSync(share).find((name) => name.startsWith(".sa2-write-"))!;
  expect(read(share, `${folder}/rollback`)).toBe("original");
});

it("rolls back an earlier replacement when the run stops before the next replacement", async () => {
  const files = await plan();
  let calls = 0;
  await expect(applyWriteBack({ ...context, active: () => ++calls < 2 }, files)).rejects.toThrow("cancelled");
  expect(read(share, "a.3dm")).toBe("original");
  expect(read(share, "floor/b.3dm")).toBe("original");
  expect(await applyWriteBack(context, files)).toHaveLength(2);
});


it("refuses a target redirected after review without changing the other location", async () => {
  const files = await plan();
  const elsewhere = join(base, "elsewhere");
  write(elsewhere, "b.3dm", "original");
  rmSync(join(share, "floor"), { recursive: true });
  symlinkSync(elsewhere, join(share, "floor"), process.platform === "win32" ? "junction" : "dir");
  await expect(applyWriteBack(context, files)).rejects.toThrow("location or kind changed");
  expect(read(share, "a.3dm")).toBe("original");
  expect(read(elsewhere, "b.3dm")).toBe("original");
});

it("allows only one concurrent batch to replace the snapshot", async () => {
  const first = await plan();
  const second = await planWriteBack(context, "models", edits, "folder", "another-review");
  const results = await Promise.allSettled([applyWriteBack(context, first), applyWriteBack(context, second)]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
  expect(read(share, "a.3dm")).toBe("updated");
  expect(read(share, "floor/b.3dm")).toBe("updated");
});
