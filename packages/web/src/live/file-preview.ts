import { kindOf } from "@super-agent2/catalog";
import { remotePeerRoute } from "@super-agent2/protocol";
import { z } from "zod";

export const viewFile = z.object({
  name: z.string().min(1),
  size: z.number().int().nonnegative(),
  mime: z.string(),
  url: z.string(),
  inlineImage: z.literal(true).optional(),
});
export type ViewFile = z.infer<typeof viewFile>;
export const viewFiles = z.array(viewFile);
export interface PreviewPage {
  readonly file: ViewFile;
  readonly standalone?: true;
}

const filePath = /^\/api\/(?:attachments\/[0-9a-f]{32}|transfer\/files\/[0-9a-f]{32}|tickets\/[1-9][0-9]{0,15}\/(?:files\/[^/?#\\]{1,400}|approvals\/[0-9a-f-]{36}\/images\/[0-9]))$/;

function allowed(file: ViewFile, peer: string | undefined): boolean {
  const remote = remotePeerRoute(file.url);
  if (remote?.name !== peer || !filePath.test(remote?.path ?? file.url)) return false;
  const path = new URL(file.url, "https://preview.invalid");
  return path.origin === "https://preview.invalid" && path.pathname === file.url;
}

export function previewHash({ file, standalone }: PreviewPage): string {
  return `#${standalone ? "file-view" : "file"}=${encodeURIComponent(JSON.stringify(file))}`;
}

export function previewFromHash(url: URL): PreviewPage | undefined {
  const match = /^#(file|file-view)=(.+)$/.exec(url.hash);
  if (match === null) return undefined;
  try {
    const file = viewFile.parse(JSON.parse(decodeURIComponent(match[2]!)));
    if (!allowed(file, remotePeerRoute(url.pathname)?.name)) return undefined;
    return match[1] === "file-view" ? { file, standalone: true } : { file };
  } catch {
    return undefined;
  }
}

export function previewFiles(file: ViewFile, candidate: unknown): readonly ViewFile[] {
  const parsed = viewFiles.safeParse(candidate);
  const peer = remotePeerRoute(file.url)?.name;
  if (!parsed.success || !parsed.data.some((entry) => entry.url === file.url)) return [file];
  return parsed.data.filter((entry) => allowed(entry, peer));
}

export function isMedia(file: ViewFile): boolean {
  return file.inlineImage || ["image", "vector", "video"].includes(kindOf(file));
}

export interface MediaView {
  readonly files: readonly ViewFile[];
  readonly index: number;
  readonly delivery?: true;
}

export function mediaView(candidate: unknown): MediaView | undefined {
  const parsed = z.object({ files: viewFiles, index: z.number().int().nonnegative(), delivery: z.literal(true).optional() }).safeParse(candidate);
  if (!parsed.success) return undefined;
  const file = parsed.data.files[parsed.data.index];
  if (file === undefined) return undefined;
  const group = previewFiles(file, parsed.data.files);
  const delivery = parsed.data.delivery && group.some(isMedia);
  const files = delivery ? group : group.filter(isMedia);
  const index = files.findIndex((item) => item.url === file.url);
  return index < 0 ? undefined : { files, index, ...(delivery ? { delivery: true } : {}) };
}
