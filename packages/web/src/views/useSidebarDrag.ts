import { type RefObject, useEffectEvent, useLayoutEffect } from "react";
import { moveSidebarEntry } from "./sidebar-order.js";

interface Point {
  readonly clientX: number;
  readonly clientY: number;
}

function rowOf(target: EventTarget | null) {
  return target instanceof Element ? target.closest("a")?.closest<HTMLElement>("[data-sidebar-id]") : undefined;
}

export function useSidebarDrag(scroll: RefObject<HTMLDivElement | null>, enabled: boolean, ids: readonly string[], save: (order: string[]) => void) {
  const commit = useEffectEvent(save);
  const key = ids.join(",");
  useLayoutEffect(() => {
    const pane = scroll.current;
    if (!pane || !enabled || ids.length < 2) return;
    const events = new AbortController();
    const { signal } = events;
    let cancel: (() => void) | undefined;
    let suppressClick = false;

    const begin = (target: EventTarget | null, start: Point, pointer?: number) => {
      cancel?.();
      suppressClick = false;
      const source = rowOf(target);
      if (!source) return;
      const rows = [...pane.querySelectorAll<HTMLElement>("[data-sidebar-id]")];
      const from = rows.indexOf(source);
      if (from < 0) return;
      const gesture = new AbortController();
      const options = { signal: gesture.signal };
      let active = false;
      let point = start;
      let marker: HTMLElement | undefined;
      let frame = 0;
      let timer: number | undefined;
      const indicate = () => {
        if (marker) delete marker.dataset["drop"];
        const { clientX: x, clientY: y } = point;
        const box = pane.getBoundingClientRect();
        if (x < box.left || x > box.right || y < box.top || y > box.bottom) return;
        const first = rows[0]!.getBoundingClientRect();
        if (y < first.top - 3) return;
        const slot = rows.findIndex((row) => {
          const rect = row.getBoundingClientRect();
          return y < rect.top + rect.height / 2;
        });
        marker = rows[slot] ?? rows.at(-1)!;
        marker.dataset["drop"] = slot < 0 ? "after" : "before";
        const index = slot < 0 ? rows.length : slot;
        return index > from ? index - 1 : index;
      };
      const autoScroll = () => {
        const { left, right, top, bottom } = pane.getBoundingClientRect();
        const { clientX: x, clientY: y } = point;
        if (x >= left && x <= right && y >= top && y <= bottom) {
          const delta = y < top + 32 ? -8 : y > bottom - 32 ? 8 : 0;
          if (delta) {
            const before = pane.scrollTop;
            pane.scrollTop += delta;
            if (before !== pane.scrollTop) indicate();
          }
        }
        frame = requestAnimationFrame(autoScroll);
      };
      const activate = () => {
        active = true;
        suppressClick = true;
        source.dataset["dragging"] = "";
        indicate();
        frame = requestAnimationFrame(autoScroll);
      };
      const stop = () => {
        gesture.abort();
        cancel = undefined;
        window.clearTimeout(timer);
        cancelAnimationFrame(frame);
        delete source.dataset["dragging"];
        if (marker) delete marker.dataset["drop"];
      };
      cancel = stop;
      const move = (next: Point) => {
        point = next;
        if (active) indicate();
        else if (Math.hypot(point.clientX - start.clientX, point.clientY - start.clientY) >= 6) {
          if (pointer === undefined) stop();
          else activate();
        }
      };
      const finish = (end: Point) => {
        point = end;
        const to = active ? indicate() : undefined;
        stop();
        if (to !== undefined) {
          const next = moveSidebarEntry(ids, from, to);
          if (next) commit(next);
        }
      };
      window.addEventListener("blur", stop, options);
      window.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        stop();
      }, { ...options, capture: true });
      if (pointer === undefined) {
        timer = window.setTimeout(activate, 400);
        window.addEventListener("touchmove", (event) => {
          if (event.touches.length !== 1 || !event.cancelable) return stop();
          if (active) event.preventDefault();
          move(event.touches[0]!);
        }, { ...options, passive: false });
        window.addEventListener("touchend", (event) => {
          if (active) event.preventDefault();
          finish(event.changedTouches[0]!);
        }, { ...options, passive: false });
        window.addEventListener("touchcancel", stop, options);
      } else {
        window.addEventListener("pointermove", (event) => { if (event.pointerId === pointer) move(event); }, options);
        window.addEventListener("pointerup", (event) => { if (event.pointerId === pointer) finish(event); }, options);
        window.addEventListener("pointercancel", stop, options);
      }
    };

    pane.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch" && event.button === 0) begin(event.target, event, event.pointerId);
    }, { signal });
    pane.addEventListener("touchstart", (event) => {
      if (event.touches.length === 1) begin(event.target, event.touches[0]!);
      else cancel?.();
    }, { signal, passive: true });
    pane.addEventListener("contextmenu", (event) => {
      if (cancel && rowOf(event.target)) event.preventDefault();
    }, { signal });
    pane.addEventListener("click", (event) => {
      if (suppressClick && event.detail) {
        event.preventDefault();
        event.stopPropagation();
      }
      suppressClick = false;
    }, { signal, capture: true });
    pane.addEventListener("keydown", (event) => {
      const id = rowOf(event.target)?.dataset["sidebarId"];
      if (!id || !event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
      event.preventDefault();
      const from = ids.indexOf(id);
      const next = moveSidebarEntry(ids, from, from + (event.key === "ArrowUp" ? -1 : 1));
      if (next) commit(next);
    }, { signal });
    return () => {
      cancel?.();
      events.abort();
    };
  }, [scroll, enabled, key]);
}
