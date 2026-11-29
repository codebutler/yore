// Shape and Line geometry — pure, bun-tested: a look + the widget's size →
// the picture a drawing thread draws (PictureCommand[]). Strokes sit INSIDE
// the rectangle (inset by half the width), so a thick border never clips at
// the control's edge.

import { propertyAt } from "../../std/record.ts";
import type { CornerRadii, PaintSpec, PictureCommand } from "../../platform/drawing/surfaces.ts";

/** A figure with an inside: what `shapePicture` draws. */
export type AreaFigure =
  | "rectangle"
  | "square"
  | "oval"
  | "circle"
  | "roundedRectangle"
  | "roundedSquare";

/** A line across the box: what `linePicture` draws. */
export type LineFigure = "horizontalLine" | "verticalLine" | "diagonalDown" | "diagonalUp";

/** Every figure a Shape draws. */
export type ShapeFigure = AreaFigure | LineFigure;

/** Whether a figure is a line (it has no inside to fill). */
export function isLineFigure(figure: ShapeFigure): figure is LineFigure {
  return (
    figure === "horizontalLine" ||
    figure === "verticalLine" ||
    figure === "diagonalDown" ||
    figure === "diagonalUp"
  );
}

/** The direction a line figure crosses its box. */
export function lineDirection(figure: LineFigure): LineDirection {
  return figure === "horizontalLine"
    ? "horizontal"
    : figure === "verticalLine"
      ? "vertical"
      : figure === "diagonalDown"
        ? "down"
        : "up";
}

export type LineDirection = "horizontal" | "vertical" | "down" | "up";

/** The box a shape occupies: the whole rectangle, or its centred square. */
export function shapeBox(
  shape: AreaFigure,
  width: number,
  height: number,
): { x: number; y: number; width: number; height: number } {
  if (shape === "square" || shape === "circle" || shape === "roundedSquare") {
    const side = Math.min(width, height);
    return { x: (width - side) / 2, y: (height - side) / 2, width: side, height: side };
  }
  return { x: 0, y: 0, width, height };
}

/** `shapeBox`, inset by half a border's width so a stroke of that width sits
 *  entirely inside the original box (0 with no border). */
export function shapeStrokeBox(
  shape: AreaFigure,
  width: number,
  height: number,
  borderWidth: number,
): { x: number; y: number; width: number; height: number } {
  const box = shapeBox(shape, width, height);
  const inset = borderWidth / 2;
  return {
    x: box.x + inset,
    y: box.y + inset,
    width: Math.max(0, box.width - inset * 2),
    height: Math.max(0, box.height - inset * 2),
  };
}

/** The two ends of a Line across a `width` × `height` box, `strokeWidth`
 *  pixels wide (insets diagonals so the stroke doesn't clip the corners). */
export function lineEndpoints(
  direction: LineDirection,
  width: number,
  height: number,
  strokeWidth: number,
): { from: readonly [number, number]; to: readonly [number, number] } {
  const half = strokeWidth / 2;
  const ends: Record<LineDirection, [[number, number], [number, number]]> = {
    horizontal: [
      [0, height / 2],
      [width, height / 2],
    ],
    vertical: [
      [width / 2, 0],
      [width / 2, height],
    ],
    down: [
      [half, half],
      [width - half, height - half],
    ],
    up: [
      [half, height - half],
      [width - half, half],
    ],
  };
  const [from, to] = propertyAt(ends, direction) ?? ends.horizontal;
  return { from, to };
}

const ROUND_DIVISOR = 6;

/** A rounded corner's radius for a box that size . */
function roundedRadius(width: number, height: number): number {
  return Math.min(width, height) / ROUND_DIVISOR;
}

// --- Picture route: a program's own drawing thread (a Wren program running,
// or a TypeScript app's painter worker) draws a retained PictureCommand[]. ---

const DEFAULT_PAINT: PaintSpec = {
  color: "foreground",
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

export function picturePaint(color: string, stroke: number | null = null): PaintSpec {
  return {
    ...DEFAULT_PAINT,
    color,
    ...(stroke === null ? {} : { mode: "stroke", strokeWidth: stroke }),
  };
}

export interface ShapePictureLook {
  readonly shape: AreaFigure;
  /** null = transparent inside. The `Color` text form (`Color.toString()`). */
  readonly fill: string | null;
  /** null = no outline. */
  readonly border: string | null;
  readonly borderWidth: number;
}

export interface LinePictureLook {
  readonly direction: LineDirection;
  readonly color: string;
  readonly width: number;
}

export function shapePicture(
  look: ShapePictureLook,
  width: number,
  height: number,
): PictureCommand[] {
  if (!look.fill && !look.border) return [];
  const box = look.border
    ? shapeStrokeBox(look.shape, width, height, look.borderWidth)
    : shapeBox(look.shape, width, height);
  const commandFor = (paint: PaintSpec): PictureCommand => {
    if (look.shape === "oval" || look.shape === "circle")
      return { op: "oval", x: box.x, y: box.y, width: box.width, height: box.height, paint };
    if (look.shape === "roundedRectangle" || look.shape === "roundedSquare") {
      const r = roundedRadius(box.width, box.height);
      return {
        op: "rrect",
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        radii: [r, r, r, r] as CornerRadii,
        paint,
      };
    }
    return { op: "rect", x: box.x, y: box.y, width: box.width, height: box.height, paint };
  };
  const commands: PictureCommand[] = [];
  if (look.fill) commands.push(commandFor(picturePaint(look.fill, null)));
  if (look.border) commands.push(commandFor(picturePaint(look.border, look.borderWidth)));
  return commands;
}

export function linePicture(
  look: LinePictureLook,
  width: number,
  height: number,
): PictureCommand[] {
  const { from, to } = lineEndpoints(look.direction, width, height, look.width);
  return [
    {
      op: "line",
      x0: from[0],
      y0: from[1],
      x1: to[0],
      y1: to[1],
      paint: picturePaint(look.color, look.width),
    },
  ];
}
