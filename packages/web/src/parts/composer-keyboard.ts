import { keyboardDiagnostics, keyboardDiagnosticsEvent } from "./keyboard-diagnostics.js";

export function fitComposerToKeyboard(container: HTMLElement): void {
  const viewport = window.visualViewport;
  if (viewport == null) return;
  const phone = window.matchMedia("(max-width: 767px)");
  const display = window.matchMedia("(display-mode: standalone)");
  const report = keyboardDiagnostics(container);
  let width = 0;
  let fullHeight = 0;
  let keyboardOpen = false;
  let frame = 0;
  let focusTimer = 0;

  const fit = () => {
    frame = 0;
    const { innerWidth, innerHeight, scrollY } = window;
    const { height, scale, offsetTop } = viewport;
    const pageTop = Number.isFinite(viewport.pageTop) ? viewport.pageTop : offsetTop + scrollY;
    const layoutHeight = document.documentElement.clientHeight;
    const unzoomed = Math.abs(scale - 1) <= 0.02;
    const standalone = display.matches || (navigator as Navigator & { readonly standalone?: boolean }).standalone === true;
    const restingHeight = Math.max(innerHeight, layoutHeight, unzoomed ? height : 0);
    if (innerWidth !== width) {
      width = innerWidth;
      fullHeight = restingHeight;
    } else {
      fullHeight = Math.max(fullHeight, restingHeight);
    }
    const editing = document.activeElement?.matches(":read-write") === true;
    const threshold = standalone ? (editing || keyboardOpen ? 32 : 48) : (editing || keyboardOpen ? 80 : 140);
    const open = phone.matches && unzoomed && height > 0 && fullHeight - height >= threshold;
    if (open) {
      container.style.setProperty("--composer-viewport-position", "absolute");
      container.style.setProperty("--composer-viewport-top", `${Math.max(0, pageTop)}px`);
      container.style.setProperty("--composer-viewport-height", `${height}px`);
      container.style.setProperty("--composer-bottom-padding", "0px");
    } else if (keyboardOpen) {
      container.style.removeProperty("--composer-viewport-position");
      container.style.removeProperty("--composer-viewport-top");
      container.style.removeProperty("--composer-viewport-height");
      container.style.removeProperty("--composer-bottom-padding");
      if (phone.matches && unzoomed && scrollY !== 0) window.scrollTo(0, 0);
    }
    keyboardOpen = open;
    report(phone.matches, { innerHeight, layoutHeight, fullHeight, height, offsetTop, pageTop, scale, scrollY, standalone, editing, open, threshold });
  };
  const schedule = () => {
    if (frame === 0) frame = window.requestAnimationFrame(fit);
  };
  const afterFocus = () => {
    if (!phone.matches) return;
    schedule();
    window.clearTimeout(focusTimer);
    focusTimer = window.setTimeout(schedule, 450);
  };
  viewport.addEventListener("resize", schedule);
  viewport.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("scroll", schedule);
  window.addEventListener("pageshow", schedule);
  window.addEventListener(keyboardDiagnosticsEvent, schedule);
  document.addEventListener("focusin", afterFocus);
  document.addEventListener("focusout", afterFocus);
  document.addEventListener("pointerup", (event) => {
    if (event.target instanceof Element && event.target.closest(":read-write") !== null) afterFocus();
  });
  fit();
}
