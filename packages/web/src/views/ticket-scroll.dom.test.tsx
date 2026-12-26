import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DetailState, openDetail, receiveDetail, receiveDetailWork, receiveWorkPage } from "../live/detail.js";
import { adoptionCard, approvalCard, ticket, workEvent, workStatus } from "../live/fixtures.js";
import { TicketView, type TicketActions, type TicketOrigin } from "./TicketView.js";

const actions: TicketActions = {
  stop: async () => true, reassign: async () => true, message: async () => true,
  review: async () => true, decideAdoption: async () => true, reassignOptions: () => Promise.resolve(undefined), retry: () => undefined,
  loadOlder: () => { loads += 1; },
};
let loads: number;
let host: HTMLDivElement;
let scroller: HTMLDivElement;
let root: Root;
let height: number;
let position: number;
let resize: () => void;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  host = document.createElement("div");
  scroller = document.createElement("div");
  scroller.id = "main";
  document.body.append(scroller);
  scroller.append(host);
  height = 1000;
  position = 0;
  loads = 0;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => height }, clientHeight: { get: () => 200 },
    scrollTop: { get: () => position, set: (value: number) => { position = Math.max(0, Math.min(value, height - 200)); } },
  });
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  scroller.remove();
  vi.unstubAllGlobals();
});

function detail(id: number, seq = 1) {
  const value = ticket(id);
  return receiveDetailWork(receiveDetail(openDetail(id), { ticket: value, moves: [], attempts: [], rounds: [], switches: [] }), [workEvent(seq, { kind: "text", block: "a", delta: "Latest" })]);
}

async function render(origin: TicketOrigin, id = 1, seq = 1) {
  scroller.className = "main";
  await act(async () => root.render(<TicketView detail={detail(id, seq)} known={new Map()} actions={actions} origin={origin} backHref="/" back={() => undefined} ticketHref={() => "/"} openTicket={() => undefined} now={0} />));
}

for (const origin of ["history", "tickets"] as const) {
  describe(`ticket scrolling from ${origin}`, () => {
    it("opens at the latest entry, follows growth, and lets the owner jump between ends", async () => {
      await render(origin);
      const top = host.querySelector<HTMLButtonElement>('.detail-side .ticket-jump [title="回到顶部"]')!;
      const bottom = host.querySelector<HTMLButtonElement>('.detail-side .ticket-jump [title="回到底部"]')!;
      expect(position).toBe(800);
      expect(top.textContent).toBe("顶部");
      expect(bottom.textContent).toBe("最新");
      expect(top.disabled).toBe(false);
      expect(bottom.disabled).toBe(true);
      await act(async () => { height = 1200; resize(); });
      expect(position).toBe(1000);
      await act(async () => top.click());
      expect(position).toBe(0);
      expect(top.disabled).toBe(true);
      expect(bottom.disabled).toBe(false);
      await act(async () => { height = 1400; resize(); });
      await render(origin, 1, 2);
      expect(position).toBe(0);
      await act(async () => bottom.click());
      expect(position).toBe(1200);
      await act(async () => { position = 400; scroller.dispatchEvent(new Event("scroll")); height = 1600; resize(); });
      expect(position).toBe(400);
      await act(async () => bottom.click());
      await act(async () => { height = 1800; resize(); });
      expect(position).toBe(1600);
      await render(origin, 2);
      expect(position).toBe(1600);
    });
    it("keeps following when a short ticket grows", async () => {
      height = 150;
      await render(origin);
      expect(host.querySelector(".ticket-jump")).toBeNull();
      await act(async () => { height = 700; resize(); });
      expect(position).toBe(500);
      expect(host.querySelector(".ticket-jump")).not.toBeNull();
    });
  });
}

it("names a waiting approval and leads to it", async () => {
  const openApproval = vi.fn();
  const waiting = approvalCard(1).ticket;
  const detail = receiveDetail(openDetail(1), { ticket: waiting, moves: [], attempts: [], rounds: [], switches: [] });
  await act(async () => root.render(<TicketView detail={detail} known={new Map()} actions={actions} origin="tickets" backHref="/tickets"
    back={() => undefined} ticketHref={(id) => `/tickets/${id}`} openTicket={() => undefined} openApproval={openApproval} now={20_000} />));
  expect(host.querySelector(".meta-row .status")?.textContent).toBe("等你审批");
  await act(async () => host.querySelector<HTMLButtonElement>(".panel-approval")!.click());
  expect(openApproval).toHaveBeenCalledExactlyOnceWith(approvalCard(1).key);
});

it("leads to the current adoption plan and closes superseded plans", async () => {
  const { ticket, request } = adoptionCard(1);
  if (request.type !== "adoption") throw new Error("Expected an adoption");
  const plan = {
    summary: request.summary, workstreams: [{ id: "beds", name: "Beds", path: "01_Beds" }],
    moves: [], replaced: [], deletions: [], documents: [], sources: [], absolutePaths: [],
  };
  const detail = receiveDetailWork(receiveDetail(openDetail(1), { ticket, moves: [], attempts: [ticket.work!], rounds: [], switches: [] }),
    [adoptionCard(2).request.id, request.id].map((id, index) => workEvent(index + 1, { kind: "adoption.plan", id, project: request.project, counts: request.counts, plan })));
  await act(async () => root.render(<TicketView detail={detail} known={new Map()} actions={actions} origin="tickets" backHref="/tickets"
    back={() => undefined} ticketHref={(id) => `/tickets/${id}`} openTicket={() => undefined} now={20_000} />));
  const plans = host.querySelectorAll<HTMLElement>(".adoption-card");
  expect([...plans].map((item) => item.dataset["state"])).toEqual(["closed", "pending"]);
  const scroll = vi.spyOn(plans[1]!, "scrollIntoView");
  await act(async () => host.querySelector<HTMLButtonElement>(".panel-approval")!.click());
  expect(scroll).toHaveBeenCalledOnce();
});

