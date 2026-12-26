import type { ConversationEntry, Turn } from "@super-agent2/protocol";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyConversation } from "../live/conversation.js";
import { sizeOf } from "../live/size.js";
import { streamItems } from "../live/stream.js";
import { StreamEntry } from "./Entries.js";

const id = "c1";
const at = new Date(2026, 10, 17, 9, 30).getTime();

const delivery: ConversationEntry = {
  id: "d1",
  conversation: id,
  seq: 2,
  at,
  kind: "delivery",
  turn: null,
  ticket: 4,
  title: { en: "Translate a notice", zh: "翻译一则通知" },
  text: "Hello, <b>world</b>.\n\nSecond paragraph.",
  report: { en: "Translated it", zh: "翻译好了" },
  files: [
    { name: "译文 1.pdf", size: 4_300_000 },
    { name: "notes.txt", size: 12 },
  ],
};

it("labels an inbox message with its source and treats its text as plain text", () => {
  const entry: ConversationEntry = { id: "inbox", conversation: id, seq: 1, at, kind: "notice", turn: null, source: "shortcut", text: "<b>Hello</b>" };
  const html = renderToString(<StreamEntry item={{ kind: "entry", key: entry.id, entry, lead: false, live: false }} thisYear={2026} />);
  expect(html).toContain("source-line");
  expect(html).toContain("shortcut");
  expect(html).toContain("&lt;b&gt;Hello&lt;/b&gt;");
  expect(html).not.toContain("<b>Hello</b>");
});

it("links both topics of a merge notice by their titles", () => {
  const entry: ConversationEntry = { id: "merge", conversation: id, seq: 1, at, kind: "notice", turn: null, text: "话题「石材」已合并到「门厅」",
    merged: { source: { topic: "stone", title: "石材" }, destination: { topic: "lobby", title: "门厅", repository: "owner/store" } } };
  const html = renderToString(<StreamEntry item={{ kind: "entry", key: entry.id, entry, lead: false, live: false }} thisYear={2026} />);
  expect(html).toContain('<a href="/daily/stone">石材</a>');
  expect(html).toContain('<a href="/code/lobby?repository=owner%2Fstore">门厅</a>');
});

it.each([
  ["Machine disconnected", "机器断开了连接，这一轮被中断"],
  ["Machine revoked", "机器已被移除，这一轮被中断"],
  ["Hub restarted", "hub 重启了，这一轮被中断"],
  ["Interrupted", "你中断了这一轮"],
  ["spawn codex ENOENT", "spawn codex ENOENT"],
])("shows why a turn ended: %s", (reason, shown) => {
  const turn: Turn = { id: "t1", conversation: id, provider: "gpt", model: "test", state: "interrupted", reason, startedAt: at, endedAt: at };
  const html = renderToString(<StreamEntry item={{ kind: "ended", key: turn.id, turn }} thisYear={2026} />);
  expect(html).toContain(`<span class="sysline-reason">${shown}</span>`);
});

