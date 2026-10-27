import { expect, test } from "bun:test";
import { PictureBudget } from "./skia-picture-budget.ts";

test("picture bytes stay bounded and least recently presented owners are evicted", () => {
  const budget = new PictureBudget(100);
  const released: string[] = [];
  const owner = (name: string) => ({ releasePicture: () => released.push(name) });
  const a = owner("a"),
    b = owner("b"),
    c = owner("c");
  expect(budget.reserve(a, 40)).toBe(true);
  expect(budget.reserve(b, 40)).toBe(true);
  budget.touch(a);
  expect(budget.reserve(c, 40)).toBe(true);
  expect(released).toEqual(["b"]);
  expect(budget.bytes).toBe(80);
  expect(budget.reserve(b, 101)).toBe(false);
  expect(budget.bytes).toBe(80);
  budget.forget(a);
  budget.forget(a);
  expect(budget.bytes).toBe(40);
  budget.forget(c);
  expect(budget.bytes).toBe(0);
});
