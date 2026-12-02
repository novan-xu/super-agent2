import { text } from "@super-agent2/catalog";
import type { Conversation, TopicScope } from "@super-agent2/protocol";
import { type KeyboardEvent, type MouseEvent, type PointerEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../parts/icons.js";
import { followLink } from "../parts/Shell.js";
import { buttonClass } from "../ui/Button.js";
import { cx } from "../ui/cx.js";
import { Menu, MenuItem, MenuRadio, MenuSeparator, MenuSub } from "../ui/Menu.js";
import { SlidingTabs } from "../ui/SlidingTabs.js";
import { TabShape } from "../ui/TabShape.js";
import { clockOf, dayLabel } from "./Entries.js";
import type { ProjectOption } from "./RepositoryFilter.js";
import { TopicActionButton, type TopicEdit, titleOf } from "./TopicActions.js";

function whenOf(at: number, now: number): string {
  const date = new Date(at);
  const today = new Date(now);
  return date.toDateString() === today.toDateString() ? clockOf(at)
    : dayLabel({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), relative: null }, today.getFullYear());
}

export interface TopicListProps {
  readonly list: readonly Conversation[];
  readonly current: string | null;
  readonly hrefOf: (conversation: string) => string;
  readonly open: (conversation: string) => void;
  readonly now: number;
  readonly scope: TopicScope;
  readonly edit: (topic: TopicEdit) => void;
  readonly awaiting: ReadonlySet<string>;
  readonly unread: (topic: Conversation) => number;
  readonly repositoryLabel?: ((repository: string) => string) | undefined;
}

export const isWaiting = (topic: Conversation, awaiting: ReadonlySet<string>) => awaiting.has(topic.id) || topic.preview?.awaitingAnswer === true;

function TopicStatus({ waiting, working, unread }: { readonly waiting: boolean; readonly working: boolean; readonly unread: number }) {
  if (unread > 0) return <span className="agent-row-agent-status agent-row-agent-status-unread topic-unread" aria-hidden="true">
    <span className="agent-row-unread-count num">{unread > 99 ? "99+" : unread}</span>
  </span>;
  if (working) return <span className="agent-row-agent-status agent-row-agent-status-working" aria-hidden="true">
    <span className="agent-row-thinking-dots"><i /><i /><i /></span>
  </span>;
  if (waiting) return <span className="agent-row-agent-status agent-row-agent-status-waiting" aria-hidden="true"><Icon name="question" /></span>;
  return null;
}

export function TopicList({ list, current, hrefOf, open, now, scope, edit, awaiting, unread, repositoryLabel }: TopicListProps) {
  return <ul className="topic-rows">
    {list.map((topic) => {
      const waiting = isWaiting(topic, awaiting);
      const working = topic.state === "working";
      const repository = scope.kind === "code" ? topic.repository ?? (topic.needsRepository === true ? text("conversation.repository.pending") : null) : null;
      const count = unread(topic);
      const at = topic.preview?.at ?? topic.updatedAt;
      const selected = topic.id === current;
      const status = [waiting && text("conversation.waitingOwner"), working && text("conversation.answering"), count > 0 && text("conversation.unread")].filter(Boolean).join("，") || null;
      return <li className="sidebar-agent-item topic-row" key={topic.id}>
        <a className={cx("agent-row topic-row-link", selected && "agent-row-active")} href={hrefOf(topic.id)} aria-current={selected ? "page" : undefined}
          title={repository === null ? titleOf(topic) : `${titleOf(topic)} · ${repository}`}
          onClick={(event) => followLink(event, () => open(topic.id))}>
          <span className="agent-row-avatar topic-avatar">
            <span className="topic-avatar-mark" aria-hidden="true"><Icon name={scope.kind === "daily" ? "calendar" : "repo"} /></span>
            <TopicStatus waiting={waiting} working={working} unread={count} />
          </span>
          <span className="agent-row-copy">
            <span className="agent-row-heading">
              <span className="agent-row-title">
                <span className="agent-row-name"><strong dir="auto">{titleOf(topic)}</strong></span>
                {repository === null ? null : <span className="z-badge z-badge-variant-default agent-role-badge topic-row-repository"><span dir="auto">{repositoryLabel?.(repository) ?? repository.split("/").at(-1)}</span></span>}
              </span>
              {waiting ? <span className="agent-row-wait-chip topic-waiting" data-labeled="">
                <Icon name="question" />
                <span className="agent-row-wait-chip-label">{text("conversation.waitingOwner")}</span>
              </span> : <time className="agent-row-time num" dateTime={new Date(at).toISOString()}>{whenOf(at, now)}</time>}
            </span>
            <span className="agent-row-preview" dir="auto">{topic.preview?.text ?? ""}</span>
          </span>
          {status === null ? null : <span className="sr-only">{status}</span>}
        </a>
        <TopicActionButton topic={topic} edit={edit} />
      </li>;
    })}
  </ul>;
}

