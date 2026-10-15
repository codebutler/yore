import { expect, test } from "bun:test";
import type { PainterCommand } from "../../../platform/drawing/recording-surface.ts";
import type { PaintSpec } from "../../../platform/drawing/surfaces.ts";
import { frameQueries } from "./frame.ts";

const paint = (color: string, mode: "fill" | "stroke" = "fill"): PaintSpec => ({
  color,
  alpha: 1,
  mode,
  strokeWidth: 1,
  cap: "butt",
  join: "miter",
  miter: 4,
  antialias: true,
  blend: "sourceOver",
  shader: null,
  pathEffect: null,
  maskFilter: null,
  imageFilter: null,
});
const path = { kind: "verbs", verbs: [0, 0, 0, 1, 5, 5], fill: "winding" } as const;

const COMMANDS: PainterCommand[] = [
  { op: "drawRect", x: 1, y: 2, width: 3, height: 4, paint: paint("accent") },
  {
    op: "drawRoundRect",
    x: 5,
    y: 6,
    width: 7,
    height: 8,
    radii: [2, 2, 2, 2],
    paint: paint("#336699", "stroke"),
  },
  { op: "drawCircle", x: 50, y: 40, radius: 9, paint: paint("danger") },
  {
    op: "drawText",
    text: "hi",
    x: 10,
    y: 20,
    paint: paint("text"),
    font: { name: "VT323", size: 16, bold: false, italic: false, underline: false },
  },
  { op: "drawLine", x0: 0, y0: 1, x1: 20, y1: 21, paint: paint("accent") },
  { op: "drawPath", path, paint: paint("accent") },
  { op: "drawPath", path, paint: paint("accent") },
];

test("frameQueries reads rectangles, circles, text, lines and paths", () => {
  const q = frameQueries(COMMANDS);
  expect(q.rects).toEqual([
    { x: 1, y: 2, width: 3, height: 4, color: "accent", stroke: false },
    { x: 5, y: 6, width: 7, height: 8, color: "#336699", stroke: true },
  ]);
  expect(q.circles).toEqual([{ x: 50, y: 40, radius: 9, color: "danger" }]);
  expect(q.texts[0]).toMatchObject({ text: "hi", x: 10, y: 20, size: 16 });
  expect(q.lines).toEqual([{ x0: 0, y0: 1, x1: 20, y1: 21, color: "accent" }]);
  expect(q.paths).toBe(2);
});

test("textAt finds text by its recorded box (half the size per character, 4/5 above the baseline)", () => {
  const q = frameQueries(COMMANDS);
  expect(q.textAt(12, 15)).toBe("hi");
  expect(q.textAt(12, 25)).toBeNull();
  expect(q.textAt(27, 15)).toBeNull();
});

test("text with no font is measured at 16; the last text drawn over a point wins", () => {
  const q = frameQueries([
    { op: "drawText", text: "under", x: 0, y: 20, paint: paint("text"), font: null },
    { op: "drawText", text: "over", x: 0, y: 20, paint: paint("text"), font: null },
  ]);
  expect(q.texts.map((t) => t.size)).toEqual([16, 16]);
  expect(q.textAt(5, 15)).toBe("over");
  expect(q.textAt(36, 15)).toBe("under");
});
