import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { protocolVersion } from "@super-agent2/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type HubDatabase, openDatabase } from "./database.js";
import { createMachineStore } from "./machines.js";
import { createRunners, type Runners, type WorkLink } from "./runners.js";
import { TestClock } from "./testing/access.js";

let dataDir: string;
let database: HubDatabase;
let runners: Runners;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-runner-log-"));
  database = openDatabase({ dataDir, clock: new TestClock() });
});

afterEach(() => {
  runners.close();
  database.connection.close();
  rmSync(dataDir, { recursive: true, force: true });
});

it("logs the machine, type and ticket of a runner message whose handling throws", () => {
  const machines = createMachineStore(database, new TestClock());
  const lines: string[] = [];
  runners = createRunners({ machines, pollMilliseconds: 3_600_000, log: (line) => lines.push(line) });
  const fail = (): never => {
    throw new Error("database is locked for ghp_abcdefgh");
  };
  const work: WorkLink = { hello: fail, event: fail, part: fail, closed: fail };
  runners.bindWork(work);
  machines.add({ name: "studio", accessClientId: "0123456789abcdef.access" });
  const link = runners.attach(machines.active("studio")!, { send: () => undefined, close: () => undefined });
  link.receive({ type: "hello", protocol: protocolVersion, machine: { hostname: "studio", platform: "darwin", arch: "arm64", user: "owner", release: "1", slots: { total: 1, free: 1 }, programs: [], allowances: [] }, works: [{ ticket: 3, attempt: 1, last: 0, live: true, ended: false }] });
  link.receive({ type: "work.event", ticket: 7, attempt: 1, seq: 1, at: 1, event: { kind: "text", block: "b", delta: "private message text" } });
  link.closed();
  expect(lines).toEqual([
    expect.stringMatching(/^Runner message dropped \(machine studio, type hello, ticket 3\): Error: database is locked for \[withheld\]/),
    expect.stringMatching(/^Runner message dropped \(machine studio, type work\.event, ticket 7\): Error: database is locked/),
    expect.stringMatching(/^Runner message dropped \(machine studio, type disconnect\): Error/),
  ]);
  expect(lines.join()).not.toContain("private message text");
});
