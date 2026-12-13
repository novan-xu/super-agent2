import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { penLocation, readyVersion } from "./pen-desktop.js";
import { assetSuffix, downloadPen, latestPen } from "./pen-release.js";
import { createPenGate, type PenDesktop } from "./pen-update.js";

const sha512 = createHash("sha512").update("update").digest("base64");
const release = { version: "2.0.3", file: "Pen-2.0.3-win-x64.exe", sha512 };
const quiet = () => {};
const signal = new AbortController().signal;

function setup() {
  const old = "2.0.1";
  let disk = old;
  let live: string | null = old;
  const documents = ["file:///example.pen", "file:///other.pen"];
  const install = {
    apply: vi.fn(async () => { disk = release.version; }),
    rollback: vi.fn(async () => { disk = old; }),
    clean: vi.fn(async () => {}),
  };
  const app: PenDesktop = {
    version: async () => disk,
    running: async () => live,
    latest: vi.fn(async () => release),
    stage: vi.fn(async () => install),
    documents: async () => documents,
    quit: vi.fn(async () => { live = null; }),
    start: vi.fn(async (expected, reopen) => {
      expect(disk).toBe(expected);
      expect(reopen).toEqual(documents);
      live = disk;
    }),
  };
  return { app, install, acquire: createPenGate(() => app), old };
}

describe("Pen admission", () => {
  it("updates once, reopens both documents, and shares the running version", async () => {
    const { app, install, acquire } = setup();
    const first = await acquire(signal, quiet);
    const second = await acquire(signal, quiet);
    expect(first.brief).toContain(release.version);
    expect(second.brief).toEqual(first.brief);
    expect(install.apply).toHaveBeenCalledOnce();
    expect(app.quit).toHaveBeenCalledOnce();
    expect(app.start).toHaveBeenCalledOnce();
    expect(install.clean).toHaveBeenCalledOnce();
    first.release();
    second.release();
  });

  it("waits for the last active user and allows cancellation while waiting", async () => {
    const { app, acquire, old } = setup();
    app.latest = vi.fn().mockResolvedValueOnce({ ...release, version: old }).mockResolvedValueOnce({ ...release, version: old }).mockResolvedValue(release);
    const one = await acquire(signal, quiet);
    const two = await acquire(signal, quiet);
    const stop = new AbortController();
    await expect(acquire(stop.signal, (message) => { if (message.startsWith("Waiting")) stop.abort(); })).rejects.toThrow();
    const waiting = Promise.withResolvers<void>();
    const next = acquire(signal, (message) => { if (message.startsWith("Waiting")) waiting.resolve(); });
    one.release();
    await waiting.promise;
    expect(app.quit).not.toHaveBeenCalled();
    two.release();
    (await next).release();
    expect(app.quit).toHaveBeenCalledOnce();
  });

  it("leaves the session alone when Pen cannot close safely", async () => {
    const { app, acquire, install } = setup();
    app.quit = async () => { throw new Error("请保存文档"); };
    await expect(acquire(signal, quiet)).rejects.toThrow("请保存文档");
    expect(install.apply).not.toHaveBeenCalled();
    expect(install.clean).toHaveBeenCalledOnce();
    expect(app.start).not.toHaveBeenCalled();
  });

  it.each(["apply", "verify"])("restores and starts the old version on %s failure", async (phase) => {
    const { app, acquire, install, old } = setup();
    if (phase === "apply") install.apply.mockRejectedValueOnce(new Error("install failed"));
    else vi.mocked(app.start).mockRejectedValueOnce(new Error("verification failed"));
    await expect(acquire(signal, quiet)).rejects.toThrow("failed");
    expect(install.rollback).toHaveBeenCalledOnce();
    expect(await app.running()).toBe(old);
  });

  it("skips release checks when disabled and starts a closed app", async () => {
    const { app, old } = setup();
    app.running = async () => null;
    const lease = await createPenGate(() => app, false)(signal, quiet);
    expect(lease.brief).toContain(old);
    expect(app.latest).not.toHaveBeenCalled();
    expect(app.start).toHaveBeenCalledOnce();
    lease.release();
  });
});

describe("Pen desktop releases", () => {
  it.each([["darwin", "arm64", "mac-arm64.zip"], ["darwin", "x64", "mac-x64.zip"], ["win32", "x64", "win-x64.exe"]] as const)(
    "finds %s %s and checks the updater asset", async (platform, arch, suffix) => {
      const home = mkdtempSync(join(tmpdir(), "pen-"));
      onTestFinished(() => rmSync(home, { recursive: true, force: true }));
      const exe = platform === "win32" ? join(home, "AppData", "Local", "Programs", "Pen", "Pen.exe") : join(home, "Applications", "Pen.app", "Contents", "MacOS", "Pen");
      const found = penLocation(platform, {}, home, (path) => path === exe);
      expect(found?.app).toContain(home);
      expect(penLocation(platform, {}, home, () => false)).toBeUndefined();
      expect(assetSuffix(platform, arch)).toBe(suffix);
      const file = `Pen-2.0.3-${suffix}`;
      const request = vi.fn(async () => new Response(`version: 2.0.3\nfiles:\n  - url: other.zip\n    sha512: ${sha512}\n  - url: ${file}\n    sha512: ${sha512}\n    size: 6\n`));
      const latest = await latestPen(home, suffix, request);
      expect(latest).toMatchObject({ ...release, file });
      expect(request).toHaveBeenCalledWith(expect.stringContaining(platform === "win32" ? "latest.yml" : "latest-mac.yml"), expect.anything());
      const path = await downloadPen(latest!, home, async () => new Response("update"));
      expect(readFileSync(path, "utf8")).toBe("update");
    });

  it("uses a completed pending download offline and rejects corruption", async () => {
    const cache = mkdtempSync(join(tmpdir(), "pen-cache-"));
    onTestFinished(() => rmSync(cache, { recursive: true, force: true }));
    const offline = async () => { throw new Error("offline"); };
    expect(await latestPen(cache, "win-x64.exe", offline)).toBeUndefined();
    mkdirSync(join(cache, "pending"));
    const cached = join(cache, "pending", release.file);
    writeFileSync(join(cache, "pending", "update-info.json"), JSON.stringify({ fileName: release.file, sha512 }));
    writeFileSync(cached, "corrupt");
    const latest = await latestPen(cache, "win-x64.exe", offline);
    expect(latest).toEqual({ ...release, cached, cacheOnly: true });
    await expect(downloadPen(latest!, cache, offline)).rejects.toThrow("checksum");
  });

  it("ignores stale readiness from an older process", async () => {
    const folder = mkdtempSync(join(tmpdir(), "pen-log-"));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const time = "2026-12-13T00:00:00.000Z";
    writeFileSync(join(folder, "main.1.log"), JSON.stringify({ time, msg: "[desktop] [app] ready - version: 2.0.3, platform: win32" }));
    expect(await readyVersion(folder, Date.parse(time))).toBe("2.0.3");
    expect(await readyVersion(folder, Date.parse(time) + 1)).toBeUndefined();
  });
});
