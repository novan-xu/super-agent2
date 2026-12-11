import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { z } from "zod";

export const PhoneGroup = z.object({ pgid: z.int().min(2), boot: z.string().min(1), marker: z.uuid(), started: z.string().regex(/^\d+$/) });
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

const markerVariable = "SUPERAGENT2_PHONE_GROUP=";

function groupMarker(pid: number): string | undefined {
  const entry = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").find((value) => value.startsWith(markerVariable));
  return entry?.slice(markerVariable.length);
}

function markedMember(group: PhoneGroup): boolean {
  return readdirSync("/proc").some((name) => {
    if (!/^\d+$/.test(name)) return false;
    const pid = Number(name);
    try {
      const member = leader(pid);
      return member?.group === group.pgid && member.session === group.pgid && groupMarker(pid) === group.marker;
    } catch {
      return false;
    }
  });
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
      const marker = z.uuid().safeParse(groupMarker(pgid));
      if (!marker.success) throw new Error("Set SUPERAGENT2_PHONE_GROUP to a fresh UUID on the parked session leader");
      return { pgid, started: entry.started, boot: identifyBoot(), marker: marker.data };
    },
    reap(group: PhoneGroup): boolean {
      if (!sameBoot(group)) return true;
      const entry = leader(group.pgid);
      if (entry && entry.started !== group.started) return true;
      try {
        if (!entry) {
          process.kill(-group.pgid, 0);
          if (!markedMember(group)) throw new Error(`Cannot identify a surviving member of phone group ${group.pgid}`);
        }
        process.kill(-group.pgid, "SIGKILL");
        return false;
      } catch (error) {
        if (missing(error, "ESRCH")) return true;
        throw error;
      }
    },
  };
}
