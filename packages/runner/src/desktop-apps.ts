import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createWriteStream, existsSync } from "node:fs";
import { access, cp, lstat, mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, win32 } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { ProgramId } from "@super-agent2/protocol";
import { z } from "zod";
import { gt, valid } from "semver";
import { macRelease, macVendorProblem, macVendors, type MacRelease } from "./mac-releases.js";
import { browserHelpers, claudeRoute, storeProducts, storeRoute, unnamedRelease, type WindowsRouteTools } from "./windows-app-routes.js";

export { unnamedRelease };

export type AppSource =
  | { readonly kind: "mac" }
  | { readonly kind: "cask"; readonly brew: string; readonly cask: string }
  | { readonly kind: "winget"; readonly id: string }
  | { readonly kind: "feed"; readonly url: string }
  | { readonly kind: "store"; readonly productId: string }
  | { readonly kind: "claude-msix" }
  | { readonly kind: "none" };

export interface DesktopApp {
  readonly program: ProgramId;
  readonly name: string;
  readonly version: string | null;
  readonly open: boolean;
  readonly route: string | null;
  readonly unsupported?: string;
  readonly location: string;
  readonly executable: string;
  readonly identity: string;
  readonly appId?: string;
  readonly source: AppSource;
}

export interface DesktopAppRoute {
  latest(): Promise<string | null | typeof unnamedRelease>;
  install(): Promise<void>;
}

export interface DesktopApps {
  detect(): Promise<DesktopApp[]>;
  route(app: DesktopApp): DesktopAppRoute | undefined;
  quit(app: DesktopApp): Promise<boolean>;
  start(app: DesktopApp): Promise<void>;
}

export class AppReopened extends Error {}

export interface AppSystem {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly home: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  run(file: string, args: readonly string[], options?: { readonly timeout?: number; readonly env?: Readonly<Record<string, string>> }): Promise<string>;
  launch(file: string, args: readonly string[]): Promise<void>;
  exists(path: string): boolean;
  fetch: typeof fetch;
  wait(milliseconds: number): Promise<void>;
}

export const dshuFeed = "https://github.com/Water-Run/deepseek-harness-uncensored/releases/latest/download/";
const selfUpdating = (name: string) => `${name} updates itself; open it on this machine so that its own updater runs`;
const storeReason = "No confirmed Microsoft Store product for this ChatGPT package; open the Store's library on this machine to update it now";
const machineWide = (name: string) => `${name} is installed for all users, so updating it needs administrator rights; update it on this machine`;
const unknownDsh = (publisher: string) => `Unrecognised DeepSeek Harness build${publisher === "" ? "" : ` from ${publisher}`}; update it from its own source`;
const installTimeout = 30 * 60 * 1000;
const quitTimeout = 60_000;

export function systemAppSystem(environment: Readonly<Record<string, string | undefined>>): AppSystem {
  return {
    platform: process.platform,
    arch: process.arch,
    home: homedir(),
    environment,
    run: (file, args, options = {}) => new Promise((resolve, reject) => {
      execFile(file, [...args], {
        timeout: options.timeout ?? 60_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: "utf8",
        env: { ...environment, ...options.env },
      }, (error, stdout, stderr) => {
        if (error) reject(new Error(`${basename(file)} failed: ${(stderr || stdout || error.message).trim().split(/\r?\n/).slice(-3).join(" ")}`));
        else resolve(stdout);
      }).stdin?.end();
    }),
    launch: (file, args) => new Promise<void>((resolve, reject) => {
      const child = spawn(file, [...args], { detached: true, stdio: "ignore", env: { ...environment } });
      child.once("error", reject);
      child.once("spawn", () => { child.unref(); resolve(); });
    }),
    exists: existsSync,
    fetch,
    wait: (milliseconds) => delay(milliseconds),
  };
}

