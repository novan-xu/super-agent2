import { readFileSync, statSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { phoneGroups } from "./phone-group.js";

vi.mock("node:fs", { spy: true });

afterEach(() => vi.restoreAllMocks());

it("targets the recorded session, including orphans, and only clears a live identity after the group disappears", () => {
  const pid = 12345;
  const boot = "72321ade-0000-4000-8000-eeeeeeeeeeee";
  let started: string | undefined = "1000";
  vi.mocked(statSync).mockReturnValue({ uid: process.getuid?.() } as ReturnType<typeof statSync>);
  vi.mocked(readFileSync).mockImplementation((path) => {
    if (path === "/proc/sys/kernel/random/boot_id") return boot;
    expect(path).toBe(`/proc/${pid}/stat`);
    if (!started) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    return `${pid} (parked (local) leader) S 1 ${pid} ${pid} ${Array(15).fill(0).join(" ")} ${started} 0`;
  });
  const signal = vi.spyOn(process, "kill").mockReturnValue(true);
  const groups = phoneGroups();
  const group = groups.identify(pid);
  expect(group).toEqual({ pgid: pid, boot, started });
  expect(groups.alive(group)).toBe(true);
  started = undefined;
  expect(groups.alive(group)).toBe(false);
  expect(groups.reap(group)).toBe(false);
  expect(signal).toHaveBeenCalledWith(-pid, "SIGKILL");
  signal.mockImplementationOnce(() => { throw Object.assign(new Error("permission"), { code: "EPERM" }); });
  expect(() => groups.reap(group)).toThrow("permission");
  signal.mockImplementationOnce(() => { throw Object.assign(new Error("gone"), { code: "ESRCH" }); });
  expect(groups.reap(group)).toBe(true);
  signal.mockClear();
  started = "2000";
  expect(groups.reap(group)).toBe(true);
  expect(groups.reap({ ...group, boot: "6560a367-0000-4000-8000-eeeeeeeeeeee" })).toBe(true);
  expect(signal).not.toHaveBeenCalled();
});
