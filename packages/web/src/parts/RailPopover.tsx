import { type ReactNode, useEffect, useId, useRef } from "react";

interface RailPopoverProps {
  readonly label: string;
  readonly trigger: ReactNode;
  readonly children: ReactNode;
  readonly ring?: boolean;
}

export function RailPopover({ label, trigger, children, ring = false }: RailPopoverProps) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hoverOpened = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);

  return <div className={ring ? "rail-popover rail-popover--allowance" : "rail-popover"}
    onPointerEnter={ring ? (event) => {
      if (event.pointerType === "touch") return;
      clearTimeout(timer.current);
      if (content.current?.matches(":popover-open")) return;
      timer.current = setTimeout(() => {
        if (button.current === null || content.current === null) return;
        hoverOpened.current = true;
        content.current.showPopover({ source: button.current });
      }, 250);
    } : undefined}
    onPointerLeave={ring ? () => {
      clearTimeout(timer.current);
      if (hoverOpened.current) timer.current = setTimeout(() => content.current?.hidePopover(), 75);
    } : undefined}>
    <button ref={button} type="button" className={ring ? "rail-button rail-button--ring" : "rail-button"}
      aria-label={label} title={ring ? undefined : label} popoverTarget={id} onClick={ring ? (event) => {
        clearTimeout(timer.current);
        if (hoverOpened.current && content.current?.matches(":popover-open")) {
          event.preventDefault();
          hoverOpened.current = false;
        }
      } : undefined}>
      {trigger}
    </button>
    <div ref={content} className="rail-popover-content" id={id} popover="auto" role="group" aria-label={label}
      onToggle={ring ? (event) => {
        if (!event.currentTarget.matches(":popover-open")) hoverOpened.current = false;
      } : undefined}>
      {children}
    </div>
  </div>;
}
