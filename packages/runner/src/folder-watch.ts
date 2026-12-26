import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type FlowArrival, type FlowArrivalAck, type FlowWatch, type FlowWatchHold, nameMatcher } from "@super-agent2/protocol";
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
  reported: z.array(z.string()).optional(),
});
export type WatchState = z.infer<typeof WatchState>;

const stateOf = (seen: Iterable<string>, pending: WatchState["pending"], reported: Iterable<string>): WatchState => {
  const waiting = [...reported].sort();
  return { seen: [...seen].sort(), pending, ...(waiting.length === 0 ? {} : { reported: waiting }) };
};

export function observeFolder(state: WatchState | undefined, listing: readonly WatchItem[]): { readonly state: WatchState; readonly arrived: string[] } {
  if (state === undefined) return { state: stateOf(listing.map((item) => item.name), {}, []), arrived: [] };
  const seen = new Set(state.seen);
  const waiting = new Set(state.reported);
  const reported: string[] = [];
  const pending: WatchState["pending"] = {};
  const arrived: string[] = [];
  for (const item of listing) {
    if (seen.has(item.name)) continue;
    if (waiting.has(item.name)) {
      reported.push(item.name);
      continue;
    }
    const before = state.pending[item.name];
    if (before !== undefined && before.size === item.size && before.modified === item.modified) {
      arrived.push(item.name);
    } else {
      pending[item.name] = { size: item.size, modified: item.modified };
    }
  }
  return { state: stateOf(seen, pending, [...reported, ...arrived]), arrived: arrived.sort() };
}

export function acknowledgeArrival(state: WatchState, name: string): WatchState {
  if (!state.reported?.includes(name)) return state;
  return stateOf([...state.seen, name], state.pending, state.reported.filter((item) => item !== name));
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

export function listWatchItems(folder: string, pattern: string, items: FlowWatch["items"], platform: NodeJS.Platform, known: ReadonlySet<string> = new Set(), size: typeof measure = measure): WatchItem[] {
  const matches = nameMatcher(pattern, platform === "win32" || platform === "darwin");
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (!matches(entry.name)) return [];
    const isFolder = entry.isDirectory();
    if ((items === "folders" && !isFolder) || (items === "files" && !entry.isFile())) return [];
    if (!isFolder && !entry.isFile()) return [];
    return [{ name: entry.name, ...(known.has(entry.name) ? { size: 0, modified: 0 } : size(join(folder, entry.name))) }];
  });
}

const StateFile = z.record(z.string(), WatchState);

export interface FolderWatchOptions {
  readonly file: string;
  readonly send: (message: FlowArrival) => void;
  readonly connected: () => boolean;
  readonly log: (line: string) => void;
  readonly platform?: NodeJS.Platform;
  readonly measure?: (path: string) => { size: number; modified: number };
  readonly ticker?: (tick: () => void) => () => void;
}

export interface FolderWatches {
  set(watches: readonly FlowWatch[], unresolved?: readonly FlowWatchHold[]): void;
  acknowledge(ack: Pick<FlowArrivalAck, "key" | "item">): void;
  tick(): void;
  close(): void;
}

const itemOf = (watch: FlowWatch, name: string) => `${watch.path.replace(/[\\/]+$/, "")}/${name}`;

export function createFolderWatches(options: FolderWatchOptions): FolderWatches {
  const platform = options.platform ?? process.platform;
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
  const report = (watch: FlowWatch, name: string) => options.send({ type: "flow.arrival", key: watch.key, flow: watch.flow, node: watch.node, item: itemOf(watch, name) });
  const observe = (watch: FlowWatch): boolean => {
    const folder = join(watch.root, ...watch.path.split(/[\\/]/));
    const before = states[watch.key];
    let listing: WatchItem[];
    try {
      const names = before === undefined ? readdirSync(folder) : [...before.seen, ...(before.reported ?? [])];
      listing = listWatchItems(folder, watch.pattern, watch.items, platform, new Set(names), options.measure);
    } catch {
      return false;
    }
    const observed = observeFolder(before, listing);
    states[watch.key] = observed.state;
    for (const name of observed.arrived) options.log(`New material ${watch.path}/${name} arrived for the flow ${watch.flow}`);
    return JSON.stringify(observed.state) !== JSON.stringify(before);
  };
  const reportWaiting = (watch: FlowWatch) => {
    for (const name of states[watch.key]?.reported ?? []) report(watch, name);
  };
  const tick = () => {
    if (!options.connected() || watches.length === 0) return;
    let changed = false;
    for (const watch of watches) changed = observe(watch) || changed;
    if (changed) save();
    for (const watch of watches) reportWaiting(watch);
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
    set: (given, unresolved = []) => {
      const added = given.filter((watch) => !watches.some((current) => current.key === watch.key));
      watches = [...given];
      const keys = new Set(watches.map((watch) => watch.key));
      const held = unresolved.map(({ flow, node }) => `${flow}|${node}|`);
      const kept = Object.fromEntries(Object.entries(states).filter(([key]) => keys.has(key) || held.some((prefix) => key.startsWith(prefix))));
      let changed = Object.keys(kept).length !== Object.keys(states).length;
      states = kept;
      if (!options.connected()) {
        if (changed) save();
        return;
      }
      for (const watch of added) if (states[watch.key] === undefined) changed = observe(watch) || changed;
      if (changed) save();
      for (const watch of watches) reportWaiting(watch);
    },
    acknowledge: ({ key, item }) => {
      const watch = watches.find((candidate) => candidate.key === key);
      const state = states[key];
      const name = watch === undefined ? undefined : state?.reported?.find((candidate) => itemOf(watch, candidate) === item);
      if (state === undefined || name === undefined) return;
      states[key] = acknowledgeArrival(state, name);
      save();
    },
    tick,
    close: stop,
  };
}
