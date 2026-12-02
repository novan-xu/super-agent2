import { chineseOf, type Conversation, type PageRoute, type Ticket, ticketProject, topicInScope } from "@super-agent2/protocol";
import { conversationPage, type Address } from "../parts/route.js";
import { activeTab, editTab, findTab, locateTab, openTab, withPane, type Workspace } from "./workspace.js";
import { scopeOfTopic, workbenchScope } from "./topic-scope.js";

const all = Symbol("all");
type Project = string | null | typeof all;
export type CanvasTicket = Pick<Ticket, "id" | "conversation" | "repository" | "project"> & Partial<Pick<Ticket, "code" | "title">>;

export function ticketTitle(ticket: Pick<CanvasTicket, "code" | "title">): string | undefined {
  return ticket.code === undefined || ticket.title === undefined ? undefined : `${ticket.code.toUpperCase()} ${chineseOf(ticket.title)}`;
}

function conversationRoute(route: PageRoute): boolean {
  return route.view === "home" || route.view === "code" || route.view === "daily";
}

function projectOf(route: PageRoute): Project | undefined {
  if (route.view === "daily") return null;
  if (route.view === "tickets") return route.repository === undefined ? all : route.repository;
  if (route.view !== "code") return undefined;
  return route.repository ?? all;
}

function sameProject(left: Project | undefined, right: Project): boolean {
  return typeof left === "string" && typeof right === "string" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function byDistance(workspace: Workspace, source: number): number[] {
  return workspace.panes.map((_, index) => index).filter((index) => index !== source)
    .sort((a, b) => Math.abs(a - source) - Math.abs(b - source) || b - a);
}

function recentTopic(topics: readonly Conversation[], scope: ReturnType<typeof workbenchScope>): Conversation | undefined {
  return topics.reduce<Conversation | undefined>((latest, topic) =>
    topic.topicState === "active" && topic.mergedInto === undefined && !topic.system && !topic.mergePending
      && topicInScope(topic, scope) && (latest === undefined || topic.updatedAt > latest.updatedAt) ? topic : latest, undefined);
}

function followConversation(workspace: Workspace, index: number, project: Project, topics: readonly Conversation[]): Workspace {
  const scope = workbenchScope(project === all ? undefined : project);
  const topic = recentTopic(topics, scope);
  const address: Address = { route: conversationPage(topic?.id ?? null, scope) };
  const existing = findTab(workspace, address);
  if ((existing === undefined ? 0 : locateTab(workspace, existing.id)) !== index) return workspace;
  const next = openTab(workspace, existing !== undefined && sameProject(projectOf(existing.address.route), project)
    ? existing.address : address);
  return topic === undefined && project !== null && next.topicPicker === undefined
    ? { ...next, topicPicker: activeTab(next)?.id } : next;
}

function followProject(workspace: Workspace, source: number, project: Project, topics: readonly Conversation[]): Workspace {
  let next = workspace;
  for (const index of byDistance(workspace, source)) {
    const tab = activeTab(next, index);
    if (!next.panes[index]?.linked || tab === undefined || tab.address.preview !== undefined || sameProject(projectOf(tab.address.route), project)) continue;
    if (tab.address.route.view === "tickets") {
      next = editTab(next, tab.id, (previous) => ({ ...previous, address: { route: { view: "tickets", repository: project === all ? undefined : project } }, selectedTicket: undefined }));
    } else if (conversationRoute(tab.address.route)) {
      next = followConversation(next, index, project, topics);
    }
  }
  return next.focused === workspace.focused ? next : { ...next, focused: workspace.focused };
}

export function syncFromPane(workspace: Workspace, source: number, topics: readonly Conversation[]): Workspace {
  const tab = activeTab(workspace, source);
  if (!workspace.panes[source]?.linked || tab === undefined || tab.address.preview !== undefined) return workspace;
  const project = projectOf(tab.address.route);
  return project === undefined ? workspace : followProject(workspace, source, project, topics);
}

export function togglePaneLink(workspace: Workspace, index: number, topics: readonly Conversation[]): Workspace {
  const pane = workspace.panes[index];
  if (pane === undefined) return workspace;
  const next = withPane(workspace, index, { ...pane, linked: !pane.linked });
  return pane.linked ? next : syncFromPane(next, index, topics);
}

export function openCanvasTicket(workspace: Workspace, source: number, board: string, ticket: CanvasTicket, topics: readonly Conversation[], detail: boolean): Workspace {
  const boardTab = activeTab(workspace, source);
  if (boardTab?.id !== board || boardTab.address.preview !== undefined || boardTab.address.route.view !== "tickets") return workspace;
  const neighbors = byDistance(workspace, source);
  const linkedConversation = workspace.panes[source]?.linked && ticket.conversation !== null
    ? neighbors.find((index) => {
      const tab = activeTab(workspace, index);
      return workspace.panes[index]?.linked && tab !== undefined && tab.address.preview === undefined && conversationRoute(tab.address.route);
    })
    : undefined;
  let next = editTab(workspace, board, (tab) => ({ ...tab, selectedTicket: ticket.id }));
  if (linkedConversation !== undefined) {
    const topic = topics.find(({ id }) => id === ticket.conversation);
    const scope = topic === undefined ? workbenchScope(ticketProject(ticket)) : scopeOfTopic(topic);
    const route = conversationPage(ticket.conversation, scope);
    const existing = findTab(next, { route });
    const destination = existing === undefined ? 0 : locateTab(next, existing.id);
    if (destination === linkedConversation) {
      next = openTab(next, { route });
      const project = route.view === "code" && route.repository === undefined ? topic?.repository ?? undefined : projectOf(route);
      if (project !== undefined) next = followProject(next, source, project, topics);
      next = { ...next, focused: workspace.focused };
    }
  }
  return detail ? { ...next, ticket: { address: { route: { view: "ticket", ticket: ticket.id } }, origin: "tickets" } } : next;
}
