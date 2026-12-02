import { text } from "@super-agent2/catalog";
import { type Conversation, type Ticket, ticketProject } from "@super-agent2/protocol";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { WaitingState } from "../live/waiting.js";
import { Icon } from "../parts/icons.js";
import { SlidingTabs } from "../ui/SlidingTabs.js";

export interface ProjectItem {
  readonly id: string;
  readonly label: string;
  readonly pinned: boolean;
  readonly local?: boolean;
  readonly fixed?: boolean;
}

export interface ProjectCreation {
  readonly key: string;
  readonly label: string;
  readonly open: () => void;
}

interface ProjectTabsProps {
  readonly projects: readonly ProjectItem[];
  readonly daily?: boolean;
  readonly compact?: boolean;
  readonly label?: string;
  readonly addLabel?: string;
  readonly filterLabel?: string;
  readonly closeLabel?: (project: string) => string;
  readonly creations?: readonly ProjectCreation[];
  readonly tickets: readonly Ticket[];
  readonly topics: readonly Conversation[];
  readonly waiting: WaitingState;
  readonly selected: string | null | undefined;
  readonly select: (repository: string | null | undefined) => void;
  readonly pin: (repository: string, pinned: boolean) => Promise<boolean>;
  readonly order: (repositories: readonly string[]) => Promise<boolean>;
}

const keyOf = (value: string | null | undefined) => value === undefined ? "all" : value === null ? "daily" : `repo:${value.toLowerCase()}`;

function belongs(scope: string | null | undefined, value: string | null): boolean {
  return scope === undefined || (scope?.toLowerCase() ?? null) === (value?.toLowerCase() ?? null);
}

