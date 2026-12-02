import { text } from "@super-agent2/catalog";
import type { Conversation, TopicScope } from "@super-agent2/protocol";
import { type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../parts/icons.js";
import { followLink } from "../parts/Shell.js";
import { clockOf, dayLabel } from "./Entries.js";
import { TopicActionButton, type TopicEdit, titleOf } from "./TopicActions.js";

function whenOf(at: number, now: number): string {
  const date = new Date(at);
  const today = new Date(now);
  return date.toDateString() === today.toDateString() ? clockOf(at)
    : dayLabel({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), relative: null }, today.getFullYear());
}

interface TopicListProps {
  readonly list: readonly Conversation[];
  readonly current: string | null;
  readonly hrefOf: (conversation: string) => string;
  readonly open: (conversation: string) => void;
  readonly now: number;
  readonly scope: TopicScope;
  readonly edit: (topic: TopicEdit) => void;
  readonly awaiting: ReadonlySet<string>;
  readonly unread: (topic: Conversation) => boolean;
  readonly repositoryLabel?: ((repository: string) => string) | undefined;
}

export function TopicList({ list, current, hrefOf, open, now, scope, edit, awaiting, unread, repositoryLabel }: TopicListProps) {
  return <ul className="topic-rows">
    {list.map((topic) => {
      const waiting = awaiting.has(topic.id) || topic.preview?.awaitingAnswer === true;
      const repository = scope.kind === "code" ? topic.repository ?? (topic.needsRepository === true ? text("conversation.repository.pending") : null) : null;
      const preview = topic.preview?.text ?? "";
      const isUnread = unread(topic);
      const at = topic.preview?.at ?? topic.updatedAt;
      return <li className="topic-row" key={topic.id}>
        <a className="topic-row-link" href={hrefOf(topic.id)} aria-current={topic.id === current ? "page" : undefined}
          title={repository === null ? titleOf(topic) : `${titleOf(topic)} · ${repository}`}
          onClick={(event) => followLink(event, () => open(topic.id))}>
          <span className="topic-mark" aria-hidden="true">
            <Icon name={scope.kind === "daily" ? "calendar" : "repo"} size={16} />
            {isUnread ? <span className="topic-unread" /> : null}
          </span>
          <span className="topic-row-copy">
            <span className="topic-row-heading">
              <strong className="ui-text-truncate">{titleOf(topic)}</strong>
              {isUnread ? <span className="sr-only">{text("conversation.unread")}</span> : null}
              <time className="num" dateTime={new Date(at).toISOString()}>{whenOf(at, now)}</time>
            </span>
            <span className="topic-row-preview">
              {waiting ? <span className="topic-waiting">{text("conversation.waitingOwner")}</span>
                : topic.state === "working" ? <span className="dot dot--ok" role="img" aria-label={text("conversation.answering")} /> : null}
              {repository === null ? null : <span className="topic-row-repository ui-text-truncate" title={repository}>{repositoryLabel?.(repository) ?? repository.split("/").at(-1)}</span>}
              <span className="ui-text-truncate">{preview}</span>
            </span>
          </span>
        </a>
        <TopicActionButton topic={topic} edit={edit} />
      </li>;
    })}
  </ul>;
}

interface TopicBrowserProps extends TopicListProps {
  readonly id: string;
  readonly shown: boolean;
  readonly footer?: ReactNode;
  readonly previous?: (() => void) | undefined;
  readonly next?: (() => void) | undefined;
  readonly collapse?: (() => void) | undefined;
  readonly create: () => void;
  readonly canCreate: boolean;
  readonly streamHref: string;
  readonly openStream: () => void;
}

