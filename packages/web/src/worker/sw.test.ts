import { beforeEach, describe, expect, it, vi } from "vitest";
import { shellFilesTag, shellStaleType } from "./shell-contract.js";

const origin = "https://hub.example";

class MemoryCache {
  readonly entries = new Map<string, Response>();

  async match(request: string) {
    return this.entries.get(new URL(request, origin).href)?.clone();
  }

  async put(request: string, response: Response) {
    this.entries.set(new URL(request, origin).href, response.clone());
  }

  async delete(request: string) {
    return this.entries.delete(new URL(request, origin).href);
  }

  async keys() {
    return [...this.entries.keys()].map((url) => ({ url }));
  }
}

class MemoryCaches {
  readonly stores = new Map<string, MemoryCache>();

  async open(name: string) {
    const store = this.stores.get(name) ?? new MemoryCache();
    this.stores.set(name, store);
    return store;
  }

  async keys() {
    return [...this.stores.keys()];
  }

  async delete(name: string) {
    return this.stores.delete(name);
  }

  files(): string[] {
    return [...(this.stores.get("shell-files-v1")?.entries.keys() ?? [])].map((url) => new URL(url).pathname).sort();
  }
}

type Served = () => Promise<Response>;

interface Deployment {
  readonly html: string;
  readonly files: ReadonlyMap<string, Served>;
}

function answer(body: string, type: string, status = 200): Served {
  return async () => new Response(body, { status, headers: { "content-type": type } });
}

function deployment(version: string, lazy: readonly string[] = [`/assets/lazy-${version}.js`]): Deployment {
  const files = [`/assets/index-${version}.js`, "/assets/shared.css", "/theme.js?v=abc", ...lazy];
  const html = `<!doctype html><head>${shellFilesTag(files)}<meta name="page-build" content="build-${version}"></head><script type="module" src="/assets/index-${version}.js"></script>`;
  return { html, files: new Map(files.map((file) => [file, answer(file, file.endsWith(".css") ? "text/css" : "text/javascript")])) };
}

let caches: MemoryCaches;
let listeners: Map<string, (event: never) => void>;
let server: (path: string) => Promise<Response>;
let requested: string[];

function deploy(next: Deployment): void {
  server = async (path) => {
    if (path === "/") return answer(next.html, "text/html; charset=utf-8")();
    const file = next.files.get(path);
    return file === undefined ? answer("{}", "application/json", 404)() : file();
  };
}

const stalled = () => new Promise<Response>(() => undefined);

async function start(): Promise<void> {
  listeners = new Map();
  vi.stubGlobal("self", {
    location: { origin },
    caches,
    fetch: (request: string | { readonly url: string }) => {
      const url = new URL(typeof request === "string" ? request : request.url, origin);
      requested.push(url.pathname + url.search);
      return server(url.pathname + url.search);
    },
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
    addEventListener: (type: string, listener: (event: never) => void) => listeners.set(type, listener),
  });
  vi.resetModules();
  await import("./sw.js");
}

function dispatch(type: string, event: object): { readonly settled: () => Promise<unknown> } {
  const work: Promise<unknown>[] = [];
  (listeners.get(type) as (value: object) => void)({ ...event, waitUntil: (promise: Promise<unknown>) => work.push(promise) });
  return { settled: () => Promise.all(work) };
}

function request(path: string, mode = "no-cors", method = "GET") {
  let response: Promise<Response> | undefined;
  const event = dispatch("fetch", {
    request: { url: new URL(path, origin).href, mode, method },
    respondWith: (value: Promise<Response>) => { response = value; },
  });
  return { response, settled: event.settled };
}

const navigate = (path: string) => request(path, "navigate");

async function install(): Promise<void> {
  await dispatch("install", {}).settled();
  await dispatch("activate", {}).settled();
}

async function check(entry: string, url = `${origin}/`): Promise<unknown[]> {
  const messages: unknown[] = [];
  await dispatch("message", { data: { type: "shell.check", entry }, source: { url, postMessage: (message: unknown) => messages.push(message) } }).settled();
  return messages;
}

beforeEach(async () => {
  caches = new MemoryCaches();
  requested = [];
  deploy(deployment("a"));
  await start();
});

