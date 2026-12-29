import { expect, test } from "bun:test";
import { boxAround, joinedChange, pictureChange } from "./picture-change.ts";
import type { PaintSpec, PictureCommand } from "./surfaces.ts";

const paint: PaintSpec = {
  color: "#ffffff",
  alpha: 1,
  mode: "fill",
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
};
const glow: PaintSpec = {
  ...paint,
  imageFilter: { kind: "shadow", dx: 0, dy: 0, sigma: 6, color: "#ffffff", only: false },
};
const font = { name: "", size: 64, bold: false, italic: false, underline: false };
const screen = { width: 1280, height: 800 };
const width = (text: string) => text.length * 20;
const clear: PictureCommand = { op: "clear", args: [null] };
const rect = (x: number, y: number, over: Partial<PaintSpec> = {}): PictureCommand => ({
  op: "drawRect",
  args: [x, y, 10, 10, { ...paint, ...over }],
});
const change = (before: PictureCommand[], after: PictureCommand[]) =>
  pictureChange(before, after, screen, width);

test("a logo that moves changes where it was and where it is, its glow included", () => {
  const logo = (x: number): PictureCommand => ({
    op: "drawText",
    args: ["yore", x, 200, glow, font],
  });
  const moved = change([clear, logo(100)], [clear, logo(102)]);
  const box = boxAround(moved?.boxes ?? []);
  expect(box?.left).toBeLessThanOrEqual(100 - 18);
  expect(box?.right).toBeGreaterThanOrEqual(102 + 80 + 18);
  expect(box?.top).toBeLessThanOrEqual(200 - 64 - 18);
  expect((box?.right ?? 0) - (box?.left ?? 0)).toBeLessThan(screen.width / 3);
});

test("only the steps that differ count, wherever they stand", () => {
  expect(change([clear, rect(0, 0)], [clear, rect(0, 0)])?.boxes).toEqual([]);
  const between = change(
    [clear, rect(0, 0), rect(50, 50), rect(300, 300)],
    [clear, rect(0, 0), rect(70, 50), rect(300, 300)],
  );
  expect(boxAround(between?.boxes ?? [])).toEqual({ left: 50, top: 50, right: 80, bottom: 60 });
  // One more, one less.
  expect(change([clear], [clear, rect(20, 20)])?.boxes).toHaveLength(1);
  expect(change([clear, rect(20, 20)], [clear])?.boxes).toHaveLength(1);
});

test("a step is where its transform puts it, and another transform moves it", () => {
  const under = (dx: number): PictureCommand[] => [
    clear,
    { op: "save", args: [] },
    { op: "translate", args: [dx, 0] },
    { op: "scale", args: [2, 2] },
    rect(5, 5),
    { op: "restore", args: [] },
    rect(500, 500),
  ];
  expect(boxAround(change(under(100), under(200))?.boxes ?? [])).toEqual({
    left: 110,
    top: 10,
    right: 230,
    bottom: 30,
  });
});

test("a line's width and its corners are part of it", () => {
  const stroke = change([clear], [clear, rect(100, 100, { mode: "stroke", strokeWidth: 10 })]);
  expect(boxAround(stroke?.boxes ?? [])?.left).toBeLessThanOrEqual(100 - 5);
});

test("a line has its width with a paint that fills, too, and a scale widens it", () => {
  const filling = { ...paint, strokeWidth: 8 };
  const steps: PictureCommand[] = [
    { op: "drawLine", args: [10, 20, 30, 20, filling] },
    { op: "drawPoints", args: ["lines", [10, 20, 30, 20], filling] },
    { op: "line", x0: 10, y0: 20, x1: 30, y1: 20, paint: filling },
  ];
  for (const step of steps) {
    const scaled: PictureCommand[] = [clear, { op: "scale", args: [4, 4] }, step];
    const box = boxAround(change([clear], scaled)?.boxes ?? []);
    expect(box?.top).toBeLessThanOrEqual((20 - 4) * 4);
    expect(box?.bottom).toBeGreaterThanOrEqual((20 + 4) * 4);
  }
});

test("what may reach anywhere is all of the canvas", () => {
  expect(change([clear], [{ op: "clear", args: ["#000000"] }])).toBeNull();
  expect(change([clear], [clear, { op: "drawPaint", args: [paint] }])).toBeNull();
  const layered: PictureCommand[] = [clear, { op: "saveLayer", args: [null] }, rect(0, 0)];
  expect(change(layered, layered)).toBeNull();
  const many = Array.from({ length: 1000 }, (_, i) => rect(i, 0));
  expect(change(many, many)).toBeNull();
  expect(change([clear], [clear, rect(NaN, 0)])).toBeNull();
});

test("pixels that came anew are others, and are not looked at one by one", () => {
  const data = new Proxy(new Uint8Array(4 * 100), {
    ownKeys() {
      throw new Error("looked at each");
    },
  });
  const frame = (pixels: { width: number; height: number; data: Uint8Array }): PictureCommand[] => [
    clear,
    { op: "drawPixels", args: [pixels, 30, 40, null, null, null] },
  ];
  const first = { width: 10, height: 10, data };
  expect(boxAround(change(frame(first), frame({ ...first }))?.boxes ?? [])).toEqual({
    left: 30,
    top: 40,
    right: 40,
    bottom: 50,
  });
  expect(change(frame(first), frame(first))?.boxes).toEqual([]);
});

test("a clip that changed changes what it cuts", () => {
  const cut = (at: number): PictureCommand[] => [
    clear,
    { op: "clipRect", args: [0, 0, at, 100, false] },
    rect(40, 40),
  ];
  expect(change(cut(45), cut(48))?.boxes).toHaveLength(2);
  expect(change(cut(45), cut(45))?.boxes).toHaveLength(0);
});

test("changes add up, and one of an unknown reach stays so", () => {
  const one = { ...screen, boxes: [{ left: 0, top: 0, right: 1, bottom: 1 }] };
  const two = { ...screen, boxes: [{ left: 5, top: 5, right: 6, bottom: 6 }] };
  expect(joinedChange(one, two)?.boxes).toHaveLength(2);
  expect(joinedChange(one, null)).toBeNull();
  expect(joinedChange(one, { ...two, width: 1 })).toBeNull();
  let all: ReturnType<typeof joinedChange> = one;
  for (let i = 0; i < 20; i++) all = joinedChange(all, two);
  expect(all?.boxes.length).toBeLessThanOrEqual(6);
  expect(boxAround(all?.boxes ?? [])).toEqual({ left: 0, top: 0, right: 6, bottom: 6 });
});
