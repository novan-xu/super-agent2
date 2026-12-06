import { text } from "@super-agent2/catalog";
import { createContext, type ReactNode, useContext, useId, useRef, useState } from "react";
import { buttonClass } from "../ui/Button.js";
import { Icon } from "./icons.js";

interface Navigation {
  readonly id: string;
  readonly pending: number;
  readonly expanded: boolean;
  readonly open: (button: HTMLButtonElement) => void;
}

const NavigationContext = createContext<Navigation | null>(null);

export function PhoneMenuButton() {
  const navigation = useContext(NavigationContext);
  if (navigation === null) return null;
  const { id, pending, expanded, open } = navigation;
  const label = text("navigation.main");
  return <button className={buttonClass("ghost", "icon-sm", "phone-menu-button")} type="button"
    aria-label={pending > 0 ? `${label} ${pending}` : label}
    aria-haspopup="dialog" aria-controls={id} aria-expanded={expanded}
    onClick={(event) => open(event.currentTarget)}>
    <Icon name="menu" size={18} />
    {pending > 0 && <span className="phone-menu-dot" aria-hidden="true" />}
  </button>;
}

export function PhoneNavigation({ children, drawer, pending }: {
  readonly children: ReactNode;
  readonly drawer: (close: () => void) => ReactNode;
  readonly pending: number;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const open = (button: HTMLButtonElement) => {
    opener.current = button;
    dialog.current?.showModal();
    setExpanded(true);
  };
  const close = () => {
    dialog.current?.close();
    setExpanded(false);
  };
  return <NavigationContext.Provider value={{ id, pending, expanded, open }}>
    {children}
    <dialog className="phone-drawer" ref={dialog} id={id} aria-label={text("navigation.main")}
      onClose={(event) => {
        if (event.currentTarget.open) return;
        setExpanded(false);
        touch.current = null;
        const next = opener.current?.isConnected && !opener.current.closest("[hidden]") ? opener.current
          : [...(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(".phone-menu-button") ?? [])]
            .find((button) => !button.closest("[hidden]"));
        next?.focus({ preventScroll: true });
      }}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]:not([aria-disabled="true"])');
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (event.shiftKey ? document.activeElement !== first : document.activeElement !== last) return;
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }}>
      <div className="phone-drawer-panel"
        onTouchStart={(event) => {
          const finger = event.touches.item(0);
          touch.current = event.touches.length === 1 && finger !== null ? { x: finger.clientX, y: finger.clientY } : null;
        }}
        onTouchCancel={() => { touch.current = null; }}
        onTouchEnd={(event) => {
          const start = touch.current;
          const finger = event.changedTouches.item(0);
          touch.current = null;
          if (start === null || finger === null) return;
          const left = start.x - finger.clientX;
          if (left >= 48 && left > Math.abs(start.y - finger.clientY)) close();
        }}>
        <div className="phone-drawer-head">
          <button className={buttonClass("ghost", "icon-sm", "phone-drawer-close")} type="button"
            aria-label={text("conversation.close")} onClick={close}><Icon name="x" size={18} /></button>
        </div>
        {drawer(close)}
      </div>
    </dialog>
  </NavigationContext.Provider>;
}
