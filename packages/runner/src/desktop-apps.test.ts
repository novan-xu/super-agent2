import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type AppSystem, caskVersion, classifyMac, classifyWindows, createDesktopApps, type DesktopApp, dshuFeed, feedFromUpdateFile, parseFeed, wingetVersion } from "./desktop-apps.js";

const local = "C:\\Users\\owner\\AppData\\Local\\Programs";
const store = "C:\\Program Files\\WindowsApps";
const pc = {
  arp: [
    { hive: "user", key: "121a0be4", name: "Antigravity 2.41.1", version: "2.41.1", publisher: "Google", location: "", uninstall: `"${local}\\antigravity\\Uninstall Antigravity.exe" /currentuser` },
    { hive: "user", key: "4bbab420", name: "DeepSeek Harness Uncensored", version: "2026.12.16.2", publisher: "WaterRun", location: `${local}\\DeepSeek Harness Uncensored`, uninstall: "" },
  ],
  appx: [
    { name: "OpenAI.Codex", family: "OpenAI.Codex_2p2nqsd0c76g0", version: "26.1218.5643.0", signature: "Store", location: `${store}\\OpenAI.Codex_26.1218.5643.0_x64__2p2nqsd0c76g0` },
    { name: "Claude", family: "Claude_pzs8sxrjxfjjc", version: "19.56994.1.0", signature: "Developer", location: `${store}\\Claude_19.56994.1.0_x64__pzs8sxrjxfjjc` },
  ],
  processes: [
    `${store}\\OpenAI.Codex_26.1218.5643.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe`,
    `${store}\\Claude_19.56994.1.0_x64__pzs8sxrjxfjjc\\app\\claude.exe`,
    `${local}\\DeepSeek Harness Uncensored\\DeepSeek Harness Uncensored.exe`,
  ],
};

const windowsFeed = `version: 2026.1219.0
files:
  - url: DSHU-2026.12.19.0-win-x64.exe
    sha512: yOz+92ZGHmv2neA2RFvFcYRdsJr8wGIocdXKFMWJrdyHuGqOjSgCh6GPWiDkUa5Ce0YQR50I5AlbXpNeQpmRkA==
    size: 510737498
path: DSHU-2026.12.19.0-win-x64.exe
`;

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

describe("desktop app detection", () => {
  it("classifies the four apps as installed on a Windows machine", () => {
    const apps = classifyWindows(pc, (folder) => folder.endsWith("Uncensored") ? dshuFeed : undefined);
    expect(apps.map(({ program, name, version, open, route, unsupported, source }) => ({ program, name, version, open, route, unsupported, kind: source.kind }))).toEqual([
      { program: "codex", name: "ChatGPT", version: "26.1218.5643.0", open: true, route: "Microsoft Store", unsupported: undefined, kind: "store" },
      { program: "claude", name: "Claude", version: "19.56994.1.0", open: true, route: "Claude release feed (MSIX)", unsupported: undefined, kind: "claude-msix" },
      { program: "antigravity", name: "Antigravity", version: "2.41.1", open: false, route: "winget Google.Antigravity", unsupported: undefined, kind: "winget" },
      { program: "dsh", name: "DeepSeek Harness Uncensored", version: "2026.12.16.2", open: true, route: "GitHub releases (Water-Run)", unsupported: undefined, kind: "feed" },
    ]);
    expect(apps[2]?.location).toBe(`${local}\\antigravity`);
  });

  it("refuses unknown builds, other update sources and installations for all users", () => {
    const apps = classifyWindows({
      arp: [
        { ...pc.arp[0]!, hive: "machine" },
        { ...pc.arp[1]!, name: "DeepSeek Harness Desktop", publisher: "Someone" },
      ],
    }, () => dshuFeed);
    expect(apps.map((app) => [app.program, app.source.kind, app.unsupported])).toEqual([
      ["antigravity", "none", expect.objectContaining({ reason: expect.stringContaining("administrator") })],
      ["dsh", "none", { reason: "Unrecognised DeepSeek Harness build from Someone; update it from its own source", reasonParts: [{ code: "unknownHarnessFrom", values: { publisher: "Someone" } }] }],
    ]);
    expect(classifyWindows({ arp: [pc.arp[1]!] }, () => "https://example.com/")[0]?.unsupported?.reason).toContain("not the project's own");
    expect(classifyWindows({}, () => undefined)).toEqual([]);
  });

  it("gives no route to Windows installations it cannot identify", () => {
    const apps = classifyWindows({
      appx: [
        { ...pc.appx[0]!, name: "OpenAI.ChatGPT-Desktop", family: "OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0" },
        { ...pc.appx[1]!, signature: "None" },
      ],
    }, () => undefined);
    expect(apps.map((app) => [app.name, app.source.kind, app.unsupported])).toEqual([
      ["ChatGPT", "none", expect.objectContaining({ reason: expect.stringContaining("No confirmed Microsoft Store product") })],
      ["Claude", "none", expect.objectContaining({ reason: expect.stringContaining("updates itself") })],
    ]);
    const squirrel = classifyWindows({ arp: [{ hive: "user", key: "AnthropicClaude", name: "Claude", version: "1.0.0", publisher: "Anthropic PBC", location: `${local}\\AnthropicClaude` }] }, () => undefined);
    expect(squirrel.map((app) => [app.source.kind, app.unsupported])).toEqual([["none", expect.objectContaining({ reason: expect.stringContaining("updates itself") })]]);
  });

  it("uses Homebrew only for casks it installed and the vendor updater otherwise on macOS", () => {
    const bundles = [
      { path: "/Applications/ChatGPT.app", identifier: "com.openai.chat", version: "1.2025.350", open: false },
      { path: "/Applications/Claude.app", identifier: "com.anthropic.claudefordesktop", team: "Q6L2SF6YDW", version: "1.0.0", open: true },
      { path: "/Applications/Antigravity.app", identifier: "com.example.fake", version: "2.0.0", open: false },
      { path: "/Users/owner/Applications/DeepSeek Harness Uncensored.app", identifier: "com.waterrun.dshu", version: "2026.12.16.2", open: false, feed: dshuFeed },
    ];
    const apps = classifyMac(bundles, "/opt/homebrew/bin/brew", ["chatgpt", "antigravity"]);
    expect(apps.map((app) => [app.name, app.route, app.source.kind, app.unsupported ?? null])).toEqual([
      ["ChatGPT", "Homebrew cask chatgpt", "cask", null],
      ["Claude", "Anthropic Squirrel", "mac", null],
      ["DeepSeek Harness Uncensored", "GitHub releases (Water-Run)", "feed", null],
    ]);
  });

  it("reads update feeds and package manager output", () => {
    expect(feedFromUpdateFile(`provider: generic\nurl: ${dshuFeed}\nchannel: latest\n`)).toBe(dshuFeed);
    expect(feedFromUpdateFile("provider: github\nurl: x\n")).toBeUndefined();
    expect(parseFeed(windowsFeed, (file) => file.endsWith("-win-x64.exe"))).toMatchObject({ version: "2026.12.19.0", file: "DSHU-2026.12.19.0-win-x64.exe" });
    expect(parseFeed(windowsFeed, (file) => file.endsWith("-mac-arm64.zip"))).toBeUndefined();
    expect(wingetVersion("Found Antigravity [Google.Antigravity]\r\nVersion: 2.43.0\r\nPublisher: Google\r\n")).toBe("2.43.0");
    expect(wingetVersion("已找到 Antigravity [Google.Antigravity]\n版本: 2.43.0\n")).toBe("2.43.0");
    expect(wingetVersion("No package found")).toBeNull();
    expect(caskVersion(JSON.stringify({ casks: [{ version: "1.2025.350,1766000000" }] }))).toBe("1.2025.350");
    expect(caskVersion(JSON.stringify({ casks: [{ version: "latest" }] }))).toBeNull();
  });
});

