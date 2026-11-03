import { expect, test } from "bun:test";
import { PictureBudget } from "./skia-picture-budget.ts";

test("picture bytes stay bounded and least recently presented owners are evicted", () => {
  const budget = new PictureBudget(100, 100);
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

const owners = () => {
  const released: string[] = [];
  const make = (name: string) => ({ releasePicture: () => released.push(name) });
  return { released, make };
};

test("entries used this frame are not evicted to make room", () => {
  const budget = new PictureBudget(100, 1000);
  const { released, make } = owners();
  const a = make("a"),
    b = make("b"),
    c = make("c");
  budget.beginFrame();
  expect(budget.reserve(a, 60)).toBe(true);
  expect(budget.reserve(b, 60)).toBe(true);
  expect(budget.reserve(c, 60)).toBe(true);
  expect(released).toEqual([]);
  expect(budget.bytes).toBe(180);
  expect(budget.size).toBe(3);
});

test("older-frame entries are evicted oldest first under the limit", () => {
  const budget = new PictureBudget(100, 1000);
  const { released, make } = owners();
  const a = make("a"),
    b = make("b"),
    c = make("c"),
    d = make("d");
  budget.beginFrame();
  budget.reserve(a, 40);
  budget.reserve(b, 40);
  budget.reserve(c, 40);
  budget.beginFrame();
  budget.touch(b);
  // a and c are old; a is the oldest. 120 + 50 needs two evictions.
  expect(budget.reserve(d, 50)).toBe(true);
  expect(released).toEqual(["a", "c"]);
  expect(budget.bytes).toBe(90);
});

test("current-frame growth past the limit succeeds up to the ceiling", () => {
  const budget = new PictureBudget(100, 300);
  const { released, make } = owners();
  budget.beginFrame();
  expect(budget.reserve(make("a"), 100)).toBe(true);
  expect(budget.reserve(make("b"), 100)).toBe(true);
  expect(budget.reserve(make("c"), 100)).toBe(true);
  expect(budget.bytes).toBe(300);
  expect(released).toEqual([]);
});

test("a reservation past the ceiling fails without evicting current-frame entries", () => {
  const budget = new PictureBudget(100, 300);
  const { released, make } = owners();
  const a = make("a"),
    b = make("b"),
    c = make("c");
  budget.beginFrame();
  budget.reserve(a, 100);
  budget.reserve(b, 100);
  budget.reserve(c, 100);
  expect(budget.reserve(make("d"), 1)).toBe(false);
  expect(released).toEqual([]);
  expect(budget.bytes).toBe(300);
  expect(budget.size).toBe(3);
  // A single picture larger than the ceiling can never fit.
  budget.beginFrame();
  expect(budget.reserve(make("e"), 301)).toBe(false);
  expect(released).toEqual([]);
  // A new frame makes the old entries evictable again.
  expect(budget.reserve(make("f"), 100)).toBe(true);
  expect(released).toEqual(["a", "b", "c"]);
});

test("touching an owner marks it used in the current frame", () => {
  const budget = new PictureBudget(100, 1000);
  const { released, make } = owners();
  const a = make("a"),
    b = make("b"),
    c = make("c");
  budget.beginFrame();
  budget.reserve(a, 60);
  budget.reserve(b, 60);
  budget.beginFrame();
  budget.touch(a);
  expect(budget.reserve(c, 60)).toBe(true);
  expect(released).toEqual(["b"]);
});

test("a limit-equals-ceiling budget behaves exactly like before", () => {
  const budget = new PictureBudget(100, 100);
  const { released, make } = owners();
  const a = make("a"),
    b = make("b"),
    c = make("c");
  budget.beginFrame();
  expect(budget.reserve(a, 40)).toBe(true);
  expect(budget.reserve(b, 40)).toBe(true);
  budget.touch(a);
  // Same frame: plain LRU still evicts the least recently used.
  expect(budget.reserve(c, 40)).toBe(true);
  expect(released).toEqual(["b"]);
  expect(budget.bytes).toBe(80);
  expect(budget.reserve(make("d"), 101)).toBe(false);
  expect(budget.bytes).toBe(80);
});
