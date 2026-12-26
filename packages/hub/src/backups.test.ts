import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { snapshot } from "./backups.js";
import { keySet, signingKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { testCredentials } from "./testing/commands.js";
import { startTestHub } from "./testing/http.js";

let root: string;
let folders: { data: string; destination: string; attachments: string };
const day = (n: number) => Date.UTC(2026, 0, n);
const saved = (n: number) => join(folders.destination, new Date(day(n)).toISOString().slice(0, 10));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hub-backup-"));
  folders = { data: join(root, "live"), destination: join(root, "copies"), attachments: join(root, "link", "attachments") };
  mkdirSync(folders.data);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("restores an online WAL database and kept files, sharing only unchanged backup files", async () => {
  const db = new DatabaseSync(join(folders.data, "hub.sqlite"));
  const paths = ["files", "transfer", "work-logs", "previews"];
  for (const path of paths) {
    mkdirSync(join(folders.data, path));
    writeFileSync(join(folders.data, path, "item"), path);
  }
  mkdirSync(folders.attachments, { recursive: true });
  writeFileSync(join(folders.attachments, "item"), "first");
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE items(id INTEGER); INSERT INTO items VALUES(42)");
    await snapshot(folders, day(1));
    db.exec("DELETE FROM items");
    writeFileSync(join(folders.attachments, "item"), "other");
    writeFileSync(join(folders.data, "files", "new"), "new");
    await snapshot(folders, day(2));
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
  expect(readdirSync(join(saved(1), "hub")).sort()).toEqual(["files", "hub.sqlite", "transfer", "work-logs"]);
  for (const path of paths.slice(0, 3)) {
    const file = join("hub", path, "item");
    expect(readFileSync(join(restore, file), "utf8")).toBe(path);
    expect(statSync(join(saved(1), file)).ino).toBe(statSync(join(saved(2), file)).ino);
    expect(statSync(join(saved(1), file)).ino).not.toBe(statSync(join(folders.data, path, "item")).ino);
  }
  expect(readFileSync(join(restore, "attachments/item"), "utf8")).toBe("first");
  expect(readFileSync(join(saved(2), "attachments/item"), "utf8")).toBe("other");
  expect(readFileSync(join(saved(2), "hub/files/new"), "utf8")).toBe("new");
});

it("retains seven days and four older weeks and never publishes a partial day", async () => {
  const db = new DatabaseSync(join(folders.data, "hub.sqlite"));
  db.exec("CREATE TABLE items(id INTEGER)");
  db.close();
  for (let i = 1; i <= 45; i++) await snapshot(folders, day(i));
  const names = readdirSync(folders.destination).sort();
  expect(names).toHaveLength(11);
  expect(names.slice(-7)).toEqual(Array.from({ length: 7 }, (_, i) => new Date(day(39 + i)).toISOString().slice(0, 10)));
  symlinkSync(root, join(folders.attachments, "unsafe"));
  await snapshot(folders, day(45));
  await expect(snapshot(folders, day(46))).rejects.toThrow("non-file");
  expect(readdirSync(folders.destination).sort()).toEqual(names);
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
