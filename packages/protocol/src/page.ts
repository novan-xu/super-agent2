import { ConversationId, MessageId, type TopicScope } from "./conversations.js";
import { ProjectName } from "./repositories.js";
import { FlowId } from "./flows.js";
import { ScheduleId } from "./schedules.js";
import { SettingsDetail, SettingsSection } from "./settings.js";
import { TodoId, type TodoView } from "./todos.js";

export const pageViews = ["tickets", "code", "daily", "transfer", "workbench", "conversations", "history", "todos", "flows", "schedules", "remote", "settings", "more"] as const;
export type PageView = (typeof pageViews)[number];

export type PageRoute =
  | { readonly view: "home" }
  | { readonly view: "conversations"; readonly conversation: string | null; readonly scope?: TopicScope | undefined; readonly entry?: string | undefined }
  | { readonly view: "code"; readonly conversation: string | null; readonly repository?: string | undefined; readonly entry?: string | undefined; readonly stream?: true | undefined }
  | { readonly view: "daily"; readonly conversation: string | null; readonly entry?: string | undefined; readonly stream?: true | undefined }
  | { readonly view: "tickets"; readonly repository?: string | null | undefined }
  | { readonly view: "ticket"; readonly ticket: number }
  | { readonly view: "settings"; readonly section: SettingsSection; readonly detail?: string | undefined }
  | { readonly view: "schedules"; readonly proposal: string }
  | { readonly view: "flows"; readonly flow: string; readonly repository?: string | null | undefined }
  | { readonly view: "flows"; readonly filter: "triggers"; readonly repository?: string | null | undefined }
  | { readonly view: "flows"; readonly repository?: string | null | undefined }
  | { readonly view: "todos"; readonly selection: TodoView }
  | { readonly view: "todos"; readonly todo: string }
  | { readonly view: Exclude<PageView, "conversations" | "code" | "daily" | "tickets" | "flows"> };

export const pageAssetsPath = "/assets/";

export const pageIconsPath = "/icons/";

export const serviceWorkerPath = "/sw.js";

export const themeScriptPath = "/theme.js";

export const manifestPath = "/manifest.webmanifest";

export const cardParameter = "card";

export const ticketsPathSegment = "tickets";

export function ticketAddress(ticket: number): string {
  return `/${ticketsPathSegment}/${ticket}`;
}

export function cardAddress(key: string): string {
  return `/workbench?${cardParameter}=${encodeURIComponent(key)}`;
}

function isView(value: string): value is PageView {
  return (pageViews as readonly string[]).includes(value);
}

