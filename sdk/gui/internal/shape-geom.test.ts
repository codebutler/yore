import { describe, expect, test } from "bun:test";
import { foregroundColor } from "./widgets/widget.ts";
import { lineScene, shapeBox, shapeScene } from "./shape-geom.ts";
import { colorPaint } from "../canvas-surface.ts";

describe("Shape and Line geometry", () => {
  test("square kinds centre their square; strokes stay inside", () => {
    expect(shapeBox("circle", 100, 60)).toEqual({ x: 20, y: 0, width: 60, height: 60 });
    expect(shapeBox("oval", 100, 60)).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    const [oval] = shapeScene(
      { shape: "circle", fill: null, border: colorPaint(foregroundColor()), borderWidth: 4 },
      100,
      60,
    );
    expect(oval).toMatchObject({ type: "ellipse", center: [50, 30], radius: [28, 28] });
    expect(
      shapeScene({ shape: "rectangle", fill: null, border: null, borderWidth: 1 }, 10, 10),
    ).toEqual([]);
    const [rounded] = shapeScene(
      {
        shape: "roundedRectangle",
        fill: colorPaint(foregroundColor()),
        border: null,
        borderWidth: 1,
      },
      60,
      30,
    );
    expect(rounded).toMatchObject({ type: "path" });
  });

  test("lines cross the rectangle the chosen way", () => {
    const color = colorPaint(foregroundColor());
    expect(
      lineScene({ direction: "horizontal", color: colorPaint(color), width: 2 }, 100, 10)[0],
    ).toMatchObject({
      from: [0, 5],
      to: [100, 5],
    });
    expect(
      lineScene({ direction: "up", color: colorPaint(color), width: 2 }, 100, 10)[0],
    ).toMatchObject({
      from: [1, 9],
      to: [99, 1],
    });
  });
});
