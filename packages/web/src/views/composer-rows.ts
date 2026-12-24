import { useCallback, useEffect, useRef } from "react";

const ONE_ROW_MAX_PX = 40;
const STACK_MAX_PX = 560;
const MIN_ROW_EDITOR_PX = 48;

function reducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function fitComposer(form: HTMLFormElement, restack: boolean): void {
  const field = form.querySelector("textarea");
  if (field === null) return;
  const width = form.offsetWidth;
  if (field.value === "" || restack) form.removeAttribute("data-stacked");
  field.style.height = "auto";
  if (!form.hasAttribute("data-stacked") && form.hasAttribute("data-compact") && width > 0 && width <= STACK_MAX_PX
    && (field.clientWidth < MIN_ROW_EDITOR_PX || field.value !== "" && field.scrollHeight > field.clientHeight + 1)) {
    form.setAttribute("data-stacked", "");
  }
  field.style.height = `${field.scrollHeight}px`;
}

export function useComposerRows(key: string) {
  const form = useRef<HTMLFormElement>(null);
  const label = useRef<HTMLLabelElement>(null);
  const currentKey = useRef(key);
  currentKey.current = key;
  const fit = useCallback(() => {
    if (form.current !== null) fitComposer(form.current, false);
  }, []);
  useEffect(() => {
    const element = form.current;
    const field = label.current;
    if (element === null || field === null || typeof ResizeObserver === "undefined") return;
    let paintedHeight = 0;
    let paintedKey: string | undefined;
    let animation: Animation | undefined;
    let formWidth = 0;
    let labelWidth = 0;
    let restack = false;
    let frame = 0;
    const rows = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
      const width = element.offsetWidth;
      const resized = width > 0 && formWidth > 0 && width !== formWidth;
      if (resized || width > 0 && entry.contentRect.width !== labelWidth) {
        restack ||= resized;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          fitComposer(element, restack);
          restack = false;
        });
      }
      if (width > 0) formWidth = width;
      labelWidth = entry.contentRect.width;
      const from = animation ? element.getBoundingClientRect().height : paintedHeight;
      animation?.cancel();
      animation = undefined;
      element.removeAttribute("data-rows-resizing");
      element.toggleAttribute("data-multiline", entry.contentRect.height > ONE_ROW_MAX_PX);
      const to = element.getBoundingClientRect().height;
      const sameKey = paintedKey === currentKey.current;
      paintedHeight = to;
      paintedKey = currentKey.current;
      if (!sameKey || from <= 0 || to <= 0 || Math.abs(to - from) < 1 || reducedMotion() || typeof element.animate !== "function") return;
      const style = getComputedStyle(element);
      const resize = element.animate([{ height: `${from}px` }, { height: `${to}px` }], {
        duration: Number.parseFloat(style.getPropertyValue("--composer-resize-duration")) || 300,
        easing: style.getPropertyValue("--composer-resize-ease").trim() || "ease-out",
      });
      animation = resize;
      element.setAttribute("data-rows-resizing", "");
      resize.addEventListener("finish", () => {
        if (animation !== resize) return;
        animation = undefined;
        element.removeAttribute("data-rows-resizing");
      });
    });
    rows.observe(field);
    return () => {
      rows.disconnect();
      cancelAnimationFrame(frame);
      animation?.cancel();
    };
  }, []);
  return { form, label, fit };
}
