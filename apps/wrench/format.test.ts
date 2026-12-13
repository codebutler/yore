import { describe, expect, test } from "bun:test";
import {
  addControl,
  blankForm,
  setDesignFlag,
  setFormProp,
  type WindowDoc,
} from "../../sdk/wren/runtime/form-model.ts";
import {
  FORMAT_COMMANDS,
  applyFormat,
  formatEnabled,
  nudgeControls,
  type FormatCommandId,
} from "./format.ts";

/** Three buttons: a (10,10 100×30), b (150,40 80×20), c (300,100 60×40). */
function three(): WindowDoc {
  let doc = blankForm();
  for (const [id, x, y, width, height] of [
    ["a", 10, 10, 100, 30],
    ["b", 150, 40, 80, 20],
    ["c", 300, 100, 60, 40],
  ] as const) {
    doc = addControl(doc, "Button", { rect: { x, y, width, height }, id }).doc;
  }
  return doc;
}

const rects = (doc: WindowDoc) => doc.controls.map((c) => [c.id, c.x, c.y, c.width, c.height]);
const run = (id: FormatCommandId, ids = ["a", "b", "c"], doc = three()) =>
  rects(applyFormat(doc, ids, id, 10));

describe("Format commands", () => {
  test("every command has a unique id and icon", () => {
    expect(new Set(FORMAT_COMMANDS.map((c) => c.id)).size).toBe(FORMAT_COMMANDS.length);
    expect(new Set(FORMAT_COMMANDS.map((c) => c.icon)).size).toBe(FORMAT_COMMANDS.length);
  });

  test("align uses the FIRST selected control as the reference", () => {
    expect(run("align-left")).toEqual([
      ["a", 10, 10, 100, 30],
      ["b", 10, 40, 80, 20],
      ["c", 10, 100, 60, 40],
    ]);
    expect(run("align-left", ["c", "a", "b"])).toEqual([
      ["a", 300, 10, 100, 30],
      ["b", 300, 40, 80, 20],
      ["c", 300, 100, 60, 40],
    ]);
    expect(run("align-right")).toEqual([
      ["a", 10, 10, 100, 30],
      ["b", 30, 40, 80, 20],
      ["c", 50, 100, 60, 40],
    ]);
    expect(run("align-center")).toEqual([
      ["a", 10, 10, 100, 30],
      ["b", 20, 40, 80, 20],
      ["c", 30, 100, 60, 40],
    ]);
    expect(run("align-top").map((r) => r[2])).toEqual([10, 10, 10]);
    expect(run("align-middle").map((r) => r[2])).toEqual([10, 15, 5]);
    expect(run("align-bottom").map((r) => r[2])).toEqual([10, 20, 0]);
  });

  test("same size, size to grid, align to grid", () => {
    expect(run("same-width").map((r) => r[3])).toEqual([100, 100, 100]);
    expect(run("same-height").map((r) => r[4])).toEqual([30, 30, 30]);
    expect(run("same-both").map((r) => [r[3], r[4]])).toEqual([
      [100, 30],
      [100, 30],
      [100, 30],
    ]);
    const odd = addControl(blankForm(), "Button", {
      rect: { x: 13, y: 27, width: 84, height: 26 },
      id: "o",
    }).doc;
    expect(run("size-grid", ["o"], odd)).toEqual([["o", 13, 27, 80, 30]]);
    expect(run("align-grid", ["o"], odd)).toEqual([["o", 10, 30, 84, 26]]);
  });

  test("spacing: equal keeps the ends, increase/decrease by a grid step, remove closes gaps", () => {
    // Widths 100+80+60 = 240 over a 350 span → gaps of 55.
    expect(run("hspace-equal").map((r) => r[1])).toEqual([10, 165, 300]);
    expect(run("hspace-increase").map((r) => r[1])).toEqual([10, 160, 320]);
    expect(run("hspace-decrease").map((r) => r[1])).toEqual([10, 140, 280]);
    expect(run("hspace-remove").map((r) => r[1])).toEqual([10, 110, 190]);
    expect(run("vspace-remove").map((r) => r[2])).toEqual([10, 40, 60]);
    expect(run("vspace-equal").map((r) => r[2])).toEqual([10, 60, 100]);
  });

  test("center in form moves the selection as one rigid group", () => {
    // Union x 10..360 (350 wide) in 480 starts at 65; y 10..140 in 320 at 95.
    expect(run("center-horizontal").map((r) => r[1])).toEqual([65, 205, 355]);
    expect(run("center-vertical").map((r) => r[2])).toEqual([95, 125, 185]);
  });

  test("enablement follows the selection size; a locked form arranges nothing", () => {
    const doc = three();
    expect(formatEnabled(doc, ["a"], "align-left")).toBe(false);
    expect(formatEnabled(doc, ["a", "b"], "align-left")).toBe(true);
    expect(formatEnabled(doc, ["a", "b"], "hspace-equal")).toBe(false);
    expect(formatEnabled(doc, [], "lock")).toBe(true);
    const locked = applyFormat(doc, [], "lock", 10);
    expect(locked.form.locked).toBe(true);
    expect(formatEnabled(locked, ["a", "b"], "align-left")).toBe(false);
    expect(applyFormat(locked, ["a", "b"], "align-left", 10)).toBe(locked);
    expect(applyFormat(locked, [], "lock", 10).form.locked).toBe(false);
  });

  test("a per-control lock does not count toward format enablement", () => {
    const doc = setDesignFlag(three(), "b", "locked", true);
    expect(formatEnabled(doc, ["b"], "align-grid")).toBe(false);
    expect(formatEnabled(doc, ["b"], "center-horizontal")).toBe(false);
    expect(formatEnabled(doc, ["a", "b"], "align-left")).toBe(false);
    expect(applyFormat(doc, ["a", "b"], "align-left", 10)).toBe(doc);
    // The unlocked pair still aligns; the locked control stays put.
    expect(formatEnabled(doc, ["a", "b", "c"], "align-left")).toBe(true);
    expect(run("align-left", ["a", "b", "c"], doc)).toEqual([
      ["a", 10, 10, 100, 30],
      ["b", 150, 40, 80, 20],
      ["c", 10, 100, 60, 40],
    ]);
    // One unlocked control can still be centered in the form.
    expect(formatEnabled(doc, ["a", "b"], "center-horizontal")).toBe(true);
  });

  test("a no-op command returns the same document", () => {
    const doc = three();
    expect(applyFormat(doc, ["a"], "align-left", 10)).toBe(doc);
  });
});

describe("nudgeControls", () => {
  const key = { dx: 1, dy: 0, ctrl: false, shift: false };
  test("arrows move by the grid step; Ctrl by 1 px; Shift resizes", () => {
    expect(rects(nudgeControls(three(), ["a"], key, 10))[0]).toEqual(["a", 20, 10, 100, 30]);
    expect(rects(nudgeControls(three(), ["a"], { ...key, ctrl: true }, 10))[0]).toEqual([
      "a",
      11,
      10,
      100,
      30,
    ]);
    expect(
      rects(nudgeControls(three(), ["a"], { dx: 0, dy: 1, ctrl: false, shift: true }, 10))[0],
    ).toEqual(["a", 10, 10, 100, 40]);
  });
  test("the group is clamped to the form, and a locked form does not move", () => {
    const doc = three();
    const left = nudgeControls(doc, ["a", "b"], { ...key, dx: -1 }, 20);
    expect(rects(left).slice(0, 2)).toEqual([
      ["a", 0, 10, 100, 30],
      ["b", 140, 40, 80, 20],
    ]);
    const locked = setFormProp(doc, "locked", true);
    expect(nudgeControls(locked, ["a"], key, 10)).toBe(locked);
  });
});
