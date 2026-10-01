// Shape and Line geometry — pure, bun-tested: a look + the widget's size →
// what a drawing thread's picture draws (PictureCommand[], a program's own
// thread) or, with none, what the renderer composites as a scene
// (CanvasPrimitive[]). Strokes sit INSIDE the rectangle (inset by half the
// width), so a thick border never clips at the control's edge.

import type { CanvasPrimitive, ThemeColor } from "../../platform/renderer/types.ts";
import type { CornerRadii, PaintSpec, PictureCommand } from "../../platform/drawing/surfaces.ts";

export type ShapeFigure =
  | "rectangle"
  | "square"
  | "oval"
  | "circle"
  | "roundedRectangle"
  | "roundedSquare";

export type LineDirection = "horizontal" | "vertical" | "down" | "up";

/** The box a shape occupies: the whole rectangle, or its centred square. */
export function shapeBox(
  shape: ShapeFigure,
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
  shape: ShapeFigure,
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
  const [from, to] = ends[direction] ?? ends.horizontal;
  return { from, to };
}

const ROUND_DIVISOR = 6;

/** A rounded corner's radius for a box that size (matches the old scene's). */
function roundedRadius(width: number, height: number): number {
  return Math.min(width, height) / ROUND_DIVISOR;
}

// --- Scene route: no drawing thread (design time), composited by the
// renderer with no program code running. ---

export interface ShapeLook {
  readonly shape: ShapeFigure;
  /** null = transparent inside. */
  readonly fill: ThemeColor | null;
  /** null = no outline. */
  readonly border: ThemeColor | null;
  readonly borderWidth: number;
}

export interface LineLook {
  readonly direction: LineDirection;
  readonly color: ThemeColor;
  readonly width: number;
}

export function shapeScene(look: ShapeLook, width: number, height: number): CanvasPrimitive[] {
  if (!look.fill && !look.border) return [];
  const box = look.border
    ? shapeStrokeBox(look.shape, width, height, look.borderWidth)
    : shapeBox(look.shape, width, height);
  const paint = {
    ...(look.fill ? { fill: look.fill } : {}),
    ...(look.border ? { stroke: look.border, strokeWidth: look.borderWidth } : {}),
  };
  if (look.shape === "oval" || look.shape === "circle") {
    return [
      {
        type: "ellipse",
        center: [box.x + box.width / 2, box.y + box.height / 2],
        radius: [box.width / 2, box.height / 2],
        ...paint,
      },
    ];
  }
  if (look.shape === "roundedRectangle" || look.shape === "roundedSquare") {
    const r = roundedRadius(box.width, box.height);
    const { x, y, width: w, height: h } = box;
    return [
      {
        type: "path",
        commands: [
          { type: "move", to: [x + r, y] },
          { type: "line", to: [x + w - r, y] },
          {
            type: "arc",
            center: [x + w - r, y + r],
            radius: r,
            startAngle: -Math.PI / 2,
            endAngle: 0,
          },
          { type: "line", to: [x + w, y + h - r] },
          {
            type: "arc",
            center: [x + w - r, y + h - r],
            radius: r,
            startAngle: 0,
            endAngle: Math.PI / 2,
          },
          { type: "line", to: [x + r, y + h] },
          {
            type: "arc",
            center: [x + r, y + h - r],
            radius: r,
            startAngle: Math.PI / 2,
            endAngle: Math.PI,
          },
          { type: "line", to: [x, y + r] },
          {
            type: "arc",
            center: [x + r, y + r],
            radius: r,
            startAngle: Math.PI,
            endAngle: (3 * Math.PI) / 2,
          },
          { type: "close" },
        ],
        ...paint,
      },
    ];
  }
  const { x, y, width: w, height: h } = box;
  return [
    {
      type: "path",
      commands: [
        { type: "move", to: [x, y] },
        { type: "line", to: [x + w, y] },
        { type: "line", to: [x + w, y + h] },
        { type: "line", to: [x, y + h] },
        { type: "close" },
      ],
      ...paint,
    },
  ];
}

export function lineScene(look: LineLook, width: number, height: number): CanvasPrimitive[] {
  const { from, to } = lineEndpoints(look.direction, width, height, look.width);
  return [{ type: "line", from, to, color: look.color, width: look.width, cap: "butt" }];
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

function paintSpec(color: string, stroke: number | null): PaintSpec {
  return {
    ...DEFAULT_PAINT,
    color,
    ...(stroke === null ? {} : { mode: "stroke", strokeWidth: stroke }),
  };
}

export interface ShapePictureLook {
  readonly shape: ShapeFigure;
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
  if (look.fill) commands.push(commandFor(paintSpec(look.fill, null)));
  if (look.border) commands.push(commandFor(paintSpec(look.border, look.borderWidth)));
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
      paint: paintSpec(look.color, look.width),
    },
  ];
}
