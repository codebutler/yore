import { describe, expect, test } from "bun:test";
import { Color } from "../../std/color.ts";
import { EMPTY_DRAWING, draw, drawingScene, type DrawCall, type Drawing } from "./drawing.ts";
import { foregroundColor } from "./widgets/widget.ts";

const pen = { color: null, width: 2, textSize: 10 };
const red = Color.parse("#ff0000")!;
const green = Color.parse("#00ff00")!;

describe("PictureBox drawing", () => {
  test("calls reduce onto ops; line and point move the pen, text moves a line down", () => {
    const calls: DrawCall[] = [
      { kind: "line", x1: 0, y1: 0, x2: 10, y2: 20 },
      { kind: "circle", x: 50, y: 50, radius: 10, color: red },
      { kind: "point", x: 3, y: 4 },
      { kind: "text", text: "hi" },
      { kind: "fillBox", x: 1, y: 2, width: 3, height: 4, color: green },
    ];
    const pens: [number, number][] = [];
    let d: Drawing = EMPTY_DRAWING;
    for (const call of calls) {
      d = draw(d, call, pen);
      pens.push([d.penX, d.penY]);
    }
    expect(pens).toEqual([
      [10, 20],
      [10, 20],
      [3, 4],
      [0, 16],
      [0, 16],
    ]);
    expect(d.ops.map((op) => op.kind)).toEqual(["line", "circle", "point", "text", "box"]);
    expect(d.ops[1]).toMatchObject({ color: red, width: 2, filled: false });
    // A colour left out is the pen's (null: the foreground at paint time).
    expect(d.ops[0]).toMatchObject({ color: null });
    const scene = drawingScene(d, (c) => (c ? { hex: c.toString() } : foregroundColor()) as never);
    expect(scene.map((p) => p.type)).toEqual(["line", "circle", "rectangle", "text", "rectangle"]);
    expect(draw(d, { kind: "clear" }, pen)).toBe(EMPTY_DRAWING);
  });

  test("the pen's width and text size have floors", () => {
    const d = draw(
      EMPTY_DRAWING,
      { kind: "text", text: "x" },
      { color: null, width: 0, textSize: 2 },
    );
    expect(d.ops[0]).toMatchObject({ size: 6 });
    const l = draw(
      EMPTY_DRAWING,
      { kind: "line", x1: 0, y1: 0, x2: 1, y2: 1 },
      { ...pen, width: 0 },
    );
    expect(l.ops[0]).toMatchObject({ width: 1 });
  });
});
