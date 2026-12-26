import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { holdCard, startCard, ticket, workStatus } from "../live/fixtures.js";
import { initialWaiting } from "../live/waiting.js";
import { TestBoard, type BoardProps } from "./canvas-workbench.fixture.js";

const noop = () => undefined;
const waits = (id: number) => [{ ticket: id, deployment: false, waived: false }];
const first = ticket(1, { repository: "org/one", state: "working", work: workStatus() });
const second = ticket(2, { repository: "org/one", waits: waits(1), waitsFor: [1] });
const third = ticket(3, { repository: null, kind: "writing", form: "task", issues: [] });
const start = startCard(2, { ticket: second, before: [{ id: 1, zh: "工作 1", state: "working" }] });
const props: BoardProps = {
  now: Date.UTC(2026, 11, 25),
  tickets: [first, second, third], waiting: { ...initialWaiting, known: true, cards: [start] },
  actions: { stop: async () => true, answer: noop, start: noop, choose: noop, answerStuck: noop, answerApproval: noop }, repository: undefined,
  openTicket: noop, ticketHref: (id) => `/tickets/${id}`,
  focus: null, focused: noop, rearrange: async () => true, rearranging: false,
};

describe("workbench canvas", () => {
  it("shows the offline machine on a queued canvas card", () => {
    const queued = { ...first, work: workStatus({ state: "queued", machine: "mini", reason: "Waiting for mini, offline since 2026-12-25T00:00:00.000Z." }) };
    const html = renderToStaticMarkup(<TestBoard {...props} tickets={[queued]} />);
    expect(html).toContain("\u7b49 mini \u4e0a\u7ebf");
    expect(html).not.toContain("offline since");
  });

  it("shows why a queued code ticket is waiting for the phone", () => {
    const queued = { ...first, phone: true as const, work: workStatus({ state: "queued", machine: "mini", reason: "The phone is not attached to mini" }) };
    const html = renderToStaticMarkup(<TestBoard {...props} tickets={[queued]} />);
    expect(html).toContain("手机未通过数据线连接到 mini");
  });

  it("shows active and completed tasks as regular cards in the matching scope", () => {
    const daily = ticket(8, { directDelivery: "transfer", repository: null, state: "waiting", startBlock: { en: "Waiting for a machine", zh: "等待机器" } });
    const project = ticket(9, { directDelivery: "agent_wring", repository: null, project: "Org/One", state: "working", work: workStatus() });
    const finished = ticket(10, { directDelivery: "transfer", state: "delivered" });
    const tickets = [daily, project, finished];
    const all = renderToStaticMarkup(<TestBoard {...props} tickets={tickets} waiting={{ ...initialWaiting, known: true }} />);
    expect(all).toContain("进行中");
    expect(all).toContain("等待机器");
    expect(all).toContain('data-ticket="9"');
    expect(all).toContain("工作 10");
    expect(all).toContain("wb-chain");
    const scoped = renderToStaticMarkup(<TestBoard {...props} tickets={tickets} repository="org/one" waiting={{ ...initialWaiting, known: true }} />);
    expect(scoped).toContain("工作 9");
    expect(scoped).not.toContain("工作 8");
    const dailyView = renderToStaticMarkup(<TestBoard {...props} tickets={tickets} repository={null} waiting={{ ...initialWaiting, known: true }} />);
    expect(dailyView).toContain("工作 8");
    expect(dailyView).not.toContain("工作 9");
  });

  it("keeps only open stages and their files in each local workstream row", () => {
    const project = "local:garden";
    const task = { form: "task", kind: "operation", repository: null, project, workstream: "beds" } as const;
    const tickets = [ticket(9, { ...task, state: "working" }), ticket(10, task), ticket(11, { ...task, workstream: "trees" })];
    const recent = [ticket(8, { ...task, state: "delivered" })];
    const work = [{ id: 8, update: null, files: ["old.pdf"] }, { id: 9, update: null, files: ["draft.pdf"] }];
    const board = { type: "board" as const, batches: [], deliveries: [], work };
    const html = renderToStaticMarkup(<TestBoard {...props} tickets={tickets} recent={recent} board={board} repository={project} />);
    expect(html.match(/wb-stream/g)).toHaveLength(2);
    const [active, history] = html.split("<details");
    expect(active).toMatch(/local:garden.*beds.*工作 9.*工作 10.*draft.pdf.*data-state="working".*trees.*工作 11/);
    expect(active).not.toMatch(/工作 8|old.pdf/);
    expect(history).toMatch(/历史.*工作 8.*download="old.pdf"/);
  });

  it("hides the local project panel when every task is delivered or stopped", () => {
    const project = "local:garden";
    const task = { form: "task", kind: "operation", repository: null, project, workstream: "beds" } as const;
    const deliveries = [ticket(8, { ...task, state: "delivered" })];
    const board = { type: "board" as const, batches: [], deliveries, work: [] };
    const recent = [ticket(9, { ...task, state: "stopped" })];
    const html = renderToStaticMarkup(<TestBoard {...props} tickets={[]} recent={recent} board={board} repository={project} />);
    expect(html).not.toMatch(/local-work|wb-stream/);
    expect(html).toMatch(/<details class="board-panel board-history">.*历史.*工作 8.*工作 9/);
  });

  it("scopes work to a repository or daily tickets", () => {
    const related = ticket(4, { project: "Org/One", repository: null, form: "task", kind: "operation", issues: [] });
    const tickets = [...props.tickets, related];
    const project = renderToStaticMarkup(<TestBoard {...props} repository="org/one" tickets={tickets} />);
    expect(project).toContain("工作 1");
    expect(project).toContain("工作 2");
    expect(project).not.toContain("工作 3");
    expect(project).toContain("工作 4");
    const daily = renderToStaticMarkup(<TestBoard {...props} repository={null} tickets={tickets} />);
    expect(daily).not.toContain("wb-gutter");
    expect(daily).toContain("工作 3");
    expect(daily).not.toContain("工作 1");
    expect(daily).not.toContain("工作 4");
  });

  it("lists pending and working repository-less tasks in daily", () => {
    const pending = { ...third, state: "pending" as const };
    const working = ticket(4, { repository: null, kind: "writing", form: "task", issues: [], state: "working" });
    const html = renderToStaticMarkup(<TestBoard {...props} repository={null} tickets={[pending, working]} waiting={{ ...initialWaiting, known: true, cards: [startCard(3, { ticket: pending })] }} />);
    expect(html).toContain("工作 3");
    expect(html).toContain("工作 4");
    expect(html).toContain("wb-card--pending");
  });

  it("renders a started waiting card as queued in its predecessor's chain", () => {
    const queued = { ...second, state: "waiting" as const };
    const html = renderToStaticMarkup(<TestBoard {...props} tickets={[first, queued]} waiting={{ ...initialWaiting, known: true }} />);
    expect(html.indexOf("工作 1")).toBeLessThan(html.indexOf("工作 2"));
    expect(html).toContain("已排队");
    expect(html).toContain("等工单 AA 合并");
    expect(html).not.toContain("wb-card--pending");
  });
  it("renders forks and merges in one timeline with accessible predecessor labels", () => {
    const branch = ticket(3, { repository: "org/one", waits: waits(1), waitsFor: [1] });
    const merge = ticket(4, { repository: "org/one", waits: [...waits(2), ...waits(3)], waitsFor: [2, 3] });
    const html = renderToStaticMarkup(<TestBoard {...props} tickets={[merge, branch, second, first]} waiting={{ ...initialWaiting, known: true }} />);
    expect(html).toContain('class="wb-chain wb-chain--linked"');
    expect(html).not.toContain("wb-gutter");
    expect(html.indexOf('data-ticket="1"')).toBeLessThan(html.indexOf('data-ticket="2"'));
    expect(html.indexOf('data-ticket="2"')).toBeLessThan(html.indexOf('data-ticket="3"'));
    expect(html.indexOf('data-ticket="3"')).toBeLessThan(html.indexOf('data-ticket="4"'));
    expect(html.match(/class="wb-slot"/g)).toHaveLength(4);
    expect(html).toContain('class="sr-only">在 AB 工作 2、AC 工作 3 之后');
    expect(html).not.toContain("wb-branch");
  });

  it("shows ticket codes on reference cards too", () => {
    const predecessor = ticket(1, { repository: "org/other", state: "working", work: workStatus() });
    const html = renderToStaticMarkup(<TestBoard {...props} tickets={[predecessor, second]} repository="org/one" waiting={{ ...initialWaiting, known: true }} />);
    expect(html).toContain('class="wb-card wb-card--reference" aria-label="工作 1 AA"');
    expect(html).toContain('<span class="mono wb-ticket-code">AA</span>');
  });

  it("counts exactly what waits for the owner, and shows no waiting list when nothing does", () => {
    const show = (waiting: typeof initialWaiting) => renderToStaticMarkup(<TestBoard {...props} tickets={[]} waiting={waiting} />);
    expect(show(initialWaiting)).not.toContain("wb-owner");
    expect(show({ ...initialWaiting, known: true })).not.toContain("wb-owner");
    const html = show({ ...initialWaiting, known: true, cards: [holdCard("a1"), holdCard("b2", { at: 2000 })] });
    expect(html).toContain('<b class="board-tag">2</b>');
    expect(html.match(/class="board-need"/g)).toHaveLength(2);
  });

  it("shows which lanes of a stopped batch are missing from the default branch until it is abandoned", () => {
    const lane = (id: number, state: "merged" | "stopped") => ({
      id, title: `工作 ${id}`, late: false, state, waits: [], machine: null, engine: null, update: null,
      issues: [{ number: id, title: `工作 ${id}`, merged: state === "merged" }],
    });
    const batch = {
      code: "a001", number: 1, repository: "org/one", title: "温室维护", urgent: false, stage: "stopped" as const, blocked: true, finished: false,
      closer: 9, deployment: null, deploymentState: null, commit: null, merged: 2, total: 3, lanes: [lane(1, "merged"), lane(2, "stopped"), lane(3, "merged")],
    };
    const show = (change: Partial<typeof batch>) => renderToStaticMarkup(<TestBoard {...props} tickets={[]} waiting={{ ...initialWaiting, known: true }}
      board={{ type: "board", batches: [{ ...batch, ...change }], deliveries: [], work: [] }} />).split("<details");
    const [open] = show({});
    expect(open).toMatch(/wb-owner.*第 1、3 线还没进主分支.*batch-row.*第 1、3 线还没进主分支/);
    const [current, history] = show({ blocked: false, finished: true });
    expect(current).not.toContain("batch-row");
    expect(history).toContain("已放弃，未进主分支");
  });

  it("keeps all command confirmations available in every project", () => {
    const waiting = { ...initialWaiting, known: true, cards: [holdCard("met", { project: "local:met" }), holdCard("home")] };
    const show = (repository: string | null | undefined) => renderToStaticMarkup(<TestBoard {...props} tickets={[]} repository={repository} waiting={waiting} />);
    const all = show(undefined);
    expect(all).toContain("card-hold:met");
    expect(all).toContain("card-hold:home");
    const project = show("local:met");
    expect(project).toContain("card-hold:met");
    expect(project).toContain("card-hold:home");
    expect(show("org/one")).toContain("card-hold:met");
    const daily = show(null);
    expect(daily).toContain("card-hold:home");
    expect(daily).toContain("card-hold:met");
  });
});
