// Shape and Line — drawn, not interactive (no events, never the focus): the
// toolkit's Shape and Line widgets, so they look the same in the designer,
// the running form and a printout.

import {
  Color,
  Line as LineWidget,
  Shape as ShapeWidget,
  type LineDirection,
  type ShapeFigure,
} from "../../../gui/toolkit.ts";
import { controlInstance } from "./instance.ts";
import { defineClass } from "../../bindings/define.ts";
import { Control, colorProp, enumProp, made, numProp } from "../model/control.ts";
import { control, type PropValue } from "./types.ts";

/** A stored colour's value, or the fallback for the theme's. */
function color(value: PropValue | undefined, fallback: Color): Color {
  return (typeof value === "string" ? Color.parse(value) : null) ?? fallback;
}

export const Shape = defineClass("Shape", {
  description:
    "A drawn figure — rectangle, square, oval, circle, rounded — with a fill and an outline.",
  extends: Control,
  constructors: { new: made("shape", "Shape") },
  props: {
    shape: enumProp("Shape", "The figure drawn in the control's rectangle.", [
      ["rectangle", "Rectangle"],
      ["square", "Square"],
      ["oval", "Oval"],
      ["circle", "Circle"],
      ["roundedRectangle", "Rounded Rectangle"],
      ["roundedSquare", "Rounded Square"],
    ]),
    fillStyle: enumProp("FillStyle", "Whether the inside is filled with FillColor.", [
      ["transparent", "Transparent"],
      ["solid", "Solid"],
    ]),
    fillColor: colorProp("FillColor", "The inside's colour when FillStyle is Solid."),
    borderColor: colorProp("BorderColor", "The outline's colour."),
    borderStyle: enumProp(
      "BorderStyle",
      "Whether the outline is drawn.",
      [
        ["transparent", "Transparent"],
        ["solid", "Solid"],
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
  build: (_mode, props) => {
    const widget = new ShapeWidget().fill();
    return controlInstance<typeof Shape>(widget, props, (v) => {
      widget
        .figure(String(v.shape ?? "rectangle") as ShapeFigure)
        .fillColor(v.fillStyle === "solid" ? color(v.fillColor, Color.foreground) : null)
        .strokeColor(
          v.borderStyle === "transparent" ? null : color(v.borderColor, Color.foreground),
        )
        .strokeWidth(Number(v.borderWidth) || 1);
    });
  },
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
  build: (_mode, props) => {
    const widget = new LineWidget().fill();
    return controlInstance<typeof Line>(widget, props, (v) => {
      widget
        .direction(String(v.direction ?? "horizontal") as LineDirection)
        .strokeColor(color(v.borderColor, Color.foreground))
        .strokeWidth(Number(v.borderWidth) || 1);
    });
  },
});
