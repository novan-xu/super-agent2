import { cardParameter, type PageRoute, type TopicScope, pagePath as protocolPath, pageRoute, remotePeerRoute } from "@super-agent2/protocol";
import { type PreviewPage, previewFromHash, previewHash } from "../live/file-preview.js";
import { appPath } from "./app-path.js";

export type Navigate = (route: PageRoute, replace?: boolean) => void;
export type TicketOrigin = "tickets" | "history" | "flows";

export interface Address {
  readonly route: PageRoute;
  readonly card?: string | undefined;
  readonly hash?: string | undefined;
  readonly preview?: PreviewPage | undefined;
}

export function conversationPage(conversation: string | null, scope?: TopicScope, entry?: string, stream?: true): Extract<PageRoute, { view: "code" | "daily" }> {
  const detail = { conversation, entry, ...(stream === true ? { stream } : {}) };
  return scope?.kind === "daily" ? { view: "daily", ...detail }
    : { view: "code", repository: scope?.kind === "repository" ? scope.repository : undefined, ...detail };
}

export function namedPage(route: PageRoute): PageRoute {
  if (route.view === "history") return { view: "settings", section: "history" };
  if (route.view === "workbench") return { view: "tickets" };
  if (route.view === "conversations") return conversationPage(route.conversation, route.scope, route.entry);
  if (route.view === "schedules" && !("proposal" in route)) return { view: "flows", filter: "triggers" };
  return route;
}

export function workspaceEntry(url: URL): "home" | "workbench" | undefined {
  const path = (remotePeerRoute(url.pathname)?.path ?? url.pathname).replace(/\/$/, "");
  return path === "" ? "home" : path === "/workbench" && !url.searchParams.has(cardParameter) ? "workbench" : undefined;
}

export function addressOf(url: URL): Address | undefined {
  const pathname = remotePeerRoute(url.pathname)?.path ?? url.pathname;
  const parsed = pageRoute(pathname, url.search);
  if (parsed === undefined) return undefined;
  const route = namedPage(parsed);
  const preview = previewFromHash(url);
  return { route, card: url.searchParams.get(cardParameter) || undefined, hash: preview === undefined ? url.hash || undefined : undefined,
    ...(preview === undefined ? {} : { preview }) };
}

export function addressPath({ route, card, hash, preview }: Address, prefix = true): string {
  const path = protocolPath(route);
  const query = card === undefined ? "" : (path.includes("?") ? "&" : "?") + cardParameter + "=" + encodeURIComponent(card);
  const result = path + query + (preview === undefined ? hash ?? "" : previewHash(preview));
  return prefix ? appPath(result) : result;
}

export function browserAddress(): Address {
  return addressOf(new URL(window.location.href)) ?? { route: { view: "home" } };
}
