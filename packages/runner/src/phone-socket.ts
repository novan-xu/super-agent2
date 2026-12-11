import { chmodSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";

export async function listenPhoneSocket(path: string, handle: (raw: unknown) => unknown) {
  const clients = new Set<Socket>();
  const server = createServer((socket) => {
    clients.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => clients.delete(socket));
    socket.setTimeout(5000, () => socket.destroy());
    let input = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      if (input.length + chunk.length > 4096) { socket.destroy(); return; }
      input = Buffer.concat([input, chunk]);
      const end = input.indexOf(10);
      if (end < 0) return;
      socket.pause();
      let reply;
      try {
        reply = handle(JSON.parse(input.subarray(0, end).toString("utf8")));
      } catch (error) {
        reply = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      socket.end(`${JSON.stringify(reply)}\n`);
    });
  });
  rmSync(path, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => { server.off("error", reject); resolve(); });
  });
  const close = () => new Promise<void>((resolve) => {
    for (const socket of clients) socket.destroy();
    server.close(() => resolve());
  });
  try {
    chmodSync(path, 0o600);
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}
