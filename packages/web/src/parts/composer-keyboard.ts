import { keyboardDiagnostics, keyboardDiagnosticsEvent } from "./keyboard-diagnostics.js";

export function fitComposerToKeyboard(container: HTMLElement): void {
  const viewport = window.visualViewport;
  if (viewport == null) return;
  const phone = window.matchMedia("(max-width: 767px)");
  const display = window.matchMedia("(display-mode: standalone)");
  const origin = document.createElement("span");
  origin.className = "keyboard-viewport-origin";
  origin.setAttribute("aria-hidden", "true");
  container.after(origin);
  const report = keyboardDiagnostics(container, origin);
  let width = 0;
  let fullHeight = 0;
  let keyboardOpen = false;
  let frame = 0;
  let timer = 0;
  let settlingUntil = 0;

  const fit = () => {
    frame = 0;
    const { innerHeight, scrollY } = window;
    const { height, scale, offsetTop } = viewport;
    const { clientHeight: layoutHeight, clientWidth: layoutWidth } = document.documentElement;
    const unzoomed = Math.abs(scale - 1) <= 0.02;
    const standalone = display.matches || (navigator as Navigator & { readonly standalone?: boolean }).standalone === true;
    if (layoutWidth !== width) {
      width = layoutWidth;
      fullHeight = 0;
    }
    const editing = document.activeElement?.matches(":read-write") === true;
    const originTop = origin.getBoundingClientRect().top;
    const visibleTop = Math.max(0, offsetTop);
    const anchorTop = visibleTop - originTop;
    const unpanned = Math.abs(offsetTop) < 1 && Math.abs(originTop) < 1 && Math.abs(scrollY) < 1;
    const canMeasureRest = !editing && unzoomed && unpanned && height > 0;
    const baseline = fullHeight || (canMeasureRest ? height : Math.max(innerHeight, layoutHeight));
    const threshold = standalone ? (editing || keyboardOpen ? 32 : 48) : (editing || keyboardOpen ? 80 : 140);
    const open = phone.matches && unzoomed && height > 0 && baseline - height >= threshold;
    if (canMeasureRest && !open) fullHeight = Math.max(fullHeight, height);
    if (open) {
      container.style.top = `${anchorTop}px`;
      container.style.height = `${height}px`;
    } else if (keyboardOpen) {
      container.style.removeProperty("top");
      container.style.removeProperty("height");
    }
    if (open !== keyboardOpen) container.toggleAttribute("data-keyboard-open", open);
    keyboardOpen = open;
    if (!open && phone.matches && unzoomed && scrollY !== 0) window.scrollTo(0, 0);
    report(phone.matches, { innerHeight, layoutHeight, fullHeight: baseline, height, offsetTop, pageTop: viewport.pageTop, originTop, anchorTop, scale, scrollY, standalone, editing, open, threshold });
    if (!phone.matches || document.hidden) return;
    if (performance.now() < settlingUntil) schedule();
    else if (editing || open) timer = window.setTimeout(schedule, 200);
  };
  const schedule = () => {
    if (frame === 0) frame = window.requestAnimationFrame(fit);
  };
  const beginSettling = () => {
    window.clearTimeout(timer);
    if (phone.matches) settlingUntil = performance.now() + 1100;
  };
  const settle = () => {
    beginSettling();
    schedule();
  };
  const viewportChanged = () => {
    beginSettling();
    window.cancelAnimationFrame(frame);
    fit();
  };
  viewport.addEventListener("resize", viewportChanged);
  viewport.addEventListener("scroll", viewportChanged);
  window.addEventListener("resize", settle);
  window.addEventListener("scroll", settle);
  window.addEventListener("pageshow", settle);
  window.addEventListener(keyboardDiagnosticsEvent, settle);
  document.addEventListener("visibilitychange", settle);
  document.addEventListener("focusin", settle);
  document.addEventListener("focusout", settle);
  document.addEventListener("pointerup", (event) => {
    if (event.target instanceof Element && event.target.closest(":read-write") !== null) settle();
  });
  fit();
}
