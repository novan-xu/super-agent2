import { arch, hostname, release, userInfo } from "node:os";
import { type AllowanceReading, type MachinePlatform, type MachineReport, type ProgramReport } from "@super-agent2/protocol";

export function platformOf(platform: NodeJS.Platform): MachinePlatform {
  if (platform === "win32" || platform === "darwin" || platform === "android") {
    return platform;
  }
  return "linux";
}

export function machineReport(
  slots: number,
  programs: readonly ProgramReport[],
  platform: NodeJS.Platform = process.platform,
  allowances: readonly AllowanceReading[] = [],
  busy = 0,
): MachineReport {
  return {
    hostname: hostname(),
    platform: platformOf(platform),
    release: release(),
    arch: arch(),
    user: userInfo().username,
    slots: { total: slots, free: Math.max(0, slots - busy) },
    programs: [...programs],
    allowances: [...allowances],
  };
}
