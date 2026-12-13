import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { assetSuffix, downloadPen, latestPen } from "./pen-release.js";
import type { PenDesktop, PenInstall, PenRelease } from "./pen-update.js";

type Environment = Readonly<Record<string, string | undefined>>;
const execute = promisify(execFile);
const tabs = z.object({ uris: z.array(z.string()) });
const stable = z.string().regex(/^\d+\.\d+\.\d+$/);

export function penLocation(platform: NodeJS.Platform, env: Environment, home = homedir(), exists = existsSync) {
  if (platform === "darwin") {
    const app = ["/Applications/Pen.app", join(home, "Applications", "Pen.app")].find((path) => exists(join(path, "Contents", "MacOS", "Pen")));
    if (app) return { app, mac: true, profile: join(home, "Library", "Application Support", "Pen"), logs: join(home, "Library", "Logs", "Pen"), cache: join(home, "Library", "Caches", "pen-updater") };
  }
  if (platform === "win32") {
    const local = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    const profile = join(env.APPDATA ?? join(home, "AppData", "Roaming"), "Pen");
    const app = ["Pen", "Pencil"].map((name) => join(local, "Programs", name)).find((path) => exists(join(path, "Pen.exe")));
    if (app) return { app, mac: false, profile, logs: join(profile, "logs"), cache: join(local, "pen-updater") };
  }
  return undefined;
}

async function waitFor(check: () => Promise<boolean>, reason: string, timeout = 45_000) {
  const until = Date.now() + timeout;
  do {
    if (await check()) return;
    await delay(500);
  } while (Date.now() < until);
  throw new Error(reason);
}

async function launch(executable: string, args: string[]) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

export async function readyVersion(logs: string, since = 0) {
  const names = (await readdir(logs).catch(() => [])).filter((name) => /^main(?:\.\d+)?\.log$/.test(name));
  let version: string | undefined;
  for (const name of names) {
    const content = await readFile(join(logs, name), "utf8").catch(() => "");
    for (const line of content.split("\n")) {
      const match = /"time":"([^"]+)".*"msg":"\[desktop\] \[app\] ready - version: (\d+\.\d+\.\d+),/.exec(line);
      if (!match?.[1] || !(Date.parse(match[1]) >= since)) continue;
      since = Date.parse(match[1]);
      version = match[2];
    }
  }
  return version;
}

const closeMac = `
  ObjC.import("CoreGraphics");
  const windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0)));
  const documents = windows.filter(w => w.kCGWindowOwnerPID === pen.processIdentifier && w.kCGWindowLayer === 0 && w.kCGWindowBounds.Height > 60);
  if (documents.length !== 1) return 'blocked';
  return pen.terminate ? 'closing' : 'blocked';
`;

const closeWindows = `
  Add-Type -AssemblyName UIAutomationClient
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $process = Get-Process -Id $apps[0].ProcessId
  $filter = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $process.Id)
  $windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $filter)
  if ($windows.Count -eq 1 -and $process.CloseMainWindow()) { 'closing' } else { 'blocked' }
`;

const blocked = "Pen 未能安全退出。请保存所有文档、处理未保存的更改提示并关闭独立窗口，然后重试。";

