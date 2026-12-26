import { Worker } from "node:worker_threads";

export interface HistoryScan {
  readonly filename: string;
  readonly sql: string;
  readonly parameters: readonly (string | number | null)[];
}

const workerFile = new URL(import.meta.url.endsWith(".ts") ? "./history-search-worker.ts" : "./history-search-worker.js", import.meta.url);

export function scanOffThread(scan: HistoryScan): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerFile, { workerData: scan, execArgv: ["--disable-warning=ExperimentalWarning"] });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => reject(new Error("The history search stopped without a result")));
  });
}
