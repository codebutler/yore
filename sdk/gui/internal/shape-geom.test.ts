import { describe, expect, test } from "bun:test";
import {
  lineEndpoints,
  linePicture,
  lineScene,
  shapeBox,
  shapePicture,
  shapeScene,
  shapeStrokeBox,
} from "./shape-geom.ts";

describe("Shape and Line geometry", () => {
  test("square kinds centre their square; others fill the box", () => {
    expect(shapeBox("circle", 100, 60)).toEqual({ x: 20, y: 0, width: 60, height: 60 });
    expect(shapeBox("oval", 100, 60)).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    expect(shapeBox("roundedSquare", 100, 60)).toEqual({ x: 20, y: 0, width: 60, height: 60 });
    expect(shapeBox("rectangle", 100, 60)).toEqual({ x: 0, y: 0, width: 100, height: 60 });
  });

  test("a stroke box is inset by half the border width, so the stroke stays inside", () => {
    expect(shapeStrokeBox("circle", 100, 60, 4)).toEqual({ x: 22, y: 2, width: 56, height: 56 });
    expect(shapeStrokeBox("rectangle", 10, 10, 0)).toEqual({ x: 0, y: 0, width: 10, height: 10 });
  });

  test("lines cross the rectangle the chosen way", () => {
    expect(lineEndpoints("horizontal", 100, 10, 2)).toEqual({ from: [0, 5], to: [100, 5] });
    expect(lineEndpoints("vertical", 100, 10, 2)).toEqual({ from: [50, 0], to: [50, 10] });
    expect(lineEndpoints("up", 100, 10, 2)).toEqual({ from: [1, 9], to: [99, 1] });
    expect(lineEndpoints("down", 100, 10, 2)).toEqual({ from: [1, 1], to: [99, 9] });
  });

  test("an unfilled, unstroked shape draws nothing, in either route", () => {
    const look = { shape: "rectangle" as const, fill: null, border: null, borderWidth: 1 };
    expect(shapePicture(look, 10, 10)).toEqual([]);
    expect(shapeScene(look, 10, 10)).toEqual([]);
  });

  test("a filled oval picture is one 'oval' command at the shape's box", () => {
    const commands = shapePicture(
      { shape: "oval", fill: "accent", border: null, borderWidth: 1 },
      100,
      60,
    );
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ op: "oval", x: 0, y: 0, width: 100, height: 60 });
    expect(commands[0]!.paint.color).toBe("accent");
    expect(commands[0]!.paint.mode).toBe("fill");
  });

  test("a stroked rounded rectangle picture is one 'rrect' command, inset for the border", () => {
    const commands = shapePicture(
      { shape: "roundedRectangle", fill: null, border: "#336699", borderWidth: 4 },
      100,
      60,
    );
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ op: "rrect", x: 2, y: 2, width: 96, height: 56 });
    expect(commands[0]!.paint).toMatchObject({ color: "#336699", mode: "stroke", strokeWidth: 4 });
  });

  test("a filled AND stroked circle picture emits both commands over the same box", () => {
    const commands = shapePicture(
      { shape: "circle", fill: "accent", border: "foreground", borderWidth: 2 },
      100,
      60,
    );
    expect(commands).toHaveLength(2);
    expect(commands[0]).toMatchObject({ op: "oval", x: 21, y: 1 });
    expect(commands[1]).toMatchObject({ op: "oval", x: 21, y: 1 });
  });

  test("a line picture is one 'line' command through its endpoints", () => {
    const commands = linePicture(
      { direction: "horizontal", color: "foreground", width: 2 },
      100,
      10,
    );
    expect(commands).toEqual([
      {
        op: "line",
        x0: 0,
        y0: 5,
        x1: 100,
        y1: 5,
        paint: expect.objectContaining({ color: "foreground", mode: "stroke", strokeWidth: 2 }),
      },
    ]);
  });

  test("the scene route draws the same shapes as CanvasPrimitives", () => {
    const ellipse = shapeScene(
      { shape: "oval", fill: { token: "accent", opacity: 1 }, border: null, borderWidth: 1 },
      100,
      60,
    );
    expect(ellipse).toEqual([
      {
        type: "ellipse",
        center: [50, 30],
        radius: [50, 30],
        fill: { token: "accent", opacity: 1 },
      },
    ]);
    const line = lineScene(
      { direction: "vertical", color: { token: "foreground", opacity: 1 }, width: 2 },
      100,
      10,
    );
    expect(line).toEqual([
      {
        type: "line",
        from: [50, 0],
        to: [50, 10],
        color: { token: "foreground", opacity: 1 },
        width: 2,
        cap: "butt",
      },
    ]);
  });
});
