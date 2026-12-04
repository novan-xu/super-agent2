import { text } from "@super-agent2/catalog";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { nextNumber, readTray, writeTray, type AnnotationGroup, type Box, type PageGroup, type Point } from "../../live/annotations.js";
import { elementDescription, elementPick, pickedElement, regionPick, screenBox, type PagePick, type PickSurface } from "../../live/page-picking.js";
import { Icon } from "../icons.js";
import { NotePopup } from "./NotePopup.js";

type Mode = "pick" | "region";
type Edit = { pick: PagePick; point: Point };
function position(box: Box) {
  return {
    left: `clamp(0px, ${box.x}px, 100%)`, top: box.y, width: box.w, height: box.h,
    maxWidth: `max(0px, calc(100% - ${Math.max(0, box.x)}px))`,
  };
}

function storePicks(key: string, picks: PagePick[]) {
  const tray = readTray(key);
  const groups = new Map<string, AnnotationGroup>(tray.map(group => [group.source, group]));
  const used = new Set(tray.flatMap(group => group.marks.map(mark => mark.number)));
  let available = nextNumber(tray, picks.map(pick => pick.mark));
  for (const pick of picks) {
    const source = "page:" + pick.url;
    const existing = groups.get(source);
    const group: PageGroup = existing?.kind === "page" ? existing : { kind: "page", source, name: pick.name, url: pick.url, marks: [] };
    const number = used.has(pick.mark.number) ? available++ : pick.mark.number;
    used.add(number);
    groups.set(source, { ...group, marks: [...group.marks, { ...pick.mark, number }] });
  }
  writeTray(key, [...groups.values()]);
}

