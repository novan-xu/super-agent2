import { text } from "@super-agent2/catalog";
import { useLayoutEffect, useRef, useState } from "react";
import type { Point } from "../../live/annotations.js";

export function NotePopup({ anchor, initial, number, save, cancel, remove }: {
  anchor: Point; initial: string; number?: number; save: (value: string) => void; cancel: () => void; remove?: () => void;
}) {
  const [value, setValue] = useState(initial);
  const popup = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const form = popup.current!;
    const viewport = window.visualViewport;
    const place = () => {
      const x = viewport?.offsetLeft ?? 0, y = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? innerWidth, height = viewport?.height ?? innerHeight;
      form.style.maxWidth = `min(${width - 16}px, calc(100vw - 16px))`;
      form.style.maxHeight = `${height - 16}px`;
      const below = anchor.y + 12;
      const top = below + form.offsetHeight < y + height - 8 ? below : anchor.y - form.offsetHeight - 12;
      const left = Math.max(x + 8, Math.min(anchor.x - 24, x + width - form.offsetWidth - 8));
      form.style.left = `max(8px, min(${left}px, calc(100vw - ${form.offsetWidth + 8}px)))`;
      form.style.top = `${Math.max(y + 8, Math.min(top, y + height - form.offsetHeight - 8))}px`;
    };
    place();
    field.current?.focus({ preventScroll: true });
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    return () => {
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
    };
  }, [anchor.x, anchor.y]);
  return <form ref={popup} className="ann-note" onSubmit={event => { event.preventDefault(); event.stopPropagation(); if (value.trim()) save(value.trim()); }}
    onKeyDown={event => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); cancel(); } }}>
    <strong>{number === undefined ? text("annotation.addNote") : text("annotation.editNote", { number })}</strong>
    <textarea ref={field} className="ui-textarea" rows={2} aria-label={text("annotation.note")} placeholder={text("annotation.note")} value={value} onChange={event => setValue(event.target.value)} />
    <div className="ann-actions">
      {remove && <button type="button" className="ann-remove" onClick={remove}>{text("annotation.delete")}</button>}
      <button type="button" onClick={cancel}>{text("annotation.cancel")}</button>
      <button type="submit" className="ann-primary" disabled={!value.trim()}>{text("annotation.confirm")}</button>
    </div>
  </form>;
}
