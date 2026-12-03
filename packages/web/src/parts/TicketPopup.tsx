import { text } from "@super-agent2/catalog";
import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef } from "react";
import { Icon } from "./icons.js";

function closingAnimations(element: HTMLDialogElement): Animation[] {
  if (typeof element.getAnimations !== "function" || typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return [];
  element.dataset["closing"] = "";
  getComputedStyle(element).animationName;
  return element.getAnimations().filter((animation) => animation.playState !== "finished");
}

export function TicketPopup({ close, children, label, className, closeButton = true, onKeyDown }: {
  readonly close: () => void;
  readonly children: ReactNode | ((dismiss: () => void) => ReactNode);
  readonly label?: string;
  readonly className?: string;
  readonly closeButton?: boolean;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDialogElement>) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closing = useRef(false);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const dismiss = () => {
    const element = dialog.current;
    if (element === null || closing.current) return;
    closing.current = true;
    const running = closingAnimations(element);
    if (running.length === 0) {
      close();
      return;
    }
    void Promise.allSettled(running.map((animation) => animation.finished)).then(close);
  };

  return <dialog className={`ticket-popup ${className ?? ""}`} ref={dialog} aria-label={label ?? text("ticket.popup")}
    onCancel={(event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      dismiss();
    }}
    onClick={(event) => { if (event.target === event.currentTarget) dismiss(); }} onKeyDown={onKeyDown}>
    <div className="ticket-popup-content workspace-content">
      {closeButton ? <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button ticket-popup-close" aria-label={text("ticket.popupClose")} title={text("ticket.popupClose")} onClick={dismiss}>
        <Icon name="x" />
      </button> : null}
      {typeof children === "function" ? children(dismiss) : children}
    </div>
  </dialog>;
}
