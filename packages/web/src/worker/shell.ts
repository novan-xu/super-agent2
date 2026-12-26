import { isPagePath, pageAssetsPath, pageIconsPath, remotePath, themeScriptPath } from "@super-agent2/protocol/page-paths";
import { readShellFiles, signInParameter } from "./shell-contract.js";

export const shellCacheName = "shell-page-v1";

export const shellFilesCacheName = "shell-files-v1";

const currentKey = "/";

const previousKey = "/previous";

const downloads = 4;

export interface ShellRequest {
  readonly method: string;
  readonly mode: string;
  readonly url: string;
}

export interface ShellCache {
  match(request: string, options: { readonly ignoreVary: boolean }): Promise<Response | undefined>;
  put(request: string, response: Response): Promise<void>;
  delete(request: string): Promise<boolean>;
  keys(): Promise<readonly { readonly url: string }[]>;
}

export interface ShellCaches {
  open(name: string): Promise<ShellCache>;
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
}

export interface ShellOptions {
  readonly origin: string;
  readonly caches: ShellCaches;
  readonly fetch: (request: string, init: RequestInit) => Promise<Response>;
}

export function shellTarget(request: ShellRequest, origin: string): "page" | "file" | undefined {
  if (request.method !== "GET") return undefined;
  const url = new URL(request.url);
  if (url.origin !== origin || url.pathname.startsWith(`${remotePath}/`)) return undefined;
  if (request.mode === "navigate") {
    return isPagePath(url.pathname) && !url.searchParams.has(signInParameter) ? "page" : undefined;
  }
  if (url.pathname.startsWith(pageAssetsPath)) return "file";
  if (url.pathname === themeScriptPath) return url.searchParams.has("v") ? "file" : undefined;
  return url.pathname.startsWith(pageIconsPath) && /\.[a-f0-9]{64}\.(png|svg)$/.test(url.pathname) ? "file" : undefined;
}

function pathOf(address: string): string {
  const url = new URL(address, "http://shell");
  return url.pathname + url.search;
}

function isHtml(response: Response): boolean {
  return response.headers.get("content-type")?.startsWith("text/html") === true;
}

function usable(response: Response): boolean {
  return response.status === 200 && !response.redirected;
}

export class Shell {
  private last: Promise<unknown> = Promise.resolve();
  private queued: Promise<boolean> | undefined;

  constructor(private readonly options: ShellOptions) {}

  async page(): Promise<Response | undefined> {
    const pages = await this.options.caches.open(shellCacheName);
    return pages.match(currentKey, { ignoreVary: true });
  }

  async file(address: string): Promise<Response> {
    const path = pathOf(address);
    const files = await this.options.caches.open(shellFilesCacheName);
    const cached = await files.match(path, { ignoreVary: true });
    if (cached !== undefined) return cached;
    const response = await this.options.fetch(address, { credentials: "same-origin" });
    if (usable(response) && !isHtml(response)) await files.put(path, response.clone()).catch(() => undefined);
    return response;
  }

  async references(entry: string): Promise<boolean> {
    const current = await this.page();
    return current === undefined || (await current.text()).includes(`"${entry}"`);
  }

  refresh(): Promise<boolean> {
    if (this.queued !== undefined) return this.queued;
    const queued = this.last.then(() => {
      this.queued = undefined;
      return this.update().catch(() => false);
    });
    this.queued = queued;
    this.last = queued;
    return queued;
  }

  async clean(): Promise<void> {
    const kept: readonly string[] = [shellCacheName, shellFilesCacheName];
    for (const name of await this.options.caches.keys()) {
      if (name.startsWith("shell-") && !kept.includes(name)) await this.options.caches.delete(name);
    }
  }

  private async update(): Promise<boolean> {
    const response = await this.options.fetch(currentKey, { cache: "no-store", credentials: "same-origin", redirect: "manual" });
    if (!usable(response) || !isHtml(response)) return false;
    const html = await response.clone().text();
    const wanted = readShellFiles(html);
    if (wanted === undefined) return false;
    const files = await this.options.caches.open(shellFilesCacheName);
    await this.download(files, wanted);
    const pages = await this.options.caches.open(shellCacheName);
    const current = await pages.match(currentKey, { ignoreVary: true });
    if (current !== undefined && (await current.clone().text()) !== html) await pages.put(previousKey, current);
    await pages.put(currentKey, response);
    await this.prune(files, pages, wanted);
    return true;
  }

  private async download(files: ShellCache, wanted: readonly string[]): Promise<void> {
    const queue = [...wanted];
    let failed = false;
    const next = async (): Promise<void> => {
      for (let path = queue.shift(); path !== undefined && !failed; path = queue.shift()) {
        if ((await files.match(path, { ignoreVary: true })) !== undefined) continue;
        const response = await this.options.fetch(path, { credentials: "same-origin", redirect: "manual" });
        if (!usable(response) || isHtml(response)) throw new Error(`The shell file is unavailable: ${path}`);
        await files.put(path, response);
      }
    };
    const workers = Array.from({ length: downloads }, () => next().catch((error: unknown) => {
      failed = true;
      throw error;
    }));
    for (const result of await Promise.allSettled(workers)) {
      if (result.status === "rejected") throw result.reason;
    }
  }

  private async prune(files: ShellCache, pages: ShellCache, wanted: readonly string[]): Promise<void> {
    const previous = await pages.match(previousKey, { ignoreVary: true });
    const older = previous === undefined ? undefined : readShellFiles(await previous.text());
    const kept = new Set([...wanted, ...(older ?? [])]);
    for (const request of await files.keys()) {
      const path = pathOf(request.url);
      if (!kept.has(path)) await files.delete(path);
    }
  }
}
