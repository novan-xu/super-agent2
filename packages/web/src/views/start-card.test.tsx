import type { ProviderGap, StartCard as Card } from "@super-agent2/protocol";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { expect, it } from "vitest";
import { startCard, ticket } from "../live/fixtures.js";
import type { CardUse } from "../live/waiting.js";
import { StartCard } from "./StartCard.js";

const idleUse: CardUse = { step: "idle", verdict: null, failure: null };
const by = { machine: "default", engine: "default", model: "default", effort: "default" } as const;
const gap = (engine: ProviderGap["engine"], missing: ProviderGap["missing"]): ProviderGap => ({ engine, missing, machine: "pc", model: "m-1", effort: "high" });

function render(card: Card, use: CardUse = idleUse): string {
  return renderToString(<StartCard card={card} use={use} focused={false} start={() => undefined} choose={() => undefined} />);
}

function text(html: string): string {
  return html.replaceAll(/<[^>]+>/g, "|").replaceAll(/\|+/g, "|");
}

const pair = ticket(1, {
  title: { en: "Parse dates and times", zh: "解析日期和时间" },
  issues: [
    { repository: "novan-xu/super-agent-sandbox", number: 11, url: "u", title: { en: "Parse dates", zh: "解析日期" }, summary: { en: "a", zh: "甲" } },
    { repository: "novan-xu/super-agent-sandbox", number: 12, url: "u", title: { en: "Parse times", zh: "解析时间" }, summary: { en: "b", zh: "乙" } },
  ],
});

it("explains the provider a start fell through to", () => {
  const card = startCard(1, { choice: { by: { ...by, skipped: [gap("claude", "model")] } } });
  const html = renderToStaticMarkup(<StartCard card={card} use={idleUse} focused={false} start={() => undefined} choose={() => undefined} />);
  expect(html).toContain("Claude Code 在 pc 上不提供 m-1，改用 Codex");
});

it("lists what each provider lacks when none can run", () => {
  const card = startCard(1, { choice: { engine: "claude", missing: ["engine"], by: { ...by, skipped: [gap("claude", "signIn"), gap("codex", "effort"), gap("dsh", "reserved")] } } });
  const html = renderToStaticMarkup(<StartCard card={card} use={idleUse} focused={false} start={() => undefined} choose={() => undefined} />);
  expect(html).toContain("<li>Claude Code 在 pc 上未登录</li><li>Codex 在 pc 上不给 m-1 提供 high 推理强度</li><li>dsh 只在排在它前面的供应商都不可用时使用</li>");
  expect(html).not.toContain("改用");
});

it("shows a chain's issues in order by their Chinese titles, and no English", () => {
  const html = render(startCard(1, { ticket: pair }));
  expect(html.indexOf("解析日期")).toBeLessThan(html.indexOf("解析时间"));
  expect(html).toContain("#11");
  expect(html).toContain("#12");
  expect(html).not.toContain("Parse");
  expect(text(html)).toContain("|开始|");
});

it("shows a writing ticket's title and summary on its card, which has no repository and no issues", () => {
  const html = render(startCard(1, {
    ticket: {
      kind: "writing",
      repository: null,
      issues: [],
      title: { en: "Translate a notice", zh: "翻译一则通知" },
      summary: { en: "Translate the notice into English", zh: "把通知译成英文" },
    },
    choice: { engine: "antigravity", model: "gemini-3.8-flash", effort: "high" },
  }));
  expect(html).toContain('<span class="mono wb-ticket-code">AA</span>');
  expect(html).toContain('<!-- -->翻译一则通知</p>');
  expect(html).toContain('aria-label="翻译一则通知 AA"');
  expect(html).toContain("把通知译成英文");
  expect(html).toContain("写作");
  expect(html).not.toContain("badge-mono");
  expect(html).toContain("Antigravity");
  expect(text(html)).toContain("|开始|");
});

