import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { AppSystem, DesktopApp, DesktopAppRoute } from "./desktop-apps.js";

export const unnamedRelease = Symbol("unnamedRelease");

export const browserHelpers: readonly string[] = ["chrome-native-host.exe", "extension-host.exe"];

export const storeProducts: Readonly<Record<string, string>> = { "OpenAI.Codex_2p2nqsd0c76g0": "9PLM9XGG6VKS" };

const claudeFeed = (arch: string) => `https://api.anthropic.com/api/desktop/win32/${arch}/msix/latest`;
const claudeDownload = (arch: string, version: string) => `https://downloads.claude.ai/releases/win32/${arch}/${version}/Claude-`;
const claudeNeedsAdmin = "Windows needs administrator rights to update the system service in Claude's package (0x80073D28); open Claude on this machine so that its own updater runs";

const preamble = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
function Say($value) { [Console]::Out.Write(($value | ConvertTo-Json -Compress)) }
function Cause($record) { $e = $record.Exception; while ($e.InnerException) { $e = $e.InnerException }; ($e.Message -replace '\\s+', ' ').Trim() }
`;

export const helperFunction = `
function Stop-Helpers {
  $prefix = $env:SA2_FOLDER.TrimEnd('\\') + '\\'
  $running = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) })
  if ($running | Where-Object { $_.Name -notin ${browserHelpers.map((name) => `'${name}'`).join(", ")} }) { return }
  $running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
