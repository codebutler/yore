import { expect, test } from "bun:test";
import type { PdfTextRun } from "../pdf.ts";
import {
  boxBounds,
  offsetAt,
  rangeBoxes,
  rangeText,
  runStarts,
  runsText,
} from "./pdf-text-geometry.ts";

const runs: PdfTextRun[] = [
  { text: "Hello", left: 10, top: 10, width: 50, height: 12, angle: 0 },
  { text: "", left: 10, top: 30, width: 0, height: 12, angle: 0 },
  { text: "world wide", left: 10, top: 30, width: 100, height: 12, angle: 0 },
];

test("runs spell the page text, each starting where the last ended", () => {
  expect(runsText(runs)).toBe("Helloworld wide");
  expect(runStarts(runs)).toEqual([0, 5, 5]);
});

test("a range covers a box per run it touches, characters sharing a run's width", () => {
  expect(rangeBoxes(runs, { start: 1, end: 3 }, 1)).toEqual([
    { left: 20, top: 10, width: 20, height: 12, angle: 0 },
  ]);
  // Across the line break, at 2x.
  expect(rangeBoxes(runs, { start: 4, end: 7 }, 2)).toEqual([
    { left: 100, top: 20, width: 20, height: 24, angle: 0 },
    { left: 20, top: 60, width: 40, height: 24, angle: 0 },
  ]);
  expect(rangeBoxes(runs, { start: 15, end: 20 }, 1)).toEqual([]);
});

test("copied text breaks the line after a run that ends one", () => {
  const lines: PdfTextRun[] = [
    { text: "first", left: 0, top: 0, width: 50, height: 10, eol: true },
    { text: "second", left: 0, top: 10, width: 60, height: 10 },
  ];
  expect(rangeText(lines, { start: 2, end: 8 })).toBe("rst\nsec");
  expect(rangeText(lines, { start: 0, end: 5 })).toBe("first"); // ends at the break
  expect(rangeText(lines, { start: 6, end: 9 })).toBe("eco");
  // From the second line's first character: no break before it.
  expect(rangeText(lines, { start: 5, end: 8 })).toBe("sec");
});

test("text turned a quarter clockwise marks and hits along its own baseline", () => {
  // Reading downwards from (50, 10): "abcd", 40 long, 10 across (to the left).
  const turned: PdfTextRun[] = [
    { text: "abcd", left: 50, top: 10, width: 40, height: 10, angle: Math.PI / 2 },
  ];
  const [box] = rangeBoxes(turned, { start: 1, end: 3 }, 1);
  expect(box!.left).toBeCloseTo(50);
  expect(box!.top).toBeCloseTo(20);
  expect(box!.width).toBe(20);
  expect(box!.angle).toBeCloseTo(Math.PI / 2);
  const bounds = boxBounds(box!);
  expect(bounds.top).toBeCloseTo(20);
  expect(bounds.bottom).toBeCloseTo(40);
  // A point beside the third character (y 35, inside the run's band x 40–50).
  expect(offsetAt(turned, 45, 34, 1)).toBe(2);
  expect(offsetAt(turned, 45, 46, 1)).toBe(4);
});

test("a point finds the nearest character boundary on its line", () => {
  expect(offsetAt(runs, 31, 15, 1)).toBe(2); // "He|llo"
  expect(offsetAt(runs, 0, 15, 1)).toBe(0); // left of the line
  expect(offsetAt(runs, 500, 15, 1)).toBe(5); // right of "Hello"
  expect(offsetAt(runs, 62, 72, 2)).toBe(5 + 2); // "wo|rld", at 2x
  expect(offsetAt(runs, 20, 200, 1)).toBe(6); // below everything: the last line
  expect(offsetAt([], 0, 0, 1)).toBe(0);
});

test("a run's measured character edges place ranges and points exactly", () => {
  // "iW": a narrow i and a wide W.
  const measured: PdfTextRun[] = [
    { text: "iW", left: 0, top: 0, width: 40, height: 10, edges: [0, 8, 40] },
  ];
  expect(rangeBoxes(measured, { start: 1, end: 2 }, 1)).toEqual([
    { left: 8, top: 0, width: 32, height: 10, angle: 0 },
  ]);
  expect(offsetAt(measured, 10, 5, 1)).toBe(1);
  expect(offsetAt(measured, 30, 5, 1)).toBe(2);
  // Edges that do not fit the text are ignored.
  expect(rangeBoxes([{ ...measured[0]!, edges: [0] }], { start: 1, end: 2 }, 1)[0]!.left).toBe(20);
});
