import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { PhoneGroup, phoneGroups } from "./phone-group.js";
import { listenPhoneSocket } from "./phone-socket.js";

const holder = { holder: z.string().trim().min(1).max(128), pgid: z.int().min(2).max(2147483647) };
const generation = { generation: z.uuid() };
const Request = z.discriminatedUnion("op", [
  z.object({ op: z.literal("status") }),
  z.object({ op: z.literal("power"), external: z.boolean() }),
  z.object({ op: z.literal("travel"), on: z.boolean() }),
  z.object({ op: z.literal("acquire"), ...holder }),
  z.object({ op: z.literal("wait"), ...holder }),
  z.object({ op: z.literal("renew"), ...generation }),
  z.object({ op: z.literal("release"), ...generation }),
  z.object({ op: z.literal("stopRemote"), ...generation, jobId: z.string().max(100) }),
]);
const Lease = z.object({ holder: holder.holder, ...generation, group: PhoneGroup });
const heartbeat = 30_000;

export interface PhoneJob {
  id: string;
  title: string;
}

export interface PhoneAdmissionOptions {
  home: string;
  jobs(): PhoneJob[];
  updating(): boolean;
  stop(jobId: string): boolean;
  changed(): void;
  log(line: string): void;
  now?: () => number;
  groups?: ReturnType<typeof phoneGroups>;
  listen?: typeof listenPhoneSocket;
}

export async function startPhoneAdmission(options: PhoneAdmissionOptions) {
  const folder = join(options.home, "phone");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  const db = new DatabaseSync(join(folder, "state.db"));
  try {
    db.exec(`
      PRAGMA locking_mode=EXCLUSIVE;
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS admission (id INTEGER PRIMARY KEY CHECK(id=1), travel INTEGER NOT NULL, lease TEXT);
      INSERT OR IGNORE INTO admission VALUES (1, 0, NULL);
      CREATE TABLE IF NOT EXISTS power (id INTEGER PRIMARY KEY CHECK(id=1), external INTEGER NOT NULL);
      INSERT OR IGNORE INTO power VALUES (1, 1);
      COMMIT;
    `);
    const saved = z.object({ travel: z.union([z.literal(0), z.literal(1)]), lease: z.string().nullable() }).parse(db.prepare("SELECT * FROM admission WHERE id=1").get());
    let external = z.object({ external: z.union([z.literal(0), z.literal(1)]) }).parse(db.prepare("SELECT external FROM power WHERE id=1").get()).external === 1;
    let travel = saved.travel === 1;
    let lease = saved.lease === null ? null : Lease.parse(JSON.parse(saved.lease));
    let expires = 0;
    let fenced = lease !== null;
    const now = options.now ?? Date.now;
    const groups = options.groups ?? phoneGroups();
    let timer: NodeJS.Timeout | undefined;
    const watchLease = () => {
      if (lease && !timer) {
        timer = setInterval(tick, 1000);
        timer.unref();
      } else if (!lease && timer) {
        clearInterval(timer);
        timer = undefined;
      }
    };
    const saveLease = (value: typeof lease) => {
      db.prepare("UPDATE admission SET lease=? WHERE id=1").run(value === null ? null : JSON.stringify(value));
      lease = value;
      watchLease();
      options.changed();
    };
    const reconcile = () => {
      if (!lease) return;
      if (!fenced && (now() >= expires || !groups.alive(lease.group))) fenced = true;
      if (fenced && groups.reap(lease.group)) saveLease(null);
    };
    let problem = "";
    const tick = () => {
      try {
        reconcile();
        problem = "";
      } catch (error) {
        fenced = true;
        if (String(error) !== problem) options.log(`Phone reservation cleanup is pending: ${String(error)}`);
        problem = String(error);
      }
    };
    const status = () => {
      const jobs = options.jobs();
      const updating = options.updating();
      return { version: 1, travel, external, jobs, updating, lease: lease && {
        holder: lease.holder, generation: lease.generation, expires,
        state: fenced ? "draining" : jobs.length || updating ? "waiting" : "active",
      } };
    };
    const handle = (raw: unknown) => {
      const req = Request.parse(raw);
      tick();
      const reply = (error?: string) => ({ ok: error === undefined, ...(error === undefined ? {} : { error }), ...status() });
      switch (req.op) {
        case "status": return reply();
        case "power":
          if (external !== req.external) {
            db.prepare("UPDATE power SET external=? WHERE id=1").run(Number(req.external));
            external = req.external;
            options.changed();
          }
          return reply();
        case "travel":
          db.prepare("UPDATE admission SET travel=? WHERE id=1").run(Number(req.on));
          travel = req.on;
          options.changed();
          return reply();
        case "wait":
        case "acquire": {
          if (lease || (req.op === "acquire" && (options.jobs().length || options.updating()))) return reply("busy");
          const group = groups.identify(req.pgid);
          fenced = false;
          expires = now() + heartbeat;
          saveLease({ holder: req.holder, generation: randomUUID(), group });
          return reply();
        }
        default:
          if (!lease || fenced || lease.generation !== req.generation) return reply("stale generation");
          if (req.op === "renew") expires = now() + heartbeat;
          if (req.op === "release") {
            fenced = true;
            tick();
          }
          if (req.op === "stopRemote" && !external) return reply("on battery");
          if (req.op === "stopRemote" && !options.stop(req.jobId)) return reply("job is no longer running");
          return reply();
      }
    };
    const closeSocket = await (options.listen ?? listenPhoneSocket)(join(folder, "rpc"), handle);
    tick();
    watchLease();
    return {
      reason: (): "travel" | "local" | "battery" | undefined => !external ? "battery" : travel ? "travel" : lease ? "local" : undefined,
      reserved: () => lease !== null,
      close: async () => {
        clearInterval(timer);
        await closeSocket();
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
