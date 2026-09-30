// A PictureBox's drawing — pure, bun-tested. The drawing calls (line, box,
// circle, point, text) reduce onto a list of closed ops, which `drawingScene`
// turns into the Canvas's closed primitives. What was drawn stays until
// `clear`. Coordinates are pixels from the box's top-left. A colour left out
// is the pen's; the pen's null is the theme's foreground, resolved at paint
// time so it follows dark mode and the accent.

import type { Color } from "../../std/color.ts";
import type { CanvasPrimitive, ThemeColor } from "../../platform/renderer/types.ts";
import type { PaintSpec, PictureCommand } from "../../platform/drawing/surfaces.ts";

export type DrawOp =
  | {
      readonly kind: "line";
      readonly from: readonly [number, number];
      readonly to: readonly [number, number];
      readonly color: Color | null;
      readonly width: number;
    }
  | {
      readonly kind: "box";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly color: Color | null;
      readonly lineWidth: number;
      readonly filled: boolean;
    }
  | {
      readonly kind: "circle";
      readonly x: number;
      readonly y: number;
      readonly radius: number;
      readonly color: Color | null;
      readonly width: number;
      readonly filled: boolean;
    }
  | { readonly kind: "point"; readonly x: number; readonly y: number; readonly color: Color | null }
  | {
      readonly kind: "text";
      readonly x: number;
      readonly y: number;
      readonly text: string;
      readonly color: Color | null;
      readonly size: number;
    };

/** What was drawn, and where the next text goes. */
export interface Drawing {
  readonly ops: readonly DrawOp[];
  readonly penX: number;
  readonly penY: number;
}

export const EMPTY_DRAWING: Drawing = { ops: [], penX: 0, penY: 0 };

/** What the drawing calls draw with: the pen's colour (null: the
 *  foreground), its width and the text size. */
export interface Pen {
  readonly color: Color | null;
  readonly width: number;
  readonly textSize: number;
}

/** One drawing call, as a value. A colour left out is the pen's. */
export type DrawCall =
  | { readonly kind: "clear" }
  | {
      readonly kind: "line";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly color?: Color;
    }
  | {
      readonly kind: "box" | "fillBox";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly color?: Color;
    }
  | {
      readonly kind: "circle" | "fillCircle";
      readonly x: number;
      readonly y: number;
      readonly radius: number;
      readonly color?: Color;
    }
  | { readonly kind: "point"; readonly x: number; readonly y: number; readonly color?: Color }
  | { readonly kind: "text"; readonly text: string };

/** The line height text of that size advances the pen by. */
export function textAdvance(size: number): number {
  return Math.round(size * 1.2);
}

/** One drawing call → the next drawing (`clear` → the empty drawing). Lines
 *  and points move the pen to their end; text moves it to the next line. */
export function draw(drawing: Drawing, call: DrawCall, pen: Pen): Drawing {
  const add = (op: DrawOp, x = drawing.penX, y = drawing.penY): Drawing => ({
    ops: [...drawing.ops, op],
    penX: x,
    penY: y,
  });
  const width = Math.max(1, pen.width);
  switch (call.kind) {
    case "clear":
      return EMPTY_DRAWING;
    case "line":
      return add(
        {
          kind: "line",
          from: [call.x1, call.y1],
          to: [call.x2, call.y2],
          color: call.color ?? pen.color,
          width,
        },
        call.x2,
        call.y2,
      );
    case "box":
    case "fillBox":
      return add({
        kind: "box",
        x: call.x,
        y: call.y,
        width: Math.max(0, call.width),
        height: Math.max(0, call.height),
        color: call.color ?? pen.color,
        lineWidth: width,
        filled: call.kind === "fillBox",
      });
    case "circle":
    case "fillCircle":
      return add({
        kind: "circle",
        x: call.x,
        y: call.y,
        radius: Math.max(0, call.radius),
        color: call.color ?? pen.color,
        width,
        filled: call.kind === "fillCircle",
      });
    case "point":
      return add(
        { kind: "point", x: call.x, y: call.y, color: call.color ?? pen.color },
        call.x,
        call.y,
      );
    case "text": {
      const size = Math.max(6, pen.textSize);
      return add(
        { kind: "text", x: drawing.penX, y: drawing.penY, text: call.text, color: pen.color, size },
        0,
        drawing.penY + textAdvance(size),
      );
    }
  }
}

/** The drawing as the Canvas's closed primitives; `paint` turns an op's
 *  colour (null: the foreground) into a painted colour. */
export function drawingScene(
  drawing: Drawing,
  paint: (color: Color | null) => ThemeColor,
): CanvasPrimitive[] {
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
      case "point":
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

const PEN: PaintSpec = {
  color: "foreground",
  alpha: 1,
  mode: "fill",
  strokeWidth: 1,
  cap: "round",
  join: "miter",
  miter: 4,
  antialias: true,
  blend: "sourceOver",
  shader: null,
  pathEffect: null,
  maskFilter: null,
  imageFilter: null,
};

/** The drawing as a picture a drawing thread draws with its Painter (the
 *  same shapes `drawingScene` gives the renderer); a null colour is the
 *  theme's foreground, resolved there at draw time. */
export function drawingPicture(drawing: Drawing): PictureCommand[] {
  const paint = (color: Color | null, stroke: number | null): PaintSpec => ({
    ...PEN,
    color: color ? color.toString() : "foreground",
    ...(stroke === null ? {} : { mode: "stroke", strokeWidth: stroke }),
  });
  return drawing.ops.map((op): PictureCommand => {
    switch (op.kind) {
      case "line":
        return {
          op: "line",
          x0: op.from[0],
          y0: op.from[1],
          x1: op.to[0],
          y1: op.to[1],
          paint: paint(op.color, op.width),
        };
      case "box":
        return {
          op: "rect",
          x: op.x,
          y: op.y,
          width: op.width,
          height: op.height,
          paint: paint(op.color, op.filled ? null : op.lineWidth),
        };
      case "circle":
        return {
          op: "circle",
          x: op.x,
          y: op.y,
          radius: op.radius,
          paint: paint(op.color, op.filled ? null : op.width),
        };
      case "point":
        return { op: "rect", x: op.x, y: op.y, width: 1, height: 1, paint: paint(op.color, null) };
      case "text":
        return {
          op: "text",
          x: op.x,
          y: op.y,
          text: op.text,
          paint: paint(op.color, null),
          font: { name: "", size: op.size, bold: false, italic: false, underline: false },
        };
    }
  });
}
