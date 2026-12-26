import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { scheduleBackups, snapshot } from "./backups.js";
import { keySet, signingKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { testCredentials } from "./testing/commands.js";
import { startTestHub } from "./testing/http.js";

const copying = vi.hoisted(() => ({ before: undefined as ((from: string) => void) | undefined }));

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    copyFile: (from: string, to: string, mode?: number) => {
      copying.before?.(from);
      return actual.copyFile(from, to, mode);
    },
  };
});

let root: string;
let folders: { data: string; destination: string; attachments: string };
const day = (n: number) => Date.UTC(2026, 0, n);
const dated = (n: number) => new Date(day(n)).toISOString().slice(0, 10);
const saved = (n: number, path = "") => join(folders.destination, dated(n), path);

function keep(folder: string, path: string, content: string): void {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), content);
}

function filesIn(folder: string): Record<string, string> {
  return Object.fromEntries(readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((path) => statSync(join(folder, path)).isFile())
    .map((path) => [path.replaceAll("\\", "/"), readFileSync(join(folder, path), "utf8")]));
}

function database(): DatabaseSync {
  const db = new DatabaseSync(join(folders.data, "hub.sqlite"));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS items(id INTEGER)");
  return db;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hub-backup-"));
  folders = { data: join(root, "live"), destination: join(root, "copies"), attachments: join(root, "link", "attachments") };
  mkdirSync(folders.data);
});
afterEach(() => {
  copying.before = undefined;
  rmSync(root, { recursive: true, force: true });
});

const kept = {
  "files/t1/a1/0": "delivered",
  "transfer/one/hub.sqlite": "a transferred file with the database's name",
  "transfer/two/previews": "a transferred file with the cache's name",
  "archive/tickets/1/1-2-abc.jsonl.gz": "work log",
};

it("restores the database of a running hub and its kept files into an empty folder", async () => {
  const db = database();
  for (const [path, content] of Object.entries(kept)) keep(folders.data, path, content);
  keep(folders.data, "previews/cached.pdf", "cache");
  keep(folders.attachments, "one/note.txt", "attached");
  try {
    db.exec("INSERT INTO items VALUES(42)");
    await snapshot(folders, day(1));
    db.exec("DELETE FROM items");
  } finally {
    db.close();
  }
  const restore = join(root, "restore");
  mkdirSync(restore);
  cpSync(saved(1), restore, { recursive: true });
  const restored = new DatabaseSync(join(restore, "hub", "hub.sqlite"));
  try {
    expect(restored.prepare("SELECT * FROM items").all()).toEqual([{ id: 42 }]);
  } finally {
    restored.close();
  }
  const { "hub.sqlite": copy, ...files } = filesIn(join(saved(1), "hub"));
  expect(copy).toBeDefined();
  expect(files).toEqual(kept);
  expect(filesIn(join(saved(1), "attachments"))).toEqual({ "one/note.txt": "attached" });
});

it("copies only new and changed files on the next run", async () => {
  database().close();
  keep(folders.data, "files/same", "same");
  keep(folders.data, "files/changed", "first");
  keep(folders.attachments, "one/note.txt", "attached");
  await snapshot(folders, day(1));
  keep(folders.data, "files/changed", "other");
  keep(folders.data, "files/new", "new");
  const copied: string[] = [];
  copying.before = (from) => copied.push(from);
  await snapshot(folders, day(2));
  expect(copied.sort()).toEqual([join(folders.data, "files", "changed"), join(folders.data, "files", "new")]);
  for (const path of ["hub/files/same", "attachments/one/note.txt"]) {
    expect(statSync(saved(1, path)).ino).toBe(statSync(saved(2, path)).ino);
  }
  expect(statSync(saved(1, "hub/files/same")).ino).not.toBe(statSync(join(folders.data, "files", "same")).ino);
  expect(readFileSync(saved(1, "hub/files/changed"), "utf8")).toBe("first");
  expect(readFileSync(saved(2, "hub/files/changed"), "utf8")).toBe("other");
});

it("finishes when a file is removed while the copy runs", async () => {
  database().close();
  keep(folders.data, "files/stays", "stays");
  keep(folders.data, "files/goes", "goes");
  copying.before = (from) => {
    if (from.endsWith("goes")) rmSync(from);
  };
  await snapshot(folders, day(1));
  expect(Object.keys(filesIn(join(saved(1), "hub"))).sort()).toEqual(["files/stays", "hub.sqlite"]);
});

it("retains seven days and four older weeks and never publishes a partial day", async () => {
  database().close();
  keep(folders.data, "files/one", "one");
  for (let i = 1; i <= 45; i++) await snapshot(folders, day(i));
  const names = readdirSync(folders.destination).sort();
  expect(names).toEqual([18, 25, 32, 38, 39, 40, 41, 42, 43, 44, 45].map(dated));
  await expect(snapshot(folders, day(46), AbortSignal.abort())).rejects.toThrow();
  expect(readdirSync(folders.destination).sort()).toEqual(names);
  await snapshot(folders, day(400));
  expect(existsSync(saved(400, "hub/files/one"))).toBe(true);
});

it("refuses a backup folder inside the live data", async () => {
  database().close();
  await expect(snapshot({ ...folders, destination: join(folders.data, "copies") }, day(1))).rejects.toThrow("overlaps");
});

it("tells the owner once a day for as long as the backup keeps failing", async () => {
  writeFileSync(folders.destination, "unavailable");
  let now = day(1);
  let tick = () => undefined as void;
  let told = 0;
  const reports: string[] = [];
  const stop = scheduleBackups(folders, () => now, (line) => reports.push(line), () => told++, (run) => {
    tick = run;
    return () => undefined;
  });
  const settled = async (failures: number) => {
    await expect.poll(() => reports.length).toBe(failures);
    await new Promise((done) => setImmediate(done));
  };
  await settled(1);
  tick();
  await settled(2);
  expect(told).toBe(1);
  now = day(2);
  tick();
  await settled(3);
  expect(told).toBe(2);
  rmSync(folders.destination);
  database().close();
  tick();
  await expect.poll(() => existsSync(saved(2))).toBe(true);
  expect(told).toBe(2);
  await stop();
});

it("posts a backup failure to the owner's System topic", async () => {
  writeFileSync(folders.destination, "unavailable");
  const hub = await startTestHub({
    config: { ...testConfig(folders.data), backupDir: folders.destination },
    clock: new TestClock(), keySource: staticKeySource(keySet(await signingKey("key"))),
    credentials: testCredentials, targets: [], report: () => undefined,
  });
  try {
    await expect.poll(() => hub.conversations.stream(undefined, undefined, { kind: "daily" }).entries
      .some(({ entry }) => entry.kind === "notice" && entry.text.includes("每日备份失败"))).toBe(true);
    expect(hub.conversations.list().some((topic) => topic.system)).toBe(true);
  } finally {
    await hub.close();
  }
});