export interface RepositoryChoice {
  readonly options: readonly ProjectOption[];
  readonly value: string | undefined;
  readonly select: (repository: string | undefined) => void;
}

type Show = "any" | "waiting" | "archived";
type Order = "recent" | "title";

function TopicFilterMenu({ show, setShow, counts, order, setOrder, repositories }: {
  readonly show: Show;
  readonly setShow: (show: Show) => void;
  readonly counts: Readonly<Record<Show, number>>;
  readonly order: Order;
  readonly setOrder: (order: Order) => void;
  readonly repositories: RepositoryChoice | undefined;
}) {
  const picked = repositories?.value?.toLowerCase();
  const active = (show === "any" ? 0 : 1) + (picked === undefined ? 0 : 1);
  const label = active > 0 ? text("conversation.topicFiltersActive", { count: active }) : text("conversation.topicFilters");
  return <Menu label={text("conversation.topicFilters")} placement="bottom-end" className="sidebar-filter-menu-content"
    trigger={(props) => <button {...props} type="button" className={cx("sidebar-icon-button sidebar-filter-button", active > 0 && "sidebar-filter-button-active")}
      aria-label={label} title={label}>
      <Icon name="filter" />
      {active > 0 ? <span className="sidebar-filter-dot" aria-hidden="true" /> : null}
    </button>}>
    {([["any", "conversation.topicAll"], ["waiting", "conversation.waitingOwner"], ["archived", "conversation.archived"]] as const).map(([value, name]) =>
      <MenuRadio key={value} checked={show === value} onSelect={() => setShow(value)} trailing={counts[value]}>{text(name)}</MenuRadio>)}
    {repositories === undefined ? null : <>
      <MenuSeparator />
      <MenuSub label={text("conversation.repository")} icon={<Icon name="repo" />} className="sidebar-filter-menu-content topic-repository-menu">
        <MenuRadio value="" checked={picked === undefined} closeOnSelect onSelect={() => repositories.select(undefined)}>{text("conversation.repositories.all")}</MenuRadio>
        <MenuSeparator />
        {repositories.options.map((option) => <MenuRadio key={option.repository} value={option.repository} checked={picked === option.repository.toLowerCase()} closeOnSelect
          onSelect={() => repositories.select(option.repository)}>{option.label}</MenuRadio>)}
      </MenuSub>
    </>}
    <MenuSeparator />
    <MenuSub label={text("conversation.topicOrder")} icon={<Icon name="sort" />} className="sidebar-filter-menu-content">
      {([["recent", "conversation.topicRecentOrder"], ["title", "conversation.topicTitleOrder"]] as const).map(([value, name]) =>
        <MenuRadio key={value} checked={order === value} closeOnSelect onSelect={() => setOrder(value)}>{text(name)}</MenuRadio>)}
    </MenuSub>
  </Menu>;
}

interface TopicBrowserProps extends TopicListProps {
  readonly id: string;
  readonly shown: boolean;
  readonly previous?: (() => void) | undefined;
  readonly next?: (() => void) | undefined;
  readonly collapse?: (() => void) | undefined;
  readonly create: () => void;
  readonly canCreate: boolean;
  readonly streamHref: string;
  readonly openStream: () => void;
  readonly repositories?: RepositoryChoice | undefined;
}

