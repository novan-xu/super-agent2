export const pageViews = ["tickets", "code", "daily", "transfer", "workbench", "conversations", "history", "todos", "flows", "schedules", "remote", "settings", "more"] as const;
export type PageView = (typeof pageViews)[number];

export const pageAssetsPath = "/assets/";

export const pageIconsPath = "/icons/";

export const serviceWorkerPath = "/sw.js";

export const themeScriptPath = "/theme.js";

export const manifestPath = "/manifest.webmanifest";

export const remotePath = "/remote";

const viewsWithDetail: readonly string[] = ["tickets", "code", "daily", "conversations", "settings"];

export function isPagePath(path: string): boolean {
  const trimmed = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  if (trimmed === "/" || trimmed === "/memory") return true;
  const [view, detail, ...rest] = trimmed.split("/").slice(1);
  return view !== undefined && rest.length === 0 && (pageViews as readonly string[]).includes(view) && (detail === undefined || viewsWithDetail.includes(view));
}

export const pageBuildName = "page-build";

export function pageBuild(html: string): string | undefined {
  return new RegExp(`<meta name="${pageBuildName}" content="([a-f0-9]{16,64})">`).exec(html)?.[1];
}