const WindowsInventory = z.object({
  arp: z.array(z.object({
    hive: z.enum(["user", "machine"]), key: z.string(), name: z.string(), version: z.string().nullable().optional(),
    publisher: z.string().nullable().optional(), location: z.string().nullable().optional(), uninstall: z.string().nullable().optional(),
  })).default([]),
  appx: z.array(z.object({
    name: z.string(), family: z.string(), version: z.string(), signature: z.string(), location: z.string(), appId: z.string().nullable().optional(),
  })).default([]),
  processes: z.array(z.string()).default([]),
});
export type WindowsInventory = z.input<typeof WindowsInventory>;

const inventoryScript = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
$arp = foreach ($root in 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall') {
  Get-ChildItem -LiteralPath $root | ForEach-Object {
    $p = Get-ItemProperty -LiteralPath $_.PSPath
    if ($p.DisplayName -match 'ChatGPT|Claude|Antigravity|DeepSeek Harness') {
      [pscustomobject]@{ hive = $(if ($root -like 'HKCU:*') { 'user' } else { 'machine' }); key = $_.PSChildName; name = [string]$p.DisplayName; version = [string]$p.DisplayVersion; publisher = [string]$p.Publisher; location = [string]$p.InstallLocation; uninstall = [string]$p.UninstallString }
    }
  }
}
$appx = Get-AppxPackage | Where-Object { $_.Name -in @('OpenAI.Codex', 'OpenAI.ChatGPT-Desktop', 'Claude') } | ForEach-Object {
  $listed = @((Get-AppxPackageManifest $_).Package.Applications.Application | Where-Object { $_.VisualElements.AppListEntry -ne 'none' })
  [pscustomobject]@{ name = $_.Name; family = $_.PackageFamilyName; version = $_.Version.ToString(); signature = $_.SignatureKind.ToString(); location = [string]$_.InstallLocation; appId = [string]$listed[0].Id }
}
$processes = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -match 'WindowsApps|\\\\Programs\\\\|AnthropicClaude|DeepSeek' } | ForEach-Object { $_.ExecutablePath } | Sort-Object -Unique
[pscustomobject]@{ arp = @($arp); appx = @($appx); processes = @($processes) } | ConvertTo-Json -Depth 4 -Compress
`;

const powershell = (system: AppSystem, script: string, timeout = 60_000, env?: Record<string, string>) =>
  system.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { timeout, ...(env === undefined ? {} : { env }) });

function folderOf(entry: { readonly location?: string | null; readonly uninstall?: string | null }): string | undefined {
  if (entry.location) return entry.location.replace(/[\\/]+$/, "");
  const quoted = /^"([^"]+)"/.exec(entry.uninstall ?? "")?.[1] ?? /^(\S+\.exe)/i.exec(entry.uninstall ?? "")?.[1];
  return quoted === undefined ? undefined : win32.dirname(quoted);
}

const openIn = (processes: readonly string[], folder: string) => {
  const prefix = `${folder.replace(/[\\/]+$/, "").toLowerCase()}\\`;
  return processes.some((path) => path.toLowerCase().startsWith(prefix));
};

const packagedOpen = (processes: readonly string[], folder: string) =>
  openIn(processes.filter((path) => !browserHelpers.includes(win32.basename(path).toLowerCase())), folder);

export function classifyWindows(raw: unknown, feedOf: (folder: string) => string | undefined): DesktopApp[] {
  const inventory = WindowsInventory.parse(raw);
  const apps: DesktopApp[] = [];
  const openAi = inventory.appx.find((entry) => /^OpenAI\.(Codex|ChatGPT-Desktop)$/.test(entry.name) && entry.family.endsWith("_2p2nqsd0c76g0"));
  if (openAi !== undefined) {
    const store = openAi.signature === "Store";
    const productId = store ? storeProducts[openAi.family] : undefined;
    apps.push({
      program: "codex", name: "ChatGPT", version: openAi.version, open: packagedOpen(inventory.processes, openAi.location),
      route: store ? "Microsoft Store" : "in-app updater",
      ...(productId === undefined ? { unsupported: store ? storeReason : selfUpdating("ChatGPT") } : {}),
      location: openAi.location, executable: win32.join(openAi.location, "app", "ChatGPT.exe"), identity: openAi.family,
      ...(openAi.appId ? { appId: openAi.appId } : {}), source: productId === undefined ? { kind: "none" } : { kind: "store", productId },
    });
  }
  const claude = inventory.appx.find((entry) => entry.name === "Claude" && entry.family === "Claude_pzs8sxrjxfjjc");
  const squirrel = inventory.arp.find((entry) => entry.name === "Claude" && /Anthropic/i.test(entry.publisher ?? ""));
  if (claude !== undefined) {
    const direct = claude.signature === "Developer";
    apps.push({
      program: "claude", name: "Claude", version: claude.version, open: packagedOpen(inventory.processes, claude.location),
      route: direct ? "Claude release feed (MSIX)" : "in-app updater", ...(direct ? {} : { unsupported: selfUpdating("Claude") }),
      location: claude.location, executable: win32.join(claude.location, "app", "claude.exe"),
      identity: claude.family, ...(claude.appId ? { appId: claude.appId } : {}), source: { kind: direct ? "claude-msix" : "none" },
    });
  } else if (squirrel !== undefined) {
    const folder = folderOf(squirrel) ?? "";
    apps.push({
      program: "claude", name: "Claude", version: squirrel.version ?? null, open: folder !== "" && openIn(inventory.processes, folder),
      route: "in-app updater", unsupported: selfUpdating("Claude"), location: folder, executable: win32.join(folder, "claude.exe"), identity: squirrel.key, source: { kind: "none" },
    });
  }
  const antigravity = inventory.arp.find((entry) => /^Antigravity\b/.test(entry.name) && (entry.publisher ?? "") === "Google");
  if (antigravity !== undefined) {
    const folder = folderOf(antigravity) ?? "";
    const user = antigravity.hive === "user" && folder !== "";
    apps.push({
      program: "antigravity", name: "Antigravity", version: antigravity.version ?? null, open: folder !== "" && openIn(inventory.processes, folder),
      route: user ? "winget Google.Antigravity" : "winget Google.Antigravity (all users)", ...(user ? {} : { unsupported: machineWide("Antigravity") }),
      location: folder, executable: win32.join(folder, "Antigravity.exe"), identity: antigravity.key, source: user ? { kind: "winget", id: "Google.Antigravity" } : { kind: "none" },
    });
  }
  const harness = inventory.arp.filter((entry) => /DeepSeek Harness/i.test(entry.name));
  const dshu = harness.find((entry) => entry.name === "DeepSeek Harness Uncensored" && (entry.publisher ?? "") === "WaterRun") ?? harness[0];
  if (dshu !== undefined) {
    const folder = folderOf(dshu) ?? "";
    const known = dshu.name === "DeepSeek Harness Uncensored" && (dshu.publisher ?? "") === "WaterRun";
    const feed = known && folder !== "" ? feedOf(folder) : undefined;
    const reason = !known ? unknownDsh(dshu.publisher ?? "")
      : dshu.hive !== "user" ? machineWide(dshu.name)
      : feed !== dshuFeed ? "Its update source is not the project's own GitHub releases; update it from its own source" : undefined;
    apps.push({
      program: "dsh", name: dshu.name, version: dshu.version ?? null, open: folder !== "" && openIn(inventory.processes, folder),
      route: known ? "GitHub releases (Water-Run)" : null, ...(reason === undefined ? {} : { unsupported: reason }),
      location: folder, executable: win32.join(folder, `${dshu.name}.exe`), identity: dshu.key, source: reason === undefined ? { kind: "feed", url: dshuFeed } : { kind: "none" },
    });
  }
  return apps;
}

export function feedFromUpdateFile(text: string): string | undefined {
  const provider = /^provider:\s*(\S+)\s*$/m.exec(text)?.[1];
  const url = /^url:\s*(\S+)\s*$/m.exec(text)?.[1];
  return provider === "generic" ? url : undefined;
}

interface MacDefinition {
  readonly program: ProgramId;
  readonly name: string;
  readonly match: (file: string) => boolean;
  readonly bundle: (id: string) => boolean;
  readonly cask?: string;
}

const macApps: readonly MacDefinition[] = [
  { program: "codex", name: "ChatGPT", match: (file) => file === "ChatGPT.app", bundle: (id) => id.startsWith("com.openai."), cask: "chatgpt" },
  { program: "claude", name: "Claude", match: (file) => file === "Claude.app", bundle: (id) => id.startsWith("com.anthropic."), cask: "claude" },
  { program: "antigravity", name: "Antigravity", match: (file) => file === "Antigravity.app", bundle: (id) => id.startsWith("com.google."), cask: "antigravity" },
  { program: "dsh", name: "DeepSeek Harness", match: (file) => /^DeepSeek Harness.*\.app$/i.test(file), bundle: () => true },
];

export interface MacBundle {
  readonly path: string;
  readonly identifier: string;
  readonly version: string | null;
  readonly open: boolean;
  readonly feed?: string;
  readonly channel?: string;
  readonly team?: string;
  readonly writable?: boolean;
}

export function classifyMac(bundles: readonly MacBundle[], brew: string | undefined, casks: readonly string[], arch: string = process.arch): DesktopApp[] {
  const apps: DesktopApp[] = [];
  for (const definition of macApps) {
    const bundle = bundles.find((item) => definition.match(basename(item.path)) && definition.bundle(item.identifier));
    if (bundle === undefined) continue;
    const name = definition.program === "dsh" ? basename(bundle.path, ".app") : definition.name;
    const base = { program: definition.program, name, version: bundle.version, open: bundle.open, location: bundle.path, executable: bundle.path, identity: bundle.identifier };
    const vendor = macVendors[definition.program];
    if (bundle.writable === false) {
      apps.push({ ...base, route: null, unsupported: `The current user cannot replace ${bundle.path} in its Applications folder`, source: { kind: "none" } });
    } else if (definition.cask !== undefined && brew !== undefined && casks.includes(definition.cask) && bundle.identifier !== macVendors.codex.id) {
      apps.push({ ...base, route: `Homebrew cask ${definition.cask}`, source: { kind: "cask", brew, cask: definition.cask } });
    } else if (bundle.identifier === vendor.id && name === definition.name) {
      const problem = macVendorProblem(definition.program, bundle, arch);
      apps.push(problem === undefined
        ? { ...base, route: vendor.route, source: { kind: "mac" } }
        : { ...base, route: null, unsupported: problem, source: { kind: "none" } });
    } else if (definition.program !== "dsh") {
      apps.push({ ...base, route: "in-app updater", unsupported: selfUpdating(name), source: { kind: "none" } });
    } else if (name === "DeepSeek Harness Uncensored" && bundle.identifier !== macVendors.dsh.id && bundle.feed === dshuFeed) {
      apps.push({ ...base, route: "GitHub releases (Water-Run)", source: { kind: "feed", url: dshuFeed } });
    } else {
      apps.push({ ...base, route: null, unsupported: unknownDsh(bundle.identifier), source: { kind: "none" } });
    }
  }
  return apps;
}

export interface FeedRelease {
  readonly version: string;
  readonly file: string;
  readonly sha512: string;
}

export function parseFeed(text: string, pick: (file: string) => boolean): FeedRelease | undefined {
  const files = [...text.matchAll(/^\s*-\s*url:\s*(\S+)\s*\n\s*sha512:\s*([A-Za-z0-9+/]{86}==)\s*$/gm)].map((match) => ({ file: match[1]!, sha512: match[2]! }));
  const chosen = files.find((entry) => pick(entry.file));
  if (chosen === undefined || !/^[\w.-]+$/.test(chosen.file)) return undefined;
  const version = /-(\d+(?:\.\d+){1,3})-/.exec(chosen.file)?.[1] ?? /^version:\s*['"]?(\d+(?:\.\d+){1,3})['"]?\s*$/m.exec(text)?.[1];
  return version === undefined ? undefined : { version, file: chosen.file, sha512: chosen.sha512 };
}

export function wingetVersion(output: string): string | null {
  return /^[^:\r\n]+:\s*(\d+(?:\.\d+)+)\s*$/m.exec(output)?.[1] ?? null;
}

export function caskVersion(json: string): string | null {
  const parsed = z.object({ casks: z.array(z.object({ version: z.string() })) }).safeParse(JSON.parse(json));
  const version = parsed.success ? parsed.data.casks[0]?.version.split(",")[0] : undefined;
  return version !== undefined && /^\d+(?:\.\d+)*$/.test(version) ? version : null;
}

async function download(system: AppSystem, url: string, path: string, sha512?: string, redirect: "follow" | "error" = "follow") {
  const hash = sha512 === undefined ? undefined : createHash("sha512");
  const response = await system.fetch(url, { redirect, signal: AbortSignal.timeout(installTimeout) });
  if (!response.ok || response.body === null) throw new Error(`Download failed (HTTP ${response.status})`);
  await pipeline(response.body, async function* (chunks: AsyncIterable<Uint8Array>) {
    for await (const chunk of chunks) {
      hash?.update(chunk);
      yield chunk;
    }
  }, createWriteStream(path, { flags: "wx", mode: 0o700 }));
  if (sha512 !== undefined && hash?.digest("base64") !== sha512) throw new Error("The download does not match its published checksum");
}

async function swapFolder(location: string, backup: string, replace: () => Promise<void>, verify: () => Promise<void>) {
  await cp(location, backup, { recursive: true, verbatimSymlinks: true });
  try {
    await replace();
    await verify();
  } catch (error) {
    try {
      await rm(location, { recursive: true, force: true });
      await rename(backup, location);
    } catch (recovery) {
      throw new Error(`${String(error)}; restoring the previous version failed, a copy is kept at ${backup}: ${String(recovery)}`);
    }
    throw error;
  }
}

const elevationProblem = (error: unknown) => /sudo|password|administrator|elevat|0x8A150056|access is denied/i.test(String(error))
  ? new Error("The update needs administrator rights; update it on this machine") : error;

export function newerVersion(installed: string, latest: string): boolean {
  if (valid(installed) && valid(latest)) return gt(latest, installed);
  const parse = (value: string) => /^\d+(?:\.\d+)*$/.test(value.trim()) ? value.trim().split(".").map(Number) : undefined;
  const a = parse(installed);
  const b = parse(latest);
  if (a === undefined || b === undefined) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const difference = (b[i] ?? 0) - (a[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

export function createDesktopApps(system: AppSystem): DesktopApps | undefined {
  if (system.platform !== "darwin" && system.platform !== "win32") return undefined;
  const mac = system.platform === "darwin";
  const plist = async (bundle: string, key: string) => (await system.run("/usr/bin/plutil", ["-extract", key, "raw", join(bundle, "Contents", "Info.plist")]).catch(() => "")).trim();
  const team = async (bundle: string) => /^TeamIdentifier=(\S+)$/m.exec(await system.run("/bin/sh", ["-c", '/usr/bin/codesign -dv --verbose=2 "$0" 2>&1', bundle]).catch(() => ""))?.[1];
  const macOpen = async (bundle: string) => (await system.run("/bin/ps", ["-axww", "-o", "comm="]))
    .split("\n").some((file) => file.startsWith(`${bundle}/Contents/MacOS/`));
  const signer = async (file: string) => (await powershell(system, "$s = Get-AuthenticodeSignature -LiteralPath $env:SA2_FILE; if ($s.Status -eq 'Valid') { $s.SignerCertificate.Subject }", 30_000, { SA2_FILE: file }).catch(() => "")).trim();
  const brewPath = () => ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].find((path) => system.exists(path));
  const brewEnv = { HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_ENV_HINTS: "1", NONINTERACTIVE: "1" };
  let brewUpdated = 0;
  const adminRefused = new Map<ProgramId, { readonly version: string | null; readonly reason: string }>();
  const detect = async (): Promise<DesktopApp[]> => {
    if (!mac) {
      const output = await powershell(system, inventoryScript);
      const feeds = new Map<string, string | undefined>();
      const data = JSON.parse(output.trim() === "" ? "{}" : output) as Record<string, unknown>;
      for (const key of ["arp", "appx", "processes"]) if (data[key] !== undefined && !Array.isArray(data[key])) data[key] = [data[key]];
      const inventory = WindowsInventory.parse(data);
      for (const entry of inventory.arp) {
        const folder = folderOf(entry);
        if (folder !== undefined) feeds.set(folder, feedFromUpdateFile(await readFile(join(folder, "resources", "app-update.yml"), "utf8").catch(() => "")));
      }
      return classifyWindows(inventory, (folder) => feeds.get(folder)).map((app) => {
        const refused = adminRefused.get(app.program);
        return refused?.version === app.version ? { ...app, unsupported: refused.reason, source: { kind: "none" as const } } : app;
      });
    }
    const bundles: MacBundle[] = [];
    for (const folder of ["/Applications", join(system.home, "Applications")]) {
      const names = await readdir(folder).catch(() => [] as string[]);
      for (const name of names) {
        if (!macApps.some((definition) => definition.match(name))) continue;
        const path = join(folder, name);
        const identifier = await plist(path, "CFBundleIdentifier");
        if (identifier === "") continue;
        const version = await plist(path, "CFBundleShortVersionString");
        const config = await readFile(join(path, "Contents", "Resources", "app-update.yml"), "utf8").catch(() => "");
        const writable = await Promise.all([access(folder, constants.W_OK | constants.X_OK), access(path, constants.W_OK)])
          .then(() => true, () => false);
        bundles.push({
          path, identifier, version: version === "" ? null : version, open: await macOpen(path), writable,
          feed: feedFromUpdateFile(config), channel: /^channel:\s*(\S+)\s*$/m.exec(config)?.[1], team: await team(path),
        });
      }
    }
    const brew = brewPath();
    const casks = brew === undefined ? [] : (await system.run(brew, ["list", "--cask"], { env: brewEnv }).catch(() => "")).split(/\s+/).filter(Boolean);
    return classifyMac(bundles, brew, casks, system.arch);
  };
  const stillClosed = async (app: DesktopApp) => {
    const inUse = app.source.kind === "store" || app.source.kind === "claude-msix" ? packagedOpen : openIn;
    const open = mac ? await macOpen(app.location) : inUse(WindowsInventory.parse({ processes: JSON.parse((await powershell(system,
      "[Console]::OutputEncoding = [Text.Encoding]::UTF8; @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object { $_.ExecutablePath }) | ConvertTo-Json -Compress")) || "[]") as string[] }).processes, app.location);
    if (open) throw new AppReopened(`${app.name} was opened again before the update started`);
  };
  const installMac = async (app: DesktopApp, release: MacRelease) => {
    await stillClosed(app);
    const vendor = app.source.kind === "mac" ? macVendors[app.program] : undefined;
    const folder = await mkdtemp(join(dirname(app.location), ".sa2-update-"));
    const backup = join(folder, "previous.app");
    let recovering = false;
    try {
      const file = join(folder, "download.zip");
      await download(system, release.url, file, release.sha512, vendor ? "error" : "follow");
      const unpacked = join(folder, "new");
      await system.run("/usr/bin/ditto", ["-x", "-k", file, unpacked], { timeout: installTimeout });
      const bundles = (await readdir(unpacked, { withFileTypes: true })).filter((item) => item.isDirectory() && item.name.endsWith(".app"));
      if (bundles.length !== 1) throw new Error("Expected one application in the download");
      const fresh = join(unpacked, bundles[0]!.name);
      if (await plist(fresh, "CFBundleIdentifier") !== app.identity) throw new Error("The download is a different app");
      if (await plist(fresh, "CFBundleShortVersionString") !== release.version) throw new Error("The download is not the advertised version");
      const before = await team(app.location);
      if (vendor && (app.identity !== vendor.id || before !== vendor.team)) throw new Error("The installed app's publisher changed");
      if (before !== undefined) {
        await system.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", fresh], { timeout: installTimeout });
        if (await team(fresh) !== before) throw new Error("The download is not signed by the installed app's publisher");
        await system.run("/usr/sbin/spctl", ["--assess", "--type", "execute", fresh], { timeout: installTimeout });
      }
      if (!(await lstat(app.location)).isDirectory() || await plist(app.location, "CFBundleIdentifier") !== app.identity ||
          await plist(app.location, "CFBundleShortVersionString") !== app.version) throw new Error("The installed app changed during the download");
      await stillClosed(app);
      await rename(app.location, backup);
      try {
        await rename(fresh, app.location);
        if (await plist(app.location, "CFBundleShortVersionString") !== release.version) throw new Error("The new app cannot be read");
      } catch (error) {
        recovering = true;
        try {
          if (system.exists(app.location)) await rename(app.location, join(folder, "failed.app"));
          await rename(backup, app.location);
          recovering = false;
        } catch (recovery) {
          throw new Error(`Restoring the previous version failed, a copy is kept at ${backup}: ${String(recovery)}`);
        }
        throw error;
      }
    } finally {
      if (!recovering) await rm(folder, { recursive: true, force: true });
    }
  };
  const route = (app: DesktopApp): DesktopAppRoute | undefined => {
    const source = app.source;
    if (source.kind === "none") return undefined;
    if (source.kind === "mac") {
      let release: MacRelease | undefined;
      return {
        latest: async () => {
          release = await macRelease(system, app.program, app.version!);
          return release.version;
        },
        install: async () => {
          if (!release) throw new Error("No release was found in the update feed");
          await installMac(app, release);
        },
      };
    }
    if (source.kind === "store" || source.kind === "claude-msix") {
      const tools: WindowsRouteTools = {
        system, newer: newerVersion,
        powershell: (script, env, timeout) => powershell(system, script, timeout, env),
        download: (url, path) => download(system, url, path, undefined, "error"),
        stillClosed: (location) => stillClosed({ ...app, location }),
        needsAdmin: (reason) => { adminRefused.set(app.program, { version: app.version, reason }); },
      };
      return source.kind === "store" ? storeRoute(tools, app, source.productId) : claudeRoute(tools, app);
    }
    if (source.kind === "cask") {
      return {
        latest: async () => {
          if (Date.now() - brewUpdated > 10 * 60 * 1000) {
            await system.run(source.brew, ["update", "--quiet"], { timeout: 10 * 60 * 1000, env: brewEnv });
            brewUpdated = Date.now();
          }
          return caskVersion(await system.run(source.brew, ["info", "--cask", "--json=v2", source.cask], { env: brewEnv }));
        },
        install: async () => {
          await stillClosed(app);
          const before = await team(app.location);
          if (before === undefined) throw new Error(`${app.name} is not signed by a known team, so it is not replaced`);
          const folder = await mkdtemp(join(dirname(app.location), ".sa2-update-"));
          try {
            const backup = join(folder, basename(app.location));
            await system.run("/usr/bin/ditto", [app.location, backup], { timeout: installTimeout });
            try {
              await system.run(source.brew, ["upgrade", "--cask", "--greedy", source.cask], { timeout: installTimeout, env: brewEnv }).catch((error: unknown) => { throw elevationProblem(error); });
              await system.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.location]);
              const after = await team(app.location);
              if (after !== before) throw new Error(`The new version is signed by ${after ?? "nobody"} instead of ${before}`);
            } catch (error) {
              if (system.exists(app.location)) await rename(app.location, join(folder, "failed"));
              await rename(backup, app.location);
              throw error;
            }
          } finally {
            await rm(folder, { recursive: true, force: true });
          }
        },
      };
    }
    if (source.kind === "winget") {
      const args = ["--id", source.id, "--exact", "--source", "winget", "--disable-interactivity", "--accept-source-agreements"];
      return {
        latest: async () => wingetVersion(await system.run("winget", ["show", ...args], { timeout: 120_000 })),
        install: async () => {
          await stillClosed(app);
          const before = await signer(app.executable);
          if (before === "") throw new Error(`${app.name} is not signed by its publisher, so it is not replaced`);
          const folder = await mkdtemp(join(dirname(app.location), ".sa2-update-"));
          try {
            await swapFolder(app.location, join(folder, "previous"), async () => {
              await system.run("winget", ["upgrade", ...args, "--silent", "--scope", "user", "--accept-package-agreements"], { timeout: installTimeout })
                .catch((error: unknown) => { throw elevationProblem(error); });
            }, async () => {
              const after = await signer(app.executable);
              if (after !== before) throw new Error(`The new version is signed by ${after || "nobody"} instead of ${before}`);
            });
          } finally {
            await rm(folder, { recursive: true, force: true });
          }
        },
      };
    }
    const feed = mac ? "latest-mac.yml" : "latest.yml";
    const pick = (file: string) => mac ? file.endsWith(`-mac-${system.arch}.zip`) : file.endsWith(`-win-${system.arch}.exe`);
    let release: FeedRelease | undefined;
    return {
      latest: async () => {
        const response = await system.fetch(`${source.url}${feed}`, { signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error(`The update feed answered HTTP ${response.status}`);
        release = parseFeed(await response.text(), pick);
        return release?.version ?? null;
      },
      install: async () => {
        if (release === undefined) throw new Error("No release was found in the update feed");
        const chosen = release;
        if (mac) return installMac(app, { ...chosen, url: `${source.url}${chosen.file}` });
        await stillClosed(app);
        const folder = await mkdtemp(join(dirname(app.location), ".sa2-update-"));
        try {
          const file = join(folder, chosen.file);
          await download(system, `${source.url}${chosen.file}`, file, chosen.sha512);
          const before = await signer(app.executable);
          if (before !== "" && await signer(file) !== before) throw new Error("The installer is not signed by the installed app's publisher");
          await swapFolder(app.location, join(folder, "previous"), async () => {
            await system.run(file, ["/S", "/currentuser", "--updated"], { timeout: installTimeout });
          }, async () => {
            if (!system.exists(app.executable)) throw new Error("The installer did not leave a working app");
          });
        } finally {
          await rm(folder, { recursive: true, force: true });
        }
      },
    };
  };
  const running = async (app: DesktopApp) => {
    try {
      await stillClosed(app);
      return false;
    } catch {
      return true;
    }
  };
  return {
    detect,
    route,
    quit: async (app) => {
      if (mac) {
        const script = `ObjC.import('AppKit');
          const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(${JSON.stringify(app.identity)});
          for (let i = 0; i < Number(apps.count); i++) apps.objectAtIndex(i).terminate;
          'asked'`;
        await system.run("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { timeout: 15_000 });
      } else {
        await powershell(system, `$prefix = $env:SA2_FOLDER.TrimEnd('\\') + '\\'
          Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object {
            $process = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
            if ($process -and $process.MainWindowHandle -ne 0) { [void]$process.CloseMainWindow() }
          }`, 30_000, { SA2_FOLDER: app.location });
      }
      const until = Date.now() + quitTimeout;
      while (Date.now() < until) {
        await system.wait(1000);
        if (!await running(app)) return true;
      }
      return false;
    },
    start: async (app) => {
      if (mac) await system.run("/usr/bin/open", [app.location]);
      else if (app.appId !== undefined) await system.launch("explorer.exe", [`shell:AppsFolder\\${app.identity}!${app.appId}`]);
      else await system.launch(app.executable, []);
    },
  };
}
