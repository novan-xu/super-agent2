import { text } from "@super-agent2/catalog";
import { createContext, type CSSProperties, type ReactNode, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { activeTab, dividerSize, equalSizes, fitSizes, layouts, paneMinimum, resizePanes, type Layout, type PageTab, type Workspace } from "../live/workspace.js";
import { Icon } from "./icons.js";

interface WorkspaceProps {
  readonly workspace: Workspace;
  readonly hidden: boolean;
  readonly title: (tab: PageTab) => string;
  readonly layout: (mode: Layout) => void;
  readonly reset: () => void;
  readonly resize: (mode: Layout, sizes: readonly number[]) => void;
  readonly focus: (pane: number) => void;
  readonly toggleLink: (pane: number) => void;
  readonly launcher: ReactNode;
  readonly page: (pane: number, tab: PageTab | undefined) => ReactNode;
}

interface PaneLinkState {
  readonly linked: boolean;
  readonly toggle: () => void;
}

const PaneLinkContext = createContext<PaneLinkState | null>(null);

export function PaneLink({ className }: { readonly className?: string }) {
  const pane = useContext(PaneLinkContext);
  if (pane === null) return null;
  return <button type="button" className={`ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button workspace-link${className === undefined ? "" : ` ${className}`}`}
    aria-label={text("workspace.link")} title={text("workspace.link")} aria-pressed={pane.linked} onClick={pane.toggle}><Icon name="link" size={15} /></button>;
}

function PaneLinkProvider({ linked, toggle, children }: { readonly linked: boolean; readonly toggle: () => void; readonly children: ReactNode }) {
  const value = useMemo(() => ({ linked, toggle }), [linked, toggle]);
  return <PaneLinkContext.Provider value={value}>{children}</PaneLinkContext.Provider>;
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

export function DesktopWorkspace(props: WorkspaceProps) {
  const { workspace } = props;
  const { layout, panes } = workspace;
  const { count, axis } = layouts[layout];
  const horizontal = axis === "columns";
  const grid = useRef<HTMLDivElement>(null);
  const [length, setLength] = useState(0);
  const menu = useRef<HTMLDetailsElement>(null);
  const drag = useRef<{ index: number; pointer: number; start: number; sizes: readonly number[] } | null>(null);
  const toggleLink = useRef(props.toggleLink);
  toggleLink.current = props.toggleLink;
  const toggles = useRef(new Map<number, () => void>());
  const toggleOf = (index: number) => {
    const known = toggles.current.get(index);
    if (known !== undefined) return known;
    const toggle = () => toggleLink.current(index);
    toggles.current.set(index, toggle);
    return toggle;
  };
  const id = useId();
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

  const resize = (index: number, delta: number, original: readonly number[] = sizes) => {
    if (available > 0) props.resize(layout, resizePanes(original, index, delta / available, min));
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
        return <section className="workspace-pane" key={index} style={position} aria-label={label} data-focused={index === workspace.focused}>
          <div className="workspace-content" id={panelId} aria-label={active === undefined ? undefined : props.title(active)} role={active === undefined ? undefined : "region"} tabIndex={-1}
            onPointerDownCapture={() => props.focus(index)} onFocusCapture={() => props.focus(index)}>
            <PaneLinkProvider linked={pane.linked} toggle={toggleOf(index)}>
              {props.page(index, active)}
            </PaneLinkProvider>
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
