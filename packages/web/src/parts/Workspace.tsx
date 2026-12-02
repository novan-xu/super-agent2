import { text } from "@super-agent2/catalog";
import { type CSSProperties, type DragEvent, type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { activeTab, dividerSize, equalSizes, fitSizes, layouts, locateTab, paneMinimum, resizePanes, type Layout, type PageTab, type Workspace } from "../live/workspace.js";
import { Icon, type IconName } from "./icons.js";
import { addressPath } from "./route.js";
import { followLink } from "./Shell.js";

interface WorkspaceProps {
  readonly workspace: Workspace;
  readonly hidden: boolean;
  readonly title: (tab: PageTab) => string;
  readonly icon: (tab: PageTab) => IconName;
  readonly layout: (mode: Layout) => void;
  readonly reset: () => void;
  readonly resize: (mode: Layout, sizes: readonly number[]) => void;
  readonly focus: (pane: number) => void;
  readonly toggleLink: (pane: number) => void;
  readonly select: (pane: number, tab: string) => void;
  readonly close: (pane: number, tab: string) => void;
  readonly move: (tab: string, pane: number, before?: string) => void;
  readonly launcher: ReactNode;
  readonly page: (pane: number, tab: PageTab | undefined) => ReactNode;
}

function LayoutIcon({ mode }: { mode: Layout }) {
  const { count, axis } = layouts[mode];
  return <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <rect x="2.5" y="3.5" width="15" height="13" rx="1.5" />
    {Array.from({ length: count - 1 }, (_, i) => {
      const position = (i + 1) / count;
      const x = 2.5 + 15 * position;
      const y = 3.5 + 13 * position;
      return axis === "columns" ? <path d={`M${x} 3.5 V16.5`} key={i} /> : <path d={`M2.5 ${y} H17.5`} key={i} />;
    })}
  </svg>;
}

const tabType = "application/x-super-agent-tab";

function TabFill({ selection, tabs }: { readonly selection: string | null; readonly tabs: string }) {
  const fill = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = fill.current;
    const strip = element?.parentElement;
    if (!element || !strip) return;
    const place = () => {
      const tab = strip.querySelector<HTMLElement>('.workspace-tab[data-active="true"]');
      if (tab === null) {
        element.style.width = "0px";
        return;
      }
      element.style.transform = `translate(${tab.offsetLeft}px, ${tab.offsetTop}px)`;
      element.style.width = `${tab.offsetWidth}px`;
      element.style.height = `${tab.offsetHeight}px`;
    };
    place();
    const frame = requestAnimationFrame(() => element.removeAttribute("data-initializing"));
    if (typeof ResizeObserver === "undefined") return () => cancelAnimationFrame(frame);
    let settle = 0;
    const sizes = new ResizeObserver(() => {
      element.setAttribute("data-resizing", "");
      place();
      cancelAnimationFrame(settle);
      settle = requestAnimationFrame(() => element.removeAttribute("data-resizing"));
    });
    for (const part of [strip, ...strip.querySelectorAll(".workspace-tab")]) sizes.observe(part);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settle);
      sizes.disconnect();
    };
  }, [selection, tabs]);
  return <span ref={fill} className="ui-sliding-tabs-pill workspace-tabs-fill" aria-hidden="true" data-initializing="" />;
}

