import { cardParameter, type PageRoute, pagePath as protocolPath, pageRoute, remotePeerRoute } from "@super-agent2/protocol";
import { appPath } from "./app-path.js";

export type Navigate = (route: PageRoute, replace?: boolean) => void;
export type TicketOrigin = "workbench" | "history" | "schedules";

export interface Address {
  readonly route: PageRoute;
  readonly card?: string | undefined;
  readonly hash?: string | undefined;
}

export function addressOf(url: URL): Address | undefined {
  const pathname = remotePeerRoute(url.pathname)?.path ?? url.pathname;
  const parsed = pageRoute(pathname, url.search);
  if (parsed === undefined) return undefined;
  const route: PageRoute = parsed.view === "history" ? { view: "settings", section: "history" } : parsed;
  return { route, card: url.searchParams.get(cardParameter) || undefined, hash: url.hash || undefined };
}

export function addressPath({ route, card, hash }: Address, prefix = true): string {
  const path = protocolPath(route);
  const query = card === undefined ? "" : (path.includes("?") ? "&" : "?") + cardParameter + "=" + encodeURIComponent(card);
  const result = path + query + (hash ?? "");
  return prefix ? appPath(result) : result;
}

export function browserAddress(): Address {
  return addressOf(new URL(window.location.href)) ?? { route: { view: "home" } };
}