export function systemPen(environment: Environment): PenDesktop {
  const location = penLocation(process.platform, environment);
  if (!location) throw new Error("未找到 Pen，请在这台机器上安装 Pen 后重试。");
  const { app, mac, cache, profile, logs } = location;
  const executable = mac ? join(app, "Contents", "MacOS", "Pen") : join(app, "Pen.exe");
  const suffix = assetSuffix(process.platform, process.arch);
  const tabsFile = join(profile, "desktop-tabs.json");
  let quitAt = 0;
  const installOnQuit = async () => {
    const config = join(profile, "config.json");
    if (!existsSync(config)) return false;
    const settings = z.object({ installOnAppQuit: z.boolean().optional() }).parse(JSON.parse(await readFile(config, "utf8")));
    return settings.installOnAppQuit === true;
  };
  const powershell = async (script: string, installer?: string) =>
    (await execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference = 'Stop'; " + script],
      { windowsHide: true, timeout: 15_000, env: { ...process.env, PEN_APP: executable, PEN_INSTALLER: installer } })).stdout.trim();
  const version = async (bundle = app) => stable.parse(mac
    ? (await execute("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", join(bundle, "Contents", "Info.plist")])).stdout.trim()
    : await powershell("(Get-Item -LiteralPath $env:PEN_APP).VersionInfo.ProductVersion"));
  const processAction = async (quit = false) => {
    if (mac) {
      const script = `ObjC.import('AppKit');
        const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('dev.pencil.desktop');
        function run() {
          if (Number(apps.count) === 0) return 'absent';
          const pen = apps.objectAtIndex(0);
          if (Number(apps.count) !== 1 || pen.bundleURL.path.js !== ${JSON.stringify(app)}) return 'other';
          ${quit ? closeMac : "return 'running';"}
        }`;
      return (await execute("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { timeout: 10_000 })).stdout.trim();
    }
    return powershell(`$apps = @(Get-CimInstance Win32_Process -Filter "Name='Pen.exe'" | Where-Object { $_.CommandLine -notmatch '--type=' })
      if (!$apps.Count) { 'absent' }
      elseif ($apps.Count -ne 1 -or $apps[0].ExecutablePath -ne $env:PEN_APP) { 'other' }
      else { ${quit ? closeWindows : "'running'"} }`);
  };
  const alive = async () => {
    const result = await processAction();
    if (result === "absent") return false;
    if (result !== "running") throw new Error("无法确认正在运行的 Pen 安装位置，请关闭其他 Pen 实例后重试。");
    return true;
  };
  const documents = async () => {
    if (!existsSync(tabsFile)) return [];
    const state = tabs.parse(JSON.parse((await readFile(tabsFile, "utf8")).replace(/^\uFEFF/, "")));
    return state.uris;
  };
  const start = async (expected: string, uris: string[]) => {
    if (await version() !== expected) throw new Error(`Pen ${expected} was not installed`);
    const since = quitAt || Date.now();
    if (!await alive()) {
      if (mac) await execute("/usr/bin/open", ["-a", app]);
      else await launch(executable, []);
    }
    await waitFor(async () => (await readyVersion(logs, since)) === expected && await alive(), `Pen ${expected} did not start`);
    await waitFor(async () => ((await stat(tabsFile).catch(() => undefined))?.mtimeMs ?? 0) >= since, "Pen did not restore the previous session");
    if (!uris.length) return;
    const restored = await documents();
    for (const uri of uris) {
      if (restored.includes(uri) || !uri.startsWith("file:")) continue;
      const file = fileURLToPath(uri);
      if (!file.endsWith(".pen") || !existsSync(file)) throw new Error("A previous Pen document is missing");
      if (mac) await execute("/usr/bin/open", ["-a", app, file]);
      else await launch(executable, [file]);
    }
    await waitFor(async () => {
      const opened = await documents();
      return uris.every((uri) => opened.includes(uri));
    }, "Pen could not reopen all documents");
  };
  const stage = async (release: PenRelease): Promise<PenInstall> => {
    const folder = await mkdtemp(join(dirname(app), ".pen-update-"));
    const backup = join(folder, "previous");
    const clean = () => rm(folder, { recursive: true, force: true });
    try {
      const file = await downloadPen(release, folder);
      const bundle = join(folder, "Pen.app");
      const native = await alive() && await installOnQuit();
      if (mac) {
        await execute("/usr/bin/ditto", ["-x", "-k", file, folder]);
        await execute("/usr/bin/codesign", ["--verify", "--deep", "--strict", '-R=anchor apple generic and identifier "dev.pencil.desktop" and certificate leaf[subject.OU] = "N438VX24T8"', bundle]);
        if (await version(bundle) !== release.version) throw new Error("Unexpected Pen bundle version");
        if (native) await execute("/usr/bin/ditto", [app, backup]);
      } else {
        if (release.cacheOnly) await powershell(`$sig = Get-AuthenticodeSignature -LiteralPath $env:PEN_INSTALLER
          $old = Get-AuthenticodeSignature -LiteralPath $env:PEN_APP
          if ($sig.Status -ne 'Valid' -or $old.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -ne $old.SignerCertificate.Subject) { throw 'Unverified Pen installer' }`, file);
        await cp(app, backup, { recursive: true });
      }
      return {
        apply: async () => {
          if (native) {
            await waitFor(async () => await version().catch(() => null) === release.version, "Pen did not finish its pending installation", 120_000);
            return;
          }
          if (await alive()) throw new Error(blocked);
          if (mac) {
            await rename(app, backup);
            await rename(bundle, app);
          } else {
            await execute(file, ["--updated", "/S"], { windowsHide: true });
          }
        },
        rollback: async () => {
          if (!existsSync(backup)) return;
          if (existsSync(app)) await rename(app, join(folder, "failed"));
          await rename(backup, app);
        },
        clean,
      };
    } catch (error) {
      await clean();
      throw error;
    }
  };
  return {
    version: () => version(),
    running: async () => await alive() ? (await readyVersion(logs) ?? await version()) : null,
    latest: () => latestPen(cache, suffix),
    stage,
    documents,
    quit: async () => {
      if (!existsSync(tabsFile)) throw new Error(blocked);
      quitAt = Date.now();
      if (await processAction(true) !== "closing") throw new Error(blocked);
      await waitFor(async () => !await alive(), blocked);
    },
    start,
  };
}
