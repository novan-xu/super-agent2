import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { z } from "zod";

export const PhoneGroup = z.object({ pgid: z.int().min(2), boot: z.string().min(1), started: z.string().regex(/^\d+$/) });
type PhoneGroup = z.infer<typeof PhoneGroup>;

function missing(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function leader(pgid: number) {
  let line: string;
  try {
    line = readFileSync(`/proc/${pgid}/stat`, "utf8");
  } catch (error) {
    if (missing(error, "ENOENT") || missing(error, "ESRCH")) return undefined;
    throw error;
  }
  const fields = line.slice(line.lastIndexOf(")") + 2).split(" ");
  const started = z.string().regex(/^\d+$/).parse(fields[19]);
  return { group: Number(fields[2]), session: Number(fields[3]), started };
}

function androidBootCount() {
  const value = execFileSync("/system/bin/settings", ["get", "global", "boot_count"], { encoding: "utf8", timeout: 3000 });
  return `android-${z.string().regex(/^\d+$/).parse(value.trim())}`;
}

export function phoneGroups() {
  let kernel: string | undefined;
  let android: string | undefined;
  const kernelBoot = () => kernel ??= z.uuid().parse(readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim());
  const androidBoot = () => android ??= androidBootCount();
  const identifyBoot = () => {
    try { return kernelBoot(); } catch { return androidBoot(); }
  };
  const sameBoot = (group: PhoneGroup) => group.boot === (group.boot.startsWith("android-") ? androidBoot() : kernelBoot());
  return {
    alive(group: PhoneGroup): boolean {
      return sameBoot(group) && leader(group.pgid)?.started === group.started;
    },
    identify(pgid: number): PhoneGroup {
      const owner = statSync(`/proc/${pgid}`).uid;
      const entry = leader(pgid);
      if (owner !== process.getuid?.() || pgid === process.pid || entry?.group !== pgid || entry.session !== pgid) {
        throw new Error("Supply a dedicated session leader owned by the Termux user");
      }
      return PhoneGroup.parse({ pgid, started: entry.started, boot: identifyBoot() });
    },
    reap(group: PhoneGroup): boolean {
      if (!sameBoot(group)) return true;
      const entry = leader(group.pgid);
      if (entry && entry.started !== group.started) return true;
      try {
        process.kill(-group.pgid, "SIGKILL");
        return false;
      } catch (error) {
        if (missing(error, "ESRCH")) return true;
        throw error;
      }
    },
  };
}
