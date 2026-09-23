import { expect, test } from "bun:test";
import { fittedSheetFrameHeight, sheetGlueRects, sheetLayout } from "./sheet-layout.ts";

test("fitted sheet height drops a frozen titlebar and never grows", () => {
  expect(fittedSheetFrameHeight(120, 99.2)).toBe(100);
  expect(fittedSheetFrameHeight(100, 99.6)).toBe(null);
  expect(fittedSheetFrameHeight(80, 120)).toBe(null);
  expect(fittedSheetFrameHeight(80, 0)).toBe(null);
  expect(fittedSheetFrameHeight(Number.NaN, 40)).toBe(null);
});

test("a large sheet moves its parent up and inward while staying attached", () => {
  expect(
    sheetLayout(
      { left: 16, top: 455, width: 360, height: 122 },
      { width: 600, height: 460 },
      { left: 0, top: 0, right: 1280, bottom: 605 },
      20,
    ),
  ).toEqual({ parentLeft: 132, parentTop: 113, sheetLeft: 12, sheetTop: 133 });
});

test("glue rects hang the sheet and neck off the live parent titlebar", () => {
  expect(
    sheetGlueRects(
      { left: 16, top: 455, width: 360, height: 122 },
      { width: 600, height: 460 },
      20,
    ),
  ).toEqual({
    sheet: { left: -104, top: 475, width: 600, height: 460 },
    neck: { left: 16, top: 475, width: 360, height: 0 },
  });
  expect(
    sheetGlueRects(
      { left: 132, top: 113, width: 360, height: 122 },
      { width: 600, height: 460 },
      20,
    ),
  ).toEqual({
    sheet: { left: 12, top: 133, width: 600, height: 460 },
    neck: { left: 132, top: 133, width: 360, height: 0 },
  });
});

test("a fitting sheet leaves its parent in place", () => {
  expect(
    sheetLayout(
      { left: 300, top: 100, width: 400, height: 180 },
      { width: 300, height: 200 },
      { left: 0, top: 0, right: 1000, bottom: 700 },
      20,
    ),
  ).toEqual({ parentLeft: 300, parentTop: 100, sheetLeft: 350, sheetTop: 120 });
});