describe("a long log read page by page", () => {
  const texts = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => workEvent(from + index, { kind: "text", block: `b${from + index}`, delta: `Line ${from + index}` }));
  const base = receiveDetail(openDetail(1), { ticket: ticket(1, { state: "working" }), moves: [], attempts: [workStatus()], rounds: [], switches: [] });
  const latest = receiveWorkPage(base, { events: texts(50, 59), before: 50 });
  let tops: (element: Element) => number;
  let tall: number;

  beforeEach(() => {
    tops = () => 0;
    tall = 40;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => tall);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const top = this === scroller ? 0 : tops(this);
      return new DOMRect(0, top, 100, this === scroller ? 200 : 40);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function show(detail: DetailState) {
    await act(async () => root.render(<TicketView detail={detail} known={new Map()} actions={actions} origin="tickets" backHref="/" back={() => undefined} ticketHref={() => "/"} openTicket={() => undefined} now={0} />));
  }

  async function scrollTo(top: number) {
    await act(async () => { position = top; scroller.dispatchEvent(new Event("scroll")); });
  }

  const marker = () => host.querySelector<HTMLButtonElement>(".work-older");
  const lines = () => [...host.querySelectorAll(".work-item")];

  it("loads the page before when the owner scrolls up to it, and keeps the place being read", async () => {
    tops = (element) => element === marker() ? -5000 : 0;
    await show(latest);
    expect(position).toBe(800);
    expect(loads).toBe(0);
    await scrollTo(500);
    expect(loads).toBe(0);
    tops = (element) => element === marker() ? -130 : 30 + lines().indexOf(element) * 40;
    await scrollTo(520);
    expect(loads).toBe(0);
    await scrollTo(400);
    expect(loads).toBe(1);
    await show({ ...latest, paging: "loading" });
    expect(marker()?.getAttribute("aria-busy")).toBe("true");
    await scrollTo(390);
    expect(loads).toBe(1);
    const reading = lines()[0]!;
    height = 1400;
    await show(receiveWorkPage({ ...latest, paging: "loading" }, { events: texts(40, 49), before: 40 }));
    expect(lines()[10]).toBe(reading);
    expect(lines()).toHaveLength(20);
    expect(position).toBe(790);
  });

  it("stays at the top when the owner jumped there, and takes the first page away with its marker", async () => {
    tops = (element) => element === marker() ? -5000 : 0;
    await show(latest);
    await act(async () => host.querySelector<HTMLButtonElement>('[title="回到顶部"]')!.click());
    tops = (element) => element === marker() ? 100 : 150 + lines().indexOf(element) * 40;
    await act(async () => scroller.dispatchEvent(new Event("scroll")));
    expect(loads).toBe(0);
    await act(async () => marker()!.click());
    expect(loads).toBe(1);
    await show(receiveWorkPage(latest, { events: texts(1, 49), before: null }));
    expect(position).toBe(0);
    expect(marker()).toBeNull();
    expect(lines().map((line) => line.textContent)).toEqual(texts(1, 59).map((_, index) => `Line ${index + 1}`));
  });

  it("fills a view its latest page leaves empty, a bounded number of times", async () => {
    tops = () => 50;
    await show(latest);
    expect(loads).toBe(1);
    let detail = latest;
    for (let before = 49; before > 30; before -= 1) {
      detail = receiveWorkPage(detail, { events: [workEvent(before, { kind: "tool.finished", call: `c${before}`, output: null, ok: true })], before });
      await show(detail);
    }
    expect(loads).toBe(5);
  });

  it("offers another try when the progress could not be loaded", async () => {
    await show({ ...base, paging: "failed" });
    expect(marker()?.textContent).toBe("进度没能加载，重试");
    expect(loads).toBe(0);
    await act(async () => marker()!.click());
    expect(loads).toBe(1);
  });

  it("lets the browser skip items that are off screen at the height they were drawn", async () => {
    tops = (element) => element === marker() ? -5000 : 0;
    tall = 0;
    await show(latest);
    expect(host.querySelectorAll(".work-item[data-sized]")).toHaveLength(0);
    tall = 72;
    const styleOf = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => element.classList.contains("work-item") ? { ...styleOf(element), height: "71.8px" } : styleOf(element));
    await act(async () => resize());
    expect(host.querySelectorAll(".work-item[data-sized]")).toHaveLength(10);
    expect(lines().every((line) => (line as HTMLElement).style.getPropertyValue("contain-intrinsic-block-size") === `auto ${71.8 + 1 / 128}px`)).toBe(true);
    const sheet = readFileSync(join(import.meta.dirname, "../styles/views/ticket.css"), "utf8");
    expect(sheet).toContain(".work-item[data-sized] { content-visibility: auto;");
  });
});
