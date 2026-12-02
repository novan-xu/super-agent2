import { text } from "@super-agent2/catalog";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../parts/icons.js";
import { IconButton } from "./Button.js";
import { cx } from "./cx.js";

const EDGE_EPSILON = 1;
const SHORT_AREA = 56;
const ARROW_HALF = 22;
const STEP = 0.8;

interface EdgeState {
  readonly start: boolean;
  readonly end: boolean;
  readonly short: boolean;
  readonly scrolls: boolean;
}

function clippingAncestors(element: HTMLElement): HTMLElement[] {
  const clips: HTMLElement[] = [];
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowY !== "visible") clips.push(parent);
  }
  return clips;
}

function visibleMiddle(element: HTMLElement, clips: readonly HTMLElement[]): number {
  const box = element.getBoundingClientRect();
  if (box.height <= ARROW_HALF * 2) return box.height / 2;
  let top = Math.max(box.top, 0);
  let bottom = Math.min(box.bottom, window.innerHeight);
  for (const clip of clips) {
    const rect = clip.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  const middle = bottom > top ? (top + bottom) / 2 - box.top : box.height / 2;
  return Math.min(Math.max(middle, ARROW_HALF), box.height - ARROW_HALF);
}

export function ScrollEdges({ axis, label, className, viewClassName, children }: { readonly axis: "x" | "y"; readonly label?: string; readonly className?: string; readonly viewClassName?: string; readonly children: ReactNode }) {
  const horizontal = axis === "x";
  const view = useRef<HTMLElement>(null);
  const [state, setState] = useState<EdgeState>({ start: false, end: false, short: false, scrolls: false });
  const [middle, setMiddle] = useState<number | null>(null);
  const follow = useRef<{ hovered: boolean; focused: boolean; clips?: HTMLElement[]; frame: number }>({ hovered: false, focused: false, frame: 0 });

  const measure = useCallback(() => {
    const element = view.current;
    if (element === null) return;
    const offset = Math.abs(horizontal ? element.scrollLeft : element.scrollTop);
    const range = horizontal ? element.scrollWidth - element.clientWidth : element.scrollHeight - element.clientHeight;
    const style = getComputedStyle(element);
    const short = (horizontal ? element.clientHeight : element.clientWidth) < SHORT_AREA;
    const crossOverflow = horizontal ? style.overflowY : style.overflowX;
    const crossRange = horizontal ? element.scrollHeight - element.clientHeight : element.scrollWidth - element.clientWidth;
    const next = { start: offset > EDGE_EPSILON, end: offset < range - EDGE_EPSILON, short, scrolls: range > EDGE_EPSILON || ((crossOverflow === "auto" || crossOverflow === "scroll") && crossRange > EDGE_EPSILON) };
    setState((old) => old.start === next.start && old.end === next.end && old.short === next.short && old.scrolls === next.scrolls ? old : next);
  }, [horizontal]);

  const measureMiddle = useCallback(() => {
    const tracking = follow.current;
    tracking.frame = 0;
    if (view.current === null || tracking.clips === undefined) return;
    setMiddle(visibleMiddle(view.current, tracking.clips));
  }, []);

  const scheduleMiddle = useCallback(() => {
    const tracking = follow.current;
    if (tracking.frame === 0 && tracking.clips !== undefined) tracking.frame = requestAnimationFrame(measureMiddle);
  }, [measureMiddle]);

  const track = useCallback(() => {
    const tracking = follow.current;
    if (!horizontal || view.current === null) return;
    if (tracking.hovered || tracking.focused) {
      if (tracking.clips !== undefined) return;
      tracking.clips = clippingAncestors(view.current);
      document.addEventListener("scroll", scheduleMiddle, { capture: true, passive: true });
      measureMiddle();
      return;
    }
    if (tracking.clips === undefined) return;
    document.removeEventListener("scroll", scheduleMiddle, { capture: true });
    cancelAnimationFrame(tracking.frame);
    tracking.frame = 0;
    delete tracking.clips;
  }, [horizontal, measureMiddle, scheduleMiddle]);

  useEffect(() => {
    const element = view.current;
    if (element === null) return;
    const update = () => { measure(); scheduleMiddle(); };
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(element);
    if (element.firstElementChild) observer?.observe(element.firstElementChild);
    element.addEventListener("scroll", update, { passive: true });
    return () => {
      observer?.disconnect();
      element.removeEventListener("scroll", update);
      const tracking = follow.current;
      tracking.hovered = false;
      tracking.focused = false;
      track();
    };
  }, [measure, scheduleMiddle, track]);

  const step = (direction: 1 | -1) => {
    const element = view.current;
    if (element === null) return;
    const distance = direction * STEP * (horizontal ? element.clientWidth : element.clientHeight);
    element.scrollBy(horizontal ? { left: distance, behavior: "smooth" } : { top: distance, behavior: "smooth" });
  };

  const edge = (direction: 1 | -1) => {
    const arrow = horizontal ? (direction === -1 ? "left" : "right") : (direction === -1 ? "up" : "down");
    return <div className="scroll-edges-edge" data-edge={direction === -1 ? "start" : "end"} data-visible={(direction === -1 ? state.start : state.end) ? "" : undefined}>
      <IconButton className="scroll-edges-arrow" variant="secondary" size={state.short ? "icon-xs" : "icon-sm"} label={text(`scroll.${arrow}`)} tabIndex={-1} onClick={() => step(direction)}>
        <Icon name={arrow === "left" ? "back" : arrow === "right" ? "chev" : arrow === "up" ? "up" : "down"} />
      </IconButton>
    </div>;
  };

  return <div className={cx("scroll-edges", className)} data-axis={axis} data-start-visible={state.start ? "" : undefined} data-end-visible={state.end ? "" : undefined}
    style={middle === null ? undefined : { "--scroll-edges-middle": `${middle}px` } as CSSProperties}
    onPointerEnter={() => { follow.current.hovered = true; track(); }}
    onPointerLeave={() => { follow.current.hovered = false; track(); }}
    onFocus={() => { follow.current.focused = true; track(); }}
    onBlur={(event) => { follow.current.focused = event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget); track(); }}>
    <section ref={view} className={cx("scroll-edges-view", viewClassName)} aria-label={label} tabIndex={state.scrolls ? 0 : undefined}>{children}</section>
    {edge(-1)}
    {edge(1)}
  </div>;
}
