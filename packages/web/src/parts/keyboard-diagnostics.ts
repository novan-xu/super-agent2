import { text } from "@super-agent2/catalog";

const storageKey = "superagent2.keyboardDiagnostics";
export const keyboardDiagnosticsEvent = "superagent2-keyboard-diagnostics";
let enabled: boolean | undefined;

export function keyboardDiagnosticsEnabled(): boolean {
  if (enabled !== undefined) return enabled;
  if (typeof window === "undefined") return false;
  if (new URLSearchParams(window.location.search).get("debug") === "keyboard") return true;
  try {
    return window.localStorage.getItem(storageKey) === "1";
  } catch {
    return false;
  }
}

export function setKeyboardDiagnostics(value: boolean): void {
  enabled = value;
  try {
    if (value) window.localStorage.setItem(storageKey, "1");
    else window.localStorage.removeItem(storageKey);
  } catch {}
  window.dispatchEvent(new Event(keyboardDiagnosticsEvent));
}

interface KeyboardSample {
  readonly innerHeight: number;
  readonly layoutHeight: number;
  readonly fullHeight: number;
  readonly height: number;
  readonly offsetTop: number;
  readonly pageTop: number;
  readonly originTop: number;
  readonly anchorTop: number;
  readonly visibleTop: number;
  readonly visibleHeight: number;
  readonly layoutResized: boolean;
  readonly scale: number;
  readonly scrollY: number;
  readonly standalone: boolean;
  readonly editing: boolean;
  readonly open: boolean;
  readonly threshold: number;
}

function labelOf(element: Element): string {
  return element.id ? `#${element.id}` : element.classList[0] ? `.${element.classList[0]}` : element.localName;
}

export function keyboardDiagnostics(container: HTMLElement, origin: HTMLElement) {
  enabled ??= keyboardDiagnosticsEnabled();
  const panel = document.createElement("pre");
  panel.className = "keyboard-diagnostics";
  panel.setAttribute("aria-label", text("appearance.keyboardDiagnostics"));
  return (phone: boolean, sample: KeyboardSample) => {
    if (!phone || enabled !== true) {
      panel.remove();
      return;
    }
    if (!panel.isConnected) container.after(panel);
    const round = (value: number) => value.toFixed(1);
    const composer = [...container.querySelectorAll(".conv-main .composer")].find((element) => element.getClientRects().length !== 0);
    const bounds = composer?.getBoundingClientRect();
    const viewportBottom = sample.visibleHeight + sample.visibleTop;
    const shell = container.getBoundingClientRect();
    const ancestors = [];
    for (let element = composer ?? null; element !== null; element = element.parentElement) {
      ancestors.push(`${labelOf(element)} ${getComputedStyle(element).paddingBottom}`);
    }
    const above = bounds === undefined ? [] : [bounds.left + 4, (bounds.left + bounds.right) / 2, bounds.right - 4].flatMap((x) =>
      document.elementsFromPoint(x, bounds.top - 2).slice(0, 2).map(labelOf));
    panel.style.top = `${sample.anchorTop}px`;
    panel.textContent = [
      `Keyboard ${sample.open ? "ON" : "OFF"} · ${sample.standalone ? "standalone" : "browser"} · editing ${Number(sample.editing)}`,
      `innerHeight ${round(sample.innerHeight)} · layout ${round(sample.layoutHeight)} · full ${round(sample.fullHeight)}`,
      `visualViewport.height ${round(sample.height)} · scale ${sample.scale.toFixed(4)}`,
      `offsetTop ${round(sample.offsetTop)} · pageTop ${round(sample.pageTop)} · scrollY ${round(sample.scrollY)}`,
      `fit ${sample.layoutResized ? "layout" : "visual"} · top ${round(sample.visibleTop)} · height ${round(sample.visibleHeight)}`,
      `origin top ${round(sample.originTop)} · anchor ${round(sample.anchorTop)} · app top ${round(shell.top)}`,
      `safe bottom ${getComputedStyle(origin).paddingBottom} · loss ${round(sample.fullHeight - sample.visibleHeight)} · threshold ${sample.threshold}`,
      `composer bottom ${bounds === undefined ? "—" : round(bounds.bottom)} · visible bottom ${round(viewportBottom)}`,
      `gap ${bounds === undefined ? "—" : round(viewportBottom - bounds.bottom)} · app bottom ${round(shell.bottom)}`,
      `Above composer ${[...new Set(above)].join(" ") || "—"}`,
      "Bottom padding",
      ancestors.join(" · "),
    ].join("\n");
  };
}