export function TopicBrowser({ id, shown, previous, next, collapse, create, canCreate, streamHref, openStream, repositories, ...rows }: TopicBrowserProps) {
  const [search, setSearch] = useState("");
  const [reading, setReading] = useState<"all" | "unread">("all");
  const [show, setShow] = useState<Show>("any");
  const [order, setOrder] = useState<Order>("recent");
  const scroll = useRef<HTMLDivElement>(null);
  const top = useRef(0);
  const query = search.trim().toLocaleLowerCase();
  const sorted = useMemo(() => order === "recent" ? rows.list : [...rows.list].sort((a, b) => titleOf(a).localeCompare(titleOf(b), "zh-CN")), [order, rows.list]);
  const counts: Record<Show, number> = {
    any: rows.list.filter((topic) => topic.topicState !== "archived").length,
    waiting: rows.list.filter((topic) => topic.topicState !== "archived" && isWaiting(topic, rows.awaiting)).length,
    archived: rows.list.filter((topic) => topic.topicState === "archived").length,
  };
  const matching = sorted.filter((topic) => {
    if (reading === "unread" && rows.unread(topic) === 0) return false;
    if (show === "waiting" && !isWaiting(topic, rows.awaiting)) return false;
    if (show === "archived" && topic.topicState !== "archived") return false;
    return query === "" || [titleOf(topic), topic.repository, topic.preview?.text].some((value) => value?.toLocaleLowerCase().includes(query));
  });
  const active = matching.filter((topic) => topic.topicState !== "archived");
  const archived = matching.filter((topic) => topic.topicState === "archived");
  const unreadCount = rows.list.filter((topic) => topic.topicState !== "archived" && rows.unread(topic) > 0).length;
  useLayoutEffect(() => {
    if (shown && scroll.current !== null) scroll.current.scrollTop = top.current;
  }, [shown]);
  const icon = (label: string, name: "back" | "chev" | "panel", action: (() => void) | undefined) =>
    <button className="sidebar-icon-button topic-icon" type="button" aria-label={label} title={label} disabled={action === undefined} onClick={action}><Icon name={name} /></button>;
  return <aside className="topic-browser sidebar" id={id} aria-label={text("conversation.list")}>
    <div className="sidebar-topbar topic-browser-topbar">
      <a className={buttonClass("ghost", "sm", "sidebar-server-name topic-stream-link")} href={streamHref}
        aria-current={rows.current === null ? "page" : undefined} onClick={(event) => followLink(event, openStream)}>
        <Icon name="chat" />
        <span className="sidebar-server-name-label"><span>{text("conversation.openStream")}</span></span>
      </a>
      <div className="sidebar-topbar-actions">
        {icon(text("conversation.previousTopic"), "back", previous)}
        {icon(text("conversation.nextTopic"), "chev", next)}
        {collapse === undefined ? null : icon(text("conversation.hideTopics"), "panel", collapse)}
      </div>
    </div>
    <div className="sidebar-search-wrap topic-search">
      <label className="search-field sidebar-search-trigger">
        <Icon name="search" />
        <input type="search" aria-label={text("conversation.searchTopics")} placeholder={text("conversation.searchTopics")} value={search} onChange={(event) => setSearch(event.target.value)} />
      </label>
      <TopicFilterMenu show={show} setShow={setShow} counts={counts} order={order} setOrder={setOrder} repositories={repositories} />
      <button className="sidebar-icon-button sidebar-new-button topic-new" type="button" aria-label={text("conversation.newTopic")} title={text("conversation.newTopic")}
        disabled={!canCreate} onClick={create}><Icon name="plus" /></button>
    </div>
    <SlidingTabs.Root className="sidebar-tabs-root" value={reading} onChange={(value) => setReading(value === "unread" ? "unread" : "all")}>
      <div className="sidebar-tabs topic-list-tabs">
        <SlidingTabs.Scroller revealKey={reading}>
          <SlidingTabs.List className="sidebar-tabs-list" aria-label={text("conversation.list")}>
            <SlidingTabs.Trigger value="all" className="sidebar-tab"><span className="sidebar-tab-name">{text("conversation.topicAll")}</span></SlidingTabs.Trigger>
            <SlidingTabs.Trigger value="unread" className="sidebar-tab">
              <span className="sidebar-tab-name">{text("conversation.unread")}</span>
              {unreadCount === 0 ? null : <span className="z-badge z-badge-variant-secondary sidebar-tab-count num" aria-hidden="true">{unreadCount}</span>}
            </SlidingTabs.Trigger>
          </SlidingTabs.List>
        </SlidingTabs.Scroller>
      </div>
      <SlidingTabs.Content value={reading} className="sidebar-tab-panel">
        <div className="topic-browser-scroll" ref={scroll} onScroll={(event) => {
          if (event.currentTarget.clientHeight > 0) top.current = event.currentTarget.scrollTop;
        }}>
          {matching.length === 0 ? <p className="rail-empty">{text("conversation.picker.empty")}</p> : null}
          <TopicList {...rows} list={show === "archived" ? archived : active} />
          {show !== "archived" && archived.length > 0 ? <details className="topic-picker-archived">
            <summary>{text("conversation.archived")}</summary>
            <TopicList {...rows} list={archived} />
          </details> : null}
        </div>
      </SlidingTabs.Content>
    </SlidingTabs.Root>
  </aside>;
}

