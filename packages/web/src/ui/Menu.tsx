import { createContext, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactElement, type ReactNode, type Ref, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../parts/icons.js";
import { cx } from "./cx.js";

const GUTTER = 4;
const EDGE = 8;
const CLOSE_FALLBACK = 200;
const SUB_OPEN_DELAY = 100;
const SUB_ALIGN = 6;
const ITEMS = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]';

type Phase = "closed" | "open" | "closing";
type Placement = "bottom-start" | "bottom-end" | "right-start";

interface Level {
  readonly root: string;
  readonly close: (refocus: boolean) => void;
  readonly closeAll: (refocus: boolean) => void;
}

const LevelContext = createContext<Level | null>(null);

function useLevel(): Level {
  const level = useContext(LevelContext);
  if (level === null) throw new Error("Menu items must be inside a Menu");
  return level;
}

function itemsOf(panel: HTMLElement | null): HTMLElement[] {
  if (panel === null) return [];
  return [...panel.querySelectorAll<HTMLElement>(ITEMS)].filter((item) => item.closest('[role="menu"]') === panel && !item.hasAttribute("data-disabled"));
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function place(panel: HTMLElement, anchor: Box, placement: Placement): CSSProperties {
  const width = panel.offsetWidth;
  const height = panel.offsetHeight;
  const room = { width: window.innerWidth, height: window.innerHeight };
  let left: number;
  let top: number;
  if (placement === "right-start") {
    left = anchor.right + GUTTER;
    if (left + width > room.width - EDGE) left = anchor.left - GUTTER - width;
    top = anchor.top;
  } else {
    left = placement === "bottom-end" ? anchor.right - width : anchor.left;
    top = anchor.bottom + GUTTER;
    if (top + height > room.height - EDGE && anchor.top - GUTTER - height >= EDGE) top = anchor.top - GUTTER - height;
  }
  left = Math.max(EDGE, Math.min(left, room.width - EDGE - width));
  top = Math.max(EDGE, Math.min(top, room.height - EDGE - height));
  return { position: "fixed", top, left };
}

function usePhase() {
  const [phase, setPhase] = useState<Phase>("closed");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clear = () => { if (timer.current !== undefined) clearTimeout(timer.current); timer.current = undefined; };
  const open = useCallback(() => { clear(); setPhase("open"); }, []);
  const close = useCallback(() => {
    clear();
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setPhase("closed");
      return;
    }
    setPhase((old) => old === "closed" ? old : "closing");
    timer.current = setTimeout(() => setPhase("closed"), CLOSE_FALLBACK);
  }, []);
  const settle = useCallback(() => setPhase((old) => old === "closing" ? "closed" : old), []);
  useEffect(() => clear, []);
  return { phase, open, close, settle };
}

interface PanelProps {
  readonly id: string;
  readonly root: string;
  readonly label: string;
  readonly className?: string | undefined;
  readonly phase: Phase;
  readonly anchor: () => Box | undefined;
  readonly placement: Placement;
  readonly focusFirst: boolean;
  readonly settle: () => void;
  readonly keyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly children: ReactNode;
}

function Panel({ id, root, label, className, phase, anchor, placement, focusFirst, settle, keyDown, children }: PanelProps) {
  const panel = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ position: "fixed", top: 0, left: 0 });
  const initial = useRef<Element | null>(null);
  const searched = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const element = panel.current;
    const box = anchor();
    if (element === null || box === undefined || phase !== "open") return;
    setStyle(place(element, box, placement));
    const items = itemsOf(element);
    const search = element.querySelector<HTMLElement>("[data-menu-search]");
    const target = search ?? (focusFirst ? items.find((item) => item.getAttribute("aria-checked") === "true") ?? items[0] : undefined);
    (target ?? element).focus({ preventScroll: true });
    initial.current = document.activeElement;
    items.find((item) => item.getAttribute("aria-checked") === "true")?.scrollIntoView?.({ block: "nearest" });
  }, [phase, anchor, placement, focusFirst]);
  useLayoutEffect(() => {
    const element = panel.current;
    const search = phase === "open" ? element?.querySelector<HTMLElement>("[data-menu-search]") ?? null : null;
    if (search === searched.current) return;
    searched.current = search;
    if (search !== null && (document.activeElement === initial.current || document.activeElement === document.body)) search.focus({ preventScroll: true });
  });
  const shown = phase === "open";
  return createPortal(<div ref={panel} id={id} role={shown ? "menu" : undefined} aria-label={shown ? label : undefined} aria-hidden={shown ? undefined : true} inert={!shown} tabIndex={-1} data-menu-root={root}
    data-expanded={shown ? "" : undefined} className={cx("ui-action-menu", className)} style={style}
    onKeyDown={keyDown} onAnimationEnd={(event) => { if (event.target === event.currentTarget) settle(); }}>
    {children}
  </div>, document.body);
}

