export const shellFilesName = "shell-files";

export const signInParameter = "sign-in";

export const shellCheckType = "shell.check";

export const shellStaleType = "shell.stale";

export interface ShellCheck {
  readonly type: typeof shellCheckType;
  readonly entry: string;
}

export function readShellCheck(data: unknown): ShellCheck | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { type, entry } = data as { readonly type?: unknown; readonly entry?: unknown };
  return type === shellCheckType && typeof entry === "string" && entry !== "" ? { type, entry } : undefined;
}

export function isShellStale(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as { readonly type?: unknown }).type === shellStaleType;
}

export function shellFilesTag(files: readonly string[]): string {
  return `<meta name="${shellFilesName}" content="${files.join(" ")}">`;
}

export function readShellFiles(html: string): readonly string[] | undefined {
  const content = new RegExp(`<meta name="${shellFilesName}" content="([^"]*)">`).exec(html)?.[1];
  const files = content?.split(" ").filter((file) => /^\/(?!\/)/.test(file));
  return files === undefined || files.length === 0 ? undefined : files;
}
