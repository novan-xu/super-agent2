import type { HoldCard as HoldCardData, WaitingCard } from "@super-agent2/protocol";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { holdCard } from "../live/fixtures.js";
import type { CardUse } from "../live/waiting.js";
import { HoldCard } from "./HoldCard.js";

const idle: CardUse = { step: "idle", verdict: null, failure: null };

function render(card: WaitingCard, use: CardUse = idle, focused = false): string {
  return renderToString(<HoldCard card={card as HoldCardData} use={use} focused={focused} answer={() => undefined} />);
}

function text(html: string): string {
  return html.replaceAll(/<[^>]+>/g, "|").replaceAll(/\|+/g, "|");
}

describe("a held command's card", () => {
  it("shows exactly what will run, where, as whom and why it was held", () => {
    const html = render(holdCard("a1", { command: "gh repo delete novan-xu/old --yes", cwd: "/srv/projects/app" }));
    expect(html).toContain("gh repo delete novan-xu/old --yes");
    expect(html).toContain("/srv/projects/app");
    expect(html).toContain(">studio<");
    expect(html).toContain(">novan-xu<");
    expect(html).toContain("删除仓库");
  });

  it("shows a long command whole", () => {
    const command = `echo ${"x".repeat(5000)}; rm -rf /tmp/${"y".repeat(500)}`;
    const html = render(holdCard("a1", { command }));
    expect(html.includes(command)).toBe(true);
  });

  it("shows a command's special characters as text, not as markup", () => {
    const html = render(holdCard("a1", { command: "echo '<img src=x onerror=alert(1)>' && cat <<EOF" }));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("makes what cannot be seen in a command visible", () => {
    const html = render(holdCard("a1", { command: "rm‮ -rf x" }));
    expect(html).toContain("U+202E");
    expect(html).not.toContain("‮");
  });

  it("leaves out the folder when there is none", () => {
    expect(render(holdCard("a1", { cwd: null }))).not.toContain("raw-folder");
  });

  it("offers 确认 and 拒绝 on a card, each answering with one press", () => {
    const html = render(holdCard("a1"));
    const order = [...html.matchAll(/<button class="ui-button[^"]*"[^>]*>(?:<svg[^>]*>.*?<\/svg>)?([^<]+)</g)].map((match) => match[1]);
    expect(order).toEqual(["确认", "拒绝"]);
    expect(text(html)).not.toContain("取消");
  });

  it("disables both buttons while the answer is on its way", () => {
    const html = render(holdCard("a1"), { step: "sending", verdict: "release", failure: null });
    expect(html.match(/<button class="ui-button[^"]*"[^>]*disabled=""/g)).toHaveLength(2);
    expect(html).toContain("is-busy");
  });

  it("tells why an answer did not go through", () => {
    expect(render(holdCard("a1"), { step: "idle", verdict: null, failure: "conflict" })).toContain("这一项已经处理过或已有变化，请刷新后再看");
  });

  it("marks the card a notification opened", () => {
    expect(render(holdCard("a1"), idle, true)).toMatch(/wcard--focus" id="card-hold:a1"/);
    expect(render(holdCard("a1"))).not.toContain("wcard--focus");
  });
});
