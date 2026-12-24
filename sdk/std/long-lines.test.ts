import { expect, test } from "bun:test";
import { linesFit, LONG_LINES_LIMIT_UNITS } from "./long-lines.ts";

test("only lines that are too long keep a file out, however large it is", () => {
  const limit = LONG_LINES_LIMIT_UNITS;
  expect(linesFit("a".repeat(limit))).toBe(true);
  expect(linesFit("a".repeat(limit + 1))).toBe(false);
  expect(linesFit("short\n" + "a".repeat(limit + 1) + "\nshort\n")).toBe(false);
  // Several long ones may show together.
  expect(linesFit(("a".repeat(limit / 4) + "\n").repeat(4))).toBe(true);
  expect(linesFit(("a".repeat(limit / 4) + "\n").repeat(5))).toBe(false);
  // A tab is drawn as up to four spaces.
  expect(linesFit("\t".repeat(limit / 4))).toBe(true);
  expect(linesFit("\t".repeat(limit / 4 + 1))).toBe(false);
  expect(linesFit("a\t".repeat(limit / 4))).toBe(false);
  // Ordinary lines, whatever ends them.
  for (const end of ["\n", "\r\n", "\r"])
    expect(linesFit(("a".repeat(120) + end).repeat(40_000))).toBe(true);
});
