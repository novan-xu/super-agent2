import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Hub } from "./hub.js";
import { keySet, signingKey, type SigningKey, staticKeySource, TestClock, testConfig } from "./testing/access.js";
import { attachBrain, requestBrainTool, startToolTurn } from "./testing/brain-tools.js";
import { fakeTarget, testCredentials } from "./testing/commands.js";
import { fakeForge, fakeGitHubBase } from "./testing/forge.js";
import { startTestHub } from "./testing/http.js";

const before = "nuofan-island/IEF_appstore";
const after = "Island-Exterior-Fabricators/IEF_appstore";

let dataDir: string;
let clock: TestClock;
let key: SigningKey;
let hub: Hub | undefined;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "hub-repository-moves-"));
  clock = new TestClock();
  key = await signingKey("key-1");
});

afterEach(async () => {
  await hub?.close();
  hub = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

async function start(forgeFetch?: typeof fetch): Promise<Hub> {
  hub = await startTestHub({
    config: testConfig(dataDir),
    keySource: staticKeySource(keySet(key)),
    clock,
    targets: [fakeTarget("hub")],
    credentials: testCredentials,
    ...(forgeFetch === undefined ? {} : { forgeFetch, gitHubBase: fakeGitHubBase }),
  });
  return hub;
}

async function until(condition: () => boolean): Promise<void> {
  for (let tries = 0; !condition(); tries += 1) {
    if (tries > 200) throw new Error("The condition did not hold in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function systemNotices(running: Hub): string[] {
  return running.database.connection.prepare(`
    SELECT e.body FROM conversation_entries e JOIN conversations c ON c.id = e.conversation_id
    WHERE c.system = 1 AND e.kind = 'notice' ORDER BY e.seq
  `).all().map((row) => String(row.body));
}

it("follows a repository transferred while the hub was down, reports it once in the System topic and resolves the old name in brain tools", async () => {
  const first = await start();
  const title = { en: "Fix the store", zh: "修商店" };
  const ticket = first.tickets.open({
    repository: before, kind: "fix", title, summary: title,
    issues: [{ repository: before, number: 49, url: `https://github.com/${before}/issues/49`, title, summary: title }],
  });
  first.repositories.setPinned(before, true);
  await first.close();
  hub = undefined;

  const forge = fakeForge();
  forge.repository(before);
  forge.transfer(before, after);
  const running = await start(forge.fetch);
  await until(() => systemNotices(running).length > 0);

  expect(systemNotices(running)).toEqual([expect.stringContaining(`${before} now answers as ${after}`)]);
  expect(running.tickets.get(ticket.id)?.repository).toBe(after);
  expect(running.conversations.get(ticket.conversation!)?.repository).toBe(after);
  expect(running.repositories.list()).toEqual([expect.objectContaining({ repository: after, pinned: true })]);
  expect(running.repositories.conversationNames()).toEqual([after]);

  const brain = attachBrain(running);
  const topic = running.conversations.create().id;
  const scope = startToolTurn(brain, topic);
  expect(await requestBrainTool(running, "set_topic_repository", { repository: before }, scope)).toMatchObject({ isError: false });
  expect(running.conversations.get(topic)?.repository).toBe(after);
  expect(running.repositories.list().map((row) => row.repository)).toEqual([after]);
});