describe("the cached shell", () => {
  it("holds every file of the build once the worker is installed", async () => {
    await install();
    expect(caches.files()).toEqual(["/assets/index-a.js", "/assets/lazy-a.js", "/assets/shared.css", "/theme.js"]);
  });

  it("answers navigations to page routes while the network is stalled", async () => {
    await install();
    server = stalled;
    for (const path of ["/", "/tickets/12", "/code/topic-1?stream=1", "/settings/machines", "/remote"]) {
      expect(await (await navigate(path).response)?.text()).toContain("index-a.js");
    }
    expect(await (await request("/assets/lazy-a.js").response)?.text()).toBe("/assets/lazy-a.js");
    expect(await (await request("/theme.js?v=abc").response)?.text()).toBe("/theme.js?v=abc");
  });

  it("serves the old build once after a deployment and the new one from the next launch", async () => {
    await install();
    deploy(deployment("b"));
    const first = navigate("/");
    expect(await (await first.response)?.text()).toContain("index-a.js");
    await first.settled();
    server = stalled;
    expect(await (await navigate("/").response)?.text()).toContain("index-b.js");
    for (const file of ["/assets/index-b.js", "/assets/lazy-b.js", "/assets/index-a.js", "/assets/lazy-a.js"]) {
      expect(await (await request(file).response)?.text()).toBe(file);
    }
  });

  it("downloads only the files it does not hold and drops those two builds old", async () => {
    await install();
    deploy(deployment("b"));
    requested = [];
    await navigate("/").settled();
    expect(requested.sort()).toEqual(["/", "/assets/index-b.js", "/assets/lazy-b.js"]);
    deploy(deployment("c"));
    await navigate("/").settled();
    expect(caches.files()).toEqual(["/assets/index-b.js", "/assets/index-c.js", "/assets/lazy-b.js", "/assets/lazy-c.js", "/assets/shared.css", "/theme.js"]);
  });

  it.each([
    ["a missing file", answer("{}", "application/json", 404)],
    ["a sign-in page in place of a script", answer("<html>sign in</html>", "text/html")],
    ["a lost connection", async () => Promise.reject(new TypeError("offline"))],
  ])("keeps the old shell when the new build has %s", async (_name, broken) => {
    await install();
    const next = deployment("b");
    deploy({ html: next.html, files: new Map([...next.files, ["/assets/lazy-b.js", broken]]) });
    await navigate("/").settled();
    server = stalled;
    expect(await (await navigate("/").response)?.text()).toContain("index-a.js");
    expect(await (await request("/assets/lazy-a.js").response)?.text()).toBe("/assets/lazy-a.js");
  });

  it.each([
    ["a redirect to sign in", async () => Response.redirect("https://team.cloudflareaccess.com/login", 302)],
    ["a refusal", answer("{}", "application/json", 403)],
    ["a page that is not the app", answer("<html>portal</html>", "text/html")],
    ["a failing tunnel", answer("bad gateway", "text/html", 502)],
  ])("never stores %s as the shell", async (_name, reply) => {
    await install();
    server = reply;
    await navigate("/").settled();
    server = stalled;
    expect(await (await navigate("/").response)?.text()).toContain("index-a.js");
  });

  it("goes to the network while it holds no shell and caches the answer for later", async () => {
    const first = navigate("/todos");
    server = async (path) => path === "/todos" ? answer("from the network", "text/html")() : answer("{}", "application/json", 404)();
    expect(await (await first.response)?.text()).toBe("from the network");
  });

  it("leaves the API, the socket, files, peers, sign-in and other requests to the network", async () => {
    await install();
    const paths = [
      "/api/session", "/api/tickets/1/files/report.html", "/api/attachments/0123", "/api/transfer/files/abc", "/ws",
      "/remote/laptop/", "/remote/laptop/api/session", "/remote/laptop/assets/index-a.js", "/remote/laptop/tickets",
      "/runner/install", "/runner/release", "/brain/mcp", "/mcp", "/api/inbox/email", "/sw.js", "/manifest.webmanifest",
      "/icons/icon-192.png", "/theme.js", "/pdfjs/cmaps/a.bcmap", "/cdn-cgi/access/authorized", "/?sign-in=1", "/tickets/1?sign-in=1",
      "https://elsewhere.example/assets/index-a.js",
    ];
    for (const path of paths) {
      for (const mode of ["cors", "navigate"]) {
        if (mode === "cors" && path.includes("sign-in")) continue;
        if (mode === "navigate" && path.startsWith("https:")) continue;
        expect([path, mode, request(path, mode).response]).toEqual([path, mode, undefined]);
      }
    }
    expect(request("/", "navigate", "POST").response).toBeUndefined();
    expect(request("/assets/index-a.js", "cors", "HEAD").response).toBeUndefined();
  });

  it("tells a page running an older build that a new one is waiting", async () => {
    await install();
    expect(await check("/assets/index-a.js")).toEqual([]);
    expect(await check("build-a")).toEqual([]);
    deploy(deployment("b"));
    expect(await check("build-a")).toEqual([{ type: shellStaleType }]);
    expect(await check("build-b")).toEqual([]);
    expect(await check("/assets/index-a.js")).toEqual([{ type: shellStaleType }]);
    expect(await check("/assets/index-b.js")).toEqual([]);
    expect(await check("/assets/index-a.js", `${origin}/remote/laptop/`)).toEqual([]);
  });

  it("does not call a page stale while it cannot reach the hub", async () => {
    await install();
    server = async () => Promise.reject(new TypeError("offline"));
    expect(await check("/assets/index-newer.js")).toEqual([]);
  });

  it("removes caches of an older layout when it takes over", async () => {
    await caches.open("shell-page-v0");
    await caches.open("unrelated");
    await install();
    expect(await caches.keys()).not.toContain("shell-page-v0");
    expect(await caches.keys()).toContain("unrelated");
  });

  it("installs even when the shell cannot be fetched", async () => {
    server = async () => Promise.reject(new TypeError("offline"));
    await expect(install()).resolves.toBeUndefined();
  });
});
