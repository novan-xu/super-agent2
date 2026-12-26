import { text } from "@super-agent2/catalog";
import type { Conversation, TopicScope } from "@super-agent2/protocol";
import { type ReactNode, type RefObject, useLayoutEffect, useMemo, useRef, useState } from "react";
import { activityOf, isWaiting, type RepositorySummary } from "../live/repository-summary.js";
import { codeScope } from "../live/topic-scope.js";
import type { Project } from "../live/workspace-links.js";
import { Icon } from "../parts/icons.js";
import { PhoneMenuButton } from "../parts/PhoneNavigation.js";
import { followLink } from "../parts/Shell.js";
import { cx } from "../ui/cx.js";
import { Menu, MenuRadio, MenuSeparator, MenuSub } from "../ui/Menu.js";
import { SlidingTabs } from "../ui/SlidingTabs.js";
import { clockOf, dayLabel } from "./Entries.js";
import { type ProjectCreation, ProjectAddMenu, type ProjectItem, projectKey, transferRow } from "./ProjectTabs.js";
import { sameRepository } from "./ProjectSelect.js";
import { shortRepositoryName } from "./RepositoryFilter.js";
import { TopicActionButton, type TopicEdit, titleOf } from "./TopicActions.js";
import type { SidebarEntry } from "./sidebar-order.js";
import { useSidebarDrag } from "./useSidebarDrag.js";

export { isWaiting };

function whenOf(at: number, now: number): string {
  const date = new Date(at);
  const today = new Date(now);
  return date.toDateString() === today.toDateString() ? clockOf(at)
    : dayLabel({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), relative: null }, today.getFullYear());
}

function RowStatus({ waiting, working, unread }: { readonly waiting: boolean; readonly working: boolean; readonly unread: number }) {
  if (unread > 0) return <span className="agent-row-agent-status agent-row-agent-status-unread topic-unread" aria-hidden="true">
    <span className="agent-row-unread-count num">{unread > 99 ? "99+" : unread}</span>
  </span>;
  if (working) return <span className="agent-row-agent-status agent-row-agent-status-working" aria-hidden="true">
    <span className="agent-row-thinking-dots"><i /><i /><i /></span>
  </span>;
  if (waiting) return <span className="agent-row-agent-status agent-row-agent-status-waiting" aria-hidden="true"><Icon name="question" /></span>;
  return null;
}

function RowEnd({ waiting, at, now }: { readonly waiting: boolean; readonly at: number | undefined; readonly now: number }) {
  if (waiting) return <span className="agent-row-wait-chip topic-waiting" data-labeled="">
    <Icon name="question" />
    <span className="agent-row-wait-chip-label">{text("conversation.waitingOwner")}</span>
  </span>;
  return at === undefined ? null : <time className="agent-row-time num" dateTime={new Date(at).toISOString()}>{whenOf(at, now)}</time>;
}

function statusText(waiting: boolean, working: boolean, unread: number): string | null {
  return [waiting && text("conversation.waitingOwner"), working && text("conversation.answering"), unread > 0 && text("conversation.unread")].filter(Boolean).join("，") || null;
}

export interface TopicListProps {
  readonly list: readonly Conversation[];
  readonly current: string | null;
  readonly hrefOf: (conversation: string) => string;
  readonly open: (conversation: string) => void;
  readonly prefetch?: ((conversation: string) => void) | undefined;
  readonly now: number;
  readonly scope: TopicScope;
  readonly edit: (topic: TopicEdit) => void;
  readonly awaiting: ReadonlySet<string>;
  readonly repositoryLabel?: ((repository: string) => string) | undefined;
}

interface TopicSummaryProps {
  readonly topic: Conversation;
  readonly scope: TopicScope;
  readonly awaiting: ReadonlySet<string>;
  readonly now: number;
  readonly repositoryLabel?: ((repository: string) => string) | undefined;
  readonly note?: string | undefined;
}

function repositoryOf(topic: Conversation, scope: TopicScope): string | null {
  return scope.kind === "code" ? topic.repository ?? (topic.needsRepository === true ? text("conversation.repository.pending") : null) : null;
}

