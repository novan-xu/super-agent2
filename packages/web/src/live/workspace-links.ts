import { chineseOf, type Conversation, type PageRoute, type Ticket, ticketProject, topicInScope } from "@super-agent2/protocol";
import { conversationPage, type Address } from "../parts/route.js";
import { activeTab, editTab, findTab, locateTab, moveTab, openTab, selectTab, withPane, type Workspace } from "./workspace.js";
import { scopeOfTopic, workbenchScope } from "./topic-scope.js";

export type Project = string | null | undefined;
const none = Symbol("none");
export type CanvasTicket = Pick<Ticket, "id" | "conversation" | "repository" | "project"> & Partial<Pick<Ticket, "code" | "title">>;

export function ticketTitle(ticket: Pick<CanvasTicket, "code" | "title">): string | undefined {
  return ticket.code === undefined || ticket.title === undefined ? undefined : `${ticket.code.toUpperCase()} ${chineseOf(ticket.title)}`;
}

function conversationRoute(route: PageRoute): boolean {
  return route.view === "home" || route.view === "code" || route.view === "daily";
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

function byDistance(workspace: Workspace, source: number): number[] {
  return workspace.panes.map((_, index) => index).filter((index) => index !== source)
    .sort((a, b) => Math.abs(a - source) - Math.abs(b - source) || b - a);
}

export function followProject(workspace: Workspace, project: Project, except?: string): Workspace {
  let changed = !sameProject(workspace.repository, project);
  const panes = workspace.panes.map((pane) => {
    if (!pane.linked) return pane;
    const tabs = pane.tabs.map((tab) => {
      if (tab.id === except) return tab;
      const address = withProject(tab.address, project);
      if (address === tab.address) return tab;
      changed = true;
      return { ...tab, address };
    });
    return { ...pane, tabs };
  });
  if (!changed) return workspace;
  const { repository: _previous, ...rest } = workspace;
  return { ...rest, panes, ...(project === undefined ? {} : { repository: project }) };
}

export function syncFromPane(workspace: Workspace, source: number): Workspace {
  const tab = activeTab(workspace, source);
  if (!workspace.panes[source]?.linked || tab === undefined || tab.address.preview !== undefined) return workspace;
  const project = projectOf(tab.address.route);
  return project === none ? workspace : followProject(workspace, project, tab.id);
}

export function togglePaneLink(workspace: Workspace, index: number): Workspace {
  const pane = workspace.panes[index];
  if (pane === undefined) return workspace;
  const next = withPane(workspace, index, { ...pane, linked: !pane.linked });
  return pane.linked ? next : syncFromPane(next, index);
}

function shownAddress(current: Address | undefined, requested: Address, linked: boolean, selection: Project): Address {
  const { route } = requested;
  if (route.view === "daily" || route.view === "code" || route.view === "home") {
    const wanted = route.view === "daily" ? "daily" : "code";
    if (current !== undefined && current.preview === undefined && (current.route.view === wanted || wanted === "code" && current.route.view === "home")) return current;
    if (wanted === "daily") return { route: { view: "daily", conversation: null } };
    return { route: conversationPage(null, workbenchScope(linked && typeof selection === "string" ? selection : undefined)) };
  }
  const base = current ?? requested;
  return linked ? withProject(base, selection) : base;
}

export function showPage(workspace: Workspace, requested: Address, move = false): Workspace {
  const base: Workspace = { ...workspace, outside: undefined, ticket: undefined };
  const found = findTab(base, requested);
  const shown = found === undefined ? -1 : base.panes.findIndex((pane) => pane.active === found.id);
  const target = shown >= 0 && !move ? shown : Math.max(0, Math.min(base.focused, base.panes.length - 1));
  let next = found === undefined ? openTab(base, requested, false) : base;
  const tab = found ?? findTab(next, requested);
  if (tab === undefined) return base;
  next = locateTab(next, tab.id) === target ? selectTab(next, target, tab.id) : moveTab(next, tab.id, target);
  const pane = next.panes[target]!;
  const address = shownAddress(found?.address, requested, pane.linked, workspace.repository);
  if (address !== tab.address) next = editTab(next, tab.id, (old) => ({ ...old, address, selectedTicket: undefined }));
  return syncFromPane(next, target);
}

export function openCanvasTicket(workspace: Workspace, source: number, board: string, ticket: CanvasTicket, topics: readonly Conversation[], detail: boolean): Workspace {
  const boardTab = activeTab(workspace, source);
  if (boardTab?.id !== board || boardTab.address.preview !== undefined || boardTab.address.route.view !== "tickets") return workspace;
  let next = editTab(workspace, board, (tab) => ({ ...tab, selectedTicket: ticket.id }));
  const conversation = workspace.panes[source]?.linked && ticket.conversation !== null
    ? byDistance(workspace, source).find((index) => {
      const tab = activeTab(workspace, index);
      return workspace.panes[index]?.linked && tab !== undefined && tab.address.preview === undefined && conversationRoute(tab.address.route);
    })
    : undefined;
  if (conversation !== undefined && ticket.conversation !== null) {
    const tab = activeTab(next, conversation)!;
    const boardScope = workbenchScope(boardTab.address.route.repository);
    const topic = topics.find(({ id }) => id === ticket.conversation);
    const project = ticketProject(ticket);
    const scope = topic !== undefined ? scopeOfTopic(topic, boardScope)
      : topicInScope({ repository: project }, boardScope) ? boardScope : workbenchScope(project);
    next = editTab(next, tab.id, (old) => ({ ...old, address: { route: conversationPage(ticket.conversation, scope) } }));
  }
  return detail ? { ...next, ticket: { address: { route: { view: "ticket", ticket: ticket.id } }, origin: "tickets" } } : next;
}
