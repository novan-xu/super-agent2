import {
  Todo,
  type TodoCreate,
  type TodoEdit,
  TodoHandoff,
  TodoList,
  type TodoListEdit,
  type TodoReorder,
  TodoSnapshot,
  todoListsPath,
  todosPath,
} from "@super-agent2/protocol";
import { z } from "zod";
import { call } from "./api.js";

const todoResource = (id: string) => `${todosPath}/${encodeURIComponent(id)}`;
const todoListResource = (id: string) => `${todoListsPath}/${encodeURIComponent(id)}`;
const todoAck = z.object({ ok: z.literal(true) });

export const todoApi = {
  snapshot: (signal: AbortSignal, id?: string) => call(id === undefined ? todosPath : `${todosPath}?todo=${encodeURIComponent(id)}`, TodoSnapshot, undefined, "POST", signal),
  add: (input: TodoCreate) => call(todosPath, Todo, input),
  edit: (id: string, patch: TodoEdit) => call(todoResource(id), Todo, patch, "PUT"),
  remove: (id: string) => call(todoResource(id), todoAck, {}, "DELETE"),
  handoff: (id: string) => call(`${todoResource(id)}/handoff`, TodoHandoff, {}),
  reorder: (id: string, placement: TodoReorder) => call(`${todoResource(id)}/reorder`, todoAck, placement),
  addList: (name: string) => call(todoListsPath, TodoList, { name }),
  editList: (id: string, patch: TodoListEdit) => call(todoListResource(id), TodoList, patch, "PUT"),
  reorderList: (id: string, placement: TodoReorder) => call(`${todoListResource(id)}/reorder`, todoAck, placement),
};
