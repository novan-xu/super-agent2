import { rmSync } from "node:fs";
import { createServer, request } from "node:http";
import type { Brain } from "./brain.js";
import { type HubLink, type Schedule, timerSchedule } from "./link.js";

export interface DrainReport {
  readonly turns: number;
  readonly remaining: number;
}

export interface DrainOptions {
  readonly brain: Pick<Brain, "drain" | "reopen" | "turnsRunning">;
  readonly link: Pick<HubLink, "unreported">;
  readonly schedule?: Schedule;
  readonly pollMilliseconds?: number;
  readonly reopenMilliseconds?: number;
  readonly report?: (line: string) => void;
}

export interface Drain {
  drain(waitMilliseconds: number): Promise<DrainReport>;
  reopen(): void;
  close(): void;
}

const longestWait = 99_999_000;

export function createDrain(options: DrainOptions): Drain {
  const { brain, link } = options;
  const schedule = options.schedule ?? timerSchedule;
  const poll = options.pollMilliseconds ?? 200;
  const reopenAfter = options.reopenMilliseconds ?? 2 * 60 * 1000;
  const report = options.report ?? (() => undefined);
  const waits = new Set<() => void>();
  let cancelReopen: (() => void) | undefined;
  const left = () => brain.turnsRunning() + link.unreported();
  const forget = () => {
    cancelReopen?.();
    cancelReopen = undefined;
  };
  const reopen = () => {
    forget();
    brain.reopen();
    report("The brain takes new turns again");
  };

  return {
    drain: (waitMilliseconds) =>
      new Promise((resolve) => {
        forget();
        brain.drain();
        const turns = left();
        report(`The brain starts no new turn and waits for ${turns} running turns`);
        let cancelPoll: (() => void) | undefined;
        const stop = () => {
          cancelPoll?.();
          cancelDeadline();
          waits.delete(stop);
        };
        const finish = () => {
          stop();
          const remaining = left();
          if (waits.size === 0) cancelReopen = schedule(reopen, reopenAfter);
          report(`The brain finished waiting with ${remaining} turns still running`);
          resolve({ turns, remaining });
        };
        const cancelDeadline = schedule(finish, Math.min(waitMilliseconds, longestWait));
        waits.add(stop);
        const check = () => {
          if (left() === 0) finish();
          else cancelPoll = schedule(check, poll);
        };
        check();
      }),
    reopen,
    close: () => {
      forget();
      for (const stop of waits) stop();
    },
  };
}

export interface DrainServer {
  readonly listening: Promise<void>;
  close(): Promise<void>;
}

export function serveDrain(socketPath: string, drain: Drain, report: (line: string) => void): DrainServer {
  const server = createServer((incoming, response) => {
    const url = new URL(incoming.url ?? "/", "http://brain");
    const answer = (status: number, body: object) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const milliseconds = url.searchParams.get("milliseconds") ?? "";
    if (incoming.method === "POST" && url.pathname === "/drain" && /^\d+$/.test(milliseconds)) {
      void drain.drain(Number(milliseconds)).then((result) => answer(200, result));
    } else if (incoming.method === "POST" && url.pathname === "/reopen") {
      drain.reopen();
      answer(200, {});
    } else {
      answer(404, {});
    }
  });
  if (process.platform !== "win32") rmSync(socketPath, { force: true });
  const listening = new Promise<void>((resolve) => {
    server.once("listening", resolve);
    server.on("error", (error) => {
      report(`The brain cannot take a drain request: ${error.message}`);
      resolve();
    });
  });
  server.listen(socketPath);
  return {
    listening,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function post(socketPath: string, path: string, limitMilliseconds: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const outgoing = request({ socketPath, path, method: "POST", signal: AbortSignal.timeout(limitMilliseconds) }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        body += String(chunk);
      });
      response.on("error", reject);
      response.on("end", () => {
        if (response.statusCode === 200) resolve(JSON.parse(body));
        else reject(new Error(`The brain answered ${response.statusCode}`));
      });
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}

const answerMargin = 30_000;

export async function requestDrain(socketPath: string, waitMilliseconds: number): Promise<DrainReport> {
  return (await post(socketPath, `/drain?milliseconds=${waitMilliseconds}`, Math.min(waitMilliseconds, longestWait) + answerMargin)) as DrainReport;
}

export async function requestReopen(socketPath: string): Promise<void> {
  await post(socketPath, "/reopen", answerMargin);
}
