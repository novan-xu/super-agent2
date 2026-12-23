import { z } from "zod";
import type { AppSystem } from "./desktop-apps.js";

export interface Attendance {
  readonly idleMilliseconds: number | null;
  readonly battery: boolean;
}

export const unknownAttendance: Attendance = { idleMilliseconds: null, battery: false };

const WindowsAttendance = z.object({ idle: z.number().nonnegative().nullable(), battery: z.boolean() });

const windowsScript = `
$ErrorActionPreference = 'Stop'
$idle = $null
$battery = $false
try {
  Add-Type -AssemblyName System.Windows.Forms
  $battery = [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus -eq 'Offline'
} catch { }
try {
  if ([Environment]::UserInteractive -and (Get-Process -Id $PID).SessionId -ne 0) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Sa2Input {
  [StructLayout(LayoutKind.Sequential)] struct Info { public uint Size; public uint Time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Info info);
  public static long Idle() {
    Info info = new Info();
    info.Size = (uint)Marshal.SizeOf(typeof(Info));
    if (!GetLastInputInfo(ref info) || info.Time == 0) return -1;
    return unchecked((uint)Environment.TickCount - info.Time);
  }
}
'@
    $value = [Sa2Input]::Idle()
    if ($value -ge 0) { $idle = $value }
  }
} catch { }
[pscustomobject]@{ idle = $idle; battery = $battery } | ConvertTo-Json -Compress
`;

export function macIdleMilliseconds(output: string): number | null {
  const nanoseconds = /"HIDIdleTime"\s*=\s*(\d+)/.exec(output)?.[1];
  return nanoseconds === undefined ? null : Math.floor(Number(nanoseconds) / 1_000_000);
}

export function createAttendance(system: Pick<AppSystem, "platform" | "run">): (() => Promise<Attendance>) | undefined {
  if (system.platform === "darwin") {
    return async () => {
      const [input, power] = await Promise.all([
        system.run("/usr/sbin/ioreg", ["-r", "-d", "1", "-w", "0", "-c", "IOHIDSystem"]).catch(() => ""),
        system.run("/usr/bin/pmset", ["-g", "batt"]).catch(() => ""),
      ]);
      return { idleMilliseconds: macIdleMilliseconds(input), battery: power.includes("'Battery Power'") };
    };
  }
  if (system.platform === "win32") {
    return async () => {
      try {
        const output = await system.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", windowsScript], { timeout: 30_000 });
        const read = WindowsAttendance.parse(JSON.parse(output));
        return { idleMilliseconds: read.idle, battery: read.battery };
      } catch {
        return unknownAttendance;
      }
    };
  }
  return undefined;
}
