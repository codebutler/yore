import { expect, test } from "bun:test";
import { Insets } from "./insets.ts";

test("parse reads one to four numbers the CSS way, clockwise from the top", () => {
  expect(Insets.parse("8")).toEqual(new Insets(8, 8, 8, 8));
  expect(Insets.parse("12 14")).toEqual(new Insets(12, 14, 12, 14));
  expect(Insets.parse("12 14 10")).toEqual(new Insets(12, 14, 10, 14));
  expect(Insets.parse(" 1 2 3 4px ")).toEqual(new Insets(1, 2, 3, 4));
});

test("parse refuses text that is no insets", () => {
  for (const text of ["", "wide", "1 2 3 4 5", "-2", "1,2"]) expect(Insets.parse(text)).toBeNull();
});

test("toString writes the shortest text, and it reads back the same", () => {
  for (const text of ["0", "6", "2 8", "12 14 10", "1 2 3 4"]) {
    const insets = Insets.parse(text);
    expect(insets?.toString()).toBe(text);
  }
  expect(new Insets(3, 5, 3, 5).toString()).toBe("3 5");
});

test("sides are whole, never negative pixels", () => {
  expect(new Insets(1.6, -3, Number.NaN, 2).toString()).toBe("2 0 0 2");
});
