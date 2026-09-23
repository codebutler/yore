import { describe, expect, test } from "bun:test";
import {
  ANCHOR_OPTIONS,
  anchorValue,
  anchoredRect,
  flexOf,
  flowOf,
  flowedSizeKeys,
  parseAnchor,
} from "./layout.ts";

describe("anchors", () => {
  const rect = { x: 10, y: 20, width: 100, height: 30 };
  const was = { width: 400, height: 300 },
    now = { width: 500, height: 350 };
  test("each edge keeps its distance; both stretch; neither keeps the middle", () => {
    expect(anchoredRect(rect, parseAnchor("top left"), was, now)).toEqual(rect);
    expect(anchoredRect(rect, parseAnchor("bottom right"), was, now)).toEqual({
      x: 110,
      y: 70,
      width: 100,
      height: 30,
    });
    expect(anchoredRect(rect, parseAnchor("top bottom left right"), was, now)).toEqual({
      x: 10,
      y: 20,
      width: 200,
      height: 80,
    });
    expect(anchoredRect(rect, parseAnchor("none"), was, now)).toEqual({
      x: 60,
      y: 45,
      width: 100,
      height: 30,
    });
    // Stretching never goes below the minimum.
    expect(
      anchoredRect(
        rect,
        parseAnchor("left right"),
        was,
        { width: 200, height: 300 },
        {
          width: 40,
          height: 1,
        },
      ).width,
    ).toBe(40);
  });
  test("values round-trip and every combination is offered", () => {
    expect(anchorValue(parseAnchor("right top"))).toBe("top right");
    expect(anchorValue(parseAnchor(null))).toBe("top left");
    expect(anchorValue(parseAnchor("none"))).toBe("none");
    expect(new Set(ANCHOR_OPTIONS.map((o) => anchorValue(parseAnchor(o.value)))).size).toBe(16);
  });
});

describe("flow sizing", () => {
  const row = flowOf("row", { spacing: 4, padding: 2, justify: "end", align: "center" });
  test("Row/Column props, with defaults for anything missing", () => {
    expect(row).toEqual({ direction: "row", gap: 4, padding: 2, justify: "end", align: "center" });
    expect(flowOf("column", {})).toEqual({
      direction: "column",
      gap: 6,
      padding: 6,
      justify: "start",
      align: "start",
    });
  });
  test("Fixed, Fill and Grow; Align = Stretch stretches everything", () => {
    expect(flexOf({}, row)).toEqual({ grow: 0, stretch: false });
    expect(flexOf({ sizing: "fill" }, row)).toEqual({ grow: 1, stretch: true });
    expect(flexOf({ sizing: "grow", weight: 3 }, row)).toEqual({ grow: 3, stretch: false });
    expect(flexOf({}, { ...row, align: "stretch" })).toEqual({ grow: 0, stretch: true });
    expect(flowedSizeKeys({}, row)).toEqual({ width: true, height: true });
    expect(flowedSizeKeys({ sizing: "grow" }, row)).toEqual({ width: false, height: true });
    expect(flowedSizeKeys({ sizing: "fill" }, flowOf("column", {}))).toEqual({
      width: false,
      height: false,
    });
  });
});
