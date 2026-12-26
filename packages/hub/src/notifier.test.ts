import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HoldCard, StartCard, Ticket, WaitingCard } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type HubDatabase, openDatabase } from "./database.js";
import { arrivals, fitsPush, noticeKey, payloadOf } from "./notifier.js";
import { createPushDevice, type PushDevice, receivePush } from "./push-device.js";
import { createPushService } from "./push-service.js";
import { encryptPayload, generateVapidKeys } from "./push.js";
import { TestClock } from "./testing/access.js";
import type { Waiting, WaitingListener } from "./waiting.js";

function ticket(id: number): Ticket {
  const title = { en: `Work ${id}`, zh: `工作 ${id}` };
  const repository = "novan-xu/super-agent-sandbox";
  return {
    id,
    code: "aa",
    codeDate: "2026-11-19",
    form: "code",
    repository,
    issues: [{ repository, number: id, url: `https://github.com/${repository}/issues/${id}`, title, summary: title }],
    title,
    summary: title,
    kind: "feature",
    difficulty: null,
    difficultyReason: null,
    platform: null,
    requiredMachine: null,
    commitRef: null,
    commit: null,
    deploys: false,
    brainEngine: null,
    ownerChoice: { machine: null, engine: null, model: null, effort: null },
    state: "pending",
    machine: null,
    engine: null,
    model: null,
    effort: null,
    chosenBy: null,
    chosenAt: null,
    ran: null,
    branch: null,
    pullRequest: null,
    pullRequests: [],
    decisions: [],
    round: 0,
    freeRetry: false,
    stuck: null,
    waitsFor: [],
    waits: [],
    deployedAt: null,
    beginFailure: null,
    report: null,
    work: null,
    verification: null,
    stopReason: null,
    joinedInto: null,
    repairs: null,
    repairedBy: null,
    endedAt: null,
    conversation: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function start(id: number, ready: boolean): StartCard {
  return {
    kind: "start",
    key: `start:${id}`,
    at: 1,
    ticket: ticket(id),
    fingerprint: "a".repeat(64),
    before: ready ? [] : [{ id: 99, title: { en: "Before", zh: "之前" }, repository: null, state: "working" }],
    startable: true,
    choice: { machine: null, engine: null, model: null, effort: null, by: { machine: "default", engine: "default", model: "default", effort: "default" }, missing: ["defaults"] },
    machines: [],
  };
}

describe("notifying about chains", () => {
  it("sends one notification for any number of chains that became ready together", () => {
    const cards: WaitingCard[] = [start(1, true), start(2, true), start(3, false)];
    const arrived = arrivals(new Set(), cards);
    expect(arrived.map((card) => card.key)).toEqual(["start:1"]);
    expect(payloadOf(arrived[0] ?? start(1, true))).toEqual({ title: "等你", body: "有新的工单可以开始", url: "/workbench?card=start%3A1", tag: "start" });
  });

  it("does not send for a chain that waits, and sends when it becomes ready", () => {
    expect(noticeKey(start(3, false))).toBeUndefined();
    expect(arrivals(new Set(), [start(3, false)])).toEqual([]);
    expect(arrivals(new Set(["start:1:ready"]), [start(1, true)])).toEqual([]);
    expect(arrivals(new Set(["start:1:ready"]), [start(1, true), start(3, true)]).map((card) => card.key)).toEqual(["start:3"]);
  });
});

function hold(command: string): HoldCard {
  return {
    kind: "hold",
    key: "hold:c1",
    at: 1,
    command: {
      id: "c1",
      target: "studio",
      command,
      account: "novan-xu",
      cwd: null,
      state: "held",
      exitCode: null,
      signal: null,
      reason: null,
      createdAt: 1,
      startedAt: null,
      endedAt: null,
    },
    hold: {
      command: "c1",
      form: "repository-deletion",
      description: "删除仓库",
      evidence: "gh repo delete",
      fingerprint: "a".repeat(64),
      heldAt: 1,
      answer: null,
      answeredAt: null,
      answeredBy: null,
    },
    project: null,
  };
}

describe("notifying about a held command", () => {
  it("names where it runs and the command itself", () => {
    expect(payloadOf(hold("gh repo delete novan-xu/old --yes"))).toEqual({
      title: "等你",
      body: "studio 上有一条命令等你确认：\ngh repo delete novan-xu/old --yes",
      url: "/workbench?card=hold%3Ac1",
      tag: "hold:c1",
    });
  });

  it("clips a command too long for a push message, visibly, so that the message still goes", () => {
    const long = `${"x".repeat(2_000)}${"删".repeat(2_000)}TAIL`;
    const payload = payloadOf(hold(long));
    expect(fitsPush(payload)).toBe(true);
    expect(payload.body.endsWith("…")).toBe(true);
    expect(payload.body).not.toContain("TAIL");
    expect(payload.body.length).toBeGreaterThan(1_000);
    const device = generateVapidKeys();
    expect(() => encryptPayload(Buffer.from(JSON.stringify(payload)), device.publicKey, "AAAAAAAAAAAAAAAAAAAAAA")).not.toThrow();
  });

  it("keeps whole characters when it clips", () => {
    const payload = payloadOf(hold("😀".repeat(5_000)));
    expect(fitsPush(payload)).toBe(true);
    expect(payload.body).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
  });
});

describe("remembering which cards were notified", () => {
  const keys = generateVapidKeys();
  const clock = new TestClock();
  let directory: string;
  let database: HubDatabase;
  let device: PushDevice;
  let open: WaitingCard[];
  let changed: WaitingListener;
  let delivered: string[];

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "hub-notified-"));
    database = openDatabase({ dataDir: directory, clock });
    device = createPushDevice();
    open = [];
    changed = () => undefined;
    delivered = [];
  });

  afterEach(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const waiting: Waiting = {
    cards: () => open,
    subscribe: (listener) => {
      changed = listener;
      return () => undefined;
    },
    refresh: () => undefined,
    close: () => undefined,
  };

  const show = (...cards: WaitingCard[]) => {
    open = cards;
    changed(cards);
  };

  function serve(answers: readonly number[], wait?: () => Promise<void>) {
    let calls = 0;
    const service = createPushService({
      database, clock, settings: keys, waiting, ...(wait === undefined ? {} : { wait }),
      fetch: (_input, init) => {
        const status = answers[Math.min(calls, answers.length - 1)]!;
        calls += 1;
        if (status < 300) delivered.push((JSON.parse(receivePush(device, Buffer.from(init?.body as Uint8Array))) as { tag: string }).tag);
        return Promise.resolve(new Response(null, { status }));
      },
    });
    return { service, calls: () => calls };
  }

  const subscribe = (service: ReturnType<typeof createPushService>) => {
    expect(service.subscribe({ endpoint: "https://push.example.net/d1", keys: { p256dh: device.p256dh, auth: device.auth }, applicationServerKey: keys.publicKey }, "https://hub.example.com")).toBe("saved");
  };

  const now = () => Promise.resolve();

  it("delivers a card's push after the push service fails twice", async () => {
    const { service, calls } = serve([503, 503, 201], now);
    subscribe(service);
    show(hold("ls"));
    await service.idle();
    expect(calls()).toBe(3);
    expect(delivered).toEqual(["hold:c1"]);
    await service.close();
  });

  it("sends after a restart a push that had not gone out, and only once", async () => {
    const before = serve([503]);
    subscribe(before.service);
    show(hold("ls"));
    await before.service.close();
    expect(delivered).toEqual([]);

    const after = serve([201]);
    await after.service.idle();
    expect(delivered).toEqual(["hold:c1"]);
    await after.service.close();

    const again = serve([201]);
    await again.service.idle();
    expect(again.calls()).toBe(0);
    show();
    show(hold("ls"));
    await again.service.idle();
    expect(delivered).toEqual(["hold:c1", "hold:c1"]);
    await again.service.close();
  });

  it("treats the cards already open when it first records them as notified", async () => {
    open = [hold("ls")];
    const first = serve([201]);
    subscribe(first.service);
    await first.service.idle();
    await first.service.close();
    const second = serve([201]);
    await second.service.idle();
    expect(first.calls() + second.calls()).toBe(0);
    await second.service.close();
  });
});
