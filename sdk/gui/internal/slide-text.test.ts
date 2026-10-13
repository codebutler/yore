import { expect, test } from "bun:test";
import { slideTextLines, slideTextRuns } from "./slide-text.ts";

test("plain text is one stretch; runs are copied", () => {
  expect(slideTextRuns("Hi")).toEqual([{ text: "Hi" }]);
  const runs = [{ text: "a", bold: true }];
  const copy = slideTextRuns("a", runs);
  expect(copy).toEqual(runs);
  expect(copy[0]).not.toBe(runs[0]);
});

test("a newline starts the next line's run; an empty line is an empty run", () => {
  const lines = slideTextLines([{ text: "a", bold: true }, { text: "b\n\nc" }]);
  expect(lines.map((line) => line.text)).toEqual(["ab", "", "c"]);
});
