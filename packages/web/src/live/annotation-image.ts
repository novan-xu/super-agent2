import { attachmentPath, hubApi } from "../hub/api.js";
import { kindOf } from "@super-agent2/catalog";
import type { ViewFile } from "./file-preview.js";
import { readTray, replaceGroup, bounds, type ImageGroup, type Mark } from "./annotations.js";
import { upload } from "./upload.js";

export async function imageBlob(file: Pick<ViewFile, "url" | "name" | "mime">, signal?: AbortSignal) {
  const response = await fetch(file.url, signal ? { signal } : {});
  if (!response.ok) throw new Error("Image read failed");
  const blob = await response.blob();
  const mime = kindOf(file) === "vector" ? "image/svg+xml" : file.mime || blob.type;
  return blob.slice(0, blob.size, mime);
}

export async function uploadImage(blob: Blob, name: string) {
  const result = await upload(new File([blob], name, { type: blob.type }), name, hubApi, null, () => {});
  if (!result.ok) throw new Error("Image upload failed");
  return result.id;
}

function inkScale(width: number, height: number) {
  return Math.max(0.1, Math.min(width, height) / 390);
}

export function badgePoint(mark: Mark, width: number, height: number) {
  const box = bounds(mark.points);
  const point = mark.tool === "arrow" ? mark.points.at(-1)! : { x: box.x + box.w, y: box.y };
  const scale = inkScale(width, height);
  return {
    x: Math.max(14 * scale, Math.min(width - 14 * scale, point.x + 10 * scale)),
    y: Math.max(14 * scale, Math.min(height - 14 * scale, point.y - 8 * scale)),
  };
}

export function paintMark(ctx: CanvasRenderingContext2D, mark: Mark, width: number, height: number, badge: boolean) {
  const box = bounds(mark.points);
  const start = mark.points[0]!, end = mark.points.at(-1)!;
  const scale = inkScale(width, height);
  ctx.strokeStyle = "#e23d35";
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = 3.5 * scale;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  if (mark.tool === "rect") ctx.rect(box.x, box.y, box.w, box.h);
  else if (mark.tool === "ellipse") ctx.ellipse(box.x + box.w / 2, box.y + box.h / 2, box.w / 2, box.h / 2, 0, 0, 2 * Math.PI);
  else {
    ctx.moveTo(start.x, start.y);
    for (const point of mark.points) ctx.lineTo(point.x, point.y);
    if (mark.tool === "arrow") {
      const angle = Math.atan2(end.y - start.y, end.x - start.x);
      const head = Math.min(15 * scale, Math.hypot(box.w, box.h) * .4);
      for (const offset of [-.53, .53]) {
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(end.x - head * Math.cos(angle + offset), end.y - head * Math.sin(angle + offset));
      }
    }
  }
  ctx.stroke();
  if (!badge) return;
  const point = badgePoint(mark, width, height);
  ctx.beginPath();
  ctx.arc(point.x, point.y, 12 * scale, 0, 2 * Math.PI);
  ctx.fill();
  ctx.fillStyle = "white";
  ctx.font = `bold ${(mark.number < 100 ? 14 : 10) * scale}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(mark.number), point.x, point.y);
}

export async function flatten(group: ImageGroup) {
  const blob = await imageBlob({ ...group, url: attachmentPath(group.original) });
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = group.width;
    canvas.height = group.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const mark of group.marks) paintMark(ctx, mark, group.width, group.height, true);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error("PNG export failed")), "image/png"));
  } finally { URL.revokeObjectURL(url); }
}

export async function annotatedAttachments(key: string, groups: readonly ImageGroup[], attachments: readonly string[]) {
  const originals = new Set(groups.map(group => group.original));
  const ids = new Set(attachments.filter(id => !originals.has(id)));
  for (const group of groups) {
    ids.add(group.original);
    let png = group.png;
    if (!png) {
      png = await uploadImage(await flatten(group), group.name.replace(/\.[^.]+$/, "") + "-annotated.png");
      if (readTray(key).includes(group)) replaceGroup(key, { ...group, png });
    }
    ids.add(png);
  }
  return [...ids];
}
