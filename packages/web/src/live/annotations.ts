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
export type AnnotationGroup = ImageGroup;
const Groups = z.array(ImageGroup);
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

export function annotationMessage(overall: string, groups: readonly AnnotationGroup[]) {
  return [overall.trim(), ...groups.map(group => [
    text("annotation.imageLine", group),
    ...group.marks.map(mark => `${mark.number}. ${describeMark(mark)} — ${mark.note}`),
  ].join("\n"))].filter(Boolean).join("\n\n");
}

export function nextNumber(groups: readonly AnnotationGroup[], marks: readonly Mark[]): number {
  let largest = 0;
  for (const group of groups) for (const mark of group.marks) largest = Math.max(largest, mark.number);
  for (const mark of marks) largest = Math.max(largest, mark.number);
  return largest + 1;
}
