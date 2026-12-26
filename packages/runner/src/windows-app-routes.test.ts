import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { type AppSystem, createDesktopApps, type DesktopApps, unnamedRelease } from "./desktop-apps.js";
import { addScript, inspectScript, packageScript, storeScript } from "./windows-app-routes.js";

const store = "C:\\Program Files\\WindowsApps";
const anthropic = 'CN="Anthropic, PBC", O="Anthropic, PBC", C=US';
const openAi = "CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B";
const package64 = `https://downloads.claude.ai/releases/win32/x64/19.60000.0/Claude-${"a1".repeat(20)}.msix`;

interface Scenario {
  open: string[];
  feed: unknown;
  download: Response;
  inspected: Record<string, string>;
  add: { state: string; reason?: string };
  store: Record<"check" | "install", { state: string; reason?: string; code?: string }>;
  update(name: string): void;
  onDownload(): void;
}

function machine(change: Partial<Scenario> = {}) {
  const packages: Record<string, { version: string; publisher: string; signature: string; architecture: string; location: string; status: string }> = {
    Claude: { version: "19.56994.1.0", publisher: anthropic, signature: "Developer", architecture: "X64", location: `${store}\\Claude_19.56994.1.0_x64__pzs8sxrjxfjjc`, status: "Ok" },
    "OpenAI.Codex": { version: "26.1218.5643.0", publisher: openAi, signature: "Store", architecture: "X64", location: `${store}\\OpenAI.Codex_26.1218.5643.0_x64__2p2nqsd0c76g0`, status: "Ok" },
  };
  const families: Record<string, string> = { Claude: "Claude_pzs8sxrjxfjjc", "OpenAI.Codex": "OpenAI.Codex_2p2nqsd0c76g0" };
  const calls: string[] = [];
  const files: string[] = [];
  const launched: string[] = [];
  const scenario: Scenario = {
    open: [],
    feed: { version: "19.60000.0", url: package64 },
    download: new Response("package"),
    inspected: { signed: "Valid", name: "Claude", publisher: anthropic, version: "19.60000.0.0", architecture: "x64" },
    add: { state: "completed" },
    store: { check: { state: "pending" }, install: { state: "completed" } },
    update: (name) => {
      packages[name]!.version = name === "Claude" ? "19.60000.0.0" : "26.1221.1.0";
    },
    onDownload: () => undefined,
    ...change,
  };
  const system: AppSystem = {
    platform: "win32", arch: "x64", home: "C:\\Users\\owner", environment: {},
    run: async (file, args, options = {}) => {
      expect(file).toBe("powershell.exe");
      const script = args.at(-1)!;
      const env = options.env ?? {};
      if (script === packageScript) return JSON.stringify(packages[env.SA2_NAME!]);
      if (script === storeScript) {
        const mode = env.SA2_MODE as "check" | "install";
        calls.push(`store ${mode} ${env.SA2_PRODUCT}`);
        const outcome = scenario.store[mode];
        if (mode === "install" && outcome.state === "completed") scenario.update("OpenAI.Codex");
        return JSON.stringify(outcome);
      }
      if (script === inspectScript) {
        files.push(env.SA2_FILE!);
        return JSON.stringify(scenario.inspected);
      }
      if (script === addScript) {
        calls.push("add");
        if (scenario.add.state === "completed") scenario.update("Claude");
        return JSON.stringify(scenario.add);
      }
      if (script.includes("$appx = Get-AppxPackage")) {
        return JSON.stringify({
          appx: Object.entries(packages).map(([name, entry]) => ({ name, family: families[name], version: entry.version, signature: entry.signature, location: entry.location, appId: name === "Claude" ? "Claude" : "App" })),
          processes: scenario.open,
        });
      }
      return JSON.stringify(scenario.open);
    },
    launch: async (file, args) => { launched.push([file, ...args].join(" ")); },
    exists: existsSync,
    fetch: (async (url: string | URL | Request) => {
      if (String(url).endsWith("/msix/latest")) return Response.json(scenario.feed);
      calls.push(`download ${String(url)}`);
      scenario.onDownload();
      return scenario.download;
    }) as typeof fetch,
    wait: async () => undefined,
  };
  const apps = createDesktopApps(system)!;
  return { apps, calls, files, launched, packages, scenario };
}

