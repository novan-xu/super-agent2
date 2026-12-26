import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CleanupStatus, defaultCleanupGiB, type RetiredFolders, type StorageSettings } from "@super-agent2/protocol";
import { cleanCaches } from "./cleanup.js";
import type { CleanupSystem } from "./cleanup-system.js";
import type { Desktop } from "./cleanup-targets.js";
import { replaceFile } from "./replace-file.js";

const hour = 3600000;

export function createCleanup(options: {
  stateDir: string;
  platform: Desktop;
  system: CleanupSystem;
  now(): number;
  busy(): boolean;
  changed(): void;
  projects(): string | undefined;
  log(line: string): void;
}) {
  const file = join(options.stateDir, "cleanup.json");
  let status: CleanupStatus = {};
  let settings: StorageSettings | undefined;
  let pending: Promise<void> | undefined;
  let retired: Set<number> | undefined;
  try {
    const { last, lowSince } = CleanupStatus.parse(JSON.parse(readFileSync(file, "utf8")));
    status = { last, lowSince };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") options.log("Could not read the last cleanup report");
  }

  const save = (next: CleanupStatus) => {
    status = next;
    try {
      const content = JSON.stringify(status);
      writeFileSync(`${file}.new`, content);
      replaceFile(`${file}.new`, file, content);
    } catch {
      options.log("Could not persist the cleanup report");
    }
    options.changed();
  };

  const refresh = async (current: StorageSettings) => {
    const before = await options.system.free();
    if (current !== settings || options.busy()) return;
    const thresholdGiB = current.cleanupGiB ?? defaultCleanupGiB;
    const threshold = thresholdGiB * 2 ** 30;
    const low = before < threshold;
    if (!low && status.lowSince !== undefined) save({ last: status.last });
    const at = options.now();
    const last = status.last;
    if (last) {
      const elapsed = at - last.at;
      if (low ? last.trigger === "low" && elapsed < 6 * hour : elapsed < 7 * 24 * hour) return;
    }
    const trigger = low ? "low" : "weekly";
    retired = undefined;
    status = { ...status, running: randomUUID() };
    options.changed();
    try {
      const targets = await cleanCaches(options.platform, options.system, trigger, at, options.projects(), () => retired, options.log);
      const after = await options.system.free().catch(() => null);
      const lowSince = after === null ? status.lowSince : after < threshold ? status.lowSince ?? at : undefined;
      save({ last: { at, before, after, thresholdGiB, trigger, targets }, lowSince });
    } finally {
      retired = undefined;
      if (status.running) {
        status = { ...status, running: undefined };
        options.changed();
      }
    }
  };

  return {
    configure: (next: StorageSettings) => { settings = next; },
    report: () => status,
    retired: (message: RetiredFolders) => {
      if (message.run === status.running) retired = new Set(message.tickets);
    },
    refresh: () => {
      if (!pending && settings && settings.cleanupEnabled !== false && !options.busy()) {
        pending = refresh(settings).catch((error: unknown) => options.log(`Storage cleanup failed: ${String(error)}`)).finally(() => { pending = undefined; });
      }
      return pending;
    },
    settled: () => pending,
  };
}
