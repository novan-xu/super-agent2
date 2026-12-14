import { join, resolve, sep } from "node:path";

export type Desktop = "darwin" | "win32";
export interface Target {
  name: string;
  tools?: RegExp;
  roots: string[];
  select?: "profiles" | "playwright" | "clones" | "sessions" | "temporary" | "tickets";
  command?: "uv" | "pnpm";
  days?: number;
}

export function cleanupTargets(platform: Desktop, home: string, temp: string, darwinUser?: string, projects?: string): Target[] {
  const mac = platform === "darwin";
  const paths = (...names: string[]) => names.map((name) => join(home, name));
  const caches = mac ? "Library/Caches" : "AppData/Local";
  const cache = (...names: string[]) => paths(...names.map((name) => join(caches, name)));
  const npm = mac ? [".npm"] : ["AppData/Local/npm-cache", "AppData/Roaming/npm-cache"];
  const protectedRoot = (path: string) => {
    const target = resolve(path).toLowerCase();
    return ["Services", "Applications"].some((folder) => {
      const root = join(home, folder).toLowerCase();
      return target === root || target.startsWith(root + sep);
    });
  };
  const chrome = /\b(?:chrome|chromium|google chrome)\b/i;
  const targets: Target[] = [
    { name: "npm", tools: /\b(?:npm|npx|node-gyp)\b/i, roots: npm.flatMap((folder) => paths(`${folder}/_cacache`, `${folder}/_npx`)) },
    { name: "pnpm", tools: /\bpnpm\b/i, roots: mac ? paths("Library/pnpm/store") : cache("pnpm/store"), command: "pnpm" },
    { name: "Bun", tools: /\bbunx?\b/i, roots: paths(".bun/install/cache") },
    { name: "uv", tools: /\buvx?\b/i, roots: mac ? paths(".cache/uv") : cache("uv/cache"), command: "uv" },
    { name: "pip", tools: /\b(?:pip|python)[\d.]*\b/i, roots: cache(mac ? "pip" : "pip/Cache") },
    { name: "Go", tools: /\b(?:go|gopls|compile)\b/i, roots: cache("go-build") },
    { name: "Cargo", tools: /\b(?:cargo|rustc|rust-analyzer)\b/i, roots: paths(".cargo/registry/cache", ".cargo/registry/src") },
    { name: "NuGet", tools: /\b(?:nuget|dotnet|msbuild|devenv)\b/i, roots: paths(".nuget/packages", mac ? ".local/share/NuGet/http-cache" : "AppData/Local/NuGet/v3-cache") },
    { name: "Gradle", tools: /gradle/i, roots: paths(".gradle/caches") },
    { name: "Electron", tools: /\belectron\b/i, roots: mac ? cache("electron", "electron-builder") : cache("electron/Cache", "electron-builder/Cache") },
    { name: "Playwright", tools: /playwright|headless[_ -]shell/i, roots: cache("ms-playwright"), select: "playwright", days: 14 },
    { name: "Chrome", tools: chrome, roots: cache(mac ? "Google/Chrome" : "Google/Chrome/User Data"), select: "profiles" },
    { name: "Codex", tools: /\bcodex\b/i, roots: paths(".codex/sessions", ".codex/archived_sessions"), select: "sessions", days: 30 },
    { name: "Temp", roots: protectedRoot(temp) ? [] : [temp], select: "temporary", days: 7 },
    { name: "_agent", tools: /\bgit\b/i, roots: projects && !protectedRoot(projects) ? [join(projects, "_agent")] : [], select: "tickets" },
  ];
  if (mac) {
    targets.push(
      { name: "Homebrew", tools: /\bbrew(?:\.rb)?\b/i, roots: cache("Homebrew/downloads") },
      { name: "Lark", tools: /\b(?:lark|larkinternational|feishu)\b/i, roots: ["update.noindex", "update_downloading"].map((part) => join(home, "Library/Application Support/LarkInternational/update", part)) },
      { name: "code_sign_clone", roots: darwinUser ? ["com.google.Chrome", "org.chromium.Chromium"].map((id) => join(darwinUser, "X", `${id}.code_sign_clone`)) : [], select: "clones" },
    );
  } else {
    targets.push({ name: "Edge", tools: /\b(?:msedge|edge)\b/i, roots: cache("Microsoft/Edge/User Data"), select: "profiles" });
  }
  return targets;
}

export function temporaryEntry(name: string, windows: boolean, file: boolean): boolean {
  if (file) return /^super-agent2-(?:balance|dsh)-[\da-f-]{36}\.yml$/i.test(name) || (windows && /\.tmp$/i.test(name));
  return /^(?:super-agent2-(?:check|project)|sa2-(?:program|self-update)|superagent2-(?:claude|agy)-mcp)-[a-z0-9]{6}$/i.test(name)
    || /^super-agent2-paths-\d+-\d+-[a-z0-9]+$/.test(name);
}
