import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type FlowArrival, type FlowWatch, nameMatcher } from "@super-agent2/protocol";
import { z } from "zod";

export const folderWatchMilliseconds = 30_000;
const walkLimit = 10_000;

export interface WatchItem {
  readonly name: string;
  readonly size: number;
  readonly modified: number;
}

export const WatchState = z.object({
  seen: z.array(z.string()),
  pending: z.record(z.string(), z.object({ size: z.number(), modified: z.number() })),
});
export type WatchState = z.infer<typeof WatchState>;

export function observeFolder(state: WatchState | undefined, listing: readonly WatchItem[]): { readonly state: WatchState; readonly arrived: string[] } {
  if (state === undefined) return { state: { seen: listing.map((item) => item.name).sort(), pending: {} }, arrived: [] };
  const seen = new Set(state.seen);
  const pending: WatchState["pending"] = {};
  const arrived: string[] = [];
  for (const item of listing) {
    if (seen.has(item.name)) continue;
    const before = state.pending[item.name];
    if (before !== undefined && before.size === item.size && before.modified === item.modified) {
      arrived.push(item.name);
      seen.add(item.name);
    } else {
      pending[item.name] = { size: item.size, modified: item.modified };
    }
  }
  return { state: { seen: [...seen].sort(), pending }, arrived: arrived.sort() };
}

function measure(path: string): { size: number; modified: number } {
  let size = 0;
  let modified = 0;
  let visited = 0;
  const visit = (current: string) => {
    if (visited++ > walkLimit) return;
    const stat = lstatSync(current);
    modified = Math.max(modified, stat.mtimeMs);
    if (stat.isDirectory()) {
      for (const name of readdirSync(current)) visit(join(current, name));
    } else {
      size += stat.size;
    }
  };
  visit(path);
  return { size, modified };
}

export function listWatchItems(folder: string, pattern: string, items: FlowWatch["items"], platform: NodeJS.Platform): WatchItem[] {
  const matches = nameMatcher(pattern, platform === "win32" || platform === "darwin");
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (!matches(entry.name)) return [];
    const isFolder = entry.isDirectory();
    if ((items === "folders" && !isFolder) || (items === "files" && !entry.isFile())) return [];
    if (!isFolder && !entry.isFile()) return [];
    return [{ name: entry.name, ...measure(join(folder, entry.name)) }];
  });
}

const StateFile = z.record(z.string(), WatchState);

export interface FolderWatchOptions {
  readonly file: string;
  readonly send: (message: FlowArrival) => void;
  readonly connected: () => boolean;
  readonly log: (line: string) => void;
  readonly platform?: NodeJS.Platform;
  readonly list?: (folder: string, watch: FlowWatch) => WatchItem[];
  readonly ticker?: (tick: () => void) => () => void;
}

export interface FolderWatches {
  set(watches: readonly FlowWatch[]): void;
  tick(): void;
  close(): void;
}

export function createFolderWatches(options: FolderWatchOptions): FolderWatches {
  const platform = options.platform ?? process.platform;
  const list = options.list ?? ((folder, watch) => listWatchItems(folder, watch.pattern, watch.items, platform));
  let watches: FlowWatch[] = [];
  let states: Record<string, WatchState> = {};
  try {
    if (existsSync(options.file)) states = StateFile.parse(JSON.parse(readFileSync(options.file, "utf8")));
  } catch {
    options.log(`The folder watch state in ${options.file} could not be read; the watched folders are taken as they are now.`);
  }
  const save = () => {
    mkdirSync(dirname(options.file), { recursive: true });
    writeFileSync(options.file, `${JSON.stringify(states, null, 2)}\n`, "utf8");
  };
  const tick = () => {
    if (!options.connected() || watches.length === 0) return;
    let changed = false;
    for (const watch of watches) {
      const folder = join(watch.root, ...watch.path.split(/[\\/]/));
      let listing: WatchItem[];
      try {
        listing = list(folder, watch);
      } catch {
        continue;
      }
      const observed = observeFolder(states[watch.key], listing);
      if (JSON.stringify(observed.state) !== JSON.stringify(states[watch.key])) changed = true;
      states[watch.key] = observed.state;
      for (const name of observed.arrived) {
        options.log(`New material ${watch.path}/${name} arrived for the flow ${watch.flow}`);
        options.send({ type: "flow.arrival", key: watch.key, flow: watch.flow, node: watch.node, item: `${watch.path.replace(/[\\/]+$/, "")}/${name}` });
      }
    }
    if (changed) save();
  };
  const stop = (options.ticker ?? ((run) => {
    const timer = setInterval(run, folderWatchMilliseconds);
    timer.unref();
    return () => clearInterval(timer);
  }))(() => {
    try {
      tick();
    } catch (error) {
      options.log(`Watching folders failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  return {
    set: (given) => {
      watches = [...given];
      const keys = new Set(watches.map((watch) => watch.key));
      const kept = Object.fromEntries(Object.entries(states).filter(([key]) => keys.has(key)));
      if (Object.keys(kept).length !== Object.keys(states).length) {
        states = kept;
        save();
      }
      tick();
    },
    tick,
    close: stop,
  };
}
