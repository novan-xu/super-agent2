import type { ChoiceChange, ReassignOptions, Ticket } from "@super-agent2/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDetail, receiveDetail } from "../live/detail.js";
import { fixtureChoice, fixtureMachines, ticket } from "../live/fixtures.js";
import { type TicketActions, TicketView } from "./TicketView.js";

const answer: ReassignOptions = {
  machines: fixtureMachines,
  choice: fixtureChoice({ machine: "mini", engine: "claude", model: "claude-opus-5-5", effort: "high", by: { machine: "brain", engine: "default", model: "default", effort: "default" }, missing: ["engine"] }),
};

const unbegun = ticket(1, { state: "waiting", platform: "any" });

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let requests: ((found: ReassignOptions | undefined) => void)[];
let sent: ChoiceChange[];

const actions: TicketActions = {
  stop: () => Promise.resolve(true),
  reassign: (_ticket, change) => {
    sent.push(change);
    return Promise.resolve(true);
  },
  message: () => Promise.resolve(true),
  review: () => Promise.resolve(true),
  decideAdoption: () => Promise.resolve(true),
  reassignOptions: () => new Promise((resolve) => requests.push(resolve)),
  retry: () => undefined,
  loadOlder: () => undefined,
};

async function show(value: Ticket): Promise<void> {
  const detail = receiveDetail(openDetail(value.id), { ticket: value, moves: [], attempts: [], rounds: [], switches: [] });
  await act(async () => root.render(<TicketView detail={detail} known={new Map()} actions={actions} origin="tickets" backHref="/tickets" back={() => undefined} ticketHref={(id) => `/tickets/${id}`} openTicket={() => undefined} now={20_000} />));
}

const button = (label: string) => [...host.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === label)!;
const submit = () => host.querySelector<HTMLButtonElement>(".reassign button[type=submit]")!;
const field = (part: string) => host.querySelector<HTMLSelectElement>(`#reassign-1-${part}`)!;
const fields = () => ["machine", "engine", "model", "effort"].map((part) => ({ value: field(part).value, disabled: field(part).disabled }));
const open = () => act(async () => button("改派").click());
const respond = (found: ReassignOptions | undefined) => act(async () => requests.at(-1)!(found));

async function choose(part: string, value: string): Promise<void> {
  await act(async () => {
    field(part).value = value;
    field(part).dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  requests = [];
  sent = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("改派 on a ticket page", () => {
  it("loads once and fills the choice although the ticket keeps changing", async () => {
    await show(unbegun);
    await open();
    expect(host.querySelector("[role=status]")?.textContent).toBe("正在读取机器…");
    for (let update = 1; update <= 5; update += 1) {
      await show({ ...unbegun, updatedAt: unbegun.updatedAt + update });
    }
    expect(requests).toHaveLength(1);
    await respond(answer);
    expect(fields()).toEqual([
      { value: "mini", disabled: false },
      { value: "claude", disabled: false },
      { value: "claude-opus-5-5", disabled: false },
      { value: "high", disabled: false },
    ]);
    expect([...field("engine").options].map((option) => option.textContent)).toEqual(["Claude Code（这台机器不可用）", "Codex"]);
    expect(submit().disabled).toBe(true);
    await choose("engine", "codex");
    expect(submit().disabled).toBe(false);
    await act(async () => submit().click());
    expect(sent).toEqual([{ machine: "mini", engine: "codex", model: null, effort: null }]);
  });

  it("keeps the owner's selections and leaves the fields alone through live updates", async () => {
    await show(unbegun);
    await open();
    await respond(answer);
    await choose("machine", "pc");
    await choose("engine", "codex");
    await choose("model", "gpt-6-luna");
    await choose("effort", "low");
    const picked = fields();
    const touched = new MutationObserver(() => undefined);
    touched.observe(host.querySelector(".wcard-where")!, { subtree: true, childList: true, attributes: true, characterData: true });
    await show({ ...unbegun, updatedAt: unbegun.updatedAt + 1, state: "working", machine: "mini", engine: "codex", model: "gpt-6.1-sol", effort: "high" });
    expect(fields()).toEqual(picked);
    expect(touched.takeRecords()).toEqual([]);
    expect(requests).toHaveLength(1);
    touched.disconnect();
  });

  it.each(["working", "verifying"] as const)("starts from the current work of a %s ticket", async (state) => {
    await show(ticket(1, { state, platform: "any", machine: "pc", engine: "codex", model: "gpt-6-luna", effort: "medium" }));
    await open();
    await respond({ machines: fixtureMachines, choice: null });
    expect(fields()).toEqual([
      { value: "pc", disabled: false },
      { value: "codex", disabled: false },
      { value: "gpt-6-luna", disabled: false },
      { value: "medium", disabled: false },
    ]);
    expect(submit().disabled).toBe(false);
  });

  it("says when the machines could not be read, and reads them again on request", async () => {
    await show(unbegun);
    await open();
    await respond(undefined);
    expect(host.querySelector("[role=alert]")?.textContent).toBe("没能读取机器列表。");
    expect(host.querySelectorAll(".reassign select")).toHaveLength(0);
    await act(async () => button("重试").click());
    expect(requests).toHaveLength(2);
    await respond(answer);
    expect(field("machine").value).toBe("mini");
  });

  it("says so when the machine is not on offer, and leaves the machine choice open", async () => {
    await show(ticket(1, { state: "working", platform: "any", machine: "studio", engine: "codex", model: "gpt-6-luna", effort: "medium" }));
    await open();
    await respond({ machines: fixtureMachines, choice: null });
    expect(host.textContent).toContain("这台机器现在不可用，请换一台。");
    expect(field("machine").disabled).toBe(false);
    expect(submit().disabled).toBe(true);
    await choose("machine", "pc");
    expect(submit().disabled).toBe(false);
  });
});
