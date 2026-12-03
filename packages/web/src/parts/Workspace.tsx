import { text } from "@super-agent2/catalog";
import { type CSSProperties, type ReactNode, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { activeTab, dividerSize, equalSizes, fitSizes, layoutKey, paneMinimum, resizePanes, type PageTab, type Workspace } from "../live/workspace.js";
import { isMedia, type ViewFile } from "../live/file-preview.js";
import { SlidingTabs } from "../ui/SlidingTabs.js";
import { Icon, type IconName } from "./icons.js";
import { PaneTab, PaneTabList, PaneTabShape } from "./PaneTabs.js";
import { iconOf } from "./Shell.js";

interface WorkspaceProps {
  readonly workspace: Workspace;
  readonly hidden: boolean;
  readonly title: (tab: PageTab) => string;
  readonly select: (slot: number, id: string) => void;
  readonly close: (id: string) => void;
  readonly resize: (key: string, sizes: readonly number[]) => void;
  readonly focus: (pane: number) => void;
  readonly page: (pane: number, tab: PageTab) => ReactNode;
}

const fileIcon = (file: ViewFile): IconName => isMedia(file) ? "picture" : "doc";

const orientation = () => window.matchMedia("(orientation: portrait)");
function listenOrientation(change: () => void) {
  const query = orientation();
  query.addEventListener?.("change", change);
  return () => query.removeEventListener?.("change", change);
}

export function DesktopWorkspace(props: WorkspaceProps) {
  const { workspace } = props;
  const portrait = useSyncExternalStore(listenOrientation, () => orientation().matches, () => false);
  const slots = workspace.preset === "flows" ? [1] : portrait ? [1, 0] : [0, 1];
  if (workspace.previews.length > 0) slots.push(2);
  const [visitedConversation, setVisitedConversation] = useState(workspace.preset !== "flows");
  useLayoutEffect(() => {
    if (workspace.preset !== "flows") setVisitedConversation(true);
  }, [workspace.preset]);
  const count = slots.length;
  const horizontal = !portrait;
  const axis = horizontal ? "columns" : "rows";
  const layout = layoutKey(workspace.preset, axis, count);
  const grid = useRef<HTMLDivElement>(null);
  const [length, setLength] = useState(0);
  const drag = useRef<{ index: number; pointer: number; start: number; sizes: readonly number[] } | null>(null);
  const id = useId();
  useLayoutEffect(() => {
    grid.current?.querySelector('[data-preview-tabs] [aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [workspace.preview]);
  const available = Math.max(0, length - (count - 1) * dividerSize);
  const min = available === 0 ? 0 : paneMinimum(axis, available, count) / available;
  const sizes = fitSizes(workspace.sizes[layout]?.length === count ? workspace.sizes[layout]! : equalSizes(count), min);
  const tracks = sizes.map((size) => `minmax(0, ${size}fr)`).join(` ${dividerSize}px `);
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
    <div className="workspace-grid" ref={grid} style={style} data-preset={workspace.preset} data-axis={axis}>
      {[0, 1, 2].map((slot) => {
        const tab = activeTab(workspace, slot);
        if (tab === undefined) return null;
        const index = slots.indexOf(slot);
        const hidden = index < 0;
        if (hidden && !visitedConversation) return null;
        const position = horizontal ? { gridColumn: index * 2 + 1, gridRow: 1 } : { gridColumn: 1, gridRow: index * 2 + 1 };
        const tabs = slot === 2 ? workspace.previews : slot === 1 && workspace.preset !== "flows" ? [workspace.tickets, workspace.todos] : [];
        const content = props.page(slot, tab);
        return <section key={slot} hidden={hidden} className={hidden ? undefined : "workspace-pane"} style={hidden ? undefined : position}
          aria-label={text("workspace.pane", { number: index + 1 })} data-focused={slot === workspace.focused}
          data-edge={hidden ? undefined : [index === 0 ? "start" : "", index === count - 1 ? "end" : ""].join(" ").trim() || undefined}>
          <div className="workspace-content" id={`${id}-pane-${index}`} aria-label={props.title(tab)} role="region" tabIndex={-1}
            onPointerDownCapture={() => props.focus(slot)} onFocusCapture={() => props.focus(slot)}>
            {tabs.length > 0 ? <SlidingTabs.Root className="preset-page" value={tab.id} onChange={(value) => props.select(slot, value)}>
              <div className="preset-header pane-tab-row tab-shape-row" data-preview-tabs={slot === 2 ? "" : undefined}>
                <PaneTabList label={text("navigation.main")}>
                  {tabs.map((item) => {
                    const file = item.address.preview?.file;
                    return <PaneTab key={item.id} value={item.id} className="preset-tab" label={file?.name ?? props.title(item)}
                      mark={<Icon name={file === undefined ? iconOf(item.id === "todos" ? "todos" : "tickets") : fileIcon(file)} />}
                      close={slot === 2 ? () => props.close(item.id) : undefined} />;
                  })}
                </PaneTabList>
                <PaneTabShape />
              </div>
              <SlidingTabs.Content className="preset-body" value={tab.id}>{content}</SlidingTabs.Content>
            </SlidingTabs.Root> : content}
          </div>
        </section>;
      })}
      {Array.from({ length: count - 1 }, (_, index) => {
        const position = horizontal ? { gridColumn: index * 2 + 2, gridRow: 1 } : { gridColumn: 1, gridRow: index * 2 + 2 };
        const previous = sizes.slice(0, index).reduce((sum, size) => sum + size, 0);
        const pair = sizes[index]! + sizes[index + 1]!;
        return <div className={`workspace-divider workspace-divider--${axis}`} key={`${layout}-${index}`} style={position} tabIndex={0} role="separator"
          aria-label={text("workspace.resize")} aria-orientation={horizontal ? "vertical" : "horizontal"} aria-controls={`${id}-pane-${index}`}
          aria-valuemin={Math.round(100 * (previous + min))} aria-valuemax={Math.round(100 * (previous + pair - min))}
          aria-valuenow={Math.round(100 * (previous + sizes[index]!))}
          onDoubleClick={() => props.resize(layout, equalSizes(count))}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { index, pointer: event.pointerId, start: horizontal ? event.clientX : event.clientY, sizes };
          }}
          onPointerMove={(event) => {
            const current = drag.current;
            if (current?.index === index && current.pointer === event.pointerId) resize(index, horizontal ? event.clientX - current.start : event.clientY - current.start, current.sizes);
          }}
          onLostPointerCapture={() => { drag.current = null; }}
          onKeyDown={(event) => {
            const step = event.key === (horizontal ? "ArrowLeft" : "ArrowUp") ? -24 : event.key === (horizontal ? "ArrowRight" : "ArrowDown") ? 24
              : event.key === "Home" ? -available : event.key === "End" ? available : 0;
            if (step === 0) return;
            event.preventDefault();
            resize(index, step);
          }} />;
      })}
    </div>
  </div>;
}
