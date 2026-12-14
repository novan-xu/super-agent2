import { expect, it } from "vitest";
import { mentionsPhone } from "./usb-phone.js";

it.each(["install over USB with adb", "Run adb shell getprop", "Test the Android bridge via USB", "通过 USB 给手机安装应用", "USB-attached phone"])("recognizes USB work in %s", (task) => {
  expect(mentionsPhone(task)).toBe(true);
});

it.each(["Build an Android app", "Test the phone layout", "Copy files over USB", "Document adb", "Install a USB driver", "Read the adblocker logs"])("does not require a phone for %s", (task) => {
  expect(mentionsPhone(task)).toBe(false);
});
