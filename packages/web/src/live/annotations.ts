import { text } from "@super-agent2/catalog";
import { AttachmentId } from "@super-agent2/protocol";
import { useSyncExternalStore } from "react";
import { z } from "zod";
import { remoteName } from "../parts/app-path.js";

const Point = z.object({ x: z.number(), y: z.number() });
export type Point = z.infer<typeof Point>;
export const tools = ["ellipse", "rect", "arrow", "pen"] as const;
export type DrawTool = typeof tools[number];
const Mark = z.object({
  tool: z.enum(tools), points: z.array(Point).min(2), number: z.number().int().positive(), note: z.string(),
});
export type Mark = z.infer<typeof Mark>;
const ImageGroup = z.object({
  kind: z.literal("image"), source: z.string(), name: z.string(), mime: z.string(), original: AttachmentId,
  width: z.number().int().positive(), height: z.number().int().positive(), marks: z.array(Mark),
  png: AttachmentId.optional(),
});
export type ImageGroup = z.infer<typeof ImageGroup>;
const Box = Point.extend({ w: z.number().nonnegative(), h: z.number().nonnegative() });
export type Box = z.infer<typeof Box>;
const pageItem = z.object({ number: z.number().int().positive(), note: z.string(), box: Box });
const PageMark = z.discriminatedUnion("kind", [
  pageItem.extend({ kind: z.literal("element"), tag: z.string(), selector: z.string(), label: z.string() }),
  pageItem.extend({ kind: z.literal("region"), container: z.string().optional() }),
]);
export type PageMark = z.infer<typeof PageMark>;
const PageGroup = z.object({ kind: z.literal("page"), source: z.string(), name: z.string(), url: z.string(), marks: z.array(PageMark) });
export type PageGroup = z.infer<typeof PageGroup>;
export type AnnotationGroup = ImageGroup | PageGroup;
const Groups = z.array(z.discriminatedUnion("kind", [ImageGroup, PageGroup]));
const empty: AnnotationGroup[] = [];
const memory = new Map<string, AnnotationGroup[]>();
const listeners = new Set<() => void>();
const prefix = "super-agent2:annotations:";

function notify() {
  for (const listener of listeners) listener();
}

function storageChanged(event: StorageEvent) {
  if (event.key === null) memory.clear();
  else if (event.key.startsWith(prefix)) memory.delete(event.key.slice(prefix.length));
  else return;
  notify();
}

function subscribe(listener: () => void) {
  if (!listeners.size) window.addEventListener("storage", storageChanged);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", storageChanged);
  };
}

export function readTray(key: string): AnnotationGroup[] {
  const cached = memory.get(key);
  if (cached) return cached;
  if (remoteName() !== undefined) return empty;
  try {
    const raw = localStorage.getItem(prefix + key);
    if (!raw) return empty;
    const groups = Groups.parse(JSON.parse(raw));
    memory.set(key, groups);
    return groups;
  } catch { return empty; }
}

export function useTray(key: string) {
  return useSyncExternalStore(subscribe, () => readTray(key), () => empty);
}

export function writeTray(key: string, groups: AnnotationGroup[]) {
  memory.set(key, groups);
  if (remoteName() === undefined) {
    try {
      if (groups.length) localStorage.setItem(prefix + key, JSON.stringify(groups));
      else localStorage.removeItem(prefix + key);
    } catch {}
  }
  notify();
}

export function replaceGroup(key: string, group: AnnotationGroup) {
  const groups = readTray(key);
  const others = groups.filter(item => item.source !== group.source);
  writeTray(key, !group.marks.length ? others : groups.length === others.length ? [...others, group]
    : groups.map(item => item.source === group.source ? group : item));
}

export function imagePoint(client: Point, rect: DOMRect, width: number, height: number): Point {
  return {
    x: Math.round(Math.max(0, Math.min(width, (client.x - rect.left) * width / rect.width))),
    y: Math.round(Math.max(0, Math.min(height, (client.y - rect.top) * height / rect.height))),
  };
}

export function bounds(points: readonly Point[]) {
  let left = points[0]!.x, right = left, top = points[0]!.y, bottom = top;
  for (const { x, y } of points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

export function describeMark(mark: Mark) {
  const name = text(`annotation.${mark.tool}`);
  const start = mark.points[0]!, end = mark.points.at(-1)!;
  if (mark.tool === "arrow") return `${name} (${start.x},${start.y})→(${end.x},${end.y})`;
  const { x, y, w, h } = bounds(mark.points);
  return `${name}${mark.tool === "pen" ? " bbox" : ""} x=${x},y=${y},w=${w},h=${h}`;
}

function pageLine(mark: PageMark) {
  const { x, y, w, h } = mark.box;
  const box = `x=${x},y=${y},w=${w},h=${h}`;
  const item = mark.kind === "element" ? text("annotation.elementLine", { ...mark, box })
    : text("annotation.regionLine", { box }) + (mark.container ? " · " + mark.container : "");
  return `${mark.number}. ${item} — ${mark.note}`;
}

export function annotationMessage(overall: string, groups: readonly AnnotationGroup[]) {
  const blocks = groups.map(group => group.kind === "image"
    ? [text("annotation.imageLine", group), ...group.marks.map(mark => `${mark.number}. ${describeMark(mark)} — ${mark.note}`)]
    : [text("annotation.pageLine", { name: group.name === group.url ? group.url : `${group.name}（${group.url}）` }), ...group.marks.map(pageLine)]);
  return [overall.trim(), ...blocks.map(lines => lines.join("\n"))].filter(Boolean).join("\n\n");
}

export function editTrayNote(key: string, group: AnnotationGroup, number: number, note?: string) {
  const edit = <T extends { number: number; note: string }>(marks: T[]) =>
    note === undefined ? marks.filter(mark => mark.number !== number) : marks.map(mark => mark.number === number ? { ...mark, note } : mark);
  if (group.kind === "image") replaceGroup(key, { ...group, marks: edit(group.marks), png: note === undefined ? undefined : group.png });
  else replaceGroup(key, { ...group, marks: edit(group.marks) });
}

export function nextNumber(groups: readonly AnnotationGroup[], marks: readonly { number: number }[]): number {
  let largest = 0;
  for (const group of groups) for (const mark of group.marks) largest = Math.max(largest, mark.number);
  for (const mark of marks) largest = Math.max(largest, mark.number);
  return largest + 1;
}
