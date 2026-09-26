// Shape and Line geometry — pure, bun-tested: a look + the widget's size →
// closed Canvas primitives. Strokes sit INSIDE the rectangle (inset by half
// the width), so a thick border never clips at the control's edge.

import type { CanvasPrimitive, ThemeColor } from "../../platform/renderer/types.ts";

export type ShapeFigure =
  | "rectangle"
  | "square"
  | "oval"
  | "circle"
  | "roundedRectangle"
  | "roundedSquare";

export interface ShapeLook {
  readonly shape: ShapeFigure;
  /** null = transparent inside. */
  readonly fill: ThemeColor | null;
  /** null = no outline. */
  readonly border: ThemeColor | null;
  readonly borderWidth: number;
}

export interface LineLook {
  readonly direction: "horizontal" | "vertical" | "down" | "up";
  readonly color: ThemeColor;
  readonly width: number;
}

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

export function shapeScene(look: ShapeLook, width: number, height: number): CanvasPrimitive[] {
  const box = shapeBox(look.shape, width, height);
  const inset = look.border ? look.borderWidth / 2 : 0;
  const x = box.x + inset,
    y = box.y + inset;
  const w = Math.max(0, box.width - inset * 2),
    h = Math.max(0, box.height - inset * 2);
  const paint = {
    ...(look.fill ? { fill: look.fill } : {}),
    ...(look.border ? { stroke: look.border, strokeWidth: look.borderWidth } : {}),
  };
  if (!look.fill && !look.border) return [];
  if (look.shape === "oval" || look.shape === "circle")
    return [{ type: "ellipse", center: [x + w / 2, y + h / 2], radius: [w / 2, h / 2], ...paint }];
  if (look.shape === "roundedRectangle" || look.shape === "roundedSquare") {
    const r = Math.min(w, h) / 6;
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
  const half = look.width / 2;
  const ends: Record<LineLook["direction"], [[number, number], [number, number]]> = {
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
  const [from, to] = ends[look.direction] ?? ends.horizontal;
  return [{ type: "line", from, to, color: look.color, width: look.width, cap: "butt" }];
}
