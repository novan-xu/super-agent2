import { createContext, Fragment, type HTMLAttributes, type MouseEvent, type ReactNode, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../parts/icons.js";
import { cx } from "./cx.js";
import { Switch } from "./Switch.js";

export interface SettingsLink {
  readonly title: string;
  readonly href: string;
  readonly open: (event: MouseEvent<HTMLAnchorElement>) => void;
}

const SettingsFooter = createContext<HTMLElement | null>(null);

function reducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function durationToMilliseconds(value: string, fallback: number): number {
  const duration = value.trim();
  if (duration.endsWith("ms")) return Number.parseFloat(duration) || fallback;
  if (duration.endsWith("s")) return (Number.parseFloat(duration) || fallback / 1_000) * 1_000;
  return fallback;
}

const saveBarCloseFallback = 250;

function saveBarCloseDuration(element: HTMLElement | null): number {
  if (element === null || reducedMotion()) return 0;
  return durationToMilliseconds(getComputedStyle(element).getPropertyValue("--acc-collapse"), saveBarCloseFallback);
}

export function SaveBarDock<T>({ value, children }: { readonly value: T | null; readonly children: (value: T) => ReactNode }) {
  const footer = useContext(SettingsFooter);
  const shown = value !== null;
  const last = useRef<T | null>(value);
  if (value !== null) last.current = value;
  const [held, setHeld] = useState(shown);
  const [open, setOpen] = useState(false);
  const dock = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (shown) {
      setHeld(true);
      const frame = window.requestAnimationFrame(() => {
        void dock.current?.offsetHeight;
        setOpen(true);
      });
      return () => window.cancelAnimationFrame(frame);
    }
    setOpen(false);
    const timer = window.setTimeout(() => setHeld(false), saveBarCloseDuration(dock.current));
    return () => window.clearTimeout(timer);
  }, [shown]);
  if (!held || last.current === null || footer === null) return null;
  return createPortal(
    <div ref={dock} className="settings-modal-save-dock t-acc" data-open={open ? "true" : "false"} inert={!open}>
      <div className="t-acc-panel">
        <div className="t-acc-panel-inner">{children(last.current)}</div>
      </div>
    </div>,
    footer,
  );
}

export function SaveBar({ label, note, resetLabel, saveLabel, busy, disabled = false, reset, save }: {
  readonly label: string;
  readonly note: string;
  readonly resetLabel: string;
  readonly saveLabel: string;
  readonly busy: boolean;
  readonly disabled?: boolean;
  readonly reset: () => void;
  readonly save: () => void;
}) {
  return <section className="settings-modal-save-bar" aria-label={label} data-unsaved="">
    <p className="ui-text" data-variant="caption" data-tone="muted">{note}</p>
    <div className="settings-modal-save-actions">
      <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-sm" disabled={busy} onClick={reset}>{resetLabel}</button>
      <button type="button" className={cx("ui-button ui-button-variant-default ui-button-size-sm", busy && "is-busy")} disabled={busy || disabled} aria-busy={busy || undefined} onClick={save}>
        {busy ? <span className="ui-spinner" data-size="sm" aria-hidden="true" /> : null}
        {saveLabel}
      </button>
    </div>
  </section>;
}

export function SettingsNavGroupLabel({ label }: { readonly label: string }) {
  return <div className="settings-modal-nav-heading" aria-hidden="true">{label}</div>;
}

export function PageHeader({ title, headingId, path = [], className }: { readonly title: string; readonly headingId?: string; readonly path?: readonly SettingsLink[]; readonly className?: string }) {
  return <header className={cx("page-header", className)}>
    <div className="page-header-identity" data-path={path.length > 0 ? "" : undefined}>
      {path.map((parent) => <Fragment key={parent.href}>
        <a className="ui-button ui-button-variant-ghost ui-button-size-xs page-header-parent" href={parent.href} onClick={parent.open}>{parent.title}</a>
        <span className="page-header-separator" aria-hidden="true"><Icon name="chev" size={16} /></span>
      </Fragment>)}
      <h2 id={headingId} className="page-header-title" tabIndex={-1}>{title}</h2>
    </div>
  </header>;
}

