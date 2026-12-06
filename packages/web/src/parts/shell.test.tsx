import { pagePath } from "@super-agent2/protocol";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HubStatus, Shell, type ShellProps } from "./Shell.js";

const destinations = /<a class="(?:rail-button|phone-drawer-link)" href="[^"]*" aria-label="([^"]+)"( aria-current="page")?/g;

function render(overrides: Partial<ShellProps> = {}): string {
  const props: ShellProps = {
    route: { view: "code", conversation: "c1" },
    navigate: () => undefined,
    destinationOf: (view) => view === "code" || view === "daily" || view === "conversations" ? { view, conversation: view === "code" ? "c1" : null } : view === "tickets" ? { view } : view === "flows" ? { view } : { view },
    hrefOf: (view) => view === "code" ? pagePath({ view, conversation: "c1" }) : `/${view}`,
    fill: true,
    toast: null,
    waiting: 0,
    ...overrides,
  };
  return renderToString(<Shell {...props} />);
}

describe("Shell", () => {
  it("marks the preset when the conversation has focus", () => {
    const html = render({ route: { view: "code", conversation: null }, preset: "tickets" });
    const rail = html.slice(html.indexOf('class="side'), html.indexOf("</nav>"));
    const links = [...rail.matchAll(/<a class="rail-button"[^>]*aria-label="([^"]+)"[^>]*>/g)];
    const state = (label: string) => {
      const tag = links.find((match) => match[1] === label)?.[0] ?? "";
      return tag.includes('aria-current="page"') ? "current" : tag.includes("data-shown") ? "shown" : "plain";
    };
    expect(["工单", "代码", "流程", "日常", "待办"].map(state)).toEqual(["current", "plain", "plain", "plain", "plain"]);
  });

  it("offers the main destinations in the rail and phone drawer", () => {
    const desktop = render();
    expect([...desktop.matchAll(destinations)].map((match) => match[1])).toEqual(["工单", "待办", "流程", "设置"]);
    const html = render({ phone: true });
    const labels = [...html.matchAll(destinations)].map((match) => match[1]);
    expect(labels).toEqual(["对话", "工单", "待办", "流程", "其他", "远程控制", "设置"]);
    expect(html).not.toContain('class="tabbar"');
    expect(html).not.toContain('href="/schedules"');
    expect(html).toContain('href="/flows"');
    expect(html).toContain('href="/code/c1"');
    expect(html).toContain('href="/tickets"');
    expect(html).toContain('href="/more"');
  });

  it("places remote control immediately above Settings in the rail when peers exist", () => {
    const html = render({ hasPeers: true });
    const rail = html.match(/<nav class="side"[\s\S]*?<\/nav>/)?.[0] ?? "";
    const labels = [...rail.matchAll(/<a class="rail-button"[^>]*aria-label="([^\"]+)"/g)].map((match) => match[1]);
    expect(labels).toEqual(["工单", "待办", "流程", "远程控制", "设置"]);
    expect(rail.indexOf('aria-label="远程控制"')).toBeLessThan(rail.indexOf('aria-label="设置"'));
    const withoutPeers = render().match(/<div class="side-foot">([\s\S]*?)<\/div>/)?.[1] ?? "";
    expect(withoutPeers).not.toContain("远程控制");
  });

  it("puts the Super Agent mark above the icon destinations", () => {
    const html = render();
    expect(html).toMatch(/<div class="rail-brand"[^>]*><svg class="logo" width="20" height="20"/);
    expect(html).not.toContain("nav-label");
  });

  it("renders the brand colours with an accent dot", () => {
    const html = render();
    expect(html).toContain('rx="6" fill="#ffffff" stroke="#dddddd"');
    expect(html).toContain('r="3.3" fill="#1a1917"');
    expect(html).toContain('stroke="#1a1917" stroke-width="2"');
    expect(html).toContain('r="2.1" fill="var(--accent)"');
  });

  it("marks the current destination", () => {
    const current = [...render({ route: { view: "settings", section: "memory" } }).matchAll(destinations)].filter((match) => match[2] !== undefined).map((match) => match[1]);
    expect(current).toEqual(["设置"]);
    expect(render({ phone: true, route: { view: "settings", section: "memory" } })).toContain('aria-label="设置" aria-current="page"');
  });

  it("keeps the destination a ticket was opened from marked while the ticket is shown", () => {
    const marked = (overrides: Partial<ShellProps>) =>
      [...render({ route: { view: "ticket", ticket: 4 }, ...overrides }).matchAll(destinations)].filter((match) => match[2] !== undefined).map((match) => match[1]);
    for (const phone of [false, true]) {
      expect(marked({ phone })).toEqual(["工单"]);
      expect(marked({ phone, ticketFrom: "history" })).toEqual(["设置"]);
      expect(marked({ phone, ticketFrom: "flows" })).toEqual(["流程"]);
    }
    expect(render({ route: { view: "ticket", ticket: 4 }, ticketFrom: "history" })).toContain("<h1>设置</h1>");
  });

  it("exposes both connection states in the rail", () => {
    const status = (online: boolean, linked: boolean) => renderToString(<HubStatus rail
      status={online ? "open" : "closed"} linked={linked} model="claude-opus-5-5" />);
    expect(status(true, true)).toContain('title="hub 在线"');
    expect(status(true, true)).toContain('title="大脑 claude-opus-5-5"');
    expect(status(false, true)).toContain('title="hub 正在重新连接"');
    expect(status(false, true)).toContain('title="大脑 未连接"');
    expect(status(true, false)).toContain('title="大脑 未连接"');
    expect(render()).not.toContain("hub-card");
  });

  it("announces a failure", () => {
    expect(render({ toast: { message: "没连上 hub，请再试一次", tone: "error" } })).toContain('role="status"');
  });

  it("shows how many things wait on 工单 in the rail", () => {
    const html = render({ waiting: 3 });
    expect(html).toContain('<span class="rail-badge" aria-hidden="true">3</span>');
    expect(html.match(/rail-badge/g)).toHaveLength(1);
    expect(html).toContain('aria-label="工单 3"');
  });

  it("shows the pending Settings count on the rail and in the phone drawer", () => {
    const html = render({ waiting: 2, settingsCount: 4 });
    expect(html).toContain('<span class="rail-badge" aria-hidden="true">4</span>');
    const phone = render({ phone: true, waiting: 2, settingsCount: 4 });
    expect(phone).toContain('<span class="phone-drawer-badge" aria-hidden="true">4</span>');
    expect([...phone.matchAll(destinations)].map((match) => match[1])).toEqual(expect.arrayContaining(["设置 4", "其他 4"]));
    expect(html).toContain('aria-label="工单 2"');
    expect(html.match(/rail-badge/g)).toHaveLength(2);
  });

  it("does not offer History in either navigation area", () => {
    expect(render()).not.toContain('href="/history"');
  });

  it("shows no count when nothing waits", () => {
    const html = render({ waiting: 0, settingsCount: 0 });
    expect(html).not.toContain("rail-badge");
    expect(render({ phone: true })).not.toContain("phone-menu-dot");
  });
});
