import { describe, expect, test } from "bun:test";
import {
  ANCHOR_OPTIONS,
  anchorValue,
  anchoredRect,
  axisAnchors,
  effectiveAnchors,
  flowDirection,
  flowOf,
  hostSizing,
  modesOf,
  parseAnchor,
  realizedModes,
} from "./layout.ts";
import { controlShape } from "./controls/catalog.ts";

/** The rows a Box declares make it flow (`@wren-container flow=…`). */
const BOX = controlShape("Box").flowBy;

describe("anchors", () => {
  test("an Anchor is the toolkit's per-axis anchors: the edge pinned, or the middle", () => {
    expect(axisAnchors({})).toEqual({ horizontal: "start", vertical: "start" });
    expect(axisAnchors({ anchor: "bottom right" })).toEqual({
      horizontal: "end",
      vertical: "end",
    });
    expect(axisAnchors({ anchor: "top" })).toEqual({ horizontal: "center", vertical: "start" });
    expect(axisAnchors({ anchor: "none" })).toEqual({
      horizontal: "center",
      vertical: "center",
    });
  });
  const rect = { x: 10, y: 20, width: 100, height: 30 };
  const was = { width: 400, height: 300 },
    now = { width: 500, height: 350 };
  test("each pinned edge keeps its distance; a Fill axis stretches; none keeps the middle", () => {
    expect(anchoredRect(rect, parseAnchor("top left"), was, now)).toEqual(rect);
    expect(anchoredRect(rect, parseAnchor("bottom right"), was, now)).toEqual({
      x: 110,
      y: 70,
      width: 100,
      height: 30,
    });
    const filling = effectiveAnchors({ widthSizing: "fill", heightSizing: "fill" });
    expect(anchoredRect(rect, filling, was, now)).toEqual({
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
        effectiveAnchors({ widthSizing: "fill" }),
        was,
        { width: 200, height: 300 },
        {
          width: 40,
          height: 1,
        },
      ).width,
    ).toBe(40);
  });
  test("an Anchor pins one edge per axis: stretching is Fill's alone", () => {
    expect(parseAnchor("top bottom left right")).toEqual({
      top: true,
      bottom: false,
      left: true,
      right: false,
    });
    // A Fill width follows both sides whatever the pin says; height keeps it.
    expect(effectiveAnchors({ anchor: "bottom right", widthSizing: "fill" })).toEqual({
      top: false,
      bottom: true,
      left: true,
      right: true,
    });
  });
  test("values round-trip and every pin combination is offered once", () => {
    expect(anchorValue(parseAnchor("right top"))).toBe("top right");
    expect(anchorValue(parseAnchor(null))).toBe("top left");
    expect(anchorValue(parseAnchor("none"))).toBe("none");
    expect(new Set(ANCHOR_OPTIONS.map((o) => anchorValue(parseAnchor(o.value)))).size).toBe(9);
  });
});

describe("sizing", () => {
  test("a flowing Box's props, with defaults for anything missing", () => {
    expect(flowOf("row", { gap: 4, padding: 2, justify: "end", items: "start" }, BOX)).toEqual({
      direction: "row",
      columns: 1,
      gap: 4,
      padding: 2,
      justify: "end",
      align: "start",
    });
    // A toolkit Row's own defaults; a value it does not know is its default.
    expect(flowOf("column", {}, BOX)).toEqual({
      direction: "column",
      columns: 1,
      gap: 0,
      padding: 0,
      justify: "start",
      align: "center",
    });
    expect(flowOf("column", { items: "sideways" }, BOX).align).toBe("center");
  });
  test("a grid's Row Sizes ride its flow; a row's or column's ignore them", () => {
    expect(flowOf("grid", { gridColumns: 2, gridRowSizes: "1 1 2" }, BOX).rowSizes).toBe("1 1 2");
    expect(flowOf("grid", {}, BOX).rowSizes).toBeUndefined();
    expect(flowOf("grid", { gridRowSizes: "" }, BOX).rowSizes).toBeUndefined();
    expect(flowOf("column", { gridRowSizes: "1 1 2" }, BOX).rowSizes).toBeUndefined();
    // A value the Box refuses is not carried.
    expect(flowOf("grid", { gridRowSizes: "1 x" }, BOX).rowSizes).toBeUndefined();
  });
  test("a placed container flows by the rows its @wren-container names, and only those", () => {
    expect(BOX).toEqual({ direction: "flow", columns: "gridColumns", rowSizes: "gridRowSizes" });
    expect(flowDirection({ flow: "grid" }, BOX)).toBe("grid");
    expect(flowDirection({ flow: "free" }, BOX)).toBeNull();
    // A container that declares no flow rows stays placed whatever it stores.
    expect(flowDirection({ flow: "row" }, undefined)).toBeNull();
    // The rows are the declaration's: another container's names would do.
    const other = { direction: "arrange", columns: "across" };
    expect(flowDirection({ arrange: "column" }, other)).toBe("column");
    expect(flowOf("grid", { across: 3 }, other).columns).toBe(3);
  });
  test("each axis is Fixed unless it says Hug or Fill", () => {
    expect(modesOf({})).toEqual({ width: "fixed", height: "fixed" });
    expect(modesOf({ widthSizing: "fill", heightSizing: "hug" })).toEqual({
      width: "fill",
      height: "hug",
    });
    expect(modesOf({ widthSizing: "grow" })).toEqual({ width: "fixed", height: "fixed" });
  });
  test("a host's toolkit sizing: Fixed at its size; a placed Fill stops at its minimum", () => {
    const size = { width: 120, height: 30 };
    expect(hostSizing({ width: "fill", height: "fixed" }, size)).toEqual({
      width: { mode: "fill" },
      height: { mode: "fixed", size: 30 },
    });
    expect(hostSizing({ width: "fill", height: "hug" }, size, { width: 16, height: 16 })).toEqual({
      width: { mode: "fill", min: 16 },
      height: { mode: "hug" },
    });
  });
  test("a Frame's Hug is laid out as the size the model gives it", () => {
    expect(realizedModes({ width: "hug", height: "fill" }, true)).toEqual({
      width: "fixed",
      height: "fill",
    });
    expect(realizedModes({ width: "hug", height: "fill" }, false)).toEqual({
      width: "hug",
      height: "fill",
    });
  });
});