function TopicSummary({ topic, scope, awaiting, now, repositoryLabel, note }: TopicSummaryProps) {
  const waiting = isWaiting(topic, awaiting);
  const working = topic.state === "working";
  const repository = repositoryOf(topic, scope);
  const count = topic.preview?.unread ?? 0;
  const status = statusText(waiting, working, count);
  return <>
    <span className="agent-row-avatar topic-avatar">
      <span className="topic-avatar-mark" aria-hidden="true"><Icon name={scope.kind === "daily" ? "calendar" : "chat"} /></span>
      <RowStatus waiting={waiting} working={working} unread={count} />
    </span>
    <span className="agent-row-copy">
      <span className="agent-row-heading">
        <span className="agent-row-title">
          <span className="agent-row-name"><strong dir="auto">{titleOf(topic)}</strong></span>
          {repository === null ? null : <span className="z-badge z-badge-variant-default agent-role-badge topic-row-repository"><span dir="auto">{repositoryLabel?.(repository) ?? shortRepositoryName(repository)}</span></span>}
          {note === undefined ? null : <span className="z-badge z-badge-variant-secondary agent-role-badge topic-row-note">{note}</span>}
        </span>
        <RowEnd waiting={waiting} at={activityOf(topic)} now={now} />
      </span>
      <span className="agent-row-preview" dir="auto">{topic.preview?.text ?? ""}</span>
    </span>
    {status === null ? null : <span className="sr-only">{status}</span>}
  </>;
}

export function TopicList({ list, current, hrefOf, open, prefetch, now, scope, edit, awaiting, repositoryLabel }: TopicListProps) {
  return <ul className="topic-rows">
    {list.map((topic) => {
      const repository = repositoryOf(topic, scope);
      const selected = topic.id === current;
      return <li className="sidebar-agent-item topic-row" key={topic.id}>
        <a className={cx("agent-row topic-row-link", selected && "agent-row-active")} href={hrefOf(topic.id)} aria-current={selected ? "page" : undefined}
          title={repository === null ? titleOf(topic) : `${titleOf(topic)} · ${repository}`}
          onPointerEnter={() => prefetch?.(topic.id)} onFocus={() => prefetch?.(topic.id)}
          onClick={(event) => followLink(event, () => open(topic.id))}>
          <TopicSummary topic={topic} scope={scope} awaiting={awaiting} now={now} repositoryLabel={repositoryLabel} />
        </a>
        <TopicActionButton topic={topic} edit={edit} />
      </li>;
    })}
  </ul>;
}

type Show = "any" | "waiting" | "working";
type Order = "pinned" | "recent" | "title";

function RepositoryFilterMenu({ show, setShow, counts, order, setOrder }: {
  readonly show: Show;
  readonly setShow: (show: Show) => void;
  readonly counts: Readonly<Record<Show, number>>;
  readonly order: Order;
  readonly setOrder: (order: Order) => void;
}) {
  const active = show === "any" ? 0 : 1;
  const label = active > 0 ? text("projects.filtersActive", { count: active }) : text("projects.filters");
  return <Menu label={text("projects.filters")} placement="bottom-end" className="sidebar-filter-menu-content"
    trigger={(props) => <button {...props} type="button" className={cx("sidebar-icon-button sidebar-filter-button", active > 0 && "sidebar-filter-button-active")}
      aria-label={label} title={label}>
      <Icon name="filter" />
      {active > 0 ? <span className="sidebar-filter-dot" aria-hidden="true" /> : null}
    </button>}>
    {([["any", "conversation.topicAll"], ["waiting", "conversation.waitingOwner"], ["working", "projects.working"]] as const).map(([value, name]) =>
      <MenuRadio key={value} checked={show === value} onSelect={() => setShow(value)} trailing={counts[value]}>{text(name)}</MenuRadio>)}
    <MenuSeparator />
    <MenuSub label={text("conversation.topicOrder")} icon={<Icon name="sort" />} className="sidebar-filter-menu-content">
      {([["pinned", "projects.pinnedOrder"], ["recent", "conversation.topicRecentOrder"], ["title", "projects.titleOrder"]] as const).map(([value, name]) =>
        <MenuRadio key={value} checked={order === value} closeOnSelect onSelect={() => setOrder(value)}>{text(name)}</MenuRadio>)}
    </MenuSub>
  </Menu>;
}

