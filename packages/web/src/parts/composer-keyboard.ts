const minimumKeyboardHeight = 100;

export function fitComposerToKeyboard(container: HTMLElement): void {
  const viewport = window.visualViewport;
  if (viewport == null) return;
  const phone = window.matchMedia("(max-width: 767px)");
  let width = window.innerWidth;
  let fullHeight = window.innerHeight;
  const fit = () => {
    const focused = document.activeElement;
    const editing = container.contains(focused) && focused?.matches(".conv-main > .composer-wrap textarea.composer-editor-surface");
    const wasOpen = container.hasAttribute("data-composer-keyboard");
    const layoutHeight = window.innerHeight;
    if (width !== window.innerWidth || (!editing && !wasOpen)) {
      width = window.innerWidth;
      fullHeight = layoutHeight;
    } else {
      fullHeight = Math.max(fullHeight, layoutHeight);
    }
    const open = phone.matches && (editing || wasOpen) && viewport.scale === 1 && fullHeight - viewport.height >= minimumKeyboardHeight;
    container.toggleAttribute("data-composer-keyboard", open);
    if (open) {
      container.style.setProperty("--composer-viewport-top", `${viewport.offsetTop}px`);
      container.style.setProperty("--composer-viewport-height", `${viewport.height}px`);
    } else if (wasOpen) {
      container.style.removeProperty("--composer-viewport-top");
      container.style.removeProperty("--composer-viewport-height");
    }
  };
  viewport.addEventListener("resize", fit);
  viewport.addEventListener("scroll", fit);
  window.addEventListener("resize", fit);
  document.addEventListener("focusin", fit);
  fit();
}
