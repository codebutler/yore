// PictureBox drawing — pure, bun-tested. VB6's graphics methods (Cls, Line,
// Circle, PSet, Print) reduce onto a list of closed drawing ops, which
// `drawingScene` turns into the toolkit Canvas's closed primitives. What was
// drawn stays until `cls()` (VB6 with AutoRedraw on); the PictureBox's Paint
// event is where a program redraws from scratch.
//
// Coordinates are pixels from the PictureBox's top-left. A colour is a
// "#rrggbb" string (the `Color` class's values), or null for ForeColor.

import {
  foregroundColor,
  hexColor,
  type CanvasPrimitive,
  type ThemeColor,
} from "../../../../sdk/gui/toolkit.ts";
import { HEX_COLOR } from "./appearance.ts";
import type { MethodSpec, PropValue } from "./types.ts";

export type DrawOp =
  | {
      readonly kind: "line";
      readonly from: readonly [number, number];
      readonly to: readonly [number, number];
      readonly color: string | null;
      readonly width: number;
    }
  | {
      readonly kind: "box";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly color: string | null;
      readonly lineWidth: number;
      readonly filled: boolean;
    }
  | {
      readonly kind: "circle";
      readonly x: number;
      readonly y: number;
      readonly radius: number;
      readonly color: string | null;
      readonly width: number;
      readonly filled: boolean;
    }
  | { readonly kind: "pset"; readonly x: number; readonly y: number; readonly color: string | null }
  | {
      readonly kind: "text";
      readonly x: number;
      readonly y: number;
      readonly text: string;
      readonly color: string | null;
      readonly size: number;
    };

export interface Drawing {
  readonly ops: readonly DrawOp[];
  /** Where the next `print` writes (VB6 CurrentX / CurrentY). */
  readonly currentX: number;
  readonly currentY: number;
}

export const EMPTY_DRAWING: Drawing = { ops: [], currentX: 0, currentY: 0 };

/** The graphics methods, as the Wren object and the Object Browser see them. */
export const DRAWING_METHODS: readonly MethodSpec[] = [
  {
    name: "cls",
    params: [],
    description: "Clears everything drawn; CurrentX/CurrentY go to 0, 0.",
  },
  {
    name: "line",
    params: ["x1", "y1", "x2", "y2"],
    description: "Draws a line in ForeColor, DrawWidth wide.",
  },
  {
    name: "line",
    params: ["x1", "y1", "x2", "y2", "color"],
    description: "Draws a line in the colour given (a Color value).",
  },
  {
    name: "box",
    params: ["x", "y", "width", "height"],
    description: "Draws a rectangle's outline in ForeColor.",
  },
  {
    name: "fillBox",
    params: ["x", "y", "width", "height", "color"],
    description: "Fills a rectangle with the colour given.",
  },
  {
    name: "circle",
    params: ["x", "y", "radius"],
    description: "Draws a circle's outline around (x, y) in ForeColor.",
  },
  {
    name: "circle",
    params: ["x", "y", "radius", "color"],
    description: "Draws a circle's outline in the colour given.",
  },
  {
    name: "fillCircle",
    params: ["x", "y", "radius", "color"],
    description: "Fills a circle with the colour given.",
  },
  { name: "pset", params: ["x", "y"], description: "Sets one pixel to ForeColor." },
  { name: "pset", params: ["x", "y", "color"], description: "Sets one pixel to the colour given." },
  {
    name: "print",
    params: ["text"],
    description: "Writes text at CurrentX, CurrentY; the next print goes on the line below.",
  },
];

/** What a PictureBox's own properties say about the pen. */
export interface Pen {
  readonly foreColor: string | null;
  readonly drawWidth: number;
  readonly fontSize: number;
}

function num(value: unknown, method: string, param: string): number {
  const n = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(n)) throw new Error(`${method}: ${param} must be a number.`);
  return n;
}

function color(value: unknown, method: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && HEX_COLOR.test(value)) return value.toLowerCase();
  throw new Error(`${method}: the colour must be a Color value such as Color.red or "#ff0000".`);
}

/** One graphics method call → the next drawing. Throws a readable error
 *  (the program sees a Wren runtime error at its line). */
