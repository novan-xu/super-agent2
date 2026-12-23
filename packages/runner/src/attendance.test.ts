import { expect, it } from "vitest";
import { createAttendance } from "./attendance.js";

const reader = (platform: NodeJS.Platform, run: (file: string) => string) => createAttendance({ platform, run: async (file) => run(file) });

it("reads the idle time and the power source on macOS", async () => {
  const outputs = (power: string) => (file: string) => file.endsWith("ioreg")
    ? '+-o IOHIDSystem  <class IOHIDSystem>\n    {\n      "HIDIdleTime" = 1800000999999\n    }\n' : `Now drawing from '${power}'\n`;
  expect(await reader("darwin", outputs("AC Power"))!()).toEqual({ idleMilliseconds: 1_800_000, battery: false });
  expect(await reader("darwin", outputs("Battery Power"))!()).toEqual({ idleMilliseconds: 1_800_000, battery: true });
});

it("never treats an unreadable idle time as idle", async () => {
  const fails = () => { throw new Error("not available"); };
  expect(await reader("darwin", fails)!()).toEqual({ idleMilliseconds: null, battery: false });
  expect(await reader("win32", fails)!()).toEqual({ idleMilliseconds: null, battery: false });
  expect(await reader("win32", () => "")!()).toEqual({ idleMilliseconds: null, battery: false });
  expect(await reader("win32", () => '{"idle":null,"battery":true}')!()).toEqual({ idleMilliseconds: null, battery: true });
  expect(await reader("win32", () => '{"idle":2400000,"battery":false}')!()).toEqual({ idleMilliseconds: 2_400_000, battery: false });
  expect(createAttendance({ platform: "linux", run: async () => "" })).toBeUndefined();
});