`;

export const packageScript = `${preamble}
$p = Get-AppxPackage -Name $env:SA2_NAME | Where-Object { $_.PackageFamilyName -eq $env:SA2_FAMILY } | Select-Object -First 1
if ($p) { Say @{ version = $p.Version.ToString(); publisher = $p.Publisher; signature = $p.SignatureKind.ToString(); architecture = $p.Architecture.ToString(); location = [string]$p.InstallLocation; status = $p.Status.ToString() } }
`;

export const storeScript = `${preamble}${helperFunction}
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallManager,Windows.ApplicationModel.Store.Preview.InstallControl,ContentType=WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1
  $manager = New-Object Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallManager
  $options = New-Object Windows.ApplicationModel.Store.Preview.InstallControl.AppUpdateOptions
  $options.AutomaticallyDownloadAndInstallUpdateIfFound = $env:SA2_MODE -eq 'install'
  $options.AllowForcedAppRestart = $false
  $search = $asTask.MakeGenericMethod([Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallItem]).Invoke($null, @($manager.SearchForUpdatesAsync($env:SA2_PRODUCT, '', '', '', $options)))
  if (-not $search.Wait(120000)) { throw 'The Microsoft Store did not answer' }
  $item = $search.Result
  if ($null -eq $item) { Say @{ state = 'none' }; return }
  if ($item.PackageFamilyName -ne $env:SA2_FAMILY) { throw "The Microsoft Store offered $($item.PackageFamilyName) instead" }
  if ($env:SA2_MODE -ne 'install') { Say @{ state = 'pending' }; return }
  $deadline = (Get-Date).AddSeconds([int]$env:SA2_SECONDS)
  $moved = Get-Date
  $restarted = $false
  while ($true) {
    Stop-Helpers
    $status = $item.GetCurrentStatus()
    $state = $status.InstallState.ToString()
    if ($state -eq 'Completed') { Say @{ state = 'completed' }; return }
    if ($state -in 'Error', 'Canceled', 'PausedLowBattery', 'PausedWiFiRecommended', 'PausedWiFiRequired') {
      Say @{ state = 'stopped'; reason = $state; code = $(if ($status.ErrorCode) { '0x{0:X8}' -f $status.ErrorCode.HResult } else { '' }) }; return
    }
    if ($state -notin 'Paused', 'ReadyToDownload', 'Pending') { $moved = Get-Date }
    elseif (-not $restarted -and $state -ne 'Pending' -and ((Get-Date) - $moved).TotalSeconds -ge 10) { $item.Restart(); $restarted = $true }
    elseif (((Get-Date) - $moved).TotalSeconds -ge 300) { Say @{ state = 'stopped'; reason = $state; code = '' }; return }
    if ((Get-Date) -gt $deadline) { Say @{ state = 'stopped'; reason = 'Timeout'; code = '' }; return }
    Start-Sleep -Seconds 3
  }
} catch {
  Say @{ state = 'error'; reason = (Cause $_) }
}
`;

export const inspectScript = `${preamble}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$signature = Get-AuthenticodeSignature -LiteralPath $env:SA2_FILE
$zip = [IO.Compression.ZipFile]::OpenRead($env:SA2_FILE)
try {
  $reader = New-Object IO.StreamReader($zip.GetEntry('AppxManifest.xml').Open())
  [xml]$manifest = $reader.ReadToEnd()
} finally { $zip.Dispose() }
$id = $manifest.Package.Identity
Say @{ signed = $signature.Status.ToString(); name = $id.Name; publisher = $id.Publisher; version = $id.Version; architecture = $id.ProcessorArchitecture }
`;

export const addScript = `${preamble}${helperFunction}
try {
  Stop-Helpers
  Add-AppxPackage -Path $env:SA2_FILE
  Say @{ state = 'completed' }
} catch {
  Say @{ state = 'error'; reason = (Cause $_) }
}
`;

const Installed = z.object({ version: z.string(), publisher: z.string(), signature: z.string(), architecture: z.string(), location: z.string(), status: z.string() });
const Outcome = z.object({ state: z.enum(["none", "pending", "completed", "stopped", "error"]), reason: z.string().optional(), code: z.string().optional() });
const Inspected = z.object({ signed: z.string(), name: z.string(), publisher: z.string(), version: z.string(), architecture: z.string() });
const Release = z.object({ version: z.string().regex(/^\d+(?:\.\d+){1,3}$/), url: z.string() });

export interface WindowsRouteTools {
  readonly system: AppSystem;
  powershell(script: string, env: Record<string, string>, timeout?: number): Promise<string>;
  download(url: string, path: string): Promise<void>;
  stillClosed(location: string): Promise<void>;
  newer(installed: string, latest: string): boolean;
  needsAdmin(reason: string): void;
}

function answer<T>(schema: z.ZodType<T>, output: string, problem: string): T {
  if (output.trim() === "") throw new Error(problem);
  return schema.parse(JSON.parse(output));
}

const readPackage = async (tools: WindowsRouteTools, app: DesktopApp) => answer(Installed, await tools.powershell(packageScript, {
  SA2_NAME: app.identity.slice(0, app.identity.lastIndexOf("_")), SA2_FAMILY: app.identity,
}), `${app.name} is no longer installed`);

async function verifyUpdated(tools: WindowsRouteTools, app: DesktopApp, before: z.infer<typeof Installed>, problem?: string) {
  const detected = app.version ?? before.version;
  let after = await readPackage(tools, app);
  for (let attempt = 0; attempt < 10 && !tools.newer(detected, after.version); attempt += 1) {
    await tools.system.wait(3000);
    after = await readPackage(tools, app);
  }
  if (!tools.newer(detected, after.version)) throw new Error(problem ?? `${app.name} is still version ${after.version} after the update`);
  if (after.publisher !== before.publisher || after.signature !== before.signature) throw new Error(`The new version of ${app.name} has a different publisher`);
  if (after.status !== "Ok") throw new Error(`Windows reports the new version of ${app.name} as ${after.status}`);
}

export function storeRoute(tools: WindowsRouteTools, app: DesktopApp, productId: string): DesktopAppRoute {
  const installSeconds = 25 * 60;
  const store = async (mode: "check" | "install", folder = app.location) => {
    const outcome = answer(Outcome, await tools.powershell(storeScript, {
      SA2_PRODUCT: productId, SA2_FAMILY: app.identity, SA2_MODE: mode, SA2_SECONDS: String(installSeconds), SA2_FOLDER: folder,
    }, (mode === "check" ? 3 * 60 : installSeconds + 5 * 60) * 1000), "The Microsoft Store did not answer");
    if (outcome.state === "error") throw new Error(`The Microsoft Store failed: ${outcome.reason ?? "unknown error"}`);
    if (outcome.state === "stopped") throw new Error(`The Microsoft Store stopped the update (${[outcome.reason, outcome.code].filter(Boolean).join(" ")})`);
    return outcome.state;
  };
  return {
    latest: async () => await store("check") === "none" ? app.version : unnamedRelease,
    install: async () => {
      const before = await readPackage(tools, app);
      await tools.stillClosed(before.location);
      const outcome = await store("install", before.location);
      await verifyUpdated(tools, app, before, outcome === "completed" ? undefined : "The Microsoft Store no longer offers an update");
    },
  };
}

export function claudeRoute(tools: WindowsRouteTools, app: DesktopApp): DesktopAppRoute {
  const arch = tools.system.arch;
  const release = async () => {
    const response = await tools.system.fetch(claudeFeed(arch), { redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Claude's release feed answered HTTP ${response.status}`);
    const parsed = Release.safeParse(await response.json());
    const prefix = parsed.success ? claudeDownload(arch, parsed.data.version) : "";
    if (!parsed.success || !parsed.data.url.startsWith(prefix) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})\.msix$/.test(parsed.data.url.slice(prefix.length))) {
      throw new Error("Claude's release feed did not name a package from downloads.claude.ai");
    }
    return parsed.data;
  };
  let found: z.infer<typeof Release> | undefined;
  return {
    latest: async () => {
      found = await release();
      return app.version === null || tools.newer(app.version, found.version) ? found.version : app.version;
    },
    install: async () => {
      const chosen = found ?? await release();
      const before = await readPackage(tools, app);
      if (!tools.newer(before.version, chosen.version)) return;
      await tools.stillClosed(before.location);
      const folder = await mkdtemp(join(tmpdir(), "sa2-update-"));
      try {
        const file = join(folder, "Claude.msix");
        await tools.download(chosen.url, file);
        const fresh = answer(Inspected, await tools.powershell(inspectScript, { SA2_FILE: file }, 5 * 60 * 1000), "The download cannot be read");
        if (fresh.signed !== "Valid") throw new Error(`The download's signature is not valid (${fresh.signed})`);
        if (fresh.name !== "Claude" || fresh.architecture.toLowerCase() !== before.architecture.toLowerCase()) throw new Error("The download is a different package");
        if (fresh.publisher !== before.publisher) throw new Error("The download is not signed by the installed app's publisher");
        if (!tools.newer(before.version, fresh.version)) throw new Error(`The download is version ${fresh.version}, not newer than ${before.version}`);
        await tools.stillClosed(before.location);
        const outcome = answer(Outcome, await tools.powershell(addScript, { SA2_FILE: file, SA2_FOLDER: before.location }, 20 * 60 * 1000), "Windows did not report the result of the installation");
        if (outcome.state !== "completed") {
          const reason = outcome.reason ?? "unknown error";
          if (reason.includes("0x80073D28")) {
            tools.needsAdmin(claudeNeedsAdmin);
            throw new Error(claudeNeedsAdmin);
          }
          throw new Error(`Windows did not install the package: ${reason}`);
        }
        await verifyUpdated(tools, app, before);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}