export function ProjectTabs({ projects, daily = true, compact = false, label: tabsLabel, addLabel, filterLabel, closeLabel, creations = [], tickets, topics, waiting, selected, select, pin, order }: ProjectTabsProps) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  const drag = useRef<{ pointer: number; name: string; start: number; index: number; width: number; active: boolean; timer?: number; element: HTMLElement } | null>(null);
  const suppressClick = useRef(false);
  const [preview, setPreview] = useState<{ names: string[]; name: string; offset: number } | null>(null);
  useEffect(() => {
    const preventScroll = (event: TouchEvent) => { if (drag.current?.active) event.preventDefault(); };
    document.addEventListener("touchmove", preventScroll, { passive: false });
    return () => { document.removeEventListener("touchmove", preventScroll); if (drag.current !== null) window.clearTimeout(drag.current.timer); };
  }, []);
  const all = useMemo(() => {
    const map = new Map(tickets.map((ticket) => [ticket.id, ticket]));
    for (const card of waiting.cards) if (card.kind !== "hold") map.set(card.ticket.id, card.ticket);
    return [...map.values()];
  }, [tickets, waiting.cards]);
  const pinned = projects.filter((row) => row.pinned && row.fixed !== true);
  const fixed = projects.filter((row) => row.fixed === true);
  const names = pinned.map((row) => row.id);
  const displayed = preview === null ? pinned : preview.names.map((name) => pinned.find((row) => row.id === name)).filter((row): row is ProjectItem => row !== undefined);
  const shown = (id: string) => [...pinned, ...fixed].some((row) => row.id.toLowerCase() === id.toLowerCase());
  const visiting = typeof selected === "string" && !shown(selected)
    ? projects.find((row) => row.id.toLowerCase() === selected.toLowerCase()) ?? { id: selected, label: selected.split("/").at(-1) ?? selected, pinned: false }
    : undefined;
  const move = (items: readonly string[], from: number, to: number) => {
    const next = [...items];
    const [item] = next.splice(from, 1);
    if (item !== undefined) next.splice(to, 0, item);
    return next;
  };
  const saveOrder = async (next: string[]) => {
    if (busy || next.every((name, index) => name === names[index])) return;
    setBusy(true);
    try { await order(next); } finally { setBusy(false); }
  };
  useLayoutEffect(() => {
    const next = new Map<string, number>();
    for (const element of strip.current?.querySelectorAll<HTMLElement>("[data-repository]") ?? []) {
      const name = element.dataset.repository!;
      const left = element.getBoundingClientRect().left;
      next.set(name, left);
      const previous = positions.current.get(name);
      if (preview !== null && name !== preview.name && previous !== undefined && previous !== left && typeof element.animate === "function") {
        element.animate([{ transform: `translateX(${previous - left}px)` }, { transform: "translateX(0)" }], { duration: 120, easing: "ease-out" });
      }
    }
    positions.current = next;
  });
  const available = projects.filter((row) => !row.pinned && row.fixed !== true && `${row.label} ${row.id}`.toLowerCase().includes(filter.toLowerCase()));
  const change = async (name: string, next: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      if (await pin(name, next)) {
        if (next) { select(name); setOpen(false); setFilter(""); }
        else if (selected?.toLowerCase() === name.toLowerCase()) select(undefined);
      }
    } finally { setBusy(false); }
  };
  const tab = (value: string | null | undefined, label: string, local = false, fixedTab = false) => {
    const matching = all.filter((ticket) => belongs(value, ticketProject(ticket)));
    const waits = daily && topics.some((topic) => belongs(value, topic.repository) && (topic.pendingQuestions?.length ?? 0) > 0 && (value !== null || topic.needsRepository !== true)) || matching.some((ticket) => waiting.cards.some((card) => card.kind !== "hold" && card.ticket.id === ticket.id)) || (value == null && waiting.cards.some((card) => card.kind === "hold"));
    const running = matching.some((ticket) => ticket.state !== "pending") || topics.some((topic) => belongs(value, topic.repository) && topic.state === "working");
    const active = selected === value || (typeof selected === "string" && typeof value === "string" && selected.toLowerCase() === value.toLowerCase());
    const closable = typeof value === "string" && !fixedTab;
    return <div data-repository={typeof value === "string" ? value : undefined} key={keyOf(value)} className={`wb-tab${active ? " is-active" : ""}${preview !== null && preview.name === value ? " is-dragging" : ""}`}
      style={preview !== null && preview.name === value ? { transform: `translateX(${preview.offset}px)` } : undefined}>
      <SlidingTabs.Trigger value={keyOf(value)} className="sidebar-tab wb-tab-select" title={typeof value === "string" ? value : label} aria-label={label}
        onClick={(event) => { if (suppressClick.current) { suppressClick.current = false; event.preventDefault(); } }}
        onKeyDown={(event) => {
          if (closable && (event.key === "Delete" || event.key === "Backspace")) {
            event.preventDefault();
            void change(value, false);
            return;
          }
          if (typeof value !== "string" || fixedTab || !event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
          event.preventDefault();
          event.stopPropagation();
          const index = names.indexOf(value);
          const target = Math.max(0, Math.min(names.length - 1, index + (event.key === "ArrowLeft" ? -1 : 1)));
          void saveOrder(move(names, index, target));
        }}
        onPointerDown={(event) => {
          if (typeof value !== "string" || fixedTab || busy || event.button !== 0) return;
          const element = event.currentTarget;
          const state = { pointer: event.pointerId, name: value, start: event.clientX, index: names.indexOf(value), width: element.parentElement?.getBoundingClientRect().width || 160, active: false, element, timer: undefined as number | undefined };
          drag.current = state;
          if (event.pointerType === "touch") state.timer = window.setTimeout(() => { if (drag.current === state) { state.active = true; element.setPointerCapture(state.pointer); setPreview({ names, name: value, offset: 0 }); } }, 500);
          else element.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const state = drag.current;
          if (state === null || state.pointer !== event.pointerId) return;
          const delta = event.clientX - state.start;
          if (!state.active && event.pointerType === "touch" && Math.abs(delta) > 6) { window.clearTimeout(state.timer); drag.current = null; return; }
          if (!state.active && event.pointerType !== "touch" && Math.abs(delta) > 6) state.active = true;
          if (!state.active) return;
          const target = Math.max(0, Math.min(names.length - 1, state.index + Math.round(delta / state.width)));
          setPreview({ names: move(names, state.index, target), name: state.name, offset: delta - (target - state.index) * state.width });
        }}
        onPointerUp={(event) => {
          const state = drag.current;
          if (state === null || state.pointer !== event.pointerId) return;
          window.clearTimeout(state.timer);
          drag.current = null;
          if (state.active) {
            suppressClick.current = true;
            const target = Math.max(0, Math.min(names.length - 1, state.index + Math.round((event.clientX - state.start) / state.width)));
            void saveOrder(move(names, state.index, target));
            window.setTimeout(() => { suppressClick.current = false; }, 0);
          }
          setPreview(null);
        }}
        onPointerCancel={() => { if (drag.current !== null) window.clearTimeout(drag.current.timer); drag.current = null; setPreview(null); }}
        onLostPointerCapture={() => { if (drag.current !== null) window.clearTimeout(drag.current.timer); drag.current = null; setPreview(null); }}>
        <span className={`dot dot--${waits ? "warn" : running ? "ok" : "mute"}`} role="img" aria-label={text(waits ? "workbench.mark.waits" : running ? "workbench.mark.runs" : "workbench.mark.idle")} />
        <span className="sidebar-tab-name">{label}</span>{local ? <span className="z-badge z-badge-variant-secondary wb-tab-local">{text("workbench.local")}</span> : null}{!compact && matching.length > 0 ? <span className="z-badge sidebar-tab-count num">{matching.length}</span> : null}
      </SlidingTabs.Trigger>
      {closable ? <button type="button" className="wb-tab-close" tabIndex={-1} aria-label={closeLabel === undefined ? text("workbench.closeRepository", { repository: value }) : closeLabel(value)} title={closeLabel === undefined ? text("workbench.closeRepository", { repository: value }) : closeLabel(value)} disabled={busy} onClick={() => void change(value, false)}><Icon name="x" /></button> : null}
    </div>;
  };
  return <div className={compact ? "wb-tabs sidebar-tabs wb-tabs--compact" : "wb-tabs sidebar-tabs"}>
    <SlidingTabs.Root className="sidebar-tabs-root" value={keyOf(selected)} activationMode="manual" onChange={(key) => {
      if (key === "all") select(undefined);
      else if (key === "daily") select(null);
      else {
        const row = projects.find((item) => keyOf(item.id) === key);
        if (row !== undefined) select(row.id);
      }
    }}>
      <SlidingTabs.Scroller className="wb-tabs-scroll" revealKey={`${keyOf(selected)} ${JSON.stringify([...names, ...fixed.map((row) => row.id), visiting?.id])}`}>
        <SlidingTabs.List listRef={strip} className="sidebar-tabs-list wb-tabs-list" aria-label={tabsLabel ?? text("conversation.repository")}>
          {tab(undefined, text("workbench.all"))}{daily ? tab(null, text("conversation.daily")) : null}{displayed.map((row) => tab(row.id, row.label, row.local === true))}{fixed.map((row) => tab(row.id, row.label, row.local === true, true))}{visiting === undefined ? null : tab(visiting.id, visiting.label, visiting.local === true, true)}
        </SlidingTabs.List>
      </SlidingTabs.Scroller>
    </SlidingTabs.Root>
    <div className="wb-add-wrap" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
      <button type="button" className="sidebar-icon-button wb-add" aria-label={addLabel ?? text("workbench.openRepository")} title={addLabel ?? text("workbench.openRepository")} aria-expanded={open} disabled={busy} onClick={() => setOpen(!open)}><Icon name="plus" /></button>
      {open ? <div className="ui-action-menu wb-repo-menu" data-expanded="" ref={menu} onKeyDown={(event) => {
        if (event.key === "Escape") { setOpen(false); return; }
        if (event.key === "Enter" && event.target instanceof HTMLInputElement && available[0] !== undefined) {
          event.preventDefault();
          void change(available[0].id, true);
          return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>(".wb-repo-option") ?? [])];
        if (items.length === 0) return;
        event.preventDefault();
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        items[index < 0 ? (event.key === "ArrowDown" ? 0 : items.length - 1) : (index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      }}>
        <input autoFocus className="ui-input" data-size="md" aria-label={filterLabel ?? text("workbench.filterRepositories")} value={filter} onChange={(event) => setFilter(event.target.value)} />
        <div className="wb-repo-options">{available.map((row) => <button type="button" className="wb-repo-option" key={row.id} title={row.id} disabled={busy} onClick={() => void change(row.id, true)}>{row.label}{row.local === true ? <span className="wb-tab-local">{text("workbench.local")}</span> : null}</button>)}</div>
        {available.length === 0 ? <span className="muted">{text(creations.length > 0 ? "flows.noProjects" : "workbench.noRepositories")}</span> : null}
        {creations.length === 0 ? null : <div className="wb-repo-creations">{creations.map((creation) => <button type="button" className="wb-repo-option wb-repo-create" key={creation.key} disabled={busy} onClick={() => { setOpen(false); setFilter(""); creation.open(); }}><Icon name="plus" />{creation.label}</button>)}</div>}
      </div> : null}
    </div>
  </div>;
}
