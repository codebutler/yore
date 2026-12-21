import { expect, test } from "bun:test";
import { textRunsOf, type PdfChar } from "./text-runs.ts";

/** A character `w` wide on a line whose box spans y 10–20, from x. */
function at(text: string, x: number, w = 6, extra: Partial<PdfChar> = {}): PdfChar {
  return {
    text,
    generated: false,
    angle: 0,
    corners: [
      [x, 10],
      [x + w, 10],
      [x + w, 20],
      [x, 20],
    ],
    ...extra,
  };
}

const lineBreak = (): PdfChar[] => [
  { text: "\r", generated: true, angle: 0, corners: null },
  { text: "\n", generated: true, angle: 0, corners: null },
];

test("a line's characters are one run, its break the run's eol, and the runs spell the text", () => {
  const second = (c: PdfChar): PdfChar => ({
    ...c,
    corners: c.corners?.map(([x, y]) => [x, y + 15] as const) ?? null,
  });
  const runs = textRunsOf([
    at("H", 0),
    at("i", 6),
    { text: " ", generated: true, angle: 0, corners: null },
    at("y", 16),
    ...lineBreak(),
    second(at("O", 0)),
    second(at("k", 6)),
  ]);
  expect(runs.map((run) => run.text)).toEqual(["Hi y", "Ok"]);
  expect(runs[0]).toMatchObject({ left: 0, top: 10, width: 22, height: 10, eol: true });
  expect(runs[0]?.edges).toEqual([0, 6, 12, 16, 22]);
  expect(runs[1]).toMatchObject({ left: 0, top: 25, width: 12, height: 10 });
  expect(runs[1]?.eol).toBeUndefined();
  expect(runs[0]?.angle).toBeUndefined();
});

test("a leading space with no box is dropped, and a character set back starts a new run", () => {
  const runs = textRunsOf([
    { text: " ", generated: true, angle: 0, corners: null },
    at("a", 100),
    at("b", 106),
    at("c", 10),
  ]);
  expect(runs.map((run) => run.text)).toEqual(["ab", "c"]);
  expect(runs[1]?.eol).toBeUndefined();
});

test("a surrogate pair is two offsets of the run's text", () => {
  const runs = textRunsOf([at("a", 0), at("😀", 6, 10), at("b", 16)]);
  expect(runs[0]?.text).toBe("a😀b");
  expect(runs[0]?.edges).toEqual([0, 6, 16, 16, 22]);
});

test("text turned a quarter turn reads along its own axis", () => {
  // Characters running down the page, each 6 along and 10 across.
  const down = (text: string, y: number): PdfChar => ({
    text,
    generated: false,
    angle: Math.PI / 2,
    corners: [
      [10, y],
      [20, y],
      [20, y + 6],
      [10, y + 6],
    ],
  });
  const runs = textRunsOf([down("a", 0), down("b", 6)]);
  expect(runs).toHaveLength(1);
  const run = runs[0];
  expect(run?.text).toBe("ab");
  expect(run?.width).toBeCloseTo(12);
  expect(run?.height).toBeCloseTo(10);
  expect(run?.angle).toBeCloseTo(Math.PI / 2);
  // The corner the run turns about: its start, at the top of its line.
  expect(run?.left).toBeCloseTo(20);
  expect(run?.top).toBeCloseTo(0);
});
