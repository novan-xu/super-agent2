import { type ButtonHTMLAttributes, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cx } from "./cx.js";

export type ButtonVariant = "default" | "outline" | "secondary" | "ghost" | "destructive" | "destructive-ghost" | "link";
export type ButtonSize = "default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg";

export function buttonClass(variant: ButtonVariant = "default", size: ButtonSize = "default", ...extra: readonly (string | false | null | undefined)[]): string {
  return cx("ui-button", `ui-button-variant-${variant}`, `ui-button-size-${size}`, ...extra);
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly loading?: boolean;
  readonly fullWidth?: boolean;
  readonly buttonRef?: Ref<HTMLButtonElement>;
}

export function Spinner({ size }: { readonly size?: "sm" | "lg" }) {
  return <span className="ui-spinner" data-size={size} aria-hidden="true" />;
}

export function Button({ variant = "default", size = "default", loading = false, fullWidth = false, className, disabled, children, buttonRef, type = "button", ...rest }: ButtonProps) {
  return <button {...rest} ref={buttonRef} type={type} className={buttonClass(variant, size, fullWidth && "ui-button-full", className)}
    data-slot="button" data-variant={variant} data-size={size} disabled={Boolean(disabled)}
    data-disabled={disabled || loading ? "" : undefined} aria-busy={loading ? "true" : undefined}
    onClick={(event) => { if (loading) { event.preventDefault(); return; } rest.onClick?.(event); }}>
    {loading ? <Spinner size="sm" /> : null}
    {children}
  </button>;
}

type Placement = "top" | "bottom";

const OPEN_DELAY = 250;
const CLOSE_DELAY = 75;
const GUTTER = 8;

export function useLabelTooltip(content: string, placement: Placement = "top") {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clear = () => { if (timer.current !== undefined) clearTimeout(timer.current); timer.current = undefined; };
  const open = useCallback((element: HTMLElement) => { clear(); timer.current = setTimeout(() => setAnchor(element), OPEN_DELAY); }, []);
  const close = useCallback((delay = CLOSE_DELAY) => { clear(); if (delay === 0) setAnchor(null); else timer.current = setTimeout(() => setAnchor(null), delay); }, []);
  useEffect(() => clear, []);
  const trigger = {
    onPointerEnter: (event: PointerEvent<HTMLElement>) => { if (event.pointerType === "mouse") open(event.currentTarget); },
    onPointerLeave: () => close(),
    onPointerDown: () => close(0),
    onFocus: (event: FocusEvent<HTMLElement>) => { if (event.currentTarget.matches?.(":focus-visible")) open(event.currentTarget); },
    onBlur: () => close(0),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => { if (event.key === "Escape") close(0); },
  };
  const node = anchor === null || content === "" ? null : createPortal(<TooltipBubble anchor={anchor} content={content} placement={placement} />, document.body);
  return { trigger, node };
}

function TooltipBubble({ anchor, content, placement }: { readonly anchor: HTMLElement; readonly content: string; readonly placement: Placement }) {
  const bubble = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; side: Placement } | null>(null);
  useLayoutEffect(() => {
    const element = bubble.current;
    if (element === null) return;
    const box = anchor.getBoundingClientRect();
    const size = element.getBoundingClientRect();
    const above = box.top - GUTTER - size.height;
    const side: Placement = placement === "top" ? (above < 4 ? "bottom" : "top") : (box.bottom + GUTTER + size.height > window.innerHeight - 4 ? "top" : "bottom");
    const left = Math.min(Math.max(4, box.left + box.width / 2 - size.width / 2), window.innerWidth - size.width - 4);
    setPosition({ left, top: side === "top" ? above : box.bottom + GUTTER, side });
  }, [anchor, content, placement]);
  return <div ref={bubble} role="tooltip" className="ui-tooltip" data-placement={position?.side ?? placement}
    style={{ position: "fixed", left: position?.left ?? 0, top: position?.top ?? 0, visibility: position === null ? "hidden" : undefined }}>{content}</div>;
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  readonly label: string;
  readonly tooltip?: string;
  readonly variant?: ButtonVariant;
  readonly size?: Extract<ButtonSize, "icon" | "icon-xs" | "icon-sm" | "icon-lg">;
  readonly children: ReactNode;
  readonly buttonRef?: Ref<HTMLButtonElement>;
}

export function IconButton({ label, tooltip, variant = "ghost", size = "icon-sm", className, children, buttonRef, type = "button", ...rest }: IconButtonProps) {
  const tip = useLabelTooltip(tooltip ?? label);
  return <>
    <button {...rest} ref={buttonRef} type={type} aria-label={label} className={buttonClass(variant, size, "ui-icon-button", className)}
      data-slot="button" data-variant={variant} data-size={size} data-disabled={rest.disabled ? "" : undefined}
      onPointerEnter={(event) => { rest.onPointerEnter?.(event); tip.trigger.onPointerEnter(event); }}
      onPointerLeave={(event) => { rest.onPointerLeave?.(event); tip.trigger.onPointerLeave(); }}
      onPointerDown={(event) => { rest.onPointerDown?.(event); tip.trigger.onPointerDown(); }}
      onFocus={(event) => { rest.onFocus?.(event); tip.trigger.onFocus(event); }}
      onBlur={(event) => { rest.onBlur?.(event); tip.trigger.onBlur(); }}
      onKeyDown={(event) => { rest.onKeyDown?.(event); tip.trigger.onKeyDown(event); }}>{children}</button>
    {tip.node}
  </>;
}