it("shows a chain's difficulty, platform and reason in Chinese, with its machine, provider, model and effort to change, in that order", () => {
  const html = render(startCard(1, { ticket: { difficulty: "complex", platform: "windows", difficultyReason: { en: "Across modules", zh: "跨模块的改动" } } }));
  expect(html).toContain("复杂");
  expect(html).toContain("Windows");
  expect(html).toContain("跨模块的改动");
  expect(html).not.toContain("Across modules");
  expect(text(html)).toContain("|机器|");
  expect(html).toContain('<option value="pc" selected="">pc</option>');
  expect(html).toContain('<option value="codex" selected="">Codex</option>');
  expect(html).toContain('<option value="gpt-6.1-sol" selected="">gpt-6.1-sol</option>');
  expect(html).toContain('<option value="gpt-6-luna">gpt-6-luna</option>');
  expect(html).toContain('<option value="high" selected="">high</option>');
  expect([...html.matchAll(/<label for="choice-1-[a-z]+">([^<]+)<\/label>/g)].map((match) => match[1])).toEqual(["机器", "供应商", "模型", "推理强度"]);
});

it("shows the brain's machine reason only while its choice applies", () => {
  const ticket = { brainMachine: { name: "pc", constraint: "hard" as const, reason: { en: "USB phone", zh: "手机连在这台电脑上" } } };
  const card = (machine: "owner" | "brain") => render(startCard(1, { ticket, choice: { by: { machine, engine: "default", model: "default", effort: "default" } } }));
  expect(card("brain")).toContain("大脑选择 · 手机连在这台电脑上");
  expect(card("owner")).toContain("你选择的机器");
  expect(card("owner")).not.toContain("手机连在这台电脑上");
});

it("marks each field the owner set, on its own", () => {
  const html = render(startCard(1, { choice: { by: { machine: "default", engine: "default", model: "default", effort: "owner" } } }));
  expect(html).toContain('<select data-size="sm" class="ui-native-select start-owned" id="choice-1-effort"');
  expect(html).toContain('<select data-size="sm" class="ui-native-select" id="choice-1-model"');
});

it("allows USB work to queue and explains a missing phone on the start card", () => {
  const ticket = { phone: true as const };
  const html = render(startCard(1, { ticket, choice: { machine: null, missing: ["machine"] } }));
  expect(html).toContain("还没有机器通过数据线连接手机");
  expect(text(html)).toContain("|开始|");
  expect(render(startCard(1, { ticket, choice: { machine: "mini" } }))).toContain("手机未通过数据线连接到 mini");
});

it("says what is missing and offers no 开始 until the choice is complete", () => {
  const html = render(startCard(1, { choice: { machine: null, missing: ["machine"] } }));
  expect(html).toContain("没有在线的机器适合它");
  expect(text(html)).not.toContain("|开始|");
});

it("marks a repair ticket's card with the reason the brain gave for the choice", () => {
  const repair = { repairs: 5, difficultyReason: { en: "A stronger model", zh: "换个更强的模型做一直失败的那一步" } };
  const card = render(startCard(2, { ticket: repair }));
  expect(text(card)).toContain("|补救|");
  expect(card).toContain("换个更强的模型做一直失败的那一步");
  expect(text(render(startCard(1)))).not.toContain("补救");
});

it("offers 开始 only when the chain can be started", () => {
  expect(text(render(startCard(5, { before: [{ id: 3, zh: "已经在做", state: "working" }] })))).toContain("|开始|");
  expect(text(render(startCard(2, { before: [{ id: 1, zh: "加接口" }], startable: false })))).not.toContain("|开始|");
});

it("disables 开始 while the start is on its way and tells why it failed", () => {
  expect(render(startCard(1), { step: "sending", verdict: null, failure: null })).toContain("is-busy");
  expect(render(startCard(1), { step: "idle", verdict: null, failure: "conflict" })).toContain("这一项已经处理过或已有变化，请刷新后再看");
});