export function TopicBrowser({ id, shown, footer, previous, next, collapse, create, canCreate, streamHref, openStream, ...rows }: TopicBrowserProps) {
  const [search, setSearch] = useState("");
  const [reading, setReading] = useState<"all" | "unread">("all");
  const [filter, setFilter] = useState<"any" | "waiting" | "archived">("any");
  const [order, setOrder] = useState<"recent" | "title">("recent");
  const menuGroup = useId();
  const scroll = useRef<HTMLDivElement>(null);
  const top = useRef(0);
  const query = search.trim().toLocaleLowerCase();
  const sorted = useMemo(() => order === "recent" ? rows.list : [...rows.list].sort((a, b) => titleOf(a).localeCompare(titleOf(b), "zh-CN")), [order, rows.list]);
  const matching = sorted.filter((topic) => {
    if (reading === "unread" && !rows.unread(topic)) return false;
    if (filter === "waiting" && !rows.awaiting.has(topic.id) && topic.preview?.awaitingAnswer !== true) return false;
    if (filter === "archived" && topic.topicState !== "archived") return false;
    return query === "" || [titleOf(topic), topic.repository, topic.preview?.text].some((value) => value?.toLocaleLowerCase().includes(query));
  });
  const active = matching.filter((topic) => topic.topicState !== "archived");
  const archived = matching.filter((topic) => topic.topicState === "archived");
  const unreadCount = rows.list.filter((topic) => topic.topicState !== "archived" && rows.unread(topic)).length;
  useLayoutEffect(() => {
    if (shown && scroll.current !== null) scroll.current.scrollTop = top.current;
  }, [shown]);
  return <aside className="topic-browser" id={id} aria-label={text("conversation.list")} onKeyDown={(event) => {
    if (event.key !== "Escape") return;
    const menu = event.currentTarget.querySelector<HTMLDetailsElement>(".topic-menu[open]");
    if (menu === null) return;
    event.stopPropagation();
    menu.open = false;
    menu.querySelector("summary")?.focus();
  }}>
    <div className="topic-browser-toolbar">
      <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button topic-icon" type="button" aria-label={text("conversation.previousTopic")} title={text("conversation.previousTopic")} disabled={previous === undefined} onClick={previous}><Icon name="back" size={16} /></button>
      <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button topic-icon" type="button" aria-label={text("conversation.nextTopic")} title={text("conversation.nextTopic")} disabled={next === undefined} onClick={next}><Icon name="chev" size={16} /></button>
      <span className="spacer" />
      {collapse === undefined ? null : <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button topic-icon" type="button" aria-label={text("conversation.hideTopics")} title={text("conversation.hideTopics")} onClick={collapse}><Icon name="panel" size={16} /></button>}
    </div>
    <div className="topic-search-row">
      <div className="topic-search">
        <Icon name="search" size={16} />
        <input type="search" aria-label={text("conversation.searchTopics")} placeholder={text("conversation.searchTopics")} value={search} onChange={(event) => setSearch(event.target.value)} />
        <details className="topic-menu" name={menuGroup}>
          <summary className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button topic-icon" data-filtered={filter !== "any" || undefined} aria-label={text("conversation.topicFilters")} title={text("conversation.topicFilters")}><Icon name="filter" size={16} /></summary>
          <div className="topic-menu-popover">
            {([["any", "conversation.topicAll"], ["waiting", "conversation.waitingOwner"], ["archived", "conversation.archived"]] as const).map(([value, label]) =>
              <button className="topic-menu-option" type="button" key={value} aria-pressed={filter === value} onClick={(event) => {
                setFilter(value); event.currentTarget.closest("details")!.open = false;
              }}>{text(label)}</button>)}
          </div>
        </details>
      </div>
      <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button topic-new" type="button" aria-label={text("conversation.newTopic")} title={text("conversation.newTopic")} disabled={!canCreate} onClick={create}><Icon name="plus" size={20} /></button>
    </div>
    <div className="topic-list-tabs">
      <button type="button" aria-pressed={reading === "all"} onClick={() => setReading("all")}>{text("conversation.topicAll")}</button>
      <button type="button" aria-pressed={reading === "unread"} onClick={() => setReading("unread")}>{text("conversation.unread")}
        {unreadCount === 0 ? null : <span className="topic-unread-count num">{unreadCount}</span>}
      </button>
      <span className="spacer" />
      <details className="topic-menu" name={menuGroup}>
        <summary className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button topic-icon" aria-label={text("conversation.topicSettings")} title={text("conversation.topicSettings")}><Icon name="sliders" size={16} /></summary>
        <div className="topic-menu-popover">
          {([["recent", "conversation.topicRecentOrder"], ["title", "conversation.topicTitleOrder"]] as const).map(([value, label]) =>
            <button className="topic-menu-option" type="button" key={value} aria-pressed={order === value} onClick={(event) => {
              setOrder(value); event.currentTarget.closest("details")!.open = false;
            }}>{text(label)}</button>)}
        </div>
      </details>
    </div>
    <div className="topic-browser-scroll" ref={scroll} onScroll={(event) => {
      if (event.currentTarget.clientHeight > 0) top.current = event.currentTarget.scrollTop;
    }}>
      {matching.length === 0 ? <p className="rail-empty">{text("conversation.picker.empty")}</p> : null}
      <TopicList {...rows} list={filter === "archived" ? archived : active} />
      {filter !== "archived" && archived.length > 0 ? <details className="topic-picker-archived">
        <summary>{text("conversation.archived")}</summary>
        <TopicList {...rows} list={archived} />
      </details> : null}
    </div>
    <div className="topic-browser-footer">
      <a className="ui-button ui-button-variant-ghost ui-button-size-sm topic-stream-link" href={streamHref} onClick={(event) => followLink(event, openStream)}>
        <Icon name="chat" size={16} />{text("conversation.openStream")}
      </a>
      {footer}
    </div>
  </aside>;
}

export function ThreadTabs({ threads, current, hrefOf, open, close }: {
  readonly threads: readonly { id: string; title: string }[];
  readonly current: string | null;
  readonly hrefOf: (id: string) => string;
  readonly open: (id: string) => void;
  readonly close: (id: string) => void;
}) {
  if (threads.length === 0) return null;
  return <div className="thread-tabs" role="tablist" aria-label={text("conversation.topicTabs")}>
    {threads.map(({ id, title }, index) => {
      const active = id === current;
      return <div key={id} className={active ? "workspace-tab thread-tab is-active" : "workspace-tab thread-tab"}>
        <a role="tab" aria-selected={active} tabIndex={active || current === null && index === 0 ? 0 : -1}
          href={hrefOf(id)} title={title} onClick={(event) => followLink(event, () => open(id))}
          onKeyDown={(event) => {
            const next = event.key === "ArrowRight" ? (index + 1) % threads.length
              : event.key === "ArrowLeft" ? (index + threads.length - 1) % threads.length
              : event.key === "Home" ? 0 : event.key === "End" ? threads.length - 1 : undefined;
            if (next === undefined) return;
            event.preventDefault();
            const tabs = event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]');
            open(threads[next]!.id);
            tabs?.[next]?.focus();
          }}>
          <span className={active ? "conv-title ui-text-truncate" : "ui-text-truncate"}>{title}</span>
        </a>
        <button className="workspace-tab-close" type="button" aria-label={text("conversation.closeThread", { topic: title })}
          onClick={() => close(id)}><Icon name="x" /></button>
      </div>;
    })}
  </div>;
}