const find = async (apps: DesktopApps, name: string) => (await apps.detect()).find((app) => app.name === name)!;

describe("ChatGPT from the Microsoft Store", () => {
  it("asks the Store for this one package and reports a newer version it does not name", async () => {
    const { apps, calls, scenario } = machine();
    const app = await find(apps, "ChatGPT");
    expect(app).toMatchObject({ route: "Microsoft Store", source: { kind: "store", productId: "9PLM9XGG6VKS" } });
    expect(app.unsupported).toBeUndefined();
    expect(await apps.route(app)!.latest()).toBe(unnamedRelease);
    scenario.store.check = { state: "none" };
    expect(await apps.route(app)!.latest()).toBe("26.1218.5643.0");
    expect(calls).toEqual(["store check 9PLM9XGG6VKS", "store check 9PLM9XGG6VKS"]);
  });

  it("accepts an update only when the version increased and the publisher stayed", async () => {
    const good = machine();
    await good.apps.route(await find(good.apps, "ChatGPT"))!.install();
    expect(good.packages["OpenAI.Codex"]!.version).toBe("26.1221.1.0");

    const unchanged = machine({ update: () => undefined });
    await expect(unchanged.apps.route(await find(unchanged.apps, "ChatGPT"))!.install()).rejects.toThrow("still version 26.1218.5643.0");

    const other = machine();
    other.scenario.update = (name) => { Object.assign(other.packages[name]!, { version: "26.1221.1.0", publisher: "CN=someone else" }); };
    await expect(other.apps.route(await find(other.apps, "ChatGPT"))!.install()).rejects.toThrow("different publisher");
  });

  it.each([
    [{ state: "error", reason: "0x803F8001" }, "The Microsoft Store failed: 0x803F8001"],
    [{ state: "stopped", reason: "Error", code: "0x80073D02" }, "stopped the update (Error 0x80073D02)"],
    [{ state: "none" }, "no longer offers"],
  ])("keeps the installed version when the Store answers %o", async (install, message) => {
    const { apps, packages } = machine({ store: { check: { state: "pending" }, install } });
    await expect(apps.route(await find(apps, "ChatGPT"))!.install()).rejects.toThrow(message);
    expect(packages["OpenAI.Codex"]!.version).toBe("26.1218.5643.0");
  });

  it("counts an update Windows applied as the app closed, whether or not the Store still offers it", async () => {
    const { apps, packages, scenario } = machine({ store: { check: { state: "pending" }, install: { state: "none" } } });
    const app = await find(apps, "ChatGPT");
    scenario.update("OpenAI.Codex");
    await apps.route(app)!.install();
    expect(packages["OpenAI.Codex"]!.version).toBe("26.1221.1.0");
  });

  it("does not start the Store when the app was opened again", async () => {
    const { apps, calls, packages, scenario } = machine();
    const app = await find(apps, "ChatGPT");
    scenario.open = [`${packages["OpenAI.Codex"]!.location}\\app\\ChatGPT.exe`];
    await expect(apps.route(app)!.install()).rejects.toThrow("opened again");
    expect(calls).toEqual([]);
  });

  it("does not count the browser's helper as the app being open", async () => {
    const { apps, scenario, packages } = machine();
    const root = packages["OpenAI.Codex"]!.location;
    scenario.open = [`${root}\\app\\resources\\plugins\\openai-bundled\\plugins\\chrome\\extension-host\\windows\\x64\\extension-host.exe`];
    scenario.open.push(`${packages.Claude!.location}\\app\\resources\\chrome-native-host.exe`);
    expect((await apps.detect()).map((app) => app.open)).toEqual([false, false]);
    await apps.route(await find(apps, "ChatGPT"))!.install();
    scenario.open.push(`${packages.Claude!.location}\\app\\claude.exe`);
    expect((await find(apps, "Claude")).open).toBe(true);
  });

  it("reopens a packaged app by its application ID, which survives an update", async () => {
    const { apps, launched } = machine();
    await apps.start(await find(apps, "ChatGPT"));
    expect(launched).toEqual(["explorer.exe shell:AppsFolder\\OpenAI.Codex_2p2nqsd0c76g0!App"]);
  });
});