interface Row {
  readonly entry?: SidebarEntry;
  readonly project: Project;
  readonly label: string;
  readonly local: boolean;
  readonly summary: RepositorySummary;
}

interface RepositoryRowProps {
  readonly row: Row;
  readonly selected: boolean;
  readonly href: string;
  readonly select: () => void;
  readonly now: number;
  readonly unpin: (project: string) => void;
}

function RepositoryRow({ row, selected, href, select, now, unpin }: RepositoryRowProps) {
  const project = row.project;
  const pinned = typeof project === "string" && project !== transferRow;
  const { summary } = row;
  const status = statusText(summary.waiting, summary.working, summary.unread);
  const latest = summary.latest;
  return <li className="sidebar-agent-item repository-row" data-project={projectKey(row.project)} data-sidebar-id={row.entry?.id}>
    <a className={cx("agent-row repository-row-link", selected && "agent-row-active")} href={href} aria-current={selected ? "page" : undefined}
      draggable={false} title={pinned ? project : row.label} onClick={(event) => followLink(event, select)}>
      <span className="agent-row-avatar topic-avatar">
        <span className="topic-avatar-mark" aria-hidden="true"><Icon name={row.project === transferRow ? "clip" : row.project === null ? "calendar" : row.project === undefined ? "chat" : row.local ? "folder" : "repo"} /></span>
        <RowStatus waiting={summary.waiting} working={summary.working} unread={summary.unread} />
      </span>
      <span className="agent-row-copy">
        <span className="agent-row-heading">
          <span className="agent-row-title">
            <span className="agent-row-name"><strong dir="auto">{row.label}</strong></span>
            {row.local ? <span className="z-badge z-badge-variant-default agent-role-badge repository-row-local">{text("workbench.local")}</span> : null}
          </span>
          <RowEnd waiting={summary.waiting} at={latest === undefined ? undefined : activityOf(latest)} now={now} />
        </span>
        <span className="agent-row-preview" dir="auto">{latest === undefined ? "" : latest.preview?.text || titleOf(latest)}</span>
      </span>
      {status === null ? null : <span className="sr-only">{status}</span>}
    </a>
    {pinned ? <button type="button" className="sidebar-icon-button repository-unpin" aria-label={text("repositories.unpinLabel", { repository: row.label })}
      title={text("repositories.unpinLabel", { repository: row.label })} onClick={() => unpin(project)}><Icon name="x" size={14} /></button> : null}
  </li>;
}

type MachineLinks = Pick<TopicListProps, "current" | "hrefOf" | "open">;

function MachineRow({ topic, id, current, hrefOf, open }: MachineLinks & { topic: Conversation; id: string }) {
  const machine = topic.machine!;
  const online = text(machine.online ? "machine.online" : "machine.offline");
  return <li data-sidebar-id={id} className="sidebar-agent-item machine-row" data-machine={machine.name}>
    <a className={cx("agent-row topic-row-link", current === topic.id && "agent-row-active")} href={hrefOf(topic.id)} draggable={false}
      aria-current={current === topic.id ? "page" : undefined} onClick={(event) => followLink(event, () => open(topic.id))}>
      <span className="agent-row-avatar topic-avatar">
        <span className="topic-avatar-mark" aria-hidden="true"><Icon name="machine" /></span>
        <RowStatus waiting={false} working={topic.state === "working"} unread={topic.preview?.unread ?? 0} />
      </span>
      <span className="agent-row-copy">
        <span className="agent-row-heading">
          <span className="agent-row-title">
            <span className="agent-row-name"><strong dir="auto">{machine.name}</strong></span>
            <span role="img" title={online} aria-label={online} className={cx("dot", machine.online ? "dot--ok" : "dot--mute")} />
          </span>
          <span className="agent-row-time">{machine.engine && text(`engine.${machine.engine}`)}</span>
        </span>
        <span className="agent-row-preview" dir="auto">{machine.online ? topic.preview?.text : online}</span>
      </span>
    </a>
  </li>;
}