export function SettingsPageShell({ phone = false, heading, nav, close, title, description, crumb, actions, contentKey, children }: {
  readonly phone?: boolean;
  readonly heading?: string;
  readonly nav?: ReactNode;
  readonly close?: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly crumb?: SettingsLink | null;
  readonly actions?: ReactNode;
  readonly contentKey: string;
  readonly children: ReactNode;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const [canScrollUp, setCanScrollUp] = useState(false);
  const [canScrollDown, setCanScrollDown] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const updateScrollFades = useCallback(() => {
    const element = scroller.current;
    if (element === null) return;
    setCanScrollUp(element.scrollTop > 1);
    setCanScrollDown(element.scrollTop + element.clientHeight < element.scrollHeight - 1);
  }, []);
  useEffect(() => {
    const element = scroller.current;
    if (element === null || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(updateScrollFades);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, [updateScrollFades, contentKey]);
  useLayoutEffect(() => {
    queueMicrotask(updateScrollFades);
  }, [contentKey, updateScrollFades]);
  const path = crumb == null ? null : <PageHeader className="settings-page-path" title={title} headingId={titleId} path={[crumb]} />;
  return <div className="settings-page" data-layout={phone ? "phone" : undefined}>
    {nav === undefined ? null : <div className="settings-page-nav">
      {heading === undefined ? null : <h1 className="settings-page-title" tabIndex={-1}>{heading}</h1>}
      <div className="settings-page-sections"><div className="settings-page-nav-group">{nav}</div></div>
    </div>}
    <div className="settings-page-path-row">{path}</div>
    {close}
    <div className="settings-page-content">
      <section className="settings-modal settings-modal-page app-settings-modal-shell" aria-labelledby={titleId} aria-describedby={descriptionId}>
        <div className="settings-modal-main">
          <p id={descriptionId} className="settings-page-description">{description}</p>
          <div className="settings-modal-scroll-frame" data-scroll-up={canScrollUp ? "" : undefined} data-scroll-down={canScrollDown ? "" : undefined}>
            <div ref={scroller} key={contentKey} className="settings-modal-content" onScroll={updateScrollFades}>
              {crumb == null ? <div className={cx("settings-page-heading-row", phone && "sr-only")}>
                <h2 id={titleId} className="settings-page-heading">{title}</h2>
                {actions == null ? null : <div className="settings-page-actions">{actions}</div>}
              </div> : null}
              <SettingsFooter.Provider value={footer}>
                <div className="settings-modal-tab-panel" data-selected="">{children}</div>
              </SettingsFooter.Provider>
            </div>
          </div>
          <div ref={setFooter} className="settings-modal-footer" />
        </div>
      </section>
    </div>
  </div>;
}

export function SettingsSection({ title, description, actions, className, children, ...rest }: Omit<HTMLAttributes<HTMLElement>, "title"> & {
  readonly title?: ReactNode;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
}) {
  const id = useId();
  if (title == null) return <section {...rest} className={cx("ui-settings-section", className)}>{children}</section>;
  return <section {...rest} className={cx("ui-settings-section", className)} aria-labelledby={id}>
    <div className="ui-settings-section-header">
      <div className="ui-settings-section-copy">
        <h3 id={id} className="ui-heading ui-settings-section-heading" data-size="sm" data-tone="secondary">{title}</h3>
        {description == null ? null : <p className="ui-text ui-settings-section-description" data-variant="caption" data-tone="muted">{description}</p>}
      </div>
      {actions == null ? null : <div className="ui-settings-section-actions">{actions}</div>}
    </div>
    {children}
  </section>;
}

export function ItemGroup({ surface = "default", className, ...rest }: HTMLAttributes<HTMLDivElement> & { readonly surface?: "default" | "subtle" }) {
  return <div {...rest} className={cx("ui-item-group settings-modal-card", className)} data-surface={surface} />;
}

export function Item({ size = "default", className, ...rest }: HTMLAttributes<HTMLDivElement> & { readonly size?: "compact" | "default" | "spacious" }) {
  return <div {...rest} className={cx("ui-item", className)} data-size={size} />;
}

export function ItemMedia({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx("ui-item-media", className)} />;
}

export function ItemContent({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx("ui-item-content", className)} />;
}

export function ItemTitle({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  return <strong {...rest} className={cx("ui-item-title", className)} />;
}

export function ItemDescription({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return <span {...rest} className={cx("ui-item-description", className)} />;
}

export function ItemActions({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx("ui-item-actions", className)} />;
}

export function SettingsRow({ title, description, children, className, labelFor, size }: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly labelFor?: string;
  readonly size?: "compact" | "default" | "spacious";
}) {
  return <Item className={cx("settings-modal-row", className)} size={size}>
    <ItemContent>
      <ItemTitle>{labelFor === undefined ? title : <label htmlFor={labelFor}>{title}</label>}</ItemTitle>
      {description == null ? null : <ItemDescription>{description}</ItemDescription>}
    </ItemContent>
    {children == null ? null : <ItemActions>{children}</ItemActions>}
  </Item>;
}

export function SwitchField({ label, description, checked, onChange, disabled = false, className }: {
  readonly label: string;
  readonly description?: ReactNode;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly className?: string;
}) {
  const id = useId();
  const descriptionId = `${id}-description`;
  return <div className={cx("ui-switch-field", className)}>
    <span className="ui-switch-copy">
      <label className="ui-switch-label" htmlFor={id} onPointerDown={(event) => event.preventDefault()}>{label}</label>
      {description == null ? null : <span id={descriptionId} className="ui-switch-description">{description}</span>}
    </span>
    <Switch id={id} checked={checked} onChange={onChange} disabled={disabled} aria-describedby={description == null ? undefined : descriptionId} />
  </div>;
}

export function SettingsLinkRow({ link, label, media, title, description, value, className }: {
  readonly link: Omit<SettingsLink, "title">;
  readonly label: string;
  readonly media?: ReactNode;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly value?: ReactNode;
  readonly className?: string;
}) {
  return <Item className={cx("settings-modal-row integrations-hub-row", className)}>
    <a className="ui-button ui-button-variant-ghost integrations-hub-hitarea" href={link.href} aria-label={label} onClick={link.open} />
    {media === undefined ? null : <ItemMedia>{media}</ItemMedia>}
    <ItemContent>
      <ItemTitle>{title}</ItemTitle>
      {description == null ? null : <ItemDescription>{description}</ItemDescription>}
    </ItemContent>
    <ItemActions className="integrations-hub-actions">
      {value}
      <span className="integrations-hub-chevron" aria-hidden="true"><Icon name="chev" size={16} /></span>
    </ItemActions>
  </Item>;
}
