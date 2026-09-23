// Shape and Line — VB6's graphical controls: drawn, not interactive (no
// events, never the focus). Both paint closed Canvas scenes (shape-geom.ts
// computes them from the control's size), so they look the same in the
// designer, the running form and a printout.

import {
  Canvas,
  foregroundColor,
  hexColor,
  type CanvasPrimitive,
  type ThemeColor,
} from "../../../sdk/gui/toolkit.ts";
import { HEX_COLOR } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import { lineScene, shapeScene, type LineLook, type ShapeLook } from "./shape-geom.ts";
import { defineClass, type ClassDesc } from "../../wren/bindings/define.ts";
import { Control, colorProp, enumProp, made, numProp } from "../model/control.ts";
import { control, type PropValue } from "./types.ts";

function color(value: PropValue, fallback: ThemeColor): ThemeColor {
  return typeof value === "string" && HEX_COLOR.test(value) ? hexColor(value) : fallback;
}

/** A canvas that repaints `scene(size)` at its own size. A Shape or Line
 *  has only Control's props (VB6's set for graphical controls). */
function drawn<D extends ClassDesc>(
  props: Readonly<Record<string, PropValue>>,
  scene: (
    values: Readonly<Record<string, PropValue>>,
    width: number,
    height: number,
  ) => CanvasPrimitive[],
) {
  const canvas = new Canvas().fill().resolution("device");
  let size = { width: 1, height: 1 };
  let current: Readonly<Record<string, PropValue>> = props;
  const repaint = () =>
    canvas.scene(scene(current, size.width, size.height), size.width, size.height);
  canvas.onResize(({ width, height }) => {
    size = { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
    repaint();
  });
  return controlInstance<D>(canvas, props, (values) => {
    current = { ...values };
    repaint();
  });
}

export const Shape = defineClass("Shape", {
  description:
    "A drawn figure — rectangle, square, oval, circle, rounded — with a fill and an outline.",
  extends: Control,
  constructors: { new: made("shape", "Shape") },
  props: {
    shape: enumProp("Shape", "The figure drawn in the control's rectangle.", [
      ["rectangle", "0 - Rectangle"],
      ["square", "1 - Square"],
      ["oval", "2 - Oval"],
      ["circle", "3 - Circle"],
      ["roundedRectangle", "4 - Rounded Rectangle"],
      ["roundedSquare", "5 - Rounded Square"],
    ]),
    fillStyle: enumProp("FillStyle", "Whether the inside is filled with FillColor.", [
      ["transparent", "1 - Transparent"],
      ["solid", "0 - Solid"],
    ]),
    fillColor: colorProp("FillColor", "The inside's colour when FillStyle is Solid."),
    borderColor: colorProp("BorderColor", "The outline's colour."),
    borderStyle: enumProp(
      "BorderStyle",
      "Whether the outline is drawn.",
      [
        ["transparent", "0 - Transparent"],
        ["solid", "1 - Solid"],
      ],
      "solid",
    ),
    borderWidth: numProp("BorderWidth", "The outline's width, in pixels.", 1, { min: 1, max: 50 }),
  },
});

export const shape = control(Shape, {
  type: "shape",
  icon: "wrench-shape",
  namePrefix: "Shape",
  defaultSize: { width: 80, height: 60 },
  minSize: { width: 4, height: 4 },
  build: (_mode, props) =>
    drawn<typeof Shape>(props, (v, width, height) => {
      const look: ShapeLook = {
        shape: String(v.shape ?? "rectangle") as ShapeLook["shape"],
        fill: v.fillStyle === "solid" ? color(v.fillColor ?? null, foregroundColor()) : null,
        border:
          v.borderStyle === "transparent" ? null : color(v.borderColor ?? null, foregroundColor()),
        borderWidth: Math.max(1, Number(v.borderWidth) || 1),
      };
      return shapeScene(look, width, height);
    }),
});

export const Line = defineClass("Line", {
  description: "A drawn line across the control's rectangle: horizontal, vertical or diagonal.",
  extends: Control,
  constructors: { new: made("line", "Line") },
  props: {
    direction: enumProp("Direction", "Which way the line crosses the control's rectangle.", [
      ["horizontal", "Horizontal"],
      ["vertical", "Vertical"],
      ["down", "Diagonal down (top left to bottom right)"],
      ["up", "Diagonal up (bottom left to top right)"],
    ]),
    borderColor: colorProp("BorderColor", "The line's colour."),
    borderWidth: numProp("BorderWidth", "The line's width, in pixels.", 1, { min: 1, max: 50 }),
  },
});

export const line = control(Line, {
  type: "line",
  icon: "wrench-line",
  namePrefix: "Line",
  defaultSize: { width: 100, height: 10 },
  minSize: { width: 2, height: 2 },
  build: (_mode, props) =>
    drawn<typeof Line>(props, (v, width, height) => {
      const look: LineLook = {
        direction: String(v.direction ?? "horizontal") as LineLook["direction"],
        color: color(v.borderColor ?? null, foregroundColor()),
        width: Math.max(1, Number(v.borderWidth) || 1),
      };
      return lineScene(look, width, height);
    }),
});
