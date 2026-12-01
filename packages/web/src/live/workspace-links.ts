import { chineseOf, type Conversation, type PageRoute, type Ticket, ticketProject, topicInScope } from "@super-agent2/protocol";
import { conversationPage, type Address } from "../parts/route.js";
import { activeTab, editTab, openTab, selectTab, withPane, type PageTab, type Workspace } from "./workspace.js";
import { scopeOfTopic, workbenchScope } from "./topic-scope.js";

type Project = string | null;
export type CanvasTicket = Pick<Ticket, "id" | "conversation" | "repository" | "project"> & Partial<Pick<Ticket, "code" | "title">>;

export function ticketTabTitle(ticket: Pick<CanvasTicket, "code" | "title">): string | undefined {
  return ticket.code === undefined || ticket.title === undefined ? undefined : `${ticket.code.toUpperCase()} ${chineseOf(ticket.title)}`;
}

function conversationRoute(route: PageRoute): boolean {
  return route.view === "home" || route.view === "code" || route.view === "daily";
}

function projectOf(route: PageRoute, topics: readonly Conversation[]): Project | undefined {
  if (route.view === "daily") return null;
  if (route.view === "tickets") return route.repository;
  if (route.view !== "code") return undefined;
  return route.repository ?? topics.find((topic) => topic.id === route.conversation)?.repository ?? undefined;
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

function followConversation(workspace: Workspace, index: number, tab: PageTab, project: Project, topics: readonly Conversation[]): Workspace {
  const scope = workbenchScope(project);
  const topic = recentTopic(topics, scope);
  const route = conversationPage(topic?.id ?? null, scope);
  const address: Address = { route };
  const existing = workspace.panes[index]?.tabs.find(({ address: entry }) => entry.preview === undefined &&
    ((route.view === "daily" && entry.route.view === "daily")
    || (entry.route.view === "code" && route.view === "code" && entry.route.conversation === route.conversation
      && sameProject(projectOf(entry.route, topics), project))));
  const samePage = tab.address.route.view === route.view || tab.address.route.view === "home" && route.view === "code";
  const next = existing !== undefined ? selectTab(workspace, index, existing.id)
    : samePage ? editTab(workspace, tab.id, (previous) => ({ ...previous, address, title: undefined }))
    : openTab(workspace, index, address);
  return topic === undefined && project !== null && next.topicPicker === undefined
    ? { ...next, topicPicker: activeTab(next, index)?.id } : next;
}

function followProject(workspace: Workspace, source: number, project: Project, topics: readonly Conversation[]): Workspace {
  let next = workspace;
  for (const index of byDistance(workspace, source)) {
    const tab = activeTab(next, index);
    if (!next.panes[index]?.linked || tab === undefined || tab.address.preview !== undefined || sameProject(projectOf(tab.address.route, topics), project)) continue;
    if (tab.address.route.view === "tickets") {
      next = editTab(next, tab.id, (previous) => ({ ...previous, address: { route: { view: "tickets", repository: project } }, selectedTicket: undefined }));
    } else if (conversationRoute(tab.address.route)) {
      next = followConversation(next, index, tab, project, topics);
    }
  }
  return next.focused === workspace.focused ? next : { ...next, focused: workspace.focused };
}

export function syncFromPane(workspace: Workspace, source: number, topics: readonly Conversation[]): Workspace {
  const tab = activeTab(workspace, source);
  if (!workspace.panes[source]?.linked || tab === undefined || tab.address.preview !== undefined) return workspace;
  const project = projectOf(tab.address.route, topics);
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
    next = openTab(next, linkedConversation, { route });
    const project = projectOf(route, topics);
    if (project !== undefined) next = followProject(next, source, project, topics);
    next = { ...next, focused: workspace.focused };
  }
  if (!detail) return next;
  const adjacent = neighbors.filter((index) => Math.abs(index - source) === 1);
  const destination = adjacent.find((index) => index !== linkedConversation) ?? adjacent[0] ?? source;
  const tabbed = openTab(next, destination, { route: { view: "ticket", ticket: ticket.id } }, "tickets", destination !== linkedConversation);
  const tab = tabbed.panes[destination]?.tabs.find(({ address: { route } }) => route.view === "ticket" && route.ticket === ticket.id);
  const title = ticketTabTitle(ticket);
  return tab === undefined || title === undefined ? tabbed : editTab(tabbed, tab.id, (previous) => ({ ...previous, title }));
}