function moveFocus(panel: HTMLElement, key: string): boolean {
  const items = itemsOf(panel);
  if (items.length === 0) return false;
  const at = items.findIndex((item) => item === document.activeElement);
  const next = key === "ArrowDown" ? (at + 1) % items.length
    : key === "ArrowUp" ? (at <= 0 ? items.length - 1 : at - 1)
    : key === "Home" ? 0
    : key === "End" ? items.length - 1
    : undefined;
  if (next === undefined) return false;
  items[next]?.focus();
  return true;
}

export interface MenuTriggerProps {
  readonly ref: Ref<HTMLButtonElement>;
  readonly "aria-haspopup": "menu";
  readonly "aria-expanded": boolean;
  readonly "aria-controls": string | undefined;
  readonly "data-expanded": "" | undefined;
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

export function Menu({ label, trigger, className, placement = "bottom-start", children }: {
  readonly label: string;
  readonly trigger: (props: MenuTriggerProps) => ReactElement;
  readonly className?: string;
  readonly placement?: "bottom-start" | "bottom-end";
  readonly children: ReactNode;
}) {
  const id = useId().replace(/:/g, "");
  const button = useRef<HTMLButtonElement | null>(null);
  const { phase, open, close, settle } = usePhase();
  const [focusFirst, setFocusFirst] = useState(false);
  const shut = useCallback((refocus: boolean) => {
    close();
    if (refocus) button.current?.focus({ preventScroll: true });
  }, [close]);
  const show = (keyboard: boolean) => { setFocusFirst(keyboard); open(); };
  const anchor = useCallback(() => button.current?.getBoundingClientRect(), []);
  useEffect(() => {
    if (phase !== "open") return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(`[data-menu-root="${id}"]`) !== null || button.current?.contains(target)) return;
      shut(false);
    };
    const away = () => shut(false);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", away);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", away);
      window.removeEventListener("blur", away);
    };
  }, [phase, id, shut]);
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      shut(true);
    } else if (event.key === "Tab") {
      shut(false);
    } else if (event.target instanceof HTMLInputElement && event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    } else if (moveFocus(event.currentTarget, event.key)) {
      event.preventDefault();
    }
  };
  const level: Level = { root: id, close: shut, closeAll: shut };
  return <>
    {trigger({
      ref: (element: HTMLButtonElement | null) => { button.current = element; },
      "aria-haspopup": "menu",
      "aria-expanded": phase === "open",
      "aria-controls": phase === "open" ? `${id}-menu` : undefined,
      "data-expanded": phase === "open" ? "" : undefined,
      onClick: (event) => { if (phase === "open") shut(false); else show(event.detail === 0); },
      onKeyDown: (event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        show(true);
      },
    })}
    {phase === "closed" ? null : <LevelContext.Provider value={level}>
      <Panel id={`${id}-menu`} root={id} label={label} className={className} phase={phase} anchor={anchor}
        placement={placement} focusFirst={focusFirst} settle={settle} keyDown={keyDown}>{children}</Panel>
    </LevelContext.Provider>}
  </>;
}

export function MenuMark({ on }: { readonly on: boolean }) {
  return <span className="ui-menu-check" data-checked={on ? "" : undefined} aria-hidden="true">{on ? <Icon name="check" /> : null}</span>;
}

function pointerFocus(event: { readonly currentTarget: HTMLElement }) {
  if (document.activeElement !== event.currentTarget) event.currentTarget.focus({ preventScroll: true });
}

function activate(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  event.currentTarget.click();
}

