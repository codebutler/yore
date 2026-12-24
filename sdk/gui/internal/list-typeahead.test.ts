import { expect, test } from "bun:test";
import { ListTypeAhead } from "./list-typeahead.ts";

test("prefix search wraps, resets after a pause, and reports no match", () => {
  let time = 1000;
  const search = new ListTypeAhead(() => time);
  const items = ["Alpha", "Beta", "Bravo"];
  expect(search.find("b", items, 2, (item) => item)).toBe(1);
  expect(search.find("r", items, 1, (item) => item)).toBe(2);
  expect(search.find("x", items, 2, (item) => item)).toBe(-1);
  time += 800;
  expect(search.find("a", items, 2, (item) => item)).toBe(0);
});

test("more letters stay on the item that has them, and one letter again goes on", () => {
  let time = 1000;
  const search = new ListTypeAhead(() => time);
  const items = ["German", "Romanian", "Romanian (Windows)", "Russian", "Russian (DOS)"];
  const type = (text: string, from: number) =>
    Array.from(text).reduce((at, key) => search.find(key, items, at, (item) => item), from);
  expect(type("russ", 0)).toBe(3);
  time += 800;
  expect(type("rrr", 0)).toBe(3);
  time += 800;
  // Nobody is chosen yet.
  expect(type("ro", -1)).toBe(1);
});

test("a letter that does not go on from the ones before starts a new search", () => {
  const search = new ListTypeAhead(() => 1000);
  const items = ["Cut", "Copy", "Paste"];
  const type = (key: string, from: number) => search.find(key, items, from, (item) => item);
  expect(type("p", 0)).toBe(2);
  expect(type("c", 2)).toBe(0);
  // It goes on from there.
  expect(type("o", 0)).toBe(1);
  expect(type("z", 1)).toBe(-1);
  expect(type("p", 1)).toBe(2);
});
