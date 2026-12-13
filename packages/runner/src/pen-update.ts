import { newer } from "./program-update.js";

export interface PenRelease {
  version: string;
  file: string;
  sha512: string;
  cached?: string;
  cacheOnly?: boolean;
}

export interface PenInstall {
  apply(): Promise<void>;
  rollback(): Promise<void>;
  clean(): Promise<void>;
}

export interface PenDesktop {
  version(): Promise<string>;
  running(): Promise<string | null>;
  latest(): Promise<PenRelease | undefined>;
  stage(release: PenRelease): Promise<PenInstall>;
  documents(): Promise<string[]>;
  quit(): Promise<void>;
  start(version: string, documents: string[]): Promise<void>;
}

export interface PenLease {
  brief: string;
  warning?: { en: string; zh: string };
  release(): void;
}

async function restart(app: PenDesktop, installed: string, update: PenRelease | undefined, signal: AbortSignal) {
  const staged = update && await app.stage(update);
  let keepBackup = false;
  try {
    const documents = await app.documents();
    const active = await app.running();
    signal.throwIfAborted();
    if (active !== null) await app.quit();
    try {
      await staged?.apply();
      await app.start(update?.version ?? installed, documents);
    } catch (error) {
      if (staged) {
        keepBackup = true;
        try {
          if (await app.running() !== null) await app.quit();
          await staged.rollback();
          await app.start(installed, documents);
          keepBackup = false;
        } catch (recovery) {
          throw new Error(`${error}. Pen 恢复失败，已保留备份。 ${recovery}`);
        }
      }
      throw error;
    }
  } finally {
    if (!keepBackup) await staged?.clean();
  }
}

export function createPenGate(desktop: () => PenDesktop, autoUpdate = true) {
  let tail = Promise.resolve();
  const users = new Set<Promise<void>>();
  let known: PenRelease | undefined;
  return (signal: AbortSignal, status: (detail: string) => void): Promise<PenLease> => {
    const prepare = tail.then(async () => {
      signal.throwIfAborted();
      const app = desktop();
      status("Checking Pen before starting the worker");
      let installed = await app.version();
      const check = async () => {
        const candidate = autoUpdate ? await app.latest() : undefined;
        if (candidate && (!known || !newer(candidate.version, known.version))) known = candidate;
        return candidate;
      };
      let latest = await check();
      let running = await app.running();
      if ((known && newer(installed, known.version)) || (running && newer(running, installed))) {
        if (users.size) {
          status("Waiting for other Pen workers to finish before restarting Pen");
          await new Promise<void>((resolve, reject) => {
            const cancel = () => reject(signal.reason);
            signal.throwIfAborted();
            signal.addEventListener("abort", cancel, { once: true });
            void Promise.all(users).then(() => {
              signal.removeEventListener("abort", cancel);
              resolve();
            });
          });
          signal.throwIfAborted();
          latest = await check();
          installed = await app.version();
          running = await app.running();
        }
        signal.throwIfAborted();
        const update = known && newer(installed, known.version) ? known : undefined;
        if (update || (running && newer(running, installed))) {
          status(`Preparing Pen ${update?.version ?? installed}`);
          await restart(app, installed, update, signal);
          installed = update?.version ?? installed;
          running = installed;
        }
      }
      signal.throwIfAborted();
      if (!running) await app.start(installed, await app.documents());
      const version = running ?? installed;
      const warning = autoUpdate && (!latest || latest.cacheOnly) ? {
        en: `The latest Pen release could not be confirmed. Using Pen ${version}.`,
        zh: `无法确认 Pen 最新版本，已使用 Pen ${version}。`,
      } : undefined;
      const brief = warning?.en ?? `Pen ${version} is running.${autoUpdate ? "" : " Automatic updates are disabled on this machine."}`;
      signal.throwIfAborted();
      const done = Promise.withResolvers<void>();
      users.add(done.promise);
      return { brief, warning, release: () => { users.delete(done.promise); done.resolve(); } };
    });
    tail = prepare.then(() => {}, () => {});
    return prepare;
  };
}
