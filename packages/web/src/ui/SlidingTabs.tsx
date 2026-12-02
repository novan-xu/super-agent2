import { createContext, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { cx } from "./cx.js";

type ActivationMode = "automatic" | "manual";

interface TabsContext {
  readonly value: string;
  readonly select: (value: string) => void;
  readonly mode: ActivationMode;
  readonly base: string;
}

const Context = createContext<TabsContext | null>(null);

function useTabs(): TabsContext {
  const context = useContext(Context);
  if (context === null) throw new Error("SlidingTabs parts must be inside SlidingTabs.Root");
  return context;
}

const idPart = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, (char) => `_${char.charCodeAt(0).toString(16)}`);

export const tabId = (base: string, value: string) => `${base}-tab-${idPart(value)}`;
export const panelId = (base: string, value: string) => `${base}-panel-${idPart(value)}`;

interface RootProps extends Omit<HTMLAttributes<HTMLDivElement>, "onChange"> {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly activationMode?: ActivationMode;
}

function Root({ value, onChange, activationMode = "automatic", className, children, ...rest }: RootProps) {
  const base = useId().replace(/:/g, "");
  const select = useCallback((next: string) => { if (next !== value) onChange(next); }, [value, onChange]);
  return <Context.Provider value={{ value, select, mode: activationMode, base }}>
    <div {...rest} className={className} data-orientation="horizontal">{children}</div>
  </Context.Provider>;
}

function triggersOf(list: HTMLElement): HTMLElement[] {
  return [...list.querySelectorAll<HTMLElement>('[role="tab"]')].filter((tab) => tab.closest('[role="tablist"]') === list);
}

interface ListProps extends HTMLAttributes<HTMLDivElement> {
  readonly indicatorClassName?: string;
  readonly listRef?: Ref<HTMLDivElement>;
}

