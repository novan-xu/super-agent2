import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localProjectFile, localRunLocksFolder, localRunManifestFolder, LocalRunName } from "@super-agent2/protocol";
import { z } from "zod";

const receipts = z.record(z.string(), z.string().nullable());
const receiptPath = (root: string, run: string) => join(root, localRunManifestFolder, `${run}.writes`);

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
  const changes = Object.fromEntries(writes.map((path) => [path, fingerprint(join(root, path))]));
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".lock"))) {
    const lock = join(folder, name);
    if (!existsSync(lock)) continue;
    const { run, ready } = JSON.parse(readFileSync(lock, "utf8"));
    if (!ready || !LocalRunName.safeParse(run).success) continue;
    writeFileSync(receiptPath(root, run), JSON.stringify({ ...recorded(root, run), ...changes }));
  }
}

export function runnerWrites(root: string, run: string): Set<string> {
  const paths = Object.entries(recorded(root, run)).filter(([path, hash]) =>
    (path === localProjectFile || path.startsWith("_archive/")) && fingerprint(join(root, path)) === hash);
  return new Set(paths.map(([path]) => path));
}