describe("Claude from its own release feed", () => {
  it("downloads, verifies and adds the newer package, then removes the download", async () => {
    const { apps, calls, files, packages } = machine();
    const app = await find(apps, "Claude");
    expect(app).toMatchObject({ route: "Claude release feed (MSIX)", source: { kind: "claude-msix" } });
    const route = apps.route(app)!;
    expect(await route.latest()).toBe("19.60000.0");
    await route.install();
    expect(calls).toEqual([`download ${package64}`, "add"]);
    expect(packages.Claude!.version).toBe("19.60000.0.0");
    expect(existsSync(dirname(files[0]!))).toBe(false);
  });

  it("names the installed version when the feed offers nothing newer, however it is written", async () => {
    const { apps } = machine({ feed: { version: "19.56994.1", url: package64.replace("19.60000.0/", "19.56994.1/") } });
    expect(await apps.route(await find(apps, "Claude"))!.latest()).toBe("19.56994.1.0");
  });

  it.each([
    { version: "19.60000.0", url: "https://example.com/Claude.msix" },
    { version: "19.60000.0", url: package64.replace("19.60000.0/", "19.1.0/") },
    { version: "19.60000.0", url: package64.replace(".msix", ".exe") },
    { version: "latest", url: package64 },
  ])("refuses a feed that does not name its own package: %o", async (feed) => {
    const { apps, calls } = machine({ feed });
    await expect(apps.route(await find(apps, "Claude"))!.latest()).rejects.toThrow("did not name a package");
    expect(calls).toEqual([]);
  });

  it.each([
    [{ signed: "HashMismatch" }, "signature is not valid"],
    [{ name: "Other" }, "different package"],
    [{ architecture: "arm64" }, "different package"],
    [{ publisher: "CN=someone else" }, "not signed by the installed app's publisher"],
    [{ version: "19.56994.1.0" }, "not newer"],
  ])("never installs a download with %o", async (change, message) => {
    const { apps, calls, files, packages, scenario } = machine();
    Object.assign(scenario.inspected, change);
    await expect(apps.route(await find(apps, "Claude"))!.install()).rejects.toThrow(message);
    expect(calls).not.toContain("add");
    expect(packages.Claude!.version).toBe("19.56994.1.0");
    expect(existsSync(dirname(files[0]!))).toBe(false);
  });

  it("downloads nothing when Windows applied the update as the app closed", async () => {
    const { apps, calls, scenario } = machine();
    const app = await find(apps, "Claude");
    const route = apps.route(app)!;
    await route.latest();
    scenario.update("Claude");
    await route.install();
    expect(calls).toEqual([]);
  });

  it("keeps the installed app when the download fails or the app is opened while downloading", async () => {
    const failed = machine({ download: new Response("gone", { status: 404 }) });
    await expect(failed.apps.route(await find(failed.apps, "Claude"))!.install()).rejects.toThrow("HTTP 404");
    expect(failed.calls).not.toContain("add");

    const reopened = machine();
    reopened.scenario.onDownload = () => { reopened.scenario.open = [`${reopened.packages.Claude!.location}\\app\\claude.exe`]; };
    await expect(reopened.apps.route(await find(reopened.apps, "Claude"))!.install()).rejects.toThrow("opened again");
    expect(reopened.calls).not.toContain("add");
  });

  it("reports why Windows refused the package", async () => {
    const { apps, packages } = machine({ add: { state: "error", reason: "Deployment failed with HRESULT: 0x80073CF3" } });
    await expect(apps.route(await find(apps, "Claude"))!.install()).rejects.toThrow("0x80073CF3");
    expect(packages.Claude!.version).toBe("19.56994.1.0");
    expect((await find(apps, "Claude")).unsupported).toBeUndefined();
  });

  it("stays unsupported for this version once Windows asks for administrator rights", async () => {
    const { apps, packages } = machine({ add: { state: "error", reason: "Deployment failed with HRESULT: 0x80073D28" } });
    await expect(apps.route(await find(apps, "Claude"))!.install()).rejects.toThrow("administrator rights");
    const refused = await find(apps, "Claude");
    expect(refused.unsupported?.reason).toContain("administrator rights");
    expect(apps.route(refused)).toBeUndefined();
    packages.Claude!.version = "19.60000.0.0";
    expect((await find(apps, "Claude")).unsupported).toBeUndefined();
  });
});
