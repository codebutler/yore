import { expect, test } from "bun:test";
import { parsePages, startPaper } from "./printing.ts";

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

test("a print starts with the paper of the last time, the one in the printer, or the country's", () => {
  const papers = ["a4", "letter", "a5"].map((id) => ({ id, label: id }));
  expect(startPaper(papers, null, undefined, "letter", "a4")).toBe("letter");
  expect(startPaper(papers, null, "a5", "letter", "a4")).toBe("a5");
  // One the printer does not take.
  expect(startPaper(papers, "a3", null, "a4")).toBe("a4");
  expect(startPaper(papers, "a3")).toBe("a4");
  expect(startPaper([], null, "a4")).toBe("a4");
});
