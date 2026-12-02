import type { Todo, TodoSnapshot } from "@super-agent2/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TodosView } from "./TodosView.js";

const snapshot = vi.hoisted(() => ({ current: undefined as TodoSnapshot | undefined }));
vi.mock("../hub/api.js", () => ({
  todoApi: { snapshot: async () => ({ ok: true, value: snapshot.current }) },
}));

const now = Date.UTC(2026, 11, 2, 12);

function todo(id: string, fields: Partial<Todo>): Todo {
  return {
    id, title: `To-do ${id}`, notes: "", list: null, date: null, time: null, doneAt: null,
    position: 0, createdAt: now, updatedAt: now, topic: null, sourceTopic: null, ...fields,
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  snapshot.current = {
    timeZone: "UTC",
    lists: [],
    todos: [
      todo("pending", { position: 1 }),
      todo("done", { doneAt: now - 2 }),
      todo("done-linked", { doneAt: now - 1, topic: "topic-a", sourceTopic: "topic-b" }),
    ],
  };
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(selection: "inbox" | "completed") {
  await act(async () => root.render(<TodosView selection={selection} focused={undefined} navigate={() => undefined}
    topicRoute={(id) => ({ view: "code", conversation: id })} online update={undefined} now={now} />));
}

function rowButtons(id: string): string[] {
  const row = host.querySelector(`.todo-row[data-todo-id="${id}"]`)!;
  return [...row.querySelectorAll(".todo-topic .ui-button")].map((button) => button.textContent ?? "");
}

describe("to-do hand-off", () => {
  it("offers the brain hand-off only on pending to-dos", async () => {
    await render("inbox");
    expect(rowButtons("pending")).toEqual(["交给大脑"]);
    await render("completed");
    expect(rowButtons("done")).toEqual([]);
    expect(host.querySelector('.todo-row[data-todo-id="done"] .todo-topic')!.childElementCount).toBe(0);
    expect(rowButtons("done-linked")).toEqual(["打开话题", "来源话题"]);
    expect(host.textContent).not.toContain("交给大脑");
  });
});
