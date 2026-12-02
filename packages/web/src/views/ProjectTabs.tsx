import { text } from "@super-agent2/catalog";
import { type KeyboardEvent, type MouseEvent, type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RepositorySummary } from "../live/repository-summary.js";
import type { Project } from "../live/workspace-links.js";
import { Icon } from "../parts/icons.js";
import { buttonClass } from "../ui/Button.js";
import { cx } from "../ui/cx.js";
import { Menu, MenuItem, MenuSearch, MenuSeparator } from "../ui/Menu.js";
import { SlidingTabs } from "../ui/SlidingTabs.js";
import { TabShape } from "../ui/TabShape.js";
import { ProjectSelect, sameRepository } from "./ProjectSelect.js";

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

export const projectKey = (value: Project) => value === undefined ? "all" : value === null ? "daily" : `repo:${value.toLowerCase()}`;

export function ProjectAddMenu({ projects, creations, pin, busy = false, className }: {
  readonly projects: readonly ProjectItem[];
  readonly creations: readonly ProjectCreation[];
  readonly pin: (project: string) => void;
  readonly busy?: boolean;
  readonly className?: string;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const available = projects.filter((row) => !row.pinned && row.fixed !== true && (needle === "" || `${row.label} ${row.id}`.toLocaleLowerCase().includes(needle)));
  return <Menu label={text("workbench.openRepository")} placement="bottom-end" className="project-add-menu"
    trigger={(props) => <button {...props} type="button" className={cx(className ?? "sidebar-icon-button", "project-add")} disabled={busy}
      aria-label={text("workbench.openRepository")} title={text("workbench.openRepository")}><Icon name="plus" /></button>}>
    <MenuSearch label={text("workbench.filterRepositories")} value={query} change={setQuery} />
    <div className="project-select-list">
      {available.map((row) => <MenuItem key={row.id} className="project-add-option" onSelect={() => { setQuery(""); pin(row.id); }}>
        <Icon name="repo" /><span>{row.label}</span>
      </MenuItem>)}
    </div>
    {available.length === 0 ? <p className="project-select-empty">{text("workbench.noRepositories")}</p> : null}
    {creations.length === 0 ? null : <>
      <MenuSeparator />
      {creations.map((creation) => <MenuItem key={creation.key} className="project-add-create" onSelect={() => { setQuery(""); creation.open(); }}>
        <Icon name="plus" /><span>{creation.label}</span>
      </MenuItem>)}
    </>}
  </Menu>;
}

function TabMark({ project, summary }: { readonly project: Project; readonly summary: RepositorySummary | undefined }) {
  if (summary?.waiting) return <span className="agent-threads-state agent-threads-state-waiting" role="img" aria-label={text("workbench.mark.waits")}><Icon name="question" /></span>;
  if (summary?.working) return <span className="agent-threads-state agent-threads-state-working" role="img" aria-label={text("workbench.mark.runs")}><span className="agent-row-thinking-dots"><i /><i /><i /></span></span>;
  if ((summary?.unread ?? 0) > 0) return <span className="agent-threads-state agent-threads-unread" role="img" aria-label={text("conversation.unread")} />;
  return <Icon name={project === null ? "calendar" : project === undefined ? "chat" : "repo"} />;
}

type Drag = { pointer: number; name: string; start: number; index: number; width: number; active: boolean; timer?: number | undefined; element: HTMLElement };

const COMPACT_BELOW = 160;

function move(items: readonly string[], from: number, to: number): string[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

function stop(event: { preventDefault(): void; stopPropagation(): void }) {
  event.preventDefault();
  event.stopPropagation();
}

export interface RepositoryTabsProps {
  readonly projects: readonly ProjectItem[];
  readonly creations?: readonly ProjectCreation[];
  readonly summary: (project: Project) => RepositorySummary | undefined;
  readonly selected: Project;
  readonly select: (project: Project) => void;
  readonly pin: (project: string, pinned: boolean) => Promise<boolean>;
  readonly order: (projects: readonly string[]) => Promise<boolean>;
}

export function RepositoryTabs({ projects, creations = [], summary, selected, select, pin, order }: RepositoryTabsProps) {
  const [busy, setBusy] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement | null>(null);
  const positions = useRef(new Map<string, number>());
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const pressed = useRef(false);
  const [preview, setPreview] = useState<{ names: string[]; name: string; offset: number } | null>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const preventScroll = (event: TouchEvent) => { if (drag.current?.active) event.preventDefault(); };
    document.addEventListener("touchmove", preventScroll, { passive: false });
    return () => { document.removeEventListener("touchmove", preventScroll); if (drag.current !== null) window.clearTimeout(drag.current.timer); };
  }, []);
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null) return;
    const measure = () => {
      const width = element.getBoundingClientRect().width;
      setCompact(width > 0 && width < COMPACT_BELOW);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(measure);
    sizes.observe(element);
    return () => sizes.disconnect();
  }, []);
  const pinned = projects.filter((item) => item.pinned && item.fixed !== true);
  const fixed = projects.filter((item) => item.fixed === true);
  const names = pinned.map((item) => item.id);
  const displayed = preview === null ? pinned : preview.names.flatMap((name) => pinned.filter((item) => item.id === name));
  const shown = (id: string) => [...pinned, ...fixed].some((item) => sameRepository(item.id, id));
  const visiting = typeof selected === "string" && !shown(selected)
    ? projects.find((item) => sameRepository(item.id, selected)) ?? { id: selected, label: selected.split("/").at(-1) ?? selected, pinned: false }
    : undefined;
  useLayoutEffect(() => {
    const element = strip.current;
    if (element === null) return;
    const next = new Map<string, number>();
    for (const tab of element.querySelectorAll<HTMLElement>("[data-repository]")) {
      const name = tab.dataset["repository"]!;
      const left = tab.getBoundingClientRect().left;
      next.set(name, left);
      const previous = positions.current.get(name);
      if (preview !== null && name !== preview.name && previous !== undefined && previous !== left && typeof tab.animate === "function") {
        tab.animate([{ transform: `translateX(${previous - left}px)` }, { transform: "translateX(0)" }], { duration: 120, easing: "ease-out" });
      }
    }
    positions.current = next;
    const edges = () => {
      const max = element.scrollWidth - element.clientWidth;
      element.toggleAttribute("data-more-before", element.scrollLeft > 1);
      element.toggleAttribute("data-more-after", element.scrollLeft < max - 1);
    };
    edges();
    element.addEventListener("scroll", edges, { passive: true });
    return () => element.removeEventListener("scroll", edges);
  });
  useLayoutEffect(() => {
    const element = strip.current;
    const tab = element?.querySelector<HTMLElement>('.repository-tab[aria-selected="true"]');
    if (element == null || tab == null) return;
    const start = tab.offsetLeft - 24;
    const end = tab.offsetLeft + tab.offsetWidth + 24 - element.clientWidth;
    if (start < element.scrollLeft) element.scrollLeft = start;
    else if (end > element.scrollLeft) element.scrollLeft = end;
  }, [selected, compact, names.length]);
  const saveOrder = async (next: string[]) => {
    if (busy || next.every((name, index) => name === names[index])) return;
    setBusy(true);
    try { await order(next); } finally { setBusy(false); }
  };
  const change = async (name: string, next: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      if (await pin(name, next)) {
        if (next) select(name);
        else if (sameRepository(selected, name)) select(undefined);
      }
    } finally { setBusy(false); }
  };
  const tab = (value: Project, label: string, local = false, fixedTab = false) => {
    const closable = typeof value === "string" && !fixedTab && !busy;
    const dragging = preview !== null && preview.name === value;
    const current = summary(value);
    const attention = current?.waiting ? "waiting" : undefined;
    return <SlidingTabs.Trigger key={projectKey(value)} value={projectKey(value)} className="agent-threads-tab repository-tab" title={typeof value === "string" ? value : label} aria-label={label}
      data-repository={typeof value === "string" ? value : undefined} data-dragged={dragging ? "" : undefined} data-attention={attention}
      style={dragging ? { transform: `translateX(${preview.offset}px)`, zIndex: 3 } : undefined}
      onClick={(event: MouseEvent<HTMLElement>) => { if (suppressClick.current) { suppressClick.current = false; event.preventDefault(); } }}
      onAuxClick={(event: MouseEvent<HTMLElement>) => { if (closable && event.button === 1) { event.preventDefault(); void change(value, false); } }}
      onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
        if (closable && (event.key === "Delete" || event.key === "Backspace")) {
          event.preventDefault();
          void change(value, false);
          return;
        }
        if (typeof value !== "string" || fixedTab || !event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
        stop(event);
        const index = names.indexOf(value);
        const target = Math.max(0, Math.min(names.length - 1, index + (event.key === "ArrowLeft" ? -1 : 1)));
        void saveOrder(move(names, index, target));
      }}
      onPointerDown={(event: PointerEvent<HTMLElement>) => {
        if (typeof value !== "string" || fixedTab || busy || event.button !== 0) return;
        const element = event.currentTarget;
        const state: Drag = { pointer: event.pointerId, name: value, start: event.clientX, index: names.indexOf(value), width: element.getBoundingClientRect().width || 140, active: false, element, timer: undefined };
        drag.current = state;
        if (event.pointerType === "touch") state.timer = window.setTimeout(() => { if (drag.current === state) { state.active = true; element.setPointerCapture(state.pointer); setPreview({ names, name: value, offset: 0 }); } }, 500);
        else element.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event: PointerEvent<HTMLElement>) => {
        const state = drag.current;
        if (state === null || state.pointer !== event.pointerId) return;
        const delta = event.clientX - state.start;
        if (!state.active && event.pointerType === "touch" && Math.abs(delta) > 6) { window.clearTimeout(state.timer); drag.current = null; return; }
        if (!state.active && event.pointerType !== "touch" && Math.abs(delta) > 6) state.active = true;
        if (!state.active) return;
        const target = Math.max(0, Math.min(names.length - 1, state.index + Math.round(delta / state.width)));
        setPreview({ names: move(names, state.index, target), name: state.name, offset: delta - (target - state.index) * state.width });
      }}
      onPointerUp={(event: PointerEvent<HTMLElement>) => {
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
      {closable ? <span className="agent-threads-tab-close repository-tab-close" aria-hidden="true" title={text("repositories.unpinLabel", { repository: value })}
        onPointerDown={(event: PointerEvent<HTMLSpanElement>) => { stop(event); pressed.current = true; }}
        onMouseDown={stop}
        onClick={(event: MouseEvent<HTMLSpanElement>) => { stop(event); if (pressed.current) void change(value, false); pressed.current = false; }}>
        <span className="agent-threads-tab-icon"><TabMark project={value} summary={current} /></span>
        <svg className="agent-threads-tab-x" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
      </span> : <span className="agent-threads-tab-close repository-tab-mark" aria-hidden={current?.waiting || current?.working || (current?.unread ?? 0) > 0 ? undefined : true}>
        <span className="agent-threads-tab-icon"><TabMark project={value} summary={current} /></span>
      </span>}
      <span className="agent-threads-tab-title">{label}</span>
      {local ? <span className="z-badge z-badge-variant-secondary repository-tab-local">{text("workbench.local")}</span> : null}
    </SlidingTabs.Trigger>;
  };
  const addable = projects.some((item) => !item.pinned && item.fixed !== true) || creations.length > 0;
  return <div ref={row} className="agent-threads-header repository-tabs" data-mode={compact ? "compact" : "tabs"}>
    {compact ? <ProjectSelect className="agent-threads-switcher repository-switcher" projects={projects} selected={selected} select={select} /> : <div className="agent-threads-tabs-area">
      <SlidingTabs.Root className="agent-threads-tabs-root" value={projectKey(selected)} activationMode="manual" onChange={(key) => {
        if (key === "all") select(undefined);
        else if (key === "daily") select(null);
        else {
          const found = projects.find((item) => projectKey(item.id) === key) ?? (visiting !== undefined && projectKey(visiting.id) === key ? visiting : undefined);
          if (found !== undefined) select(found.id);
        }
      }}>
        <SlidingTabs.List listRef={strip} className="agent-threads-tabs" indicatorClassName="agent-threads-fill" aria-label={text("conversation.repository")}>
          {tab(undefined, text("workbench.all"))}
          {tab(null, text("conversation.daily"))}
          {displayed.map((item) => tab(item.id, item.label, item.local === true))}
          {fixed.map((item) => tab(item.id, item.label, item.local === true, true))}
          {visiting === undefined ? null : tab(visiting.id, visiting.label, visiting.local === true, true)}
        </SlidingTabs.List>
      </SlidingTabs.Root>
    </div>}
    {addable ? <ProjectAddMenu className={buttonClass("ghost", "icon-sm", "agent-threads-icon-button")} projects={projects} creations={creations} busy={busy} pin={(project) => void change(project, true)} /> : null}
  </div>;
}

export function RepositoryShape() {
  return <TabShape selected='.repository-tab[aria-selected="true"]' sized=".agent-threads-tabs, .repository-tab, .repository-switcher" scroller=".agent-threads-tabs" />;
}
