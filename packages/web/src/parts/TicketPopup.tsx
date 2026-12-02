import { text } from "@super-agent2/catalog";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { Icon } from "./icons.js";

export function TicketPopup({ close, children, label, className }: { readonly close: () => void; readonly children: ReactNode; readonly label?: string; readonly className?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return <dialog className={`ticket-popup ${className ?? ""}`} ref={dialog} aria-label={label ?? text("ticket.popup")}
    onCancel={(event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      close();
    }}
    onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div className="ticket-popup-content workspace-content">
      <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button ticket-popup-close" aria-label={text("ticket.popupClose")} title={text("ticket.popupClose")} onClick={close}>
        <Icon name="x" />
      </button>
      {children}
    </div>
  </dialog>;
}