export interface RepositoryBrowserProps {
  readonly sidebar: readonly SidebarEntry[];
  readonly machines: MachineLinks;
  readonly machineSelected?: boolean;
  readonly id: string;
  readonly shown: boolean;
  readonly projects: readonly ProjectItem[];
  readonly summary: (project: Project) => RepositorySummary;
  readonly selected: Project;
  readonly hrefOf: (project: Project) => string;
  readonly select: (project: Project) => void;
  readonly pin: (project: string) => void;
  readonly unpin: (project: string) => void;
  readonly saveOrder: (names: readonly string[]) => void;
  readonly creations: readonly ProjectCreation[];
  readonly collapse?: (() => void) | undefined;
  readonly headerAction?: ReactNode;
  readonly now: number;
}

export function RepositoryBrowser({ sidebar, machines, machineSelected, id, shown, projects, summary, selected, hrefOf, select, pin, unpin, saveOrder, creations, collapse, headerAction, now }: RepositoryBrowserProps) {
  const [search, setSearch] = useState("");
  const [reading, setReading] = useState<"all" | "unread">("all");
  const [show, setShow] = useState<Show>("any");
  const [order, setOrder] = useState<Order>("pinned");
  const scroll = useRef<HTMLDivElement>(null);
  const top = useRef(0);
  const query = search.trim().toLocaleLowerCase();
  const editable = shown && query === "" && reading === "all" && show === "any" && order === "pinned";
  useSidebarDrag(scroll, editable, sidebar.map((entry) => entry.id), saveOrder);
  const rows = useMemo<Row[]>(() => {
    const fixed: Row[] = [
      { project: undefined, label: text("workbench.all"), local: false, summary: summary(undefined) },
      { project: null, label: text("conversation.daily"), local: false, summary: summary(null) },
      { project: transferRow, label: text("conversation.transfer"), local: false, summary: { waiting: false, working: false, unread: 0, tickets: 0, latest: undefined } },
    ];
    const latest = (row: Row) => row.summary.latest === undefined ? 0 : activityOf(row.summary.latest);
    const own = sidebar.map((entry): Row => {
      const topic = entry.topic;
      return {
        entry, project: topic ? undefined : entry.id, label: entry.label, local: entry.local,
        summary: topic ? {
          waiting: false, working: topic.state === "working", unread: topic.preview?.unread ?? 0, tickets: 0, latest: topic,
        } : summary(entry.id),
      };
    });
    if (order === "title") own.sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
    if (order === "recent") own.sort((a, b) => latest(b) - latest(a) || a.label.localeCompare(b.label, "zh-CN"));
    return [...fixed, ...own];
  }, [order, sidebar, summary]);
  const counts: Record<Show, number> = {
    any: rows.length,
    waiting: rows.filter((row) => row.summary.waiting).length,
    working: rows.filter((row) => row.summary.working).length,
  };
  const matching = rows.filter((row) => {
    if (!row.entry || row.entry.topic) return true;
    if (reading === "unread" && row.summary.unread === 0) return false;
    if (show === "waiting" && !row.summary.waiting) return false;
    if (show === "working" && !row.summary.working) return false;
    return query === "" || [row.label, typeof row.project === "string" ? row.project : ""].some((value) => value.toLocaleLowerCase().includes(query));
  });
  const unreadCount = rows.filter((row) => row.entry && row.summary.unread > 0).length;
  useLayoutEffect(() => {
    if (shown && scroll.current !== null) scroll.current.scrollTop = top.current;
  }, [shown]);
  return <aside className="topic-browser repository-browser sidebar" id={id} aria-label={text("projects.list")}>
    <div className="sidebar-topbar topic-browser-topbar">
      {shown ? <PhoneMenuButton /> : null}
      <h2 className="sidebar-server-name repository-browser-title"><Icon name="repo" /><span className="sidebar-server-name-label"><span>{text("conversation.repository")}</span></span></h2>
      {collapse === undefined ? null : <div className="sidebar-topbar-actions">
        <button className="sidebar-icon-button topic-icon" type="button" aria-label={text("projects.hide")} title={text("projects.hide")} onClick={collapse}><Icon name="panel" /></button>
      </div>}
      {headerAction}
    </div>
    <div className="sidebar-search-wrap topic-search">
      <label className="search-field sidebar-search-trigger">
        <Icon name="search" />
        <input type="search" aria-label={text("projects.search")} placeholder={text("projects.search")} value={search} onChange={(event) => setSearch(event.target.value)} />
      </label>
      <RepositoryFilterMenu show={show} setShow={setShow} counts={counts} order={order} setOrder={setOrder} />
      <ProjectAddMenu className="sidebar-icon-button sidebar-new-button" projects={projects} creations={creations} pin={pin} />
    </div>
    <SlidingTabs.Root className="sidebar-tabs-root" value={reading} onChange={(value) => setReading(value === "unread" ? "unread" : "all")}>
      <div className="sidebar-tabs topic-list-tabs">
        <SlidingTabs.Scroller revealKey={reading}>
          <SlidingTabs.List className="sidebar-tabs-list" aria-label={text("projects.list")}>
            <SlidingTabs.Trigger value="all" className="sidebar-tab"><span className="sidebar-tab-name">{text("conversation.topicAll")}</span></SlidingTabs.Trigger>
            <SlidingTabs.Trigger value="unread" className="sidebar-tab">
              <span className="sidebar-tab-name">{text("conversation.unread")}</span>
              {unreadCount === 0 ? null : <span className="z-badge z-badge-variant-secondary sidebar-tab-count num" aria-hidden="true">{unreadCount}</span>}
            </SlidingTabs.Trigger>
          </SlidingTabs.List>
        </SlidingTabs.Scroller>
      </div>
      <SlidingTabs.Content value={reading} className="sidebar-tab-panel">
        <div className="topic-browser-scroll repository-browser-scroll" ref={scroll} onScroll={(event) => {
          if (event.currentTarget.clientHeight > 0) top.current = event.currentTarget.scrollTop;
        }}>
          <ul className="topic-rows repository-rows">
            {matching.map((row) => row.entry?.topic
              ? <MachineRow key={row.entry.id} id={row.entry.id} topic={row.entry.topic} {...machines} />
              : <RepositoryRow key={projectKey(row.project)} row={row} selected={!machineSelected && sameRepository(selected, row.project)}
                href={hrefOf(row.project)} select={() => select(row.project)} now={now} unpin={unpin} />)}
          </ul>
        </div>
      </SlidingTabs.Content>
    </SlidingTabs.Root>
  </aside>;
}

