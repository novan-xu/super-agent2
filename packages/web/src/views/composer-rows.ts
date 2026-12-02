import { useEffect, useRef } from "react";

const ONE_ROW_MAX_PX = 40;

function reducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function useComposerRows(key: string) {
  const form = useRef<HTMLFormElement>(null);
  const label = useRef<HTMLLabelElement>(null);
  const currentKey = useRef(key);
  currentKey.current = key;
  useEffect(() => {
    const element = form.current;
    const field = label.current;
    if (element === null || field === null || typeof ResizeObserver === "undefined") return;
    let paintedHeight = 0;
    let paintedKey: string | undefined;
    let animation: Animation | undefined;
    const rows = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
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
      animation?.cancel();
    };
  }, []);
  return { form, label };
}
