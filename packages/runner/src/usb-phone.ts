import { execFile } from "node:child_process";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { UsbPhone } from "@super-agent2/protocol";
import { findExecutable } from "./programs.js";

const execute = promisify(execFile);

export function usbPhones(output: string): UsbPhone[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const [serial, state, ...fields] = line.trim().split(/\s+/);
    if (!serial || /:|^emulator-|\._tcp\b/i.test(serial)) return [];
    const model = fields.find((field) => field.startsWith("model:"))?.slice(6) || null;
    const parsed = UsbPhone.safeParse({ serial, state, model });
    return parsed.success ? [parsed.data] : [];
  });
}

export function adbPath(platform: NodeJS.Platform, environment: NodeJS.ProcessEnv): string | undefined {
  if (platform === "android") return undefined;
  const home = environment.HOME;
  const sdk = platform === "win32" ? environment.LOCALAPPDATA && join(environment.LOCALAPPDATA, "Android", "Sdk")
    : home && (platform === "darwin" ? join(home, "Library", "Android", "sdk") : join(home, "Android", "Sdk"));
  const paths = [environment.ANDROID_HOME, environment.ANDROID_SDK_ROOT, sdk].flatMap((root) => root ? [join(root, "platform-tools")] : []);
  return findExecutable("adb", environment, platform) ?? findExecutable("adb", { PATH: paths.join(platform === "win32" ? ";" : delimiter) }, platform);
}

export function setPhoneEnvironment(environment: Record<string, string>, serial: string): void {
  environment.ANDROID_SERIAL = serial;
  if (findExecutable("adb", environment, process.platform)) return;
  const adb = adbPath(process.platform, environment);
  if (!adb) return;
  const path = Object.keys(environment).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  environment[path] = [environment[path], dirname(adb)].filter(Boolean).join(delimiter);
}

export async function probePhones(platform: NodeJS.Platform, environment: NodeJS.ProcessEnv): Promise<UsbPhone[] | undefined> {
  const adb = adbPath(platform, environment);
  if (!adb || environment.ADB_SERVER_SOCKET || environment.ANDROID_ADB_SERVER_ADDRESS) return undefined;
  try {
    const { stdout } = await execute(adb, ["devices", "-l"], { env: environment, timeout: 3000, windowsHide: true });
    return usbPhones(stdout);
  } catch {
    return [];
  }
}