export interface ThreadTab {
  readonly id: string;
  readonly title: string;
  readonly unread: number;
  readonly working: boolean;
  readonly waiting: boolean;
}

type RowMode = "tabs" | "compact" | "minimal";

const FADE = 24;
const COMPACT_BELOW = 200;
const MINIMAL_BELOW = 48;
const MENU_GAP = 3;
const MENU_BUTTON = 28;

function TabMark({ thread }: { readonly thread: ThreadTab }) {
  if (thread.waiting) return <span className="agent-threads-state agent-threads-state-waiting"><Icon name="question" /></span>;
  if (thread.working) return <span className="agent-threads-state agent-threads-state-working"><span className="agent-row-thinking-dots"><i /><i /><i /></span></span>;
  if (thread.unread > 0) return <span className="agent-threads-state agent-threads-unread" />;
  return <Icon name="chat" />;
}

function stop(event: { preventDefault(): void; stopPropagation(): void }) {
  event.preventDefault();
  event.stopPropagation();
}

function ThreadTabItem({ thread, href, close }: { readonly thread: ThreadTab; readonly href: string; readonly close: () => void }) {
  const pressed = useRef(false);
  return <SlidingTabs.Trigger value={thread.id} href={href} className="agent-threads-tab" data-thread-id={thread.id} title={thread.title}
    aria-label={thread.title}
    onAuxClick={(event: MouseEvent<HTMLElement>) => { if (event.button === 1) { event.preventDefault(); close(); } }}
    onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      event.preventDefault();
      close();
    }}>
    <span className="agent-threads-tab-close" aria-hidden="true" title={text("conversation.closeThread", { topic: thread.title })}
      onPointerDown={(event: PointerEvent<HTMLSpanElement>) => { stop(event); pressed.current = true; }}
      onMouseDown={stop}
      onClick={(event: MouseEvent<HTMLSpanElement>) => { stop(event); if (pressed.current) close(); pressed.current = false; }}>
      <span className="agent-threads-tab-icon"><TabMark thread={thread} /></span>
      <svg className="agent-threads-tab-x" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
    </span>
    <span className="agent-threads-tab-title">{thread.title}</span>
  </SlidingTabs.Trigger>;
}

function ThreadStrip({ threads, current, hrefOf, open, close }: {
  readonly threads: readonly ThreadTab[];
  readonly current: string | null;
  readonly hrefOf: (id: string) => string;
  readonly open: (id: string) => void;
  readonly close: (id: string) => void;
}) {
  const list = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const element = list.current;
    if (element === null) return;
    const edges = () => {
      const max = element.scrollWidth - element.clientWidth;
      element.toggleAttribute("data-more-before", element.scrollLeft > 1);
      element.toggleAttribute("data-more-after", element.scrollLeft < max - 1);
    };
    const reveal = () => {
      const tab = element.querySelector<HTMLElement>('.agent-threads-tab[aria-selected="true"]');
      if (tab !== null) {
        const start = tab.offsetLeft - FADE;
        const end = tab.offsetLeft + tab.offsetWidth + FADE - element.clientWidth;
        if (start < element.scrollLeft) element.scrollLeft = start;
        else if (end > element.scrollLeft) element.scrollLeft = end;
      }
      edges();
    };
    reveal();
    element.addEventListener("scroll", edges, { passive: true });
    const wheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY) || element.scrollWidth <= element.clientWidth) return;
      event.preventDefault();
      element.scrollLeft += event.deltaY;
    };
    element.addEventListener("wheel", wheel, { passive: false });
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reveal);
    sizes?.observe(element);
    return () => {
      element.removeEventListener("scroll", edges);
      element.removeEventListener("wheel", wheel);
      sizes?.disconnect();
    };
  }, [current, threads.length]);
  return <div className="agent-threads-tabs-area">
    <SlidingTabs.Root className="agent-threads-tabs-root" value={current ?? ""} activationMode="automatic" onChange={(id) => { if (id !== "") open(id); }}>
      <SlidingTabs.List listRef={list} className="agent-threads-tabs" indicatorClassName="agent-threads-fill" aria-label={text("conversation.topicTabs")}>
        {threads.map((thread) => <ThreadTabItem key={thread.id} thread={thread} href={hrefOf(thread.id)} close={() => close(thread.id)} />)}
      </SlidingTabs.List>
    </SlidingTabs.Root>
  </div>;
}