type PickerShow = "any" | "waiting" | "archived";

function matchesSearch(topic: Conversation, query: string): boolean {
  return query === "" || [titleOf(topic), topic.repository, topic.preview?.text].some((value) => value?.toLocaleLowerCase().includes(query));
}

function PickerDialog({ dialog, label, heading, search, setSearch, action, children }: {
  readonly dialog: RefObject<HTMLDialogElement | null>;
  readonly label: string;
  readonly heading: string;
  readonly search: string;
  readonly setSearch: (search: string) => void;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return <dialog className="ui-dialog-content topic-picker" ref={dialog} aria-label={label}
    onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
    <div className="topic-picker-body sidebar">
      <div className="dlg-head topic-picker-head">
        <h2 className="ui-text-truncate">{heading}</h2>
        <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" type="button" aria-label={text("conversation.close")} onClick={() => dialog.current?.close()}>
          <Icon name="x" />
        </button>
      </div>
      <div className="sidebar-search-wrap topic-search">
        <label className="search-field sidebar-search-trigger">
          <Icon name="search" />
          <input type="search" aria-label={text("conversation.searchTopics")} placeholder={text("conversation.searchTopics")} value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        {action}
      </div>
      {children}
    </div>
  </dialog>;
}

export interface TopicPickerProps extends Omit<TopicListProps, "list"> {
  readonly dialog: RefObject<HTMLDialogElement | null>;
  readonly topics: readonly Conversation[];
  readonly heading: string;
  readonly create?: (() => void) | undefined;
}

export function TopicPicker({ dialog, topics, heading, create, ...rows }: TopicPickerProps) {
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<PickerShow>("any");
  const query = search.trim().toLocaleLowerCase();
  const counts: Record<PickerShow, number> = {
    any: topics.filter((topic) => topic.topicState !== "archived").length,
    waiting: topics.filter((topic) => topic.topicState !== "archived" && isWaiting(topic, rows.awaiting)).length,
    archived: topics.filter((topic) => topic.topicState === "archived").length,
  };
  const matching = topics.filter((topic) => {
    if ((show === "archived") !== (topic.topicState === "archived")) return false;
    if (show === "waiting" && !isWaiting(topic, rows.awaiting)) return false;
    return matchesSearch(topic, query);
  });
  return <PickerDialog dialog={dialog} label={text("conversation.picker")} heading={heading} search={search} setSearch={setSearch}
    action={create === undefined ? null : <button className="sidebar-icon-button sidebar-new-button topic-new" type="button" aria-label={text("conversation.newTopic")} title={text("conversation.newTopic")}
      onClick={create}><Icon name="plus" /></button>}>
    <SlidingTabs.Root className="sidebar-tabs-root" value={show} onChange={(value) => setShow(value === "waiting" || value === "archived" ? value : "any")}>
      <div className="sidebar-tabs topic-list-tabs">
        <SlidingTabs.Scroller revealKey={show}>
          <SlidingTabs.List className="sidebar-tabs-list" aria-label={text("conversation.picker")}>
            {([["any", "conversation.topicAll"], ["waiting", "conversation.waitingOwner"], ["archived", "conversation.archived"]] as const).map(([value, name]) =>
              <SlidingTabs.Trigger key={value} value={value} className="sidebar-tab">
                <span className="sidebar-tab-name">{text(name)}</span>
                {value === "any" || counts[value] === 0 ? null : <span className="z-badge z-badge-variant-secondary sidebar-tab-count num" aria-hidden="true">{counts[value]}</span>}
              </SlidingTabs.Trigger>)}
          </SlidingTabs.List>
        </SlidingTabs.Scroller>
      </div>
      <SlidingTabs.Content value={show} className="sidebar-tab-panel">
        <div className="topic-browser-scroll topic-picker-list">
          {matching.length === 0 ? <p className="rail-empty">{text("conversation.picker.empty")}</p> : null}
          <TopicList {...rows} list={matching} />
        </div>
      </SlidingTabs.Content>
    </SlidingTabs.Root>
  </PickerDialog>;
}

export type TopicChoiceRows = Pick<TopicListProps, "now" | "awaiting" | "repositoryLabel">;

export interface TopicChooserProps extends TopicChoiceRows {
  readonly dialog: RefObject<HTMLDialogElement | null>;
  readonly topics: readonly Conversation[];
  readonly chosen: string;
  readonly choose: (conversation: string) => void;
  readonly create?: (() => void) | undefined;
}

export function TopicChooser({ dialog, topics, chosen, choose, create, ...rows }: TopicChooserProps) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();
  const archived = (topic: Conversation) => topic.topicState === "archived";
  const matching = topics.filter((topic) => matchesSearch(topic, query))
    .sort((a, b) => Number(archived(a)) - Number(archived(b)) || activityOf(b) - activityOf(a));
  return <PickerDialog dialog={dialog} label={text("conversation.chooseDestination")} heading={text("conversation.chooseDestination")} search={search} setSearch={setSearch}>
    <div className="topic-browser-scroll topic-picker-list">
      <ul className="topic-rows">
        {create === undefined ? null : <li className="sidebar-agent-item topic-choice">
          <button className="agent-row" type="button" onClick={create}>
            <span className="agent-row-avatar topic-avatar"><span className="topic-avatar-mark" aria-hidden="true"><Icon name="plus" /></span></span>
            <span className="agent-row-copy"><span className="agent-row-name"><strong>{text("conversation.newTopic")}</strong></span></span>
          </button>
        </li>}
        {matching.map((topic) => <li className="sidebar-agent-item topic-choice" key={topic.id}>
          <button className={cx("agent-row", topic.id === chosen && "agent-row-active")} type="button" aria-current={topic.id === chosen || undefined}
            data-topic={topic.id} onClick={() => choose(topic.id)}>
            <TopicSummary {...rows} topic={topic} scope={codeScope} note={archived(topic) ? text("conversation.archived") : undefined} />
          </button>
        </li>)}
      </ul>
      {matching.length === 0 ? <p className="rail-empty">{text("conversation.picker.empty")}</p> : null}
    </div>
  </PickerDialog>;
}