export function pageRoute(path: string, search = ""): PageRoute | undefined {
  const trimmed = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  if (trimmed === "/") {
    return { view: "home" };
  }
  if (trimmed === "/transfer") {
    return { view: "transfer" };
  }
  if (trimmed === "/memory") {
    return { view: "settings", section: "memory" };
  }
  const parts = trimmed.split("/").slice(1);
  const [view, conversation, ...rest] = parts;
  if (view === undefined || !isView(view) || rest.length > 0) {
    return undefined;
  }
  if (view === ticketsPathSegment) {
    if (conversation !== undefined) {
      return /^[1-9][0-9]{0,15}$/.test(conversation) ? { view: "ticket", ticket: Number(conversation) } : undefined;
    }
    const params = new URLSearchParams(search);
    const repository = ProjectName.safeParse(params.get("repository"));
    return { view: "tickets", ...(repository.success ? { repository: repository.data } : params.get("scope") === "daily" ? { repository: null } : {}) };
  }
  if (view === "conversations" || view === "code" || view === "daily") {
    if (conversation !== undefined && !ConversationId.safeParse(conversation).success) {
      return undefined;
    }
    const params = new URLSearchParams(search);
    const repository = ProjectName.safeParse(params.get("repository"));
    const entry = MessageId.safeParse(params.get("entry"));
    const focused = conversation !== undefined && entry.success ? { entry: entry.data } : {};
    const stream = conversation === undefined && params.get("stream") === "1" ? { stream: true as const } : {};
    if (view === "daily") return { view, conversation: conversation ?? null, ...focused, ...stream };
    if (view === "code") return { view, conversation: conversation ?? null, ...(repository.success ? { repository: repository.data } : {}), ...focused, ...stream };
    if (conversation === undefined && params.get("scope") === "transfer") return { view: "transfer" };
    const scope: TopicScope | undefined = repository.success ? { kind: "repository", repository: repository.data }
      : params.get("scope") === "code" ? { kind: "code" } : params.get("scope") === "daily" ? { kind: "daily" } : undefined;
    return { view, conversation: conversation ?? null, ...(scope === undefined ? {} : { scope }), ...focused };
  }
  if (view === "settings" && conversation !== undefined) {
    const section = SettingsSection.safeParse(conversation);
    if (!section.success) return undefined;
    const detail = SettingsDetail.safeParse(new URLSearchParams(search).get("detail"));
    return detail.success ? { view, section: section.data, detail: detail.data } : { view, section: section.data };
  }
  if (view === "schedules") {
    if (conversation !== undefined) return undefined;
    const proposal = ScheduleId.safeParse(new URLSearchParams(search).get("proposal"));
    return { view, ...(proposal.success ? { proposal: proposal.data } : {}) };
  }
  if (view === "flows") {
    if (conversation !== undefined) return undefined;
    const params = new URLSearchParams(search);
    const flow = FlowId.safeParse(params.get("flow"));
    const repository = ProjectName.safeParse(params.get("repository"));
    const project = repository.success ? { repository: repository.data } : params.get("scope") === "daily" ? { repository: null } : {};
    if (flow.success) return { view, flow: flow.data, ...project };
    return params.get("filter") === "triggers" ? { view, filter: "triggers", ...project } : { view, ...project };
  }
  if (view === "todos") {
    if (conversation !== undefined) return undefined;
    const params = new URLSearchParams(search);
    const todo = TodoId.safeParse(params.get("todo"));
    if (todo.success) return { view, todo: todo.data };
    const list = TodoId.safeParse(params.get("list"));
    const section = params.get("view");
    if (list.success) return { view, selection: { list: list.data } };
    if (section === "planned" || section === "inbox" || section === "completed") return { view, selection: section };
  }
  return conversation === undefined ? { view } : undefined;
}

export function pagePath(route: PageRoute): string {
  switch (route.view) {
    case "home":
      return "/";
    case "tickets":
      return route.repository === null ? "/tickets?scope=daily"
        : route.repository === undefined ? "/tickets" : `/tickets?${new URLSearchParams({ repository: route.repository })}`;
    case "code":
    case "daily": {
      const path = route.conversation === null ? `/${route.view}` : `/${route.view}/${route.conversation}`;
      const params = new URLSearchParams();
      if (route.view === "code" && route.repository !== undefined) params.set("repository", route.repository);
      if (route.entry !== undefined && route.conversation !== null) params.set("entry", route.entry);
      if (route.stream === true && route.conversation === null) params.set("stream", "1");
      return params.size === 0 ? path : `${path}?${params}`;
    }
    case "conversations": {
      const path = route.conversation === null ? "/conversations" : `/conversations/${route.conversation}`;
      const scope = route.scope;
      const params = new URLSearchParams();
      if (scope?.kind === "repository") {
        params.set("repository", scope.repository);
      } else if (scope !== undefined) {
        params.set("scope", scope.kind);
      }
      if (route.entry !== undefined && route.conversation !== null) params.set("entry", route.entry);
      return params.size === 0 ? path : `${path}?${params}`;
    }
    case "ticket":
      return ticketAddress(route.ticket);
    case "settings":
      if (!("section" in route)) return "/settings";
      return route.detail === undefined ? `/settings/${route.section}` : `/settings/${route.section}?${new URLSearchParams({ detail: route.detail })}`;
    case "schedules":
      return "proposal" in route ? `/schedules?proposal=${encodeURIComponent(route.proposal)}` : "/schedules";
    case "flows": {
      const params = new URLSearchParams();
      if ("flow" in route) params.set("flow", route.flow);
      else if ("filter" in route) params.set("filter", "triggers");
      if (route.repository === null) params.set("scope", "daily");
      else if (route.repository !== undefined) params.set("repository", route.repository);
      return params.size === 0 ? "/flows" : `/flows?${params}`;
    }
    case "todos":
      if ("todo" in route) return `/todos?todo=${encodeURIComponent(route.todo)}`;
      if (!("selection" in route) || route.selection === "today") return "/todos";
      return typeof route.selection === "string" ? `/todos?view=${route.selection}` : `/todos?list=${encodeURIComponent(route.selection.list)}`;
    default:
      return `/${route.view}`;
  }
}
