import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { adbPath, probePhones, usbPhones } from "./usb-phone.js";

it("reads USB devices, including missing models, and excludes wireless transports and emulators", () => {
  expect(usbPhones([
    "List of devices attached",
    "abc   device usb:1234 product:x model:Nothing_Phone device:dev transport_id:1",
    "def\tunauthorized usb:2 transport_id:2",
    "ghi  offline transport_id:3",
    "emulator-5554 device product:sdk model:Android",
    "192.168.1.2:5555 device product:x",
    "adb-abc-foo._adb-tls-connect._tcp device model:Nothing",
    "broken",
    "",
  ].join("\r\n"))).toEqual([
    { serial: "abc", state: "device", model: "Nothing_Phone" },
    { serial: "def", state: "unauthorized", model: null },
    { serial: "ghi", state: "offline", model: null },
  ]);
});

it("uses PATH before the SDK and skips missing tools and Android runners", async () => {
  const home = mkdtempSync(join(tmpdir(), "adb-"));
  try {
    const mac = join(home, "Library", "Android", "sdk", "platform-tools");
    const windows = join(home, "Android", "Sdk", "platform-tools");
    for (const dir of [mac, windows]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(mac, "adb"), "");
    writeFileSync(join(windows, "adb.exe"), "");
    expect(adbPath("win32", { LOCALAPPDATA: home })).toBe(join(windows, "adb.exe"));
    expect(adbPath("darwin", { HOME: home })).toBe(join(mac, "adb"));
    writeFileSync(join(home, "adb"), "");
    expect(adbPath("darwin", { HOME: home, PATH: home })).toBe(join(home, "adb"));
    expect(await probePhones("android", { PATH: home })).toBeUndefined();
    expect(await probePhones("darwin", {})).toBeUndefined();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
