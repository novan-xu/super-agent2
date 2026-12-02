import { type PointerEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { cx } from "./cx.js";

const SWITCH_DRAG_THRESHOLD_PX = 3;

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function SwitchThumb({ checked, dragProgress }: { readonly checked: boolean; readonly dragProgress: number | undefined }) {
  const thumb = useRef<HTMLSpanElement>(null);
  const motion = useRef({ position: checked ? 1 : 0, target: checked ? 1 : 0, velocity: 0, frame: undefined as number | undefined, last: undefined as number | undefined });

  const paint = () => {
    const element = thumb.current;
    if (!element) return;
    const state = motion.current;
    const stretch = Math.min(0.24, Math.abs(state.velocity) * 0.035);
    element.style.setProperty("--ui-switch-position", String(state.position));
    element.style.setProperty("--ui-switch-scale-x", String(1 + stretch));
    element.style.setProperty("--ui-switch-scale-y", String(1 - stretch * 0.55));
  };

  const stop = () => {
    const state = motion.current;
    if (state.frame === undefined) return;
    cancelAnimationFrame(state.frame);
    state.frame = undefined;
    state.last = undefined;
  };

  const step = (timestamp: number) => {
    const state = motion.current;
    state.frame = undefined;
    const previous = state.last ?? timestamp;
    state.last = timestamp;
    const delta = Math.min((timestamp - previous) / 1_000, 0.032);
    state.velocity += (state.target - state.position) * 520 * delta;
    state.velocity *= Math.exp(-32 * delta);
    state.position += state.velocity * delta;
    const settled = Math.abs(state.target - state.position) < 0.001 && Math.abs(state.velocity) < 0.001;
    if (settled) {
      state.position = state.target;
      state.velocity = 0;
    }
    paint();
    if (!settled) state.frame = requestAnimationFrame(step);
    else state.last = undefined;
  };

  useLayoutEffect(paint, []);

  useEffect(() => {
    const state = motion.current;
    if (dragProgress !== undefined) {
      stop();
      state.position = dragProgress;
      state.target = dragProgress;
      state.velocity = 0;
      paint();
      return;
    }
    state.target = checked ? 1 : 0;
    if (state.frame !== undefined || !thumb.current) return;
    if (prefersReducedMotion() || typeof requestAnimationFrame !== "function") {
      state.position = state.target;
      state.velocity = 0;
      paint();
      return;
    }
    state.frame = requestAnimationFrame(step);
  }, [checked, dragProgress]);

  useEffect(() => stop, []);

  return <span ref={thumb} data-slot="switch-thumb" className="ui-switch-thumb" data-checked={checked ? "" : undefined} />;
}

export interface SwitchProps {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly size?: "sm" | "default";
  readonly className?: string;
  readonly id?: string;
  readonly "aria-label"?: string;
  readonly "aria-labelledby"?: string;
  readonly "aria-describedby"?: string;
}

export function Switch({ checked, onChange, disabled = false, size = "default", className, id, ...aria }: SwitchProps) {
  const [pointerFocus, setPointerFocus] = useState(false);
  const [dragProgress, setDragProgress] = useState<number | undefined>(undefined);
  const control = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<{ pointerId: number; grab: number; startClientX: number; progress: number; moved: boolean } | undefined>(undefined);
  const suppressClick = useRef(false);

  useEffect(() => {
    const element = control.current;
    if (!element) return;
    const suppress = (event: MouseEvent) => {
      if (!suppressClick.current) return;
      suppressClick.current = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    element.addEventListener("click", suppress, true);
    return () => element.removeEventListener("click", suppress, true);
  }, []);

  const metrics = () => {
    const element = control.current;
    if (!element) return undefined;
    const rect = element.getBoundingClientRect();
    const inset = Number.parseFloat(getComputedStyle(element).getPropertyValue("--ui-switch-inset")) || 0;
    const thumb = element.querySelector<HTMLElement>('[data-slot="switch-thumb"]');
    const thumbWidth = thumb ? thumb.offsetWidth || Number.parseFloat(getComputedStyle(thumb).width) : rect.height;
    return { left: rect.left, inset, travel: Math.max(1, rect.width - (thumbWidth || rect.height) - inset * 2) };
  };

  const update = (event: PointerEvent<HTMLSpanElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const measured = metrics();
    if (!measured) return;
    const next = Math.min(1, Math.max(0, (event.clientX - measured.left - measured.inset - active.grab) / measured.travel));
    if (Math.abs(event.clientX - active.startClientX) >= SWITCH_DRAG_THRESHOLD_PX) active.moved = true;
    active.progress = next;
    setDragProgress(next);
  };

  const finish = (event: PointerEvent<HTMLSpanElement>, cancelled = false) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (!cancelled) update(event);
    drag.current = undefined;
    suppressClick.current = !cancelled && active.moved;
    setDragProgress(undefined);
    if (!cancelled && active.moved && active.progress >= 0.5 !== checked) onChange(active.progress >= 0.5);
    if (control.current?.hasPointerCapture?.(event.pointerId)) control.current.releasePointerCapture(event.pointerId);
  };

  return <label className={cx("ui-switch", className)} data-slot="switch" data-size={size} data-checked={checked ? "" : undefined}
    data-disabled={disabled ? "" : undefined} data-pointer-focus={pointerFocus ? "" : undefined}>
    <input ref={input} id={id} type="checkbox" role="switch" className="ui-switch-input" data-slot="switch-input" checked={checked} disabled={disabled}
      onChange={(event) => onChange(event.currentTarget.checked)} onKeyDown={() => setPointerFocus(false)} onBlur={() => setPointerFocus(false)} {...aria} />
    <span ref={control} className="ui-switch-control" data-slot="switch-control" data-dragging={dragProgress === undefined ? undefined : ""}
      onPointerDown={(event) => {
        suppressClick.current = false;
        if (event.button !== 0) return;
        setPointerFocus(true);
        event.preventDefault();
        if (disabled) return;
        const measured = metrics();
        if (!measured) return;
        const start = checked ? 1 : 0;
        drag.current = { pointerId: event.pointerId, grab: event.clientX - (measured.left + measured.inset + start * measured.travel), startClientX: event.clientX, progress: start, moved: false };
        setDragProgress(start);
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={update}
      onPointerUp={(event) => finish(event)}
      onPointerCancel={(event) => finish(event, true)}
      onLostPointerCapture={(event) => finish(event, true)}>
      <SwitchThumb checked={checked} dragProgress={dragProgress} />
    </span>
  </label>;
}

export function SwitchLabel({ label, checked, disabled, toggle, className }: { readonly label: string; readonly checked: boolean; readonly disabled: boolean; readonly toggle: () => void; readonly className?: string }) {
  const id = useId();
  return <span className={cx("switch-label", className)}>
    <Switch id={id} checked={checked} disabled={disabled} onChange={toggle} />
    <label htmlFor={id}>{label}</label>
  </span>;
}