describe("a delivery in the conversation", () => {
  it("links a cross-project move notice to the destination topic in its repository", () => {
    const entry = { id: "move", conversation: id, seq: 1, at, kind: "notice" as const, turn: null,
      text: "Moved to Store", destination: "store-topic", destinationRepository: "owner/store" };
    const html = renderToString(<StreamEntry item={{ kind: "entry", key: entry.id, entry, lead: false, live: false }} thisYear={2026} />);
    expect(html).toContain('href="/code/store-topic?repository=owner%2Fstore"');
  });

  it("links a daily task to its start card and a source notice to its daily topic", () => {
    const notice = { id: "n1", conversation: id, seq: 1, at, kind: "notice" as const, turn: null, text: "等待开始：翻译", ticket: 4, start: true as const };
    const card = renderToString(<StreamEntry item={{ kind: "entry", key: "n1", entry: notice, lead: false, live: false }} thisYear={2026} />);
    expect(card).toContain('href="/tickets?card=start%3A4"');
    expect(card).toContain('href="/tickets/4"');
    const moved = renderToString(<StreamEntry item={{ kind: "entry", key: "n2", entry: { id: "n2", conversation: id, seq: 2, at, kind: "notice", turn: null, text: "已在日常继续", destination: "daily" }, lead: false, live: false }} thisYear={2026} />);
    expect(moved).toContain('href="/daily/daily"');
  });

  it("shows the text as written, the Chinese title, and each file as a download of its own ticket", () => {
    const items = streamItems(
      { ...emptyConversation(id), entries: [{ id: "o1", conversation: id, seq: 1, at, kind: "owner", text: "翻译一下", attachments: [], taken: true }, delivery] },
      at,
    );
    const item = items.find((entry) => entry.kind === "entry" && entry.entry.kind === "delivery");
    expect(item).toMatchObject({ kind: "entry", lead: false, live: false });
    if (item === undefined) {
      throw new Error("no delivery item");
    }
    const html = renderToString(<StreamEntry item={item} thisYear={2026} />);
    expect(html).toContain("翻译一则通知");
    expect(html.replaceAll("<!-- -->", "")).toContain("Hello, &lt;b&gt;world&lt;/b&gt;.");
    expect(html).not.toContain("<b>world</b>");
    expect(html).toContain('class="msg-text delivery-text"');
    expect(html).not.toContain("翻译好了");
    expect(html).toContain('href="/api/tickets/4/files/%E8%AF%91%E6%96%87%201.pdf"');
    expect(html).toContain('download="译文 1.pdf"');
    expect(html).toContain("4.1 MB");
    expect(html).toContain('href="/api/tickets/4/files/notes.txt"');
  });

  it("shows a light result in Chinese in a brain bubble with its log, quote action and files", () => {
    const html = renderToString(<StreamEntry item={{ kind: "entry", key: "light", entry: { ...delivery, light: true, textZh: "这是一则翻译后的通知。" }, lead: false, live: false }} thisYear={2026} quote={() => undefined} />);
    expect(html).toContain('class="msg msg--brain chat-message"');
    expect(html).toMatch(/class="chat-message-row"><div class="chat-actions">.*?<\/div><div class="msg-text"><p>这是一则翻译后的通知。<\/p>/s);
    expect(html).not.toContain("Second paragraph.");
    expect(html).toContain('aria-label="引用回复"');
    expect(html).toContain('href="/tickets/4" aria-label="查看运行日志"');
    expect(html).toContain('download="译文 1.pdf"');
    expect(html).not.toContain("workbench");
    expect(html).not.toContain("工单");
  });

  it("keeps showing an older light result with only the English body", () => {
    const html = renderToString(<StreamEntry item={{ kind: "entry", key: "legacy-light", entry: { ...delivery, light: true }, lead: false, live: false }} thisYear={2026} />);
    expect(html).toContain("Second paragraph.");
  });

  it("shows only the files when there is no text", () => {
    const html = renderToString(
      <StreamEntry item={{ kind: "entry", key: "d2", entry: { ...delivery, text: null, files: [{ name: "a.docx", size: 2048 }] }, lead: false, live: false }} thisYear={2026} />,
    );
    expect(html).not.toContain("delivery-text");
    expect(html).toContain("翻译好了");
    expect(html).toContain("2 KB");
  });

  it("reads a deployment's report in the conversation, with no text and no files", () => {
    const deployed = { ...delivery, title: { en: "Deploy the app", zh: "部署应用" }, text: null, files: [], report: { en: "Deployed abc1234", zh: "部署好了 abc1234，健康检查通过" } };
    const html = renderToString(<StreamEntry item={{ kind: "entry", key: "d3", entry: deployed, lead: false, live: false }} thisYear={2026} />);
    expect(html).toContain("部署应用");
    expect(html).toContain("部署好了 abc1234，健康检查通过");
    expect(html).not.toContain("msg-files");
  });

  it("renders a report as Markdown and preserves its single line breaks", () => {
    const report = "# Results\n\nFirst line\nSecond line with **findings**.\n\n- Review\n\n| Item | State |\n| -- | -- |\n| Review | Done |";
    const entry = { ...delivery, text: null, report: { en: report, zh: report } };
    const html = renderToString(<StreamEntry item={{ kind: "entry", key: "report", entry, lead: false, live: false }} thisYear={2026} />);
    expect(html).toContain("<h1>Results</h1>");
    expect(html.replaceAll("<!-- -->", "")).toContain("First line<br/>\nSecond line with <strong>findings</strong>");
    expect(html).toContain("<li>Review</li>");
    expect(html).toContain("<table>");
  });

  it("writes sizes in the nearest unit", () => {
    expect([0, 12, 1024, 1536, 10_240, 4_300_000, 3_221_225_472].map(sizeOf)).toEqual(["0 B", "12 B", "1 KB", "1.5 KB", "10 KB", "4.1 MB", "3 GB"]);
  });
});

