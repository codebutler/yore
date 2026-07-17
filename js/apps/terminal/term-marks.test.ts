// @ts-nocheck
// Tests for OSC 133 prompt-mark bookkeeping (term-marks.js).
// Leaf module — no DOM/IDB at import.
import { test, expect } from "bun:test";
import { createPromptMarks, parseOsc133 } from "./term-marks.ts";

test("parseOsc133 recognizes A / C / D with status", () => {
  expect(parseOsc133("A")).toEqual({ kind: "prompt" });
  expect(parseOsc133("C")).toEqual({ kind: "start" });
  expect(parseOsc133("D;1")).toEqual({ kind: "end", status: 1 });
  expect(parseOsc133("D")).toEqual({ kind: "end", status: 0 });
  expect(parseOsc133("B")).toBeNull();
  expect(parseOsc133("Z;x")).toBeNull();
});

test("prompt → start → end lifecycle attaches exit to the latest prompt", () => {
  const m = createPromptMarks();
  m.prompt(3);
  m.commandStart();
  expect(m.list()).toEqual([{ line: 3, exit: undefined, running: true }]);
  m.commandEnd(2);
  expect(m.list()).toEqual([{ line: 3, exit: 2, running: false }]);
  m.prompt(7);
  expect(m.list()).toHaveLength(2);
});

test("a redrawn prompt at the same line replaces, not stacks", () => {
  const m = createPromptMarks();
  m.prompt(3);
  m.commandEnd(0);
  m.prompt(3); // Ctrl+L style redraw
  expect(m.list()).toEqual([{ line: 3, exit: undefined, running: false }]);
});

test("prune drops scrolled-out marks and fires onChange once", () => {
  const m = createPromptMarks();
  let fires = 0;
  m.onChange(() => fires++);
  m.prompt(1);
  m.prompt(5);
  m.prompt(9);
  fires = 0;
  m.prune(5);
  expect(m.list().map((x) => x.line)).toEqual([5, 9]);
  expect(fires).toBe(1);
  m.prune(0); // nothing to drop → no fire
  expect(fires).toBe(1);
});

test("prev/next navigate between prompt lines", () => {
  const m = createPromptMarks();
  m.prompt(2);
  m.prompt(8);
  m.prompt(20);
  expect(m.prev(20)).toBe(8);
  expect(m.prev(2)).toBeNull();
  expect(m.next(2)).toBe(8);
  expect(m.next(20)).toBeNull();
  expect(m.next(10)).toBe(20);
});

test("commandEnd without a prompt is a no-op", () => {
  const m = createPromptMarks();
  m.commandEnd(1);
  expect(m.list()).toEqual([]);
});
