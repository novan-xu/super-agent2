import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { startPhoneAdmission, type PhoneAdmissionOptions } from "./phone-admission.js";

const Reply = z.object({ ok: z.boolean(), travel: z.boolean(), lease: z.object({ generation: z.uuid(), state: z.string(), expires: z.number() }).nullable() });
let home: string;
let now = 0;
let groupGone = false;
let call: (request: unknown) => z.infer<typeof Reply>;
let phone: Awaited<ReturnType<typeof startPhoneAdmission>> | undefined;
const reap = vi.fn(() => groupGone);
const reserve = { op: "acquire", holder: "chat", pgid: 1234 };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "phone-"));
  groupGone = false;
  now = 1000;
  reap.mockClear();
});
afterEach(async () => {
  await phone?.close();
  phone = undefined;
  rmSync(home, { recursive: true, force: true });
});
const open = async (overrides: Partial<PhoneAdmissionOptions> = {}) => startPhoneAdmission({
  home, jobs: () => [], updating: () => false, changed: () => undefined, stop: () => false, log: () => undefined, now: () => now,
  groups: { identify: (pgid) => ({ pgid, started: "10", boot: "test", marker: "d37bf475-55b6-466b-b12f-5c499b7af550" }), alive: () => !groupGone, reap },
  listen: async (_path, handle) => {
    call = (request) => Reply.parse(handle(request));
    return async () => undefined;
  },
  ...overrides,
});

it("fences expired generations even before the next timer tick and keeps the slot until cleanup is confirmed", async () => {
  phone = await open();
  const first = call(reserve).lease!;
  now = first.expires - 1;
  const renewed = call({ op: "renew", generation: first.generation }).lease!;
  expect(renewed.expires).toBeGreaterThan(first.expires);
  now = renewed.expires;
  expect(call({ op: "renew", generation: first.generation })).toMatchObject({ ok: false, lease: { state: "draining" } });
  expect(reap).toHaveBeenCalledWith({ pgid: 1234, started: "10", boot: "test", marker: "d37bf475-55b6-466b-b12f-5c499b7af550" });
  expect(call(reserve).ok).toBe(false);
  expect(phone.reason()).toBeDefined();
  groupGone = true;
  expect(call({ op: "status" }).lease).toBe(null);
  expect(phone.reason()).toBeUndefined();
  groupGone = false;
  const second = call(reserve).lease!;
  expect(second.generation).not.toBe(first.generation);
  expect(call({ op: "release", generation: first.generation })).toMatchObject({ ok: false, lease: second });
});

it("keeps one authority and fences a surviving lease on restart while preserving travel mode", async () => {
  phone = await open();
  const { generation } = call(reserve).lease!;
  expect(call({ op: "travel", on: true }).travel).toBe(true);
  await expect(open()).rejects.toThrow(/locked|busy/i);
  await phone.close();
  phone = await open();
  expect(call({ op: "renew", generation })).toMatchObject({ ok: false, travel: true, lease: { state: "draining" } });
  groupGone = true;
  expect(call({ op: "status" })).toMatchObject({ travel: true, lease: null });
  expect(phone.reason()).toBeDefined();
  groupGone = false;
  const next = call(reserve).lease!;
  call({ op: "travel", on: false });
  expect(phone.reason()).toBeDefined();
  expect(call({ op: "release", generation: next.generation }).lease?.state).toBe("draining");
  groupGone = true;
  call({ op: "status" });
  expect(phone.reason()).toBeUndefined();
  await phone.close();
  phone = await open();
  expect(call({ op: "status" })).toMatchObject({ travel: false, lease: null });
});

it.skipIf(process.platform === "win32")("serves a framed request over a private Unix socket", async () => {
  const { listenPhoneSocket } = await import("./phone-socket.js");
  phone = await open({ listen: listenPhoneSocket });
  const path = join(home, "phone", "rpc");
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(statSync(join(home, "phone")).mode & 0o777).toBe(0o700);
  const response = await new Promise<string>((resolve, reject) => {
    const socket = createConnection(path, () => {
      socket.write('{"op":"tra');
      socket.write('vel","on":true}\n');
    });
    let data = "";
    socket.on("data", (part) => { data += part; });
    socket.on("error", reject);
    socket.on("end", () => resolve(data));
  });
  expect(JSON.parse(response)).toMatchObject({ version: 1, ok: true, travel: true });
  expect(phone.reason()).toBeDefined();
});
