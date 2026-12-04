import type { HoldEntry } from "@super-agent2/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdCard } from "../live/fixtures.js";
import { initialWaiting } from "../live/waiting.js";
import { ConversationHold } from "./ConversationHold.js";

const card = holdCard("c1");
const fingerprint = card.kind === "hold" ? card.hold.fingerprint : "";

function entry(overrides: Partial<HoldEntry> = {}): HoldEntry {
  return {
    id: "hold-c1", conversation: "topic", seq: 4, at: 1_000, kind: "hold", turn: null, command: "c1", fingerprint,
    target: "studio", account: "novan-xu", cwd: "/srv/projects/app", text: "gh repo delete novan-xu/old --yes", cut: false,
    description: "删除仓库", state: "waiting", ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = (value: HoldEntry, cards = [card], answer = vi.fn()) =>
  act(async () => root.render(<ConversationHold entry={value} waiting={{ ...initialWaiting, known: true, cards }} answer={answer} />));

describe("a held command's card in the conversation", () => {
  it("shows where it runs, the command and why it is held, with confirm and decline buttons", async () => {
    const answer = vi.fn();
    await show(entry(), [card], answer);
    expect(host.textContent).toContain("删除仓库");
    expect(host.textContent).toContain("studio");
    expect(host.textContent).toContain("gh repo delete novan-xu/old --yes");
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual(["确认", "拒绝"]);
    await act(async () => buttons[0]!.click());
    expect(answer).toHaveBeenLastCalledWith("hold:c1", "release");
    await act(async () => buttons[1]!.click());
    expect(answer).toHaveBeenLastCalledWith("hold:c1", "refuse");
  });

  it("says when a long command is cut", async () => {
    await show(entry({ cut: true, text: "gh repo delete…" }));
    expect(host.querySelector(".hold-cut")?.textContent).toBe("命令较长，已截断显示");
  });

  it("offers no buttons when the waiting card changed since the entry was written", async () => {
    await show(entry({ fingerprint: "b".repeat(64) }));
    expect(host.querySelector("button")).toBeNull();
  });

  it("offers no buttons once the 等你 card is gone and shows the final state", async () => {
    for (const [state, label] of [["released", "已确认，命令已放行"], ["refused", "已拒绝，命令没有执行"], ["withdrawn", "已被大脑停止，命令没有执行"]] as const) {
      await show(entry({ state }), []);
      expect(host.querySelector("button")).toBeNull();
      expect(host.querySelector(".hold-state")?.textContent).toBe(label);
    }
  });

  it("never offers buttons for an entry that is no longer waiting even if the card is still listed", async () => {
    await show(entry({ state: "released" }));
    expect(host.querySelector("button")).toBeNull();
  });
});
