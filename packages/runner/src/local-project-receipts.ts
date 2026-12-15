import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { localProjectFile, localRunLocksFolder, localRunManifestFolder, LocalRunName } from "@super-agent2/protocol";
import { z } from "zod";
import { publishFile } from "./replace-file.js";

const receipts = z.record(z.string(), z.string().nullable());
const receiptPath = (root: string, run: string) => join(root, localRunManifestFolder, `${run}.writes`);

export function clearRunnerWrites(root: string, run: string): void {
  rmSync(receiptPath(root, run), { force: true });
}

function recorded(root: string, run: string) {
  const file = receiptPath(root, run);
  return existsSync(file) ? receipts.parse(JSON.parse(readFileSync(file, "utf8"))) : {};
}

function fingerprint(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  return stat.size > 64 * 1024 * 1024 ? `${stat.size}:${stat.mtimeMs}` : createHash("sha256").update(readFileSync(file)).digest("hex");
}

export function recordRunnerWrites(root: string, paths: readonly string[]): void {
  const folder = join(root, localRunLocksFolder);
  if (!existsSync(folder)) return;
  const writes = paths.filter((path) => path === localProjectFile || path.startsWith("_archive/"));
  if (!writes.length) return;
  const active = readdirSync(folder).filter((name) => name.endsWith(".lock")).flatMap((name) => {
    try {
      const { run, ready } = JSON.parse(readFileSync(join(folder, name), "utf8"));
      const parsed = LocalRunName.safeParse(run);
      return ready === true && parsed.success ? [parsed.data] : [];
    } catch {
      return [];
    }
  });
  if (!active.length) return;
  const changes = Object.fromEntries(writes.map((path) => [path, fingerprint(join(root, path))]));
  for (const run of active) {
    publishFile(receiptPath(root, run), JSON.stringify({ ...recorded(root, run), ...changes }));
  }
}

export function runnerWrites(root: string, run: string): Set<string> {
  const paths = Object.entries(recorded(root, run)).filter(([path, hash]) =>
    (path === localProjectFile || path.startsWith("_archive/")) && fingerprint(join(root, path)) === hash);
  return new Set(paths.map(([path]) => path));
}
