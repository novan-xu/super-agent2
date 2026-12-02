import { type ReactNode, useId } from "react";

interface RailPopoverProps {
  readonly label: string;
  readonly trigger: ReactNode;
  readonly children: ReactNode;
  readonly ring?: boolean;
}

export function RailPopover({ label, trigger, children, ring = false }: RailPopoverProps) {
  const id = useId();
  return <div className="rail-popover">
    <button type="button" className={ring ? "rail-button rail-button--ring" : "rail-button"}
      aria-label={label} title={label} popoverTarget={id}>
      {trigger}
    </button>
    <div className="rail-popover-content" id={id} popover="auto" role="group" aria-label={label}>
      {children}
    </div>
  </div>;
}
