import { expect, test } from "bun:test";
import { INITIAL, reduce, visibleTodos, type TodoState } from "./store.ts";

const empty: TodoState = { todos: [], nextId: 1, filter: "all" };

test("add trims the title, skips a blank one and numbers items", () => {
  const one = reduce(empty, { type: "add", title: "  milk " });
  expect(one.todos).toEqual([{ id: 1, title: "milk", done: false }]);
  expect(reduce(one, { type: "add", title: "   " })).toBe(one);
  expect(reduce(one, { type: "add", title: "eggs" }).todos.map((t) => t.id)).toEqual([1, 2]);
});

test("toggle, remove and clear-done change only what they name", () => {
  const toggled = reduce(INITIAL, { type: "toggle", id: 2, done: true });
  expect(toggled.todos.map((t) => t.done)).toEqual([true, true, false]);
  expect(reduce(toggled, { type: "remove", id: 3 }).todos.map((t) => t.id)).toEqual([1, 2]);
  expect(reduce(toggled, { type: "clear-done" }).todos.map((t) => t.id)).toEqual([3]);
});

test("the filter picks what shows", () => {
  const active = reduce(INITIAL, { type: "filter", filter: "active" });
  expect(visibleTodos(active).map((t) => t.id)).toEqual([2, 3]);
  expect(visibleTodos({ ...active, filter: "done" }).map((t) => t.id)).toEqual([1]);
  expect(visibleTodos(INITIAL)).toHaveLength(3);
});
