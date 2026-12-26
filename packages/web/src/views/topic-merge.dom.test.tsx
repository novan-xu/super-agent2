// @vitest-environment happy-dom
import type { Conversation } from "@super-agent2/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TopicActionDialog } from "./TopicActionDialog.js";

const now = new Date(2026, 10, 18, 12).getTime();
const topic = (id: string, title: string, updatedAt: number, topicState: "active" | "archived" = "active"): Conversation =>
  ({ id, title, repository: null, state: "idle", topicState, provider: null, createdAt: updatedAt, updatedAt });
const source = topic("source", "Release notes", now);
const list = [source, topic("old", "Archived holiday planning", now - 1_000, "archived"), topic("week", "Weekly planning", now - 5_000), topic("bug", "Investigate a bug", now - 9_000)];

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const chooser = () => host.querySelector<HTMLDialogElement>("dialog.topic-picker")!;
const rows = () => [...chooser().querySelectorAll<HTMLButtonElement>("button[data-topic]")].map((row) => row.dataset.topic);
const press = async (element: Element) => act(async () => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const buttonNamed = (name: string) => [...host.querySelectorAll("button")].find((button) => button.textContent === name)!;
const search = async (value: string) => {
  const input = chooser().querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("the merge picker", () => {
  it("lists active topics first and merges into the one found by part of its title", async () => {
    const merge = vi.fn(async () => true);
    const done = vi.fn();
    const accepted = async () => true;
    await act(async () => root.render(<TopicActionDialog edit={{ topic: source }} list={list} done={done} now={now} awaiting={new Set()}
      actions={{ rename: accepted, archive: accepted, merge, undoMerge: accepted, move: accepted }} />));
    await press(buttonNamed("合并"));
    expect(chooser().open).toBe(true);
    expect(rows()).toEqual(["week", "bug", "old"]);
    expect(chooser().textContent).toContain("已归档");
    expect(buttonNamed("合并").disabled).toBe(true);

    await search("holiday");
    expect(rows()).toEqual(["old"]);
    await search("kly plan");
    expect(rows()).toEqual(["week"]);
    await press(chooser().querySelector('button[data-topic="week"]')!);
    expect(chooser().open).toBe(false);
    expect(done).not.toHaveBeenCalled();
    expect(host.querySelector(".topic-destination")?.textContent).toBe("Weekly planning");

    await press(buttonNamed("合并"));
    expect(merge).toHaveBeenCalledWith("source", "week");
    expect(done).toHaveBeenCalledOnce();
  });
});