export function DesktopWorkspace(props: WorkspaceProps) {
  const { workspace } = props;
  const { layout, panes } = workspace;
  const { count, axis } = layouts[layout];
  const horizontal = axis === "columns";
  const grid = useRef<HTMLDivElement>(null);
  const [length, setLength] = useState(0);
  const menu = useRef<HTMLDetailsElement>(null);
  const drag = useRef<{ index: number; pointer: number; start: number; sizes: readonly number[] } | null>(null);
  const draggedTab = useRef<string | null>(null);
  const [drop, setDrop] = useState<{ pane: number; before?: string } | null>(null);
  const id = useId();
  const selection = panes.map(({ active }) => active).join(":");
  const available = Math.max(0, length - (count - 1) * dividerSize);
  const min = available === 0 ? 0 : paneMinimum(axis, available, count) / available;
  const sizes = fitSizes(workspace.sizes[layout] ?? equalSizes(count), min);
  const tracks = (horizontal ? sizes : sizes.toReversed()).map((size) => `minmax(0, ${size}fr)`).join(` ${dividerSize}px `);
  const style: CSSProperties = horizontal ? { gridTemplateColumns: tracks } : { gridTemplateRows: tracks };
  useLayoutEffect(() => {
    const element = grid.current;
    if (element === null) return;
    const measure = () => setLength(horizontal ? element.clientWidth : element.clientHeight);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [horizontal]);

  useLayoutEffect(() => {
    grid.current?.querySelectorAll<HTMLElement>('.workspace-tab[data-active="true"]').forEach((tab) => {
      const strip = tab.parentElement;
      if (strip === null) return;
      const inner = strip.getBoundingClientRect();
      const outer = tab.getBoundingClientRect();
      if (outer.left < inner.left) strip.scrollLeft += outer.left - inner.left;
      else if (outer.right > inner.right) strip.scrollLeft += outer.right - inner.right;
    });
  }, [selection]);

  const resize = (index: number, delta: number, original: readonly number[] = sizes) => {
    if (available > 0) props.resize(layout, resizePanes(original, index, delta / available, min));
  };
  const dropTarget = (event: DragEvent, pane: number, before?: string) => {
    if (!event.dataTransfer.types.includes(tabType)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    setDrop((old) => old?.pane === pane && old.before === before ? old : { pane, ...(before === undefined ? {} : { before }) });
  };
  const move = (event: DragEvent, pane: number, before?: string) => {
    const tab = draggedTab.current;
    if (tab === null || locateTab(workspace, tab) < 0) return;
    event.preventDefault();
    event.stopPropagation();
    props.move(tab, pane, before);
    draggedTab.current = null;
    setDrop(null);
  };
  return <div className="desktop-workspace" hidden={props.hidden}>
    <div className="workspace-tools">
      {(Object.keys(layouts) as Layout[]).map((mode) => <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button workspace-mode"
        key={mode} aria-label={text(`workspace.layout.${mode}`)} title={text(`workspace.layout.${mode}`)}
        aria-pressed={layout === mode} onClick={() => { drag.current = null; props.layout(mode); }}><LayoutIcon mode={mode} /></button>)}
      <details ref={menu} className="workspace-options" onKeyDown={(event) => {
        if (event.key === "Escape") { event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); }
      }}>
        <summary className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button workspace-mode" aria-label={text("workspace.layoutOptions")} title={text("workspace.layoutOptions")}><Icon name="down" size={14} /></summary>
        <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" onClick={() => { if (menu.current !== null) menu.current.open = false; props.reset(); }}>{text("workspace.reset")}</button>
      </details>
    </div>
    <div className="workspace-grid" ref={grid} style={style} data-layout={layout}>
      {panes.map((pane, index) => {
        const position = horizontal ? { gridColumn: index * 2 + 1, gridRow: 1 } : { gridColumn: 1, gridRow: (count - index) * 2 - 1 };
        const active = activeTab(workspace, index);
        const label = text("workspace.pane", { number: index + 1 });
        const panelId = `${id}-pane-${index}`;
        return <section className="workspace-pane" key={index} style={position} aria-label={label} data-focused={index === workspace.focused}
          onDragOver={(event) => dropTarget(event, index)} onDrop={(event) => move(event, index)}>
          <div className="workspace-pane-bar">
            <div className="workspace-tabs" role="tablist" aria-label={label} onClick={(event) => { if (event.target === event.currentTarget) props.focus(index); }}>
              <TabFill selection={pane.active} tabs={pane.tabs.map((tab) => tab.id).join(" ")} />
              {pane.tabs.map((tab, at) => {
                const title = props.title(tab);
                const selected = pane.active === tab.id;
                const tabId = `${id}-tab-${tab.id}`;
                const before = (event: DragEvent) => {
                  const bounds = event.currentTarget.getBoundingClientRect();
                  return event.clientX < (bounds.left + bounds.right) / 2 ? tab.id : pane.tabs[at + 1]?.id;
                };
                const closeTab = (keyboard: boolean) => {
                  props.close(index, tab.id);
                  if (keyboard) {
                    const target = selected ? pane.tabs[at + 1] ?? pane.tabs[at - 1] : active;
                    requestAnimationFrame(() => document.getElementById(target === undefined ? panelId : `${id}-tab-${target.id}`)?.focus());
                  }
                };
                return <div className={selected ? "workspace-tab is-active" : "workspace-tab"} key={tab.id} data-active={selected} data-drop={drop?.pane === index && drop.before === tab.id} draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData(tabType, tab.id);
                    event.dataTransfer.effectAllowed = "move";
                    draggedTab.current = tab.id;
                  }}
                  onDragEnd={() => { draggedTab.current = null; setDrop(null); }}
                  onDragOver={(event) => dropTarget(event, index, before(event))}
                  onDrop={(event) => move(event, index, before(event))}
                  onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); closeTab(false); } }}>
                  <button type="button" className="workspace-tab-close" tabIndex={-1} aria-label={text("workspace.closeTab", { title })} title={text("workspace.closeTab", { title })}
                    onClick={() => closeTab(false)}>
                    <span className="workspace-tab-icon" aria-hidden="true"><Icon name={props.icon(tab)} /></span>
                    <span className="workspace-tab-x" aria-hidden="true"><Icon name="x" /></span>
                  </button>
                  <a role="tab" id={tabId} href={addressPath(tab.address)} draggable aria-selected={selected} aria-controls={panelId}
                    tabIndex={selected ? 0 : -1} title={title} onClick={(event) => followLink(event, () => props.select(index, tab.id))}
                    onKeyDown={(event) => {
                      if (event.key === "Delete" || event.key === "Backspace") {
                        event.preventDefault();
                        closeTab(true);
                        return;
                      }
                      const next = event.key === "ArrowLeft" ? (at + pane.tabs.length - 1) % pane.tabs.length
                        : event.key === "ArrowRight" ? (at + 1) % pane.tabs.length
                        : event.key === "Home" ? 0 : event.key === "End" ? pane.tabs.length - 1 : undefined;
                      if (next === undefined) return;
                      event.preventDefault();
                      const target = pane.tabs[next]!;
                      props.select(index, target.id);
                      document.getElementById(`${id}-tab-${target.id}`)?.focus();
                    }}><span className="workspace-tab-title">{title}</span></a>
                </div>;
              })}
            </div>
            <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button workspace-link" aria-label={text("workspace.link")} title={text("workspace.link")}
              aria-pressed={pane.linked} onClick={() => props.toggleLink(index)}><Icon name="link" size={15} /></button>
          </div>
          <div className="workspace-content" id={panelId} role={active === undefined ? undefined : "tabpanel"}
            aria-labelledby={active === undefined ? undefined : `${id}-tab-${active.id}`} tabIndex={-1}
            onPointerDownCapture={() => props.focus(index)} onFocusCapture={() => props.focus(index)}>
            {props.page(index, active)}
            {active === undefined ? props.launcher : null}
          </div>
        </section>;
      })}
      {Array.from({ length: count - 1 }, (_, index) => {
        const position = horizontal ? { gridColumn: index * 2 + 2, gridRow: 1 } : { gridColumn: 1, gridRow: (count - index - 1) * 2 };
        const previous = (horizontal ? sizes.slice(0, index) : sizes.slice(index + 2)).reduce((sum, size) => sum + size, 0);
        const pair = sizes[index]! + sizes[index + 1]!;
        return <div className={`workspace-divider workspace-divider--${axis}`} key={`${layout}-${index}`} style={position} tabIndex={0} role="separator"
          aria-label={text("workspace.resize")} aria-orientation={horizontal ? "vertical" : "horizontal"} aria-controls={`${id}-pane-${index}`}
          aria-valuemin={Math.round(100 * (previous + min))} aria-valuemax={Math.round(100 * (previous + pair - min))}
          aria-valuenow={Math.round(100 * (previous + sizes[horizontal ? index : index + 1]!))}
          onDoubleClick={() => props.resize(layout, equalSizes(count))}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { index, pointer: event.pointerId, start: horizontal ? event.clientX : event.clientY, sizes };
          }}
          onPointerMove={(event) => {
            const current = drag.current;
            if (current?.index === index && current.pointer === event.pointerId) resize(index, horizontal ? event.clientX - current.start : current.start - event.clientY, current.sizes);
          }}
          onLostPointerCapture={() => { drag.current = null; }}
          onKeyDown={(event) => {
            const step = event.key === (horizontal ? "ArrowLeft" : "ArrowUp") ? -24 : event.key === (horizontal ? "ArrowRight" : "ArrowDown") ? 24
              : event.key === "Home" ? -available : event.key === "End" ? available : 0;
            if (step === 0) return;
            event.preventDefault();
            resize(index, horizontal ? step : -step);
          }} />;
      })}
    </div>
  </div>;
}