function PickerSession({ draftKey, close, done }: { draftKey: string; close: () => void; done: (count: number) => void }) {
  const [mode, setMode] = useState<Mode>("pick");
  const [picks, setPicks] = useState<PagePick[]>([]);
  const [highlight, setHighlight] = useState<PagePick>();
  const [touch, setTouch] = useState(false);
  const [edit, setEdit] = useState<Edit>();
  const [, refresh] = useState(0);
  const controls = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; target: Element; start: Point; surface: PickSurface } | undefined>(undefined);

  function changeMode(value: Mode) {
    drag.current = undefined;
    setMode(value);
    setHighlight(undefined);
    setTouch(false);
  }

  const pointer = useEffectEvent((event: PointerEvent, surface: PickSurface) => {
    const target = event.target as Element | null;
    if (!target?.closest || controls.current?.contains(target)) return;
    event.stopImmediatePropagation();
    if (!event.isPrimary || event.button > 0 || edit) return;
    const point = { x: event.clientX, y: event.clientY };
    if (event.type === "pointercancel") {
      drag.current = undefined;
      if (mode === "region") setHighlight(undefined);
    } else if (event.type === "pointerdown") {
      event.preventDefault();
      drag.current = { id: event.pointerId, target, start: point, surface };
      if (mode === "region") {
        target.setPointerCapture(event.pointerId);
        setHighlight(undefined);
      }
    } else if (event.type === "pointermove") {
      if (mode === "region" && drag.current?.id === event.pointerId) {
        setHighlight(regionPick(drag.current.target, drag.current.surface, drag.current.start, point));
      } else if (mode === "pick" && event.pointerType !== "touch" && !drag.current) {
        setTouch(false);
        if (pickedElement(target) !== highlight?.anchor) setHighlight(elementPick(target, surface));
      }
    } else if (event.type === "pointerup" && drag.current?.id === event.pointerId) {
      const { start, target: first, surface: initial } = drag.current;
      drag.current = undefined;
      if (initial.doc !== surface.doc) return;
      const isRegion = mode === "region";
      if (!isRegion && Math.hypot(point.x - start.x, point.y - start.y) > 8) return;
      const pick = isRegion ? regionPick(first, surface, start, point) : elementPick(target, surface);
      if (isRegion && (pick.mark.box.w < 2 || pick.mark.box.h < 2)) { setHighlight(undefined); return; }
      const firstTap = !isRegion && event.pointerType === "touch" && (!touch || highlight?.anchor !== pick.anchor);
      setHighlight(pick);
      setTouch(firstTap);
      if (!firstTap) {
        const frame = surface.frame?.getBoundingClientRect();
        setEdit({ pick, point: { x: point.x + (frame?.left ?? 0), y: point.y + (frame?.top ?? 0) } });
      }
    }
  });

  const keyboard = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (edit) { setEdit(undefined); setHighlight(undefined); } else close();
    } else if (!controls.current?.contains(event.target as Node)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Tab") controls.current?.querySelector<HTMLButtonElement>("button")?.focus();
    }
  });

  useLayoutEffect(() => {
    controls.current?.showPopover();
    controls.current?.querySelector<HTMLButtonElement>(".pick-tools button")?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const cleanup: (() => void)[] = [];
    let raf = 0;
    const redraw = () => {
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; refresh(value => value + 1); });
    };
    const attach = (surface: PickSurface) => {
      const view = surface.doc.defaultView;
      if (!view) return;
      const resize = new ResizeObserver(redraw);
      resize.observe(surface.doc.documentElement);
      const onPointer = (event: Event) => pointer(event as PointerEvent, surface);
      const swallow = (event: Event) => {
        if (controls.current?.contains(event.target as Node)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      const previous = surface.doc.documentElement.style.touchAction;
      if (mode === "region") surface.doc.documentElement.style.touchAction = "none";
      const style = surface.doc.createElement("style");
      style.textContent = mode === "region"
        ? "* {touch-action:none!important} iframe:not([data-picker-active]) {pointer-events:none!important}"
        : "iframe:not([data-picker-active]) {pointer-events:none!important}";
      surface.doc.head.append(style);
      const listeners: [string, EventListener][] = [
        ...["pointerdown", "pointermove", "pointerup", "pointercancel"].map((type): [string, EventListener] => [type, onPointer]),
        ...["click", "dblclick", "auxclick", "mousedown", "mouseup", "contextmenu", "dragstart", "submit"].map((type): [string, EventListener] => [type, swallow]),
        ["keydown", keyboard as EventListener], ["scroll", redraw], ["resize", redraw],
      ];
      for (const [type, fn] of listeners) view.addEventListener(type, fn, true);
      cleanup.push(() => {
        resize.disconnect();
        surface.doc.documentElement.style.touchAction = previous;
        style.remove();
        for (const [type, fn] of listeners) view.removeEventListener(type, fn, true);
      });
    };
    attach({ doc: document, frame: null });
    for (const frame of document.querySelectorAll<HTMLIFrameElement>("iframe[data-pick-file]")) {
      const connect = () => {
        const doc = frame.contentDocument;
        delete frame.dataset.pickerActive;
        if (doc?.head && doc.URL.split("#")[0] === frame.src) {
          frame.dataset.pickerActive = "";
          attach({ doc, frame });
        }
      };
      connect();
      frame.addEventListener("load", connect);
      cleanup.push(() => { delete frame.dataset.pickerActive; frame.removeEventListener("load", connect); });
    }
    window.addEventListener("popstate", close);
    return () => {
      cancelAnimationFrame(raf);
      for (const release of cleanup) release();
      window.removeEventListener("popstate", close);
    };
  }, [mode, close]);

  const box = highlight && screenBox(highlight);
  const cancelEdit = () => { setEdit(undefined); setHighlight(undefined); setTouch(false); };
  return <div ref={controls} className="pick-overlay" popover="manual">
    {picks.map(pick => {
      const rect = screenBox(pick);
      if (!rect) return null;
      return <div key={pick.mark.number} className="pick-pin" style={position(rect)}>
        <button type="button" className="ann-number" aria-label={text("annotation.editNote", pick.mark)} disabled={!!edit}
          onClick={() => setEdit({ pick, point: { x: rect.x + rect.w, y: rect.y } })}>{pick.mark.number}</button>
      </div>;
    })}
    {box && <div className="pick-outline" style={position(box)} />}
    {box && highlight?.mark.kind === "element" && !edit && <div className="pick-label"
      style={{ left: `clamp(4px, ${box.x}px, max(4px, calc(100% - 230px)))`, top: box.y >= 38 ? box.y - 36 : box.y + 3 }}>
      <span>{elementDescription(highlight.anchor!).description}</span>
      {touch && <button type="button" onClick={() => setEdit({ pick: highlight, point: { x: box.x, y: box.y + Math.min(box.h, 48) } })}>{text("annotation.select")}</button>}
    </div>}
    <div className="ann-tools pick-tools" inert={!!edit} role="group" aria-label={text("annotation.action")}>
      <button type="button" aria-pressed={mode === "pick"} onClick={() => changeMode("pick")}><Icon name="pick" />{text("annotation.pick")}</button>
      <button type="button" aria-pressed={mode === "region"} onClick={() => changeMode("region")}><Icon name="rectangle" />{text("annotation.region")}</button>
      <button type="button" onClick={close}>{text("annotation.exit")}</button>
      <button type="button" className="ann-primary" disabled={!picks.length} onClick={() => { storePicks(draftKey, picks); done(picks.length); }}>{text("annotation.done")}</button>
    </div>
    {edit && <NotePopup anchor={edit.point} initial={edit.pick.mark.note} cancel={cancelEdit}
      {...(edit.pick.mark.number ? { number: edit.pick.mark.number, remove: () => { setPicks(picks.filter(pick => pick !== edit.pick)); cancelEdit(); } } : {})}
      save={note => {
        const number = edit.pick.mark.number || nextNumber(readTray(draftKey), picks.map(pick => pick.mark));
        const changed = { ...edit.pick, mark: { ...edit.pick.mark, number, note } };
        setPicks(edit.pick.mark.number ? picks.map(pick => pick === edit.pick ? changed : pick) : [...picks, changed]);
        cancelEdit();
      }} />}
  </div>;
}

export function PagePicker({ draftKey, saved }: { draftKey: string; saved: (count: number) => void }) {
  const [session, setSession] = useState<string>();
  const [host, setHost] = useState<Element>();
  useLayoutEffect(() => {
    const inspect = () => setHost(Array.from(document.querySelectorAll("dialog[open]")).at(-1) ?? document.body);
    inspect();
    const observer = new MutationObserver(inspect);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
    return () => observer.disconnect();
  }, []);
  const close = useCallback(() => setSession(undefined), []);
  if (!host || host.matches(".ann-dialog, .media-popup")) return null;
  return createPortal(session
    ? <PickerSession draftKey={session} close={close} done={count => { setSession(undefined); saved(count); }} />
    : <button type="button" className="pick-launch" onClick={() => setSession(draftKey)}><Icon name="compose" size={16} />{text("annotation.action")}</button>, host);
}