describe("desktop app updates from the vendor feed", () => {
  const installer = Buffer.from("installer");
  const sha512 = createHash("sha512").update(installer).digest("base64");
  const feed = `version: 2026.1219.0\nfiles:\n  - url: DSHU-2026.12.19.0-win-x64.exe\n    sha512: ${sha512}\n`;

  async function installation() {
    const root = await mkdtemp(join(tmpdir(), "desktop-apps-test-"));
    temporary.push(root);
    const location = join(root, "DeepSeek Harness Uncensored");
    await mkdir(location);
    const executable = join(location, "DeepSeek Harness Uncensored.exe");
    await writeFile(executable, "old");
    const app: DesktopApp = {
      program: "dsh", name: "DeepSeek Harness Uncensored", version: "2026.12.16.2", open: false, route: "GitHub releases (Water-Run)",
      location, executable, identity: "4bbab420", source: { kind: "feed", url: dshuFeed },
    };
    return { root, location, executable, app };
  }

  function system(options: { body: Buffer; install: (file: string) => Promise<void> }): AppSystem & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls, platform: "win32", arch: "x64", home: tmpdir(), environment: {},
      run: async (file, args) => {
        if (file === "powershell.exe") return args.at(-1)?.includes("Get-AuthenticodeSignature") ? "" : "[]";
        calls.push([file, ...args].join(" "));
        await options.install(file);
        return "";
      },
      launch: async () => undefined,
      exists: existsSync,
      fetch: (async (url: string | URL | Request) => String(url).endsWith(".yml") ? new Response(feed) : new Response(options.body)) as typeof fetch,
      wait: async () => undefined,
    };
  }

  it("installs a verified download silently and cleans up", async () => {
    const { root, executable, app } = await installation();
    const fake = system({ body: installer, install: async () => { await writeFile(executable, "new"); } });
    const route = createDesktopApps(fake)!.route(app)!;
    expect(await route.latest()).toBe("2026.12.19.0");
    await route.install();
    expect(await readFile(executable, "utf8")).toBe("new");
    expect(fake.calls).toEqual([expect.stringMatching(/DSHU-2026\.12\.19\.0-win-x64\.exe \/S \/currentuser --updated$/)]);
    expect((await readdir(root)).filter((name) => name.startsWith(".sa2-update-"))).toEqual([]);
  });

  it("keeps the installed app when the download does not match its checksum", async () => {
    const { executable, app } = await installation();
    const fake = system({ body: Buffer.from("tampered"), install: async () => { throw new Error("must not run"); } });
    const route = createDesktopApps(fake)!.route(app)!;
    await route.latest();
    await expect(route.install()).rejects.toThrow("checksum");
    expect(fake.calls).toEqual([]);
    expect(await readFile(executable, "utf8")).toBe("old");
  });

  it("restores the previous version when the installer fails", async () => {
    const { location, executable, app } = await installation();
    const fake = system({ body: installer, install: async () => {
      await rm(location, { recursive: true });
      await mkdir(location);
      await writeFile(join(location, "partial"), "x");
      throw new Error("installer exited with 2");
    } });
    const route = createDesktopApps(fake)!.route(app)!;
    await route.latest();
    await expect(route.install()).rejects.toThrow("installer exited with 2");
    expect(await readFile(executable, "utf8")).toBe("old");
    expect(existsSync(join(location, "partial"))).toBe(false);
  });
});
