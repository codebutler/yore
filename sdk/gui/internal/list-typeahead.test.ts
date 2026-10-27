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
