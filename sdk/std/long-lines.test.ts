import { expect, test } from "bun:test";
import {
  linesFit,
  linesOutgrow,
  LONG_LINE_LIMIT_UNITS,
  LONG_LINES_LIMIT_UNITS,
} from "./long-lines.ts";

const limit = LONG_LINE_LIMIT_UNITS;
const together = LONG_LINES_LIMIT_UNITS / limit;

test("only lines that are too long keep a file out, however large it is", () => {
  expect(linesFit("a".repeat(limit))).toBe(true);
  expect(linesFit("a".repeat(limit + 1))).toBe(false);
  expect(linesFit("short\n" + "a".repeat(limit + 1) + "\nshort\n")).toBe(false);
  // Several long ones may show together.
  expect(together).toBeGreaterThan(1);
  expect(linesFit(("a".repeat(limit) + "\n").repeat(together))).toBe(true);
  expect(linesFit(("a".repeat(limit) + "\n").repeat(together + 1))).toBe(false);
  // A tab is drawn as up to four spaces.
  expect(linesFit("\t".repeat(limit / 4))).toBe(true);
  expect(linesFit("\t".repeat(limit / 4 + 1))).toBe(false);
  expect(linesFit("a\t".repeat(limit / 4))).toBe(false);
  // Ordinary lines, whatever ends them.
  for (const end of ["\n", "\r\n", "\r"])
    expect(linesFit(("a".repeat(120) + end).repeat(40_000))).toBe(true);
});

test("a text whose lines are too long can get shorter, and not longer", () => {
  const line = (over: number) => "a".repeat(limit + over);
  expect(linesOutgrow(line(0), line(1))).toBe(true);
  expect(linesOutgrow(line(20), line(21))).toBe(true);
  expect(linesOutgrow(line(20), line(10))).toBe(false);
  // Cut in two, though one half is still too long.
  expect(linesOutgrow(line(20), `${line(10)}\n${"a".repeat(10)}`)).toBe(false);
  // The longest stays as it is, another gets too long, or stays short enough.
  expect(linesOutgrow(`${line(20)}\n${line(0)}`, `${line(20)}\n${line(1)}`)).toBe(true);
  expect(linesOutgrow(`${line(20)}\n${line(-9)}`, `${line(20)}\n${line(0)}`)).toBe(false);
  // Too long only together.
  const many = `${line(0)}\n`.repeat(together);
  const more = "a".repeat(limit / 2);
  expect(linesOutgrow(many, many + more)).toBe(true);
  expect(linesOutgrow(`${many}${more}`, `${many}${more}a`)).toBe(true);
  expect(linesOutgrow(`${many}${more}`, `${many}${more.slice(1)}`)).toBe(false);
});
