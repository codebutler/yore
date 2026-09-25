import { describe, expect, test } from "bun:test";
import { EMPTY_DRAWING, drawCall, drawingScene, penOf } from "./drawing.ts";

const pen = penOf({ foreColor: null, drawWidth: 2, fontSize: 10 });

describe("PictureBox drawing", () => {
  test("graphics methods reduce onto ops; line and pset move the pen, print moves a line down", () => {
    let d = drawCall(EMPTY_DRAWING, "line", [0, 0, 10, 20], pen);
    expect([d.currentX, d.currentY]).toEqual([10, 20]);
    d = drawCall(d, "circle", [50, 50, 10, "#FF0000"], pen);
    d = drawCall(d, "pset", [3, 4], pen);
    expect([d.currentX, d.currentY]).toEqual([3, 4]);
    d = drawCall(d, "print", ["hi"], pen);
    expect([d.currentX, d.currentY]).toEqual([0, 16]);
    d = drawCall(d, "fillBox", [1, 2, 3, 4, "#00ff00"], pen);
    expect(d.ops.map((op) => op.kind)).toEqual(["line", "circle", "pset", "text", "box"]);
    expect(d.ops[1]).toMatchObject({ color: "#ff0000", width: 2, filled: false });
    const scene = drawingScene(d);
    expect(scene.map((p) => p.type)).toEqual(["line", "circle", "rectangle", "text", "rectangle"]);
    expect(drawCall(d, "cls", [], pen)).toBe(EMPTY_DRAWING);
  });

  test("bad arguments are readable errors", () => {
    expect(() => drawCall(EMPTY_DRAWING, "line", [0, "a", 1, 1], pen)).toThrow(
      /y1 must be a number/,
    );
    expect(() => drawCall(EMPTY_DRAWING, "circle", [0, 0, 5, "red"], pen)).toThrow(
      /must be a Color/,
    );
    expect(() => drawCall(EMPTY_DRAWING, "spray", [], pen)).toThrow(/no method spray/);
  });
});
