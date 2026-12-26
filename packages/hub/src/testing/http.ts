import type { AddressInfo } from "node:net";
import { type Hub, type HubOptions, startHub } from "../hub.js";
import type { HubServer } from "../server.js";

export const fetchBlockedPorts: ReadonlySet<number> = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113,
  115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556,
  563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667,
  6668, 6669, 6679, 6697, 10080,
]);

export const noForge: typeof fetch = (input) => Promise.reject(new Error(`No forge in this test: ${String(input instanceof Request ? input.url : input)}`));

export const emptyRepositoryForge: typeof fetch = (input) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  return url.pathname === "/user/repos" ? Promise.resolve(Response.json([])) : noForge(input);
};

export async function startTestHub(options: HubOptions): Promise<Hub> {
  for (;;) {
    const hub = await startHub({ forgeFetch: emptyRepositoryForge, verificationTicker: () => () => undefined, storageTicker: () => () => undefined, workSchedule: (drain) => drain(), ...options });
    if (!fetchBlockedPorts.has(hub.address.port)) {
      hub.server.keepAliveTimeout = 0;
      return hub;
    }
    await hub.close();
  }
}

export async function listenForFetch(server: HubServer): Promise<AddressInfo> {
  for (;;) {
    const address = await server.listen(0, "127.0.0.1");
    if (!fetchBlockedPorts.has(address.port)) {
      server.server.keepAliveTimeout = 0;
      return address;
    }
    await new Promise<void>((resolve) => server.server.close(() => resolve()));
  }
}