describe("the owner's attachments in the conversation", () => {
  it("show an image as a picture and any other file by name and size, each a download, with no empty text", () => {
    const photo = { id: "a".repeat(32), name: "照片.jpg", size: 2_000_000, mediaType: "image/jpeg" };
    const sheet = { id: "b".repeat(32), name: "budget.xlsx", size: 2_048, mediaType: "application/vnd.ms-excel" };
    const items = streamItems({ ...emptyConversation(id), entries: [{ id: "o1", conversation: id, seq: 1, at, kind: "owner", text: "", attachments: [photo, sheet], taken: true }] }, at);
    const html = items.map((item) => renderToString(<StreamEntry item={item} thisYear={2026} />)).join("");
    expect(html).toContain(`<img src="/api/attachments/${photo.id}" alt="照片.jpg"`);
    expect(html).toContain(`href="/api/attachments/${sheet.id}" download="budget.xlsx"`);
    expect(html).toContain(sizeOf(2_048));
    expect(html).not.toContain("msg-text");
  });
});

it("renders the owner's lists and plain line breaks with the same Markdown safety rules", () => {
  const entry = { id: "owner", conversation: id, seq: 1, at, kind: "owner" as const, attachments: [], taken: true,
    text: "First line\nSecond line\n\n- Bullet\n\n1. Numbered\n\n<script>text</script>\n\n[bad](javascript:alert(1))" };
  const html = renderToString(<StreamEntry item={{ kind: "entry", key: entry.id, entry, lead: false, live: false }} thisYear={2026} />);
  expect(html.replaceAll("<!-- -->", "")).toContain("First line<br/>\nSecond line");
  expect(html).toMatch(/<ul>\s*<li>Bullet<\/li>/);
  expect(html).toMatch(/<ol>\s*<li>Numbered<\/li>/);
  expect(html).toContain("&lt;script&gt;text&lt;/script&gt;");
  expect(html).not.toContain("javascript:");
});

describe("the brain status", () => {
  it("shows thinking or the current tool and its summary in a live region", () => {
    const thinking = renderToString(<StreamEntry item={{ kind: "status", key: "status", tool: null }} thisYear={2026} />);
    expect(thinking).toContain('class="brain-status" aria-live="polite"');
    expect(thinking).toContain("大脑正在思考");
    const tool = { id: "k1", conversation: id, seq: 1, at, kind: "tool" as const, turn: "t1", name: "mcp__hub__run_command", input: JSON.stringify({ command: "gh repo view\nignored" }), output: "", state: "running" as const };
    const calling = renderToString(<StreamEntry item={{ kind: "status", key: "status", tool }} thisYear={2026} />);
    expect(calling).toContain("正在调用 run_command：gh repo view");
    expect(calling).not.toContain("ignored");
    const noSummary = renderToString(<StreamEntry item={{ kind: "status", key: "status", tool: { ...tool, input: "" } }} thisYear={2026} />);
    expect(noSummary).toContain("正在调用 run_command</span>");
  });
});

it("links a new model notice to model settings", () => {
  const entry: ConversationEntry = { id: "n1", conversation: id, seq: 1, at, kind: "notice", turn: null, text: "新模型：codex（new）" };
  const html = renderToString(<StreamEntry item={{ kind: "entry", key: "n1", entry, lead: false, live: false }} thisYear={2026} />);
  expect(html).toContain('href="/settings/models"');
});