function List({ className, indicatorClassName, children, listRef, onKeyDown, ...rest }: ListProps) {
  const context = useTabs();
  const list = useRef<HTMLDivElement | null>(null);
  const indicator = useRef<HTMLDivElement>(null);
  const [initializing, setInitializing] = useState(true);
  const [resizing, setResizing] = useState(false);
  const [style, setStyle] = useState<{ transform?: string; width?: string }>({});

  const place = useCallback(() => {
    const element = list.current;
    if (element === null) return;
    const selected = triggersOf(element).find((tab) => tab.getAttribute("aria-selected") === "true");
    if (selected === undefined) {
      setStyle((old) => old.width === "0px" ? old : { ...old, width: "0px" });
      return;
    }
    setStyle((old) => {
      const transform = `translateX(${selected.offsetLeft}px)`;
      const width = `${selected.offsetWidth}px`;
      return old.transform === transform && old.width === width ? old : { transform, width };
    });
  }, []);

  useLayoutEffect(place, [context.value, place]);

  useEffect(() => {
    let disposed = false;
    let frame: number | undefined;
    queueMicrotask(() => {
      if (disposed) return;
      frame = requestAnimationFrame(() => {
        void indicator.current?.offsetWidth;
        setInitializing(false);
      });
    });
    return () => {
      disposed = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, []);

  const observer = useRef<ResizeObserver | null>(null);
  const watched = useRef<{ tab: Element | null; seen: WeakSet<Element> }>({ tab: null, seen: new WeakSet() });

  useLayoutEffect(() => {
    const element = list.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sizes = new ResizeObserver((entries) => {
      const fresh = entries.filter((entry) => {
        if (watched.current.seen.has(entry.target)) return true;
        watched.current.seen.add(entry.target);
        return false;
      });
      if (fresh.length === 0) return;
      setResizing(true);
      place();
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => { timer = undefined; setResizing(false); }, 1);
    });
    observer.current = sizes;
    sizes.observe(element);
    return () => {
      sizes.disconnect();
      observer.current = null;
      watched.current = { tab: null, seen: new WeakSet() };
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [place]);

  useLayoutEffect(() => {
    const element = list.current;
    const sizes = observer.current;
    if (element === null || sizes === null) return;
    const selected = triggersOf(element).find((tab) => tab.getAttribute("aria-selected") === "true") ?? null;
    if (selected === watched.current.tab) return;
    if (watched.current.tab !== null) sizes.unobserve(watched.current.tab);
    if (selected !== null) {
      watched.current.seen.delete(selected);
      sizes.observe(selected);
    }
    watched.current.tab = selected;
  });

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || list.current === null) return;
    const tabs = triggersOf(list.current).filter((tab) => !tab.hasAttribute("data-disabled"));
    const at = tabs.findIndex((tab) => tab === document.activeElement);
    if (at < 0) return;
    const next = event.key === "ArrowLeft" ? (at + tabs.length - 1) % tabs.length
      : event.key === "ArrowRight" ? (at + 1) % tabs.length
      : event.key === "Home" ? 0
      : event.key === "End" ? tabs.length - 1
      : undefined;
    if (next === undefined) return;
    event.preventDefault();
    const target = tabs[next];
    target?.focus();
    const key = target?.getAttribute("data-key");
    if (context.mode === "automatic" && key != null) context.select(key);
  };

  return <div {...rest} ref={(element) => {
    list.current = element;
    if (typeof listRef === "function") listRef(element);
    else if (listRef) listRef.current = element;
  }} role="tablist" aria-orientation="horizontal" data-orientation="horizontal" className={cx("ui-sliding-tabs", className)} onKeyDown={keyDown}>
    <div ref={indicator} role="presentation" className={cx("ui-sliding-tabs-pill", indicatorClassName)} style={style}
      data-orientation="horizontal" data-initializing={initializing ? "" : undefined} data-resizing={resizing ? "" : undefined} />
    {children}
  </div>;
}

interface TriggerProps extends Omit<HTMLAttributes<HTMLElement>, "onClick"> {
  readonly value: string;
  readonly disabled?: boolean;
  readonly href?: string;
  readonly onClick?: (event: MouseEvent<HTMLElement>) => void;
  readonly triggerRef?: Ref<HTMLElement>;
}

function Trigger({ value, disabled = false, href, className, onClick, onFocus, triggerRef, children, ...rest }: TriggerProps) {
  const context = useTabs();
  const selected = context.value === value;
  const shared = {
    ...rest,
    role: "tab",
    id: tabId(context.base, value),
    "aria-selected": selected,
    "aria-controls": panelId(context.base, value),
    "data-selected": selected ? "" : undefined,
    "data-disabled": disabled ? "" : undefined,
    "data-key": value,
    tabIndex: selected ? 0 : -1,
    className: cx("ui-sliding-tabs-trigger", className),
    onFocus,
    onClick: (event: MouseEvent<HTMLElement>) => {
      onClick?.(event);
      if (event.defaultPrevented || disabled) return;
      if (href !== undefined) event.preventDefault();
      context.select(value);
    },
  };
  if (href !== undefined) return <a {...shared} ref={triggerRef as Ref<HTMLAnchorElement>} href={href} aria-disabled={disabled || undefined}>{children}</a>;
  return <button {...shared} ref={triggerRef as Ref<HTMLButtonElement>} type="button" disabled={disabled}>{children}</button>;
}

function ContentSlot({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx("ui-sliding-tabs-content-slot", className)}>{children}</div>;
}

interface ContentProps extends HTMLAttributes<HTMLDivElement> {
  readonly value: string;
}

function Content({ value, className, children, ...rest }: ContentProps) {
  const context = useTabs();
  const selected = context.value === value;
  return <div {...rest} role="tabpanel" id={panelId(context.base, value)} aria-labelledby={tabId(context.base, value)}
    tabIndex={selected ? 0 : -1} data-selected={selected ? "" : undefined} aria-hidden={selected ? undefined : "true"} inert={!selected}
    className={cx("ui-sliding-tabs-content", className)}>{children}</div>;
}

interface ScrollerProps extends HTMLAttributes<HTMLDivElement> {
  readonly children: ReactNode;
  readonly revealKey?: string;
}

const TAB_SCROLL_MARGIN = 16;

function revealSelectedTab(scroller: HTMLElement) {
  const selected = scroller.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!selected) return;
  const box = selected.getBoundingClientRect();
  const left = box.left - scroller.getBoundingClientRect().left - scroller.clientLeft + scroller.scrollLeft;
  const start = left - TAB_SCROLL_MARGIN;
  const end = left + box.width + TAB_SCROLL_MARGIN - scroller.clientWidth;
  if (scroller.scrollLeft > start) scroller.scrollTo({ left: start, behavior: "smooth" });
  else if (scroller.scrollLeft < end) scroller.scrollTo({ left: end, behavior: "smooth" });
}

function Scroller({ className, children, revealKey, onScroll, ...rest }: ScrollerProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const measure = useCallback(() => {
    const element = scroller.current;
    if (element === null) return;
    const overflow = element.scrollWidth - element.clientWidth;
    const start = element.scrollLeft > 1;
    const end = element.scrollLeft < overflow - 1;
    setEdges((old) => old.start === start && old.end === end ? old : { start, end });
  }, []);
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, [measure]);
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const frame = requestAnimationFrame(() => revealSelectedTab(element));
    return () => cancelAnimationFrame(frame);
  }, [revealKey]);
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const wheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY) || element.scrollWidth <= element.clientWidth) return;
      event.preventDefault();
      element.scrollLeft += event.deltaY;
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);
  return <div {...rest} ref={scroller}
    className={cx("sidebar-tabs-scroll", edges.start && "sidebar-tabs-hidden-start", edges.end && "sidebar-tabs-hidden-end", className)}
    onScroll={(event) => { onScroll?.(event); measure(); }}>{children}</div>;
}

export const SlidingTabs = { Root, List, Trigger, ContentSlot, Content, Scroller };
