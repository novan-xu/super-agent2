import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { classifyMac, createDesktopApps, systemAppSystem, type AppSystem, type MacBundle } from "./desktop-apps.js";
import { macRelease } from "./mac-releases.js";

const ag = "https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/";
const dsh = "https://download.deepseek.com/dsh-desk/";
const harness = {
  path: "/Applications/DeepSeek Harness.app", identifier: "com.deepseek.dsh", team: "NAN929V4UM",
  version: "0.3.0-rc.1", open: false, feed: `${dsh}feeds/mac-arm64/`, channel: "stable",
};
const bundles = [
  { path: "/Applications/ChatGPT.app", identifier: "com.openai.codex", team: "2DC432GLL2", version: "26.1123.101703", open: false },
  { path: "/Applications/Claude.app", identifier: "com.anthropic.claudefordesktop", team: "Q6L2SF6YDW", version: "19.56994.1", open: true },
  { path: "/Applications/Antigravity.app", identifier: "com.google.antigravity", team: "EQHXZ8M8AV", version: "2.35.2", open: true, feed: ag },
  harness,
];
const archive = "sample bundle";
const hash = createHash("sha512").update(archive).digest("base64");
const version = "0.3.0-rc.4";
const zip = `${dsh}bin/mac-arm64/stable/deepseek-harness-${version}-mac-arm64.zip`;
const stable = `version: ${version}
files:
  - url: >-
      ${zip}
    size: 376665250
    sha512: >-
      ${hash}
`;
const gcs = "https://storage.googleapis.com/antigravity-public/antigravity-hub/2.43.0-5263520628080640/darwin-arm/Antigravity.zip";
const openAI = "https://persistent.oaistatic.com/codex-app-prod/";
const chat = `${openAI}ChatGPT-darwin-arm64-26.1218.51550.zip`;
const claude = "https://downloads.claude.ai/releases/darwin/arm64/";
const claudeZip = `${claude}19.56994.1/Claude-2725f49e33ce3f892f8eaae5d66e86c1209260b5.zip`;
const feeds = new Map([
  [`${openAI}appcast.xml`, `<rss><channel><item><sparkle:shortVersionString>26.1218.51550</sparkle:shortVersionString>
    <sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>
    <enclosure url="${chat}" length="746947955" /><sparkle:deltas><enclosure url="patch.delta" /></sparkle:deltas></item></channel></rss>`],
  [`${claude}RELEASES.json`, JSON.stringify({ currentRelease: "19.56994.1", releases: [
    { version: "19.1.1", updateTo: { url: "wrong" } }, { version: "19.56994.1", updateTo: { url: claudeZip } },
  ] })],
  [`${ag}latest-arm64-mac.yml`, `version: 2.43.0\nfiles:\n  - url: ${gcs}\n    sha512: ${hash}\n`],
  [`${harness.feed}stable-mac.yml`, stable],
]);

function fixture(fetch: typeof globalThis.fetch): AppSystem {
  return { ...systemAppSystem({}), platform: "darwin", arch: "arm64", fetch };
}

