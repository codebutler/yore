import { describe, expect, test } from "bun:test";
import { drawCallOf, penOf } from "./drawing.ts";

describe("PictureBox graphics methods", () => {
  test("each method is the toolkit's drawing call", () => {
    expect(drawCallOf("cls", [])).toEqual({ kind: "clear" });
    expect(drawCallOf("line", [0, 1, 2, 3])).toEqual({
      kind: "line",
      x1: 0,
      y1: 1,
      x2: 2,
      y2: 3,
      color: undefined,
    });
    expect(drawCallOf("pset", [3, 4])).toMatchObject({ kind: "point", x: 3, y: 4 });
    expect(drawCallOf("print", ["hi"])).toEqual({ kind: "text", text: "hi" });
    expect(drawCallOf("fillCircle", [1, 2, 3, "#FF0000"])).toMatchObject({ kind: "fillCircle" });
    expect(String(drawCallOf("fillCircle", [1, 2, 3, "#FF0000"]).kind)).toBe("fillCircle");
  });

  test("the pen follows ForeColor, DrawWidth and FontSize", () => {
    expect(penOf({ foreColor: "#336699", drawWidth: 3, fontSize: 12 })).toMatchObject({
      width: 3,
      textSize: 12,
    });
    expect(penOf({ foreColor: null }).color).toBeNull();
  });

  test("a bad colour or method is a readable error", () => {
    expect(() => drawCallOf("circle", [0, 0, 5, "red"])).toThrow(/must be a Color/);
    expect(() => drawCallOf("spray", [])).toThrow(/no method spray/);
  });
});
