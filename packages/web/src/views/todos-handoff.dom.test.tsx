import { text } from "@super-agent2/catalog";
import type { Todo, TodoCreate, TodoSnapshot, TodoView } from "@super-agent2/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { Navigate } from "../parts/route.js";
import { TodosView } from "./TodosView.js";

const snapshot = vi.hoisted(() => ({ current: undefined as TodoSnapshot | undefined }));
const added = vi.hoisted(() => [] as TodoCreate[]);
vi.mock("../hub/todo-api.js", () => ({
  todoApi: {
    snapshot: async () => ({ ok: true, value: snapshot.current }),
    add: async (input: TodoCreate) => {
      added.push(input);
      const { id = "new", ...fields } = input;
      const created = todo(id, { ...fields, position: 2 });
      snapshot.current = { ...snapshot.current!, todos: [...snapshot.current!.todos, created] };
      return { ok: true, value: created };
    },
  },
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
let navigate: Mock<Navigate>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  added.length = 0;
  navigate = vi.fn<Navigate>();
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

async function render(selection: TodoView, focused?: string) {
  await act(async () => root.render(<TodosView selection={selection} focused={focused} navigate={navigate}
    topicRoute={(id) => ({ view: "code", conversation: id })} online update={undefined} now={now} />));
}

const composer = () => host.querySelector<HTMLFormElement>(".todo-composer form.composer");
const field = () => composer()!.querySelector<HTMLInputElement>("input[name=title]")!;
const addButton = () => composer()!.querySelector<HTMLButtonElement>("button.composer-send")!;
const titles = () => [...host.querySelectorAll(".todo-row .todo-title-text")].map((title) => title.textContent);

async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), value);
    field().dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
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

describe("to-do composer", () => {
  it("sits below the scrolling list as a compact composer", async () => {
    await render("inbox");
    const content = host.querySelector(".todo-content")!;
    const scroll = content.querySelector(":scope > .todo-scroll")!;
    expect(scroll.querySelector(".todo-row")).not.toBeNull();
    expect(content.lastElementChild!.classList.contains("todo-composer")).toBe(true);
    expect(scroll.compareDocumentPosition(content.lastElementChild!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(composer()!.dataset["compact"]).toBe("true");
    expect(field().placeholder).toBe("添加待办");
    expect(addButton().disabled).toBe(true);
    await type("   ");
    expect(addButton().disabled).toBe(true);
  });

  it("adds with Enter and with the button and shows the new to-do in the list", async () => {
    await render("today");
    await type("Water the seedlings");
    expect(addButton().disabled).toBe(false);
    await act(async () => composer()!.requestSubmit());
    expect(added).toEqual([expect.objectContaining({ title: "Water the seedlings", list: null, date: "2026-12-02", time: null })]);
    expect(field().value).toBe("");
    expect(titles()).toContain("Water the seedlings");

    await type(" Buy compost ");
    await act(async () => addButton().click());
    expect(added).toHaveLength(2);
    expect(added[1]).toEqual(expect.objectContaining({ title: "Buy compost", date: "2026-12-02" }));
    expect(field().value).toBe("");
    expect(titles()).toContain("Buy compost");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("moves to the inbox after adding from the completed view", async () => {
    await render("completed");
    await type("Plan the next season");
    await act(async () => addButton().click());
    expect(added).toEqual([expect.objectContaining({ title: "Plan the next season", date: null, list: null })]);
    expect(navigate).toHaveBeenCalledWith({ view: "todos", selection: "inbox" });
  });

  it("stays hidden for a focused to-do and an unavailable list", async () => {
    await render("inbox", "pending");
    expect(host.querySelector(".todo-row")).not.toBeNull();
    expect(composer()).toBeNull();
    await render({ list: "missing" });
    expect(host.textContent).toContain(text("todo.listUnavailable"));
    expect(composer()).toBeNull();
  });
});