describe("macOS vendor releases", () => {
  it("selects full vendor archives for both Macs without signed-in sessions or Homebrew", async () => {
    const system = fixture(async (input, init) => {
      const url = String(input);
      if (url.startsWith(ag)) expect(new Headers(init?.headers).get("x-app-version")).toBe("2.35.2");
      expect(init?.redirect).toBe("error");
      return new Response(feeds.get(url));
    });
    const apps = classifyMac(bundles, undefined, [], "arm64");
    expect(apps.map((app) => app.source.kind)).toEqual(["mac", "mac", "mac", "mac"]);
    const releases = await Promise.all(apps.map((app) => macRelease(system, app.program, app.version!)));
    expect(releases.map((release) => release.url)).toEqual([chat, claudeZip, gcs, zip]);
    expect(releases.map((release) => release.sha512)).toEqual([undefined, undefined, hash, hash]);
    const air = ["26.1218.42203", "19.9903.1", "2.40.1", "0.2.2-rc.1"];
    expect(classifyMac(bundles.map((app, i) => ({ ...app, version: air[i]! })), undefined, [], "arm64")
      .map((app) => app.route)).toEqual(["OpenAI Sparkle", "Anthropic Squirrel", "Google Antigravity", "DeepSeek stable"]);
  });

  it("keeps lookalikes, changed feeds, wrong teams and read-only installations off the vendor routes", () => {
    const classify = (change: Partial<MacBundle>) => classifyMac([{ ...harness, ...change }], undefined, [], "arm64")[0]!;
    for (const change of [{ team: "OTHER" }, { identifier: "com.waterrun.dshu" }, { channel: "test" }, { feed: ag }, { feed: `${dsh}feeds/mac-x64/` }]) {
      expect(classify(change).source.kind).toBe("none");
    }
    expect(classify({ writable: false }).unsupported?.reason).toContain("current user cannot replace");
    expect(classifyMac([{ ...bundles[2]!, feed: "https://example.org/" }], undefined, [], "arm64")[0]?.unsupported?.reason).toContain("manifest");
  });

  it("rejects archives outside each vendor's release directory", async () => {
    for (const app of classifyMac(bundles, undefined, [], "arm64")) {
      const system = fixture(async (url) => new Response(feeds.get(String(url))!.replaceAll("https://", "https://example.org/")));
      await expect(macRelease(system, app.program, app.version!)).rejects.toThrow("No matching");
    }
  });
});

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function installation(failure = "") {
  const root = await mkdtemp(join(tmpdir(), "mac-app-test-"));
  roots.push(root);
  const path = join(root, "DeepSeek Harness.app");
  await mkdir(path);
  await writeFile(join(path, "version"), harness.version);
  const app = classifyMac([{ ...harness, path }], undefined, [], "arm64")[0]!;
  const calls: string[] = [];
  let probes = 0;
  const system = fixture(async (url) => {
    if (String(url).endsWith(".yml")) return new Response(stable);
    expect(url).toBe(zip);
    if (failure === "offline") throw new Error("offline");
    return new Response(failure === "checksum" ? "tampered" : archive);
  });
  system.run = async (file, args) => {
    calls.push(file);
    const last = args.at(-1)!;
    if (file === "/bin/ps") {
      probes++;
      return failure === "open" || (failure === "reopened" && probes > 1) ? `${path}/Contents/MacOS/Harness` : "";
    }
    if (file === "/usr/bin/ditto") {
      const fresh = join(last, "DeepSeek Harness.app");
      await mkdir(fresh, { recursive: true });
      await writeFile(join(fresh, "version"), version);
    } else if (file === "/usr/bin/plutil") {
      const bundle = dirname(dirname(last));
      if (args[1] === "CFBundleIdentifier") return failure === "identity" && bundle !== path ? "other.app" : harness.identifier;
      const installed = await readFile(join(bundle, "version"), "utf8");
      if (failure === "rollback" && bundle === path && installed === version) return "";
      return failure === "version" && bundle !== path ? "1.0.0" : installed;
    } else if (file === "/bin/sh") {
      return `TeamIdentifier=${failure === "team" && last !== path ? "OTHER" : harness.team}`;
    } else if (file === "/usr/bin/codesign") {
      expect(args.slice(0, 3)).toEqual(["--verify", "--deep", "--strict"]);
      if (failure === "signature") throw new Error("invalid signature");
    } else if (file === "/usr/sbin/spctl") {
      if (failure === "Gatekeeper") throw new Error("Gatekeeper rejected");
    } else throw new Error(`Unexpected command ${file}`);
    return "";
  };
  const route = createDesktopApps(system)!.route(app)!;
  expect(await route.latest()).toBe(version);
  return { route, root, path, calls };
}

describe("macOS bundle replacement", () => {
  it("installs a signed, assessed build and releases the backup", async () => {
    const { route, root, path, calls } = await installation();
    await route.install();
    expect(calls).toContain("/usr/bin/codesign");
    expect(calls).toContain("/usr/sbin/spctl");
    expect(await readFile(join(path, "version"), "utf8")).toBe(version);
    expect(await readdir(root)).toEqual(["DeepSeek Harness.app"]);
  });

  it.each([
    ["offline", "offline"], ["checksum", "checksum"], ["signature", "signature"], ["team", "publisher"],
    ["identity", "different app"], ["version", "advertised"], ["Gatekeeper", "Gatekeeper"],
    ["open", "opened"], ["reopened", "opened"], ["rollback", "cannot be read"],
  ])("preserves the previous app on %s", async (failure, message) => {
    const { route, root, path, calls } = await installation(failure);
    await expect(route.install()).rejects.toThrow(message);
    if (failure === "open" || failure === "checksum") expect(calls).not.toContain("/usr/bin/ditto");
    expect(existsSync(path)).toBe(true);
    expect(await readFile(join(path, "version"), "utf8")).toBe(harness.version);
    expect(await readdir(root)).toEqual(["DeepSeek Harness.app"]);
  });
});
