const minimumKeyboardHeight = 100;

export function fitComposerToKeyboard(container: HTMLElement): void {
  const viewport = window.visualViewport;
  if (viewport == null) return;
  const phone = window.matchMedia("(max-width: 767px)");
  let width = window.innerWidth;
  let fullHeight = window.innerHeight;
  let keyboardOpen = false;
  const fit = () => {
    const focused = document.activeElement;
    const editing = container.contains(focused) && focused?.matches(".conv-main > .composer-wrap textarea.composer-editor-surface");
    const layoutHeight = window.innerHeight;
    if (width !== window.innerWidth || (!editing && !keyboardOpen)) {
      width = window.innerWidth;
      fullHeight = layoutHeight;
    } else {
      fullHeight = Math.max(fullHeight, layoutHeight);
    }
    const open = phone.matches && (editing || keyboardOpen) && viewport.scale === 1 && fullHeight - viewport.height >= minimumKeyboardHeight;
    if (open) {
      container.style.setProperty("--composer-viewport-top", `${viewport.offsetTop}px`);
      container.style.setProperty("--composer-viewport-height", `${viewport.height}px`);
      container.style.setProperty("--composer-bottom-padding", "0px");
    } else if (keyboardOpen) {
      container.style.removeProperty("--composer-viewport-top");
      container.style.removeProperty("--composer-viewport-height");
      container.style.removeProperty("--composer-bottom-padding");
    }
    keyboardOpen = open;
  };
  viewport.addEventListener("resize", fit);
  viewport.addEventListener("scroll", fit);
  window.addEventListener("resize", fit);
  document.addEventListener("focusin", fit);
  fit();
}
