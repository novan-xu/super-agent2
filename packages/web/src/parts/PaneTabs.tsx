import { text } from "@super-agent2/catalog";
import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cx } from "../ui/cx.js";
import { SlidingTabs } from "../ui/SlidingTabs.js";
import { TabShape } from "../ui/TabShape.js";
import { Icon } from "./icons.js";

export function PaneTabList({ label, listRef, className, trailing, children }: {
  readonly label: string;
  readonly listRef?: Ref<HTMLDivElement>;
  readonly className?: string;
  readonly trailing?: ReactNode;
  readonly children: ReactNode;
}) {
  return <div className={cx("agent-threads-header pane-tabs", className)} data-mode="tabs">
    <div className="agent-threads-tabs-area">
      <SlidingTabs.List listRef={listRef} className="agent-threads-tabs" indicatorClassName="agent-threads-fill" aria-label={label}>
        {children}
      </SlidingTabs.List>
    </div>
    {trailing}
  </div>;
}

interface PaneTabProps extends Omit<HTMLAttributes<HTMLElement>, "onClick" | "title"> {
  readonly value: string;
  readonly label: string;
  readonly title?: string | undefined;
  readonly mark: ReactNode;
  readonly close?: (() => void) | undefined;
}

export function PaneTab({ value, label, title, mark, close, className, children, onAuxClick, onKeyDown, ...rest }: PaneTabProps) {
  return <SlidingTabs.Trigger {...rest} value={value} className={cx("agent-threads-tab pane-tab", className)} title={title ?? label} aria-label={label}
    onAuxClick={(event) => {
      onAuxClick?.(event);
      if (close !== undefined && event.button === 1) { event.preventDefault(); close(); }
    }}
    onKeyDown={(event) => {
      onKeyDown?.(event);
      if (close !== undefined && ["Backspace", "Delete"].includes(event.key)) { event.preventDefault(); close(); }
    }}>
    <span className={cx("agent-threads-tab-close", close === undefined ? "pane-tab-mark" : "pane-tab-close")}
      title={close === undefined ? undefined : text("workspace.closeTab", { title: label })}
      onClick={close === undefined ? undefined : (event) => { event.stopPropagation(); close(); }}>
      <span className="agent-threads-tab-icon">{mark}</span>
      {close === undefined ? null : <span className="agent-threads-tab-x"><Icon name="x" size={14} /></span>}
    </span>
    <span className="agent-threads-tab-title">{label}</span>
    {children}
  </SlidingTabs.Trigger>;
}

export function PaneTabShape() {
  return <TabShape selected='.pane-tab[aria-selected="true"]' sized=".agent-threads-tabs, .pane-tab" scroller=".agent-threads-tabs" />;
}
