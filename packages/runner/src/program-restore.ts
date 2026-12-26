import { randomUUID } from "node:crypto";
import { lstat, rename, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const heldCodes: ReadonlySet<string> = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);
const moveAttempts = 5;

export class RestoreFailed extends Error {
  constructor(readonly original: unknown, readonly recovery: unknown, readonly kept: string) {
    super(`${String(original)}; restoring the previous version failed, a copy is kept at ${kept}: ${String(recovery)}`);
    this.name = "RestoreFailed";
  }
}

export function shortError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part !== "") ?? "unknown error";
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

export function failureReason(error: unknown): string {
  const reason = error instanceof RestoreFailed
    ? `${shortError(error.original)}; the previous version could not be restored and is kept at ${error.kept}`
    : `${shortError(error)}; the previous version was kept`;
  return reason.length > 500 ? `${reason.slice(0, 499)}…` : reason;
}

export function unique(): string {
  return randomUUID().slice(0, 8);
}

export async function present(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function move(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (attempt >= moveAttempts || !heldCodes.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await delay(attempt * 100);
    }
  }
}

export async function discard(path: string): Promise<boolean> {
  try {
    await rm(path, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}