export function drawCall(
  drawing: Drawing,
  name: string,
  args: readonly unknown[],
  pen: Pen,
): Drawing {
  const n = (i: number, param: string) => num(args[i], name, param);
  const add = (op: DrawOp, x = drawing.currentX, y = drawing.currentY): Drawing => ({
    ops: [...drawing.ops, op],
    currentX: x,
    currentY: y,
  });
  const lineWidth = Math.max(1, pen.drawWidth);
  switch (name) {
    case "cls":
      return EMPTY_DRAWING;
    case "line": {
      const [x1, y1, x2, y2] = [n(0, "x1"), n(1, "y1"), n(2, "x2"), n(3, "y2")];
      return add(
        {
          kind: "line",
          from: [x1, y1],
          to: [x2, y2],
          color: color(args[4], name) ?? pen.foreColor,
          width: lineWidth,
        },
        x2,
        y2,
      );
    }
    case "box":
    case "fillBox": {
      const filled = name === "fillBox";
      return add({
        kind: "box",
        x: n(0, "x"),
        y: n(1, "y"),
        width: Math.max(0, n(2, "width")),
        height: Math.max(0, n(3, "height")),
        color: color(args[4], name) ?? pen.foreColor,
        lineWidth,
        filled,
      });
    }
    case "circle":
    case "fillCircle":
      return add({
        kind: "circle",
        x: n(0, "x"),
        y: n(1, "y"),
        radius: Math.max(0, n(2, "radius")),
        color: color(args[3], name) ?? pen.foreColor,
        width: lineWidth,
        filled: name === "fillCircle",
      });
    case "pset": {
      const [x, y] = [n(0, "x"), n(1, "y")];
      return add({ kind: "pset", x, y, color: color(args[2], name) ?? pen.foreColor }, x, y);
    }
    case "print": {
      const text = args[0] === undefined || args[0] === null ? "" : String(args[0]);
      const size = Math.max(6, pen.fontSize);
      return add(
        {
          kind: "text",
          x: drawing.currentX,
          y: drawing.currentY,
          text,
          color: pen.foreColor,
          size,
        },
        0,
        drawing.currentY + Math.round(size * 1.2),
      );
    }
    default:
      throw new Error(`PictureBox has no method ${name}.`);
  }
}

function paint(hex: string | null): ThemeColor {
  return hex && HEX_COLOR.test(hex) ? hexColor(hex) : foregroundColor();
}

/** The drawing as the Canvas's closed primitives. */
export function drawingScene(drawing: Drawing): CanvasPrimitive[] {
  return drawing.ops.map((op): CanvasPrimitive => {
    switch (op.kind) {
      case "line":
        return {
          type: "line",
          from: op.from,
          to: op.to,
          color: paint(op.color),
          width: op.width,
          cap: "round",
        };
      case "box":
        return op.filled
          ? {
              type: "rectangle",
              origin: [op.x, op.y],
              size: [op.width, op.height],
              fill: paint(op.color),
            }
          : {
              type: "path",
              commands: [
                { type: "move", to: [op.x, op.y] },
                { type: "line", to: [op.x + op.width, op.y] },
                { type: "line", to: [op.x + op.width, op.y + op.height] },
                { type: "line", to: [op.x, op.y + op.height] },
                { type: "close" },
              ],
              stroke: paint(op.color),
              strokeWidth: op.lineWidth,
            };
      case "circle":
        return op.filled
          ? { type: "circle", center: [op.x, op.y], radius: op.radius, fill: paint(op.color) }
          : {
              type: "circle",
              center: [op.x, op.y],
              radius: op.radius,
              stroke: paint(op.color),
              strokeWidth: op.width,
            };
      case "pset":
        return { type: "rectangle", origin: [op.x, op.y], size: [1, 1], fill: paint(op.color) };
      case "text":
        return {
          type: "text",
          at: [op.x, op.y],
          text: op.text,
          color: paint(op.color),
          size: op.size,
          baseline: "top",
        };
    }
  });
}

/** The pen a PictureBox's current values describe. */
export function penOf(values: Readonly<Record<string, PropValue>>): Pen {
  const width = Number(values.drawWidth);
  const size = Number(values.fontSize);
  return {
    foreColor: typeof values.foreColor === "string" ? values.foreColor : null,
    drawWidth: Number.isFinite(width) ? width : 1,
    fontSize: Number.isFinite(size) ? size : 14,
  };
}
