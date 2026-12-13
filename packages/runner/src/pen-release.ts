import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { newer } from "./program-update.js";
import type { PenRelease } from "./pen-update.js";

const releases = "https://github.com/highagency/pen-desktop-releases/releases";
const pending = z.object({ fileName: z.string(), sha512: z.string().regex(/^[A-Za-z0-9+/]{86}==$/) });

export function assetSuffix(platform: NodeJS.Platform, arch: string) {
  if (platform === "win32") return "win-x64.exe";
  if (platform === "darwin" && (arch === "x64" || arch === "arm64")) return `mac-${arch}.zip`;
  throw new Error("Unsupported Pen platform");
}

async function cachedRelease(cache: string, suffix: string): Promise<PenRelease | undefined> {
  const folder = join(cache, "pending");
  const { fileName: file, sha512 } = pending.parse(JSON.parse(await readFile(join(folder, "update-info.json"), "utf8")));
  const version = /^Pen-(\d+\.\d+\.\d+)-/.exec(file)?.[1];
  if (version && file === `Pen-${version}-${suffix}`) return { version, file, sha512, cacheOnly: true, cached: join(folder, file) };
  return undefined;
}

export async function latestPen(cache: string, suffix: string, request = fetch): Promise<PenRelease | undefined> {
  const cached = await cachedRelease(cache, suffix).catch(() => undefined);
  const feed = suffix.endsWith(".zip") ? "latest-mac.yml" : "latest.yml";
  const text = await request(`${releases}/latest/download/${feed}`, { signal: AbortSignal.timeout(15_000) })
    .then(async (reply) => reply.ok ? reply.text() : "").catch(() => "");
  const version = /^version: (\d+\.\d+\.\d+)\s*$/m.exec(text)?.[1];
  if (!version || (cached && newer(version, cached.version))) return cached;
  const file = `Pen-${version}-${suffix}`;
  for (const match of text.matchAll(/^  - url: (\S+)\s+sha512: ([A-Za-z0-9+/]{86}==)\s*$/gm)) {
    const sha512 = match[2];
    if (match[1] === file && sha512) return { version, file, sha512, cached: cached?.file === file && cached.sha512 === sha512 ? cached.cached : undefined };
  }
  return { version, file, sha512: "" };
}

export async function downloadPen(release: PenRelease, folder: string, request = fetch) {
  const path = join(folder, release.file);
  if (!release.sha512) throw new Error(`Missing Pen asset or checksum for ${release.file}`);
  const hash = createHash("sha512");
  const output = createWriteStream(path, { flags: "wx", mode: 0o700 });
  const input = async function* () {
    if (release.cached) {
      yield* createReadStream(release.cached);
    } else {
      const response = await request(`${releases}/download/v${release.version}/${release.file}`, { signal: AbortSignal.timeout(600_000) });
      if (!response.ok || !response.body) throw new Error(`Pen download failed (HTTP ${response.status})`);
      yield* response.body;
    }
  };
  await pipeline(input(), async function* (chunks) {
    for await (const chunk of chunks) {
      hash.update(chunk);
      yield chunk;
    }
  }, output);
  if (hash.digest("base64") !== release.sha512) throw new Error("Pen update checksum mismatch");
  return path;
}
