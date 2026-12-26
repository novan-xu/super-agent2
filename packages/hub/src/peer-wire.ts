import { pageAssetsPath, pageIconsPath, pageRoute, remotePath, themeScriptPath } from "@super-agent2/protocol";
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";
import { connect, createServer, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { WebSocket } from "ws";

export const peerUpgradeHeader = "x-super-agent2-peer-upgrade";
export const peerSocketPath = "/ws";
export const peerFrameLimit = 1024 * 1024;

export const peerRequestHeaders = ["accept", "content-length", "content-type", "range"];
export const peerResponseHeaders = [
  "accept-ranges", "allow", "content-disposition", "content-length", "content-range", "content-type",
  "x-file-media-type",
];
export const peerUpgradeHeaders = ["sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol"];

export function selectHeaders(headers: IncomingHttpHeaders, allowed: readonly string[]): OutgoingHttpHeaders {
  const selected: OutgoingHttpHeaders = {};
  for (const name of allowed) {
    const value = headers[name];
    if (typeof value === "string") selected[name] = value;
  }
  return selected;
}

export function peerApiRequest(method: string, target: string): boolean {
  if (!/^\/(?!\/)/.test(target) || target.includes("\\")) return false;
  const { pathname } = new URL(target, "http://peer");
  return pathname.startsWith("/api/") && pathname !== "/api/push" && !pathname.startsWith("/api/push/")
    && ["GET", "HEAD", "POST", "PUT", "DELETE"].includes(method);
}

export function remotePageAsset(path: string): boolean {
  return (path !== remotePath && path !== `${remotePath}/` && pageRoute(path) !== undefined)
    || path === themeScriptPath || [pageAssetsPath, pageIconsPath, "/pdfjs/"].some((prefix) => path.startsWith(prefix));
}

export function safePeerMediaType(header: string | string[] | undefined): string {
  return typeof header === "string"
    && /^(?:application\/(?:json|octet-stream|pdf)|text\/(?:html|plain)|image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml)|(?:audio|video)\/[a-z0-9.+-]+)(?:;|$)/i.test(header)
    ? header : "application/octet-stream";
}

export type PeerSocket = Pick<WebSocket, "on" | "once" | "terminate" | "ping" | "readyState" | "OPEN" | "CLOSING">;

export type PeerWatchTimer = (tick: () => void, milliseconds: number) => () => void;

export const peerWatchInterval: PeerWatchTimer = (tick, milliseconds) => {
  const timer = setInterval(tick, milliseconds);
  timer.unref();
  return () => clearInterval(timer);
};

export function watchPeer(socket: PeerSocket, check: () => boolean = () => true, every: PeerWatchTimer = peerWatchInterval): () => void {
  let alive = true;
  let stopped = false;
  socket.on("pong", () => { alive = true; });
  const cancel = every(() => {
    if (stopped) return;
    if (socket.readyState >= socket.CLOSING) {
      stop();
      return;
    }
    if (!alive || !check()) {
      stop();
      socket.terminate();
      return;
    }
    alive = false;
    if (socket.readyState === socket.OPEN) socket.ping();
  }, 15_000);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancel();
  };
  socket.once("close", stop);
  return stop;
}

export function copyBothWays(first: NodeJS.ReadWriteStream, second: NodeJS.ReadWriteStream): void {
  first.pipe(second);
  second.pipe(first);
}

export function nativeSocket(remote: Duplex): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    const waiting: Socket[] = [];
    let near: Socket | undefined;
    let done = false;
    const fail = () => {
      if (done) return;
      done = true;
      server.close();
      for (const socket of waiting) socket.destroy();
      near?.destroy();
      remote.destroy();
      reject(new Error("The peer stream closed before its loopback socket was ready"));
    };
    const pair = () => {
      if (done || near === undefined || near.connecting) return;
      const local = near;
      const far = waiting.find((socket) => socket.remotePort === local.localPort && socket.remoteAddress === local.localAddress);
      for (const socket of waiting.splice(0)) if (socket !== far) socket.destroy();
      if (far === undefined) return;
      done = true;
      server.close();
      remote.off("close", fail);
      local.off("close", fail);
      far.once("close", () => remote.destroy());
      remote.once("close", () => far.destroy());
      copyBothWays(far, remote);
      resolve(local);
    };
    remote.on("error", () => undefined);
    remote.once("close", fail);
    server.on("error", fail);
    server.on("connection", (socket) => {
      socket.on("error", () => undefined);
      if (done) {
        socket.destroy();
        return;
      }
      waiting.push(socket);
      pair();
    });
    server.once("listening", () => {
      const address = server.address();
      if (done || address === null || typeof address === "string") {
        fail();
        return;
      }
      near = connect({ host: "127.0.0.1", port: address.port });
      near.on("error", () => undefined);
      near.once("close", fail);
      near.once("connect", pair);
    });
    if (remote.destroyed) fail();
    else server.listen(0, "127.0.0.1");
  });
}