function ThreadMenu({ mode, threads, current, open, openStream }: {
  readonly mode: RowMode;
  readonly threads: readonly ThreadTab[];
  readonly current: string | null;
  readonly open: (id: string) => void;
  readonly openStream: () => void;
}) {
  const active = threads.find((thread) => thread.id === current);
  const switcher = mode === "compact" ? active : undefined;
  const unread = threads.some((thread) => thread.unread > 0 && thread.id !== current);
  const all = text(unread ? "conversation.allTopicTabsUnread" : "conversation.allTopicTabs");
  return <Menu label={text("conversation.topicTabs")} className="agent-threads-menu"
    trigger={(props) => switcher === undefined
      ? <button {...props} type="button" className={buttonClass("ghost", "icon-sm", "agent-threads-icon-button agent-threads-menu-button")} aria-label={all} title={all}>
        <Icon name="down" />
        {unread ? <span className="agent-threads-menu-unread" aria-hidden="true" /> : null}
      </button>
      : <button {...props} type="button" className={buttonClass("ghost", "sm", "agent-threads-switcher")} title={switcher.title}
        aria-label={text("conversation.currentTopicTab", { topic: switcher.title })}>
        <span className="agent-threads-switcher-icon" aria-hidden="true"><TabMark thread={switcher} /></span>
        <span className="agent-threads-tab-title">{switcher.title}</span>
        <svg className="agent-threads-switcher-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9.5l6 6 6-6" /></svg>
        {unread ? <span className="agent-threads-menu-unread" aria-hidden="true" /> : null}
      </button>}>
    <MenuItem current={current === null} onSelect={openStream}>
      <Icon name="chat" />
      <span>{text("conversation.openStream")}</span>
    </MenuItem>
    {threads.length === 0 ? null : <>
      <MenuSeparator />
      <div className="agent-threads-menu-list">
        {threads.map((thread) => <MenuItem key={thread.id} className="agent-threads-menu-item" current={thread.id === current} onSelect={() => open(thread.id)}>
          <span className="agent-threads-menu-title">{thread.title}</span>
          {thread.unread > 0 && thread.id !== current ? <span className="agent-threads-state agent-threads-unread" aria-hidden="true" /> : null}
        </MenuItem>)}
      </div>
    </>}
  </Menu>;
}

export function ThreadTabs({ threads, current, hrefOf, open, close, openStream }: {
  readonly threads: readonly ThreadTab[];
  readonly current: string | null;
  readonly hrefOf: (id: string) => string;
  readonly open: (id: string) => void;
  readonly close: (id: string) => void;
  readonly openStream: () => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<RowMode>("tabs");
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null) return;
    const measure = () => {
      const free = element.getBoundingClientRect().width - MENU_BUTTON - MENU_GAP;
      setMeasured(free < MINIMAL_BELOW ? "minimal" : free < COMPACT_BELOW ? "compact" : "tabs");
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(measure);
    sizes.observe(element);
    return () => sizes.disconnect();
  }, []);
  const mode: RowMode = threads.length === 0 && measured === "compact" ? "tabs" : measured;
  return <div ref={row} className="agent-threads-header" data-mode={mode}>
    {mode === "tabs" && threads.length > 0 ? <ThreadStrip threads={threads} current={current} hrefOf={hrefOf} open={open} close={close} /> : null}
    <ThreadMenu mode={mode} threads={threads} current={current} open={open} openStream={openStream} />
  </div>;
}

export function ThreadShape() {
  return <TabShape selected='.agent-threads-tab[aria-selected="true"], .agent-threads-switcher'
    sized=".agent-threads-tabs, .agent-threads-tab, .agent-threads-switcher" scroller=".agent-threads-tabs" />;
}
