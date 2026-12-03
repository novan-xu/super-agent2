import { chineseOf, type Conversation, type PageRoute, type Ticket, ticketProject } from "@super-agent2/protocol";
import { conversationPage, type Address } from "../parts/route.js";
import { activeTab, restoreAddress, type Workspace } from "./workspace.js";
import { scopeOfTopic, workbenchScope } from "./topic-scope.js";

export type Project = string | null | undefined;
const none = Symbol("none");
export type CanvasTicket = Pick<Ticket, "id" | "conversation" | "repository" | "project"> & Partial<Pick<Ticket, "code" | "title">>;

export function ticketTitle(ticket: Pick<CanvasTicket, "code" | "title">): string | undefined {
  return ticket.code === undefined || ticket.title === undefined ? undefined : `${ticket.code.toUpperCase()} ${chineseOf(ticket.title)}`;
}

export function projectOf(route: PageRoute): Project | typeof none {
  if (route.view === "daily") return null;
  if (route.view === "tickets" || route.view === "flows") return route.repository;
  if (route.view === "home") return undefined;
  if (route.view !== "code") return none;
  return route.repository;
}

export function sameProject(left: Project | typeof none, right: Project): boolean {
  return typeof left === "string" && typeof right === "string" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function projectRoute<T extends object>(route: T, project: Project): T & { readonly repository?: string | null } {
  return project === undefined ? route : { ...route, repository: project };
}

export function withProject(address: Address, project: Project): Address {
  const { route } = address;
  const current = projectOf(route);
  if (address.preview !== undefined || current === none || sameProject(current, project)) return address;
  if (route.view === "tickets") return { route: projectRoute({ view: "tickets" } as const, project) };
  if (route.view === "flows") return { route: projectRoute("filter" in route ? { view: "flows", filter: "triggers" } as const : { view: "flows" } as const, project) };
  return { route: conversationPage(null, workbenchScope(project)) };
}

export function followProject(workspace: Workspace, project: Project, except?: string): Workspace {
  const follow = (name: "conversation" | "tickets" | "flows") => {
    const tab = workspace[name];
    if (name === except) return tab;
    const address = name === "conversation" && tab.address.route.view === "transfer" && except !== undefined
      ? { route: conversationPage(null, workbenchScope(project)) } : withProject(tab.address, project);
    return address === tab.address ? tab : { ...tab, address };
  };
  return { ...workspace, conversation: follow("conversation"), tickets: follow("tickets"), flows: follow("flows"), repository: project };
}

export function syncFromPane(workspace: Workspace, source: number): Workspace {
  const tab = activeTab(workspace, source);
  if (!tab || tab.address.preview) return workspace;
  const project = projectOf(tab.address.route);
  return project === none ? workspace : followProject(workspace, project, tab.id);
}

export function showPage(workspace: Workspace, requested: Address): Workspace {
  const view = requested.route.view;
  const address = view === "tickets" || view === "todos" || view === "flows" ? workspace[view].address : requested;
  return restoreAddress(workspace, address);
}

export function openCanvasTicket(workspace: Workspace, source: number, board: string, ticket: CanvasTicket, topics: readonly Conversation[], detail: boolean): Workspace {
  if (source !== 1 || board !== "tickets" || workspace.preset !== "tickets") return workspace;
  let next = workspace;
  if (ticket.conversation !== null) {
    const topic = topics.find(({ id }) => id === ticket.conversation);
    const scope = topic === undefined ? workbenchScope(ticketProject(ticket)) : scopeOfTopic(topic);
    next = followProject(workspace, scope.kind === "repository" ? scope.repository : scope.kind === "daily" ? null : undefined);
    next = { ...next, conversation: { id: "conversation", address: { route: conversationPage(ticket.conversation, scope) } } };
  }
  next = { ...next, tickets: { ...next.tickets, selectedTicket: ticket.id } };
  return detail ? { ...next, ticket: { address: { route: { view: "ticket", ticket: ticket.id } }, origin: "tickets" } } : next;
}
