import { text } from "@super-agent2/catalog";
import type { Box, PageMark, Point } from "./annotations.js";

export function pickedElement(target: Element): Element {
  return target.closest("button, a[href], [role=button], [role=link], input, select, textarea, summary, label")
    ?? target.closest("h1,h2,h3,h4,h5,h6,[role=heading],img,p,li,th,td") ?? target;
}

export function elementDescription(element: Element) {
  const tag = element.localName;
  const role = element.getAttribute("role");
  const label = (element.getAttribute("aria-label") || element.getAttribute("alt") || (element as HTMLElement).innerText || element.textContent || "")
    .trim().replace(/\s+/g, " ").slice(0, 100);
  const kind = /^h[1-6]$/.test(tag) || role === "heading" ? text("annotation.heading", { tag })
    : tag === "button" || role === "button" || tag === "summary" ? text("annotation.button")
    : tag === "a" || role === "link" ? text("annotation.link")
    : tag === "img" ? text("annotation.image") : tag === "p" ? text("annotation.paragraph")
    : ["input", "textarea", "select"].includes(tag) ? text("annotation.field") : tag;
  return { tag, label, description: label ? `${kind} · ${label}` : kind };
}

export function elementSelector(element: Element): string {
  const doc = element.ownerDocument;
  const unique = (selector: string) => doc.querySelectorAll(selector).length === 1;
  const path: string[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) {
    let part = CSS.escape(node.localName);
    const attrs = ["id", "data-testid", "data-node", "data-card", "data-project", "aria-label", "name"];
    for (const attr of attrs) {
      const value = node.getAttribute(attr);
      if (!value || value.length > 160) continue;
      const candidate = attr === "id" ? "#" + CSS.escape(value) : `${part}[${attr}="${CSS.escape(value)}"]`;
      if (unique(candidate)) return [candidate, ...path].join(" > ");
    }
    if (node.parentElement) {
      const siblings = Array.from(node.parentElement.children).filter(child => child.localName === node!.localName);
      if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
    }
    path.unshift(part);
    if (unique(path.join(" > "))) break;
  }
  return path.join(" > ");
}

export function scrollOffset(container: Element | null, doc: Document): Point {
  let x = doc.defaultView?.scrollX ?? 0, y = doc.defaultView?.scrollY ?? 0;
  for (let node = container; node && node !== doc.scrollingElement; node = node.parentElement) {
    x += node.scrollLeft;
    y += node.scrollTop;
  }
  return { x, y };
}

export function regionContainer(element: Element): Element | null {
  const doc = element.ownerDocument;
  for (let node: Element | null = element; node && node !== doc.scrollingElement; node = node.parentElement) {
    const style = doc.defaultView!.getComputedStyle(node);
    if ((node.scrollHeight > node.clientHeight && /auto|scroll/.test(style.overflowY))
      || (node.scrollWidth > node.clientWidth && /auto|scroll/.test(style.overflowX))) return node;
  }
  return null;
}

export function documentBox(rect: Pick<DOMRect, "left" | "top" | "width" | "height">, offset: Point): Box {
  return { x: Math.round(rect.left + offset.x), y: Math.round(rect.top + offset.y), w: Math.round(rect.width), h: Math.round(rect.height) };
}

export interface PickSurface {
  doc: Document;
  frame: HTMLIFrameElement | null;
}
export interface PagePick extends PickSurface {
  name: string;
  url: string;
  mark: PageMark;
  anchor: Element | null;
}

export function pickSource(target: Element, frame: HTMLIFrameElement | null) {
  if (frame) return { name: frame.title, url: new URL(frame.dataset.pickFile!, location.href).href };
  const url = new URL(target.closest("[data-page-url]")?.getAttribute("data-page-url") ?? location.href, location.href).href;
  return { name: url, url };
}

export function elementPick(target: Element, surface: PickSurface): PagePick {
  const anchor = pickedElement(target);
  const { tag, label } = elementDescription(anchor);
  return { ...surface, ...pickSource(anchor, surface.frame), anchor, mark: {
    kind: "element", tag, label, selector: elementSelector(anchor), number: 0, note: "",
    box: documentBox(anchor.getBoundingClientRect(), scrollOffset(anchor.parentElement, surface.doc)),
  } };
}

export function regionPick(target: Element, surface: PickSurface, from: Point, to: Point): PagePick {
  const anchor = regionContainer(target);
  const viewport = surface.doc.documentElement;
  const x = Math.max(0, Math.min(to.x, viewport.clientWidth));
  const y = Math.max(0, Math.min(to.y, viewport.clientHeight));
  return { ...surface, ...pickSource(target, surface.frame), anchor, mark: {
    kind: "region", number: 0, note: "", ...(anchor ? { container: elementSelector(anchor) } : {}),
    box: documentBox({ left: Math.min(from.x, x), top: Math.min(from.y, y), width: Math.abs(x - from.x), height: Math.abs(y - from.y) }, scrollOffset(anchor, surface.doc)),
  } };
}

export function screenBox(pick: PagePick): Box | undefined {
  if (pick.anchor && !pick.anchor.isConnected) return;
  const frame = pick.frame?.getBoundingClientRect();
  const { mark, anchor, doc } = pick;
  const offset = scrollOffset(anchor, doc);
  const rect = mark.kind === "element" ? anchor!.getBoundingClientRect() : null;
  const left = rect?.left ?? mark.box.x - offset.x, top = rect?.top ?? mark.box.y - offset.y;
  let x = left, y = top;
  let right = left + (rect?.width ?? mark.box.w), bottom = top + (rect?.height ?? mark.box.h);
  for (let parent = rect ? anchor?.parentElement : anchor; parent && parent !== doc.documentElement; parent = parent.parentElement) {
    const style = doc.defaultView!.getComputedStyle(parent);
    const clip = parent.getBoundingClientRect();
    if (/^(hidden|scroll|auto|clip|overlay)$/.test(style.overflowX)) { x = Math.max(x, clip.left); right = Math.min(right, clip.right); }
    if (/^(hidden|scroll|auto|clip|overlay)$/.test(style.overflowY)) { y = Math.max(y, clip.top); bottom = Math.min(bottom, clip.bottom); }
  }
  x = Math.max(0, x) + (frame?.left ?? 0);
  y = Math.max(0, y) + (frame?.top ?? 0);
  right = Math.min(doc.documentElement.clientWidth, right) + (frame?.left ?? 0);
  bottom = Math.min(doc.documentElement.clientHeight, bottom) + (frame?.top ?? 0);
  if (right <= x || bottom <= y) return;
  return { x, y, w: right - x, h: bottom - y };
}