export function MenuItem({ onSelect, disabled = false, current = false, className, children }: {
  readonly onSelect: () => void;
  readonly disabled?: boolean;
  readonly current?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const level = useLevel();
  return <div role="menuitem" tabIndex={-1} className={className} aria-disabled={disabled || undefined} data-disabled={disabled ? "" : undefined}
    aria-current={current ? "true" : undefined} onPointerMove={pointerFocus} onKeyDown={activate}
    onClick={() => { if (disabled) return; level.closeAll(true); onSelect(); }}>{children}</div>;
}

export function MenuRadio({ value, checked, onSelect, closeOnSelect = false, trailing, children }: {
  readonly value?: string;
  readonly checked: boolean;
  readonly onSelect: () => void;
  readonly closeOnSelect?: boolean;
  readonly trailing?: ReactNode;
  readonly children: ReactNode;
}) {
  const level = useLevel();
  return <div role="menuitemradio" tabIndex={-1} aria-checked={checked} data-checked={checked ? "" : undefined} data-value={value}
    onPointerMove={pointerFocus} onKeyDown={activate}
    onClick={() => { onSelect(); if (closeOnSelect) level.closeAll(true); }}>
    <MenuMark on={checked} />
    <span>{children}</span>
    {trailing === undefined ? null : <span className="ui-menu-trailing">{trailing}</span>}
  </div>;
}

export function MenuSearch({ label, value, change }: { readonly label: string; readonly value: string; readonly change: (value: string) => void }) {
  return <label className="ui-menu-search search-field">
    <Icon name="search" />
    <input type="search" data-menu-search="" aria-label={label} placeholder={label} value={value} onChange={(event) => change(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        const first = itemsOf(event.currentTarget.closest<HTMLElement>('[role="menu"]'))[0];
        first?.click();
      }} />
  </label>;
}

export function MenuGroup({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <div role="group" aria-label={label}>{children}</div>;
}

export function MenuSeparator() {
  return <div role="separator" />;
}

export function MenuSub({ label, icon, className, children }: {
  readonly label: string;
  readonly icon?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const parent = useLevel();
  const id = useId().replace(/:/g, "");
  const item = useRef<HTMLDivElement>(null);
  const { phase, open, close, settle } = usePhase();
  const [focusFirst, setFocusFirst] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clear = () => { if (timer.current !== undefined) clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => clear, []);
  const shut = useCallback((refocus: boolean) => {
    close();
    if (refocus) item.current?.focus({ preventScroll: true });
  }, [close]);
  const show = (keyboard: boolean) => { clear(); setFocusFirst(keyboard); open(); };
  const anchor = useCallback((): Box | undefined => {
    const box = item.current?.getBoundingClientRect();
    const menu = item.current?.closest('[role="menu"]')?.getBoundingClientRect();
    if (box === undefined || menu === undefined) return box;
    const top = Math.max(menu.top, box.top - SUB_ALIGN);
    return { left: menu.left, right: menu.right, top, bottom: top + box.height };
  }, []);
  useEffect(() => {
    const element = item.current;
    const menu = element?.closest<HTMLElement>('[role="menu"]');
    if (!element || !menu || phase !== "open") return;
    const elsewhere = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || element.contains(target)) return;
      const over = target.closest(ITEMS);
      if (over !== null && over.closest('[role="menu"]') === menu) {
        clear();
        timer.current = setTimeout(() => shut(false), SUB_OPEN_DELAY);
      }
    };
    menu.addEventListener("pointermove", elsewhere);
    return () => menu.removeEventListener("pointermove", elsewhere);
  }, [phase, shut]);
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" || event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      shut(true);
    } else if (event.key === "Tab") {
      parent.closeAll(false);
    } else if (moveFocus(event.currentTarget, event.key)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const level: Level = { root: parent.root, close: shut, closeAll: parent.closeAll };
  return <>
    <div ref={item} role="menuitem" tabIndex={-1} aria-haspopup="menu" aria-expanded={phase === "open"}
      aria-controls={phase === "open" ? `${id}-menu` : undefined} data-expanded={phase === "open" ? "" : undefined}
      onPointerMove={(event) => {
        pointerFocus(event);
        if (phase !== "open" && timer.current === undefined) timer.current = setTimeout(() => { timer.current = undefined; show(false); }, SUB_OPEN_DELAY);
      }}
      onPointerLeave={() => { if (phase !== "open") clear(); }}
      onClick={() => show(false)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowRight" && event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        show(true);
      }}>
      {icon}
      <span>{label}</span>
      <svg className="sidebar-filter-sub-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9.5 6l6 6-6 6" /></svg>
    </div>
    {phase === "closed" ? null : <LevelContext.Provider value={level}>
      <Panel id={`${id}-menu`} root={parent.root} label={label} className={className} phase={phase} anchor={anchor}
        placement="right-start" focusFirst={focusFirst} settle={settle} keyDown={keyDown}>{children}</Panel>
    </LevelContext.Provider>}
  </>;
}
