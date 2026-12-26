import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import type { HistoryScan } from "./history-search.js";

const { filename, sql, parameters } = workerData as HistoryScan;
const connection = new DatabaseSync(filename, { readOnly: true, timeout: 5000 });

function scan() {
  try {
    connection.exec("PRAGMA mmap_size = 1073741824");
    return connection.prepare(sql).all(...parameters);
  } finally {
    connection.close();
  }
}

parentPort?.postMessage(scan());
