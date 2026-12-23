import { expect, test } from "bun:test";
import { parsePages } from "./printing.ts";

test("pages are read as people write them", () => {
  expect(parsePages("2", 3)).toEqual([{ first: 2, last: 2 }]);
  expect(parsePages(" 1 - 3,5 ", 5)).toEqual([
    { first: 1, last: 3 },
    { first: 5, last: 5 },
  ]);
});

test("pages that are not there, or no pages, are refused", () => {
  for (const text of ["", "0", "4", "3-2", "1,", "1-", "one", "-2"])
    expect(parsePages(text, 3)).toBeNull();
});
