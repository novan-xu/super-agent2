import { remotePeerRoute } from "@super-agent2/protocol";
import { z } from "zod";

export const viewFile = z.object({
  name: z.string().min(1),
  size: z.number().int().nonnegative(),
  mime: z.string(),
  url: z.string(),
});
export type ViewFile = z.infer<typeof viewFile>;
export const viewFiles = z.array(viewFile);
export interface PreviewPage {
  readonly file: ViewFile;
  readonly standalone?: true;
}

const filePath = /^\/api\/(?:attachments\/[0-9a-f]{32}|transfer\/files\/[0-9a-f]{32}|tickets\/[1-9][0-9]{0,15}\/files\/[^/?#\\]{1,400})$/;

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
