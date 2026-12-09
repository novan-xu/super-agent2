import { HTML_PREVIEW_BYTES, decodeText, kindOf } from "@super-agent2/catalog";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Readable } from "node:stream";

export const isolatedPreviewPolicy = "sandbox; default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; media-src data: blob:; frame-ancestors 'self'";

export function previewPolicy(target: string, destination: string | string[] | undefined) {
  const renderedFile = /^\/api\/(?:attachments\/[a-f0-9]{32}|transfer\/files\/[a-f0-9]{32}|tickets\/[1-9]\d*\/files\/[^/?#]+)\/render\?annotate=1$/;
  return destination === "iframe" && renderedFile.test(target)
    ? isolatedPreviewPolicy.replace("sandbox;", "sandbox allow-same-origin; base-uri 'none'; form-action 'none';")
    : isolatedPreviewPolicy;
}

export async function renderHtml(request: IncomingMessage, response: ServerResponse, file: { name: string; size: number; mediaType: string; open(): Readable }): Promise<boolean> {
  if (kindOf({ name: file.name, mime: file.mediaType }) !== "html" || file.size > HTML_PREVIEW_BYTES) return false;
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of file.open()) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += part.length;
    if (size > HTML_PREVIEW_BYTES) return false;
    parts.push(part);
  }
  const body = Buffer.from(decodeText(Buffer.concat(parts)), "utf8");
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": body.length,
    "content-security-policy": previewPolicy(request.url ?? "", request.headers["sec-fetch-dest"]),
    "x-content-type-options": "nosniff",
    "content-disposition": "inline",
    "referrer-policy": "no-referrer",
    "cache-control": "private, no-store",
  });
  response.end(body);
  return true;
}
