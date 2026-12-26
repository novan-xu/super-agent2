import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "@super-agent2/catalog";
import { type ConversationEntry, type HoldEntry, topicWindowSize } from "@super-agent2/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Hub } from "./hub.js";
import { fingerprintOf } from "./lock.js";
import {
  assertion,
  keySet,
  signingKey,
  type SigningKey,
  staticKeySource,
  TestClock,
  testConfig,
} from "./testing/access.js";
import { fakeTarget, testCredentials, waitForState } from "./testing/commands.js";
import { startTestHub } from "./testing/http.js";

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub | undefined;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-held-card-"));
  clock = new TestClock();
  key = await signingKey("key-1");
});

afterEach(async () => {
  await hub?.close();
  hub = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

async function start(): Promise<Hub> {
  hub = await startTestHub({
    config: { ...testConfig(dataDir), projectFolders: ["/srv/projects"] },
    keySource: staticKeySource(keySet(key)),
    clock,
    targets: [fakeTarget("hub")],
    credentials: testCredentials,
  });
  return hub;
}

function holdCards(running: Hub, topic: string): HoldEntry[] {
  return running.conversations.entries(topic).filter((entry): entry is HoldEntry => entry.kind === "hold");
}

function notices(running: Hub, topic: string): string[] {
  return running.conversations.entries(topic).flatMap((entry: ConversationEntry) => (entry.kind === "notice" ? [entry.text] : []));
}

async function answer(running: Hub, verb: "release" | "refuse", id: string, fingerprint: string): Promise<Response> {
  const address: AddressInfo = running.address;
  return fetch(`http://127.0.0.1:${address.port}/api/commands/${id}/${verb}`, {
    method: "POST",
    headers: {
      origin: `http://127.0.0.1:${address.port}`,
      "content-type": "application/json",
      "Cf-Access-Jwt-Assertion": await assertion({ key, clock }),
    },
    body: JSON.stringify({ fingerprint }),
  });
}

async function holdFrom(running: Hub, topic: string, command = "gh repo delete novan-xu/old --yes") {
  const { id } = running.commands.start({ target: "hub", command, cwd: "/srv/projects/app" });
  running.conversations.recordCommand(id, topic);
  const held = await waitForState(running.commands, id, "held");
  return { id, fingerprint: fingerprintOf(held) };
}

describe("a held command's card in the issuing topic", () => {
  it("posts a card with where it runs, the command, the reason and the fingerprint", async () => {
    const running = await start();
    const topic = running.conversations.create("Cleanup").id;
    const { id, fingerprint } = await holdFrom(running, topic);
    const cards = holdCards(running, topic);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      command: id, fingerprint, target: "hub", cwd: "/srv/projects/app", text: "gh repo delete novan-xu/old --yes", cut: false, state: "waiting",
    });
    expect(cards[0]?.description).not.toBe("");
    expect(running.lock?.waiting().map((hold) => hold.command)).toEqual([id]);
  });

  it("cuts a long command visibly and never includes an environment", async () => {
    const running = await start();
    const topic = running.conversations.create("Cleanup").id;
    const long = `gh repo delete novan-xu/old --yes # ${"x".repeat(2000)}`;
    await holdFrom(running, topic, long);
    const card = holdCards(running, topic)[0];
    expect(card?.cut).toBe(true);
    expect(card?.text.endsWith("…")).toBe(true);
    expect([...card?.text ?? ""].length).toBeLessThan(long.length);
    expect(Object.keys(card ?? {})).not.toContain("env");
  });

  it("shows the card resolved after the owner confirms, and sends the outcome notice to the topic", async () => {
    const running = await start();
    const topic = running.conversations.create("Cleanup").id;
    const { id, fingerprint } = await holdFrom(running, topic);
    for (let index = 0; index < topicWindowSize; index += 1) running.conversations.send(topic, `Later ${index}`);
    expect(running.conversations.detail(topic)?.pending).toEqual(holdCards(running, topic));
    expect((await answer(running, "release", id, fingerprint)).status).toBe(202);
    expect(await running.commands.finished(id)).toMatchObject({ state: "exited" });
    expect(holdCards(running, topic)[0]?.state).toBe("released");
    expect(running.conversations.detail(topic)?.pending).toEqual([]);
    expect(notices(running, topic).some((notice) => notice.includes(text("command.state.exited")))).toBe(true);
    const system = running.conversations.list().find((conversation) => conversation.system === true);
    expect(system === undefined ? [] : notices(running, system.id)).toEqual([]);
  });

  it("shows the card declined after the owner refuses", async () => {
    const running = await start();
    const topic = running.conversations.create("Cleanup").id;
    const { id, fingerprint } = await holdFrom(running, topic);
    expect((await answer(running, "refuse", id, fingerprint)).status).toBe(202);
    await running.commands.finished(id);
    expect(holdCards(running, topic)[0]?.state).toBe("refused");
    expect(notices(running, topic).some((notice) => notice.includes(text("command.state.dropped")))).toBe(true);
  });

  it("shows the card as stopped when the brain stops the held command", async () => {
    const running = await start();
    const topic = running.conversations.create("Cleanup").id;
    const { id } = await holdFrom(running, topic);
    running.commands.stop(id);
    await running.commands.finished(id);
    expect(holdCards(running, topic)[0]?.state).toBe("withdrawn");
    expect(running.commands.get(id)?.state).not.toBe("exited");
  });

  it("posts no card for a command that did not come from a topic", async () => {
    const running = await start();
    const topic = running.conversations.create("Cleanup").id;
    const { id } = running.commands.start({ target: "hub", command: "docker volume rm superagent-data", cwd: "/srv/projects/app" });
    await waitForState(running.commands, id, "held");
    expect(holdCards(running, topic)).toEqual([]);
    const system = running.conversations.list().find((conversation) => conversation.system === true);
    expect(system === undefined ? [] : running.conversations.entries(system.id).filter((entry) => entry.kind === "hold")).toEqual([]);
  });

  it("does not release the command when the owner types a confirmation in the topic", async () => {
    const running = await start();
    const topic = running.conversations.create("Cleanup").id;
    const { id } = await holdFrom(running, topic);
    running.conversations.send(topic, "确认");
    expect(running.commands.get(id)?.state).toBe("held");
    expect(holdCards(running, topic)[0]?.state).toBe("waiting");
  });
});

describe("the project a waiting hold card carries", () => {
  const projectOf = (running: Hub, id: string) => {
    const card = running.waiting.cards().find((entry) => entry.key === `hold:${id}`);
    return card?.kind === "hold" ? card.project : undefined;
  };

  it("names the project of the conversation that requested the command", async () => {
    const running = await start();
    const topic = running.conversations.create("Cleanup", false, { kind: "repository", repository: "local:met" }).id;
    const { id } = await holdFrom(running, topic);
    expect(projectOf(running, id)).toBe("local:met");
  });

  it("has no project for a daily conversation", async () => {
    const running = await start();
    const topic = running.conversations.create("Cleanup").id;
    const { id } = await holdFrom(running, topic);
    expect(projectOf(running, id)).toBeNull();
  });

  it("follows a later reassignment of the conversation", async () => {
    const running = await start();
    const topic = running.conversations.create("Cleanup").id;
    const { id } = await holdFrom(running, topic);
    expect(projectOf(running, id)).toBeNull();
    running.database.connection.prepare("UPDATE conversations SET repository = ? WHERE id = ?").run("local:met", topic);
    running.conversations.announce(topic);
    expect(projectOf(running, id)).toBe("local:met");
  });
});
