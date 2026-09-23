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
} from "../../../../sdk/gui/toolkit.ts";
import { HEX_COLOR } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import { lineScene, shapeScene, type LineLook, type ShapeLook } from "./shape-geom.ts";
import {
  COMMON_PROPS,
  numberSpec,
  type ControlType,
  type PropSpec,
  type PropValue,
} from "./types.ts";

/** A Shape or Line has only these of the common props (VB6's set). */
const GRAPHIC_KEYS = ["name", "left", "top", "width", "height", "visible", "tag", "group"];
const graphicProps = (): PropSpec[] => COMMON_PROPS.filter((p) => GRAPHIC_KEYS.includes(p.key));

function color(value: PropValue, fallback: ThemeColor): ThemeColor {
  return typeof value === "string" && HEX_COLOR.test(value) ? hexColor(value) : fallback;
}

function colorSpec(key: string, label: string, description: string): PropSpec {
  return { key, label, kind: "color", theme: true, description };
}

/** A canvas that repaints `scene(size)` at its own size. */
function drawn(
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
  return controlInstance(canvas, props, (values) => {
    current = { ...values };
    repaint();
  });
}

export const shape: ControlType = {
  type: "shape",
  label: "Shape",
  icon: "wrench-shape",
  namePrefix: "Shape",
  defaultSize: { width: 80, height: 60 },
  minSize: { width: 4, height: 4 },
  props: [
    ...graphicProps(),
    {
      key: "shape",
      label: "Shape",
      kind: "enum",
      description: "The figure drawn in the control's rectangle.",
      options: [
        { value: "rectangle", label: "0 - Rectangle" },
        { value: "square", label: "1 - Square" },
        { value: "oval", label: "2 - Oval" },
        { value: "circle", label: "3 - Circle" },
        { value: "roundedRectangle", label: "4 - Rounded Rectangle" },
        { value: "roundedSquare", label: "5 - Rounded Square" },
      ],
    },
    {
      key: "fillStyle",
      label: "FillStyle",
      kind: "enum",
      description: "Whether the inside is filled with FillColor.",
      options: [
        { value: "transparent", label: "1 - Transparent" },
        { value: "solid", label: "0 - Solid" },
      ],
    },
    colorSpec("fillColor", "FillColor", "The inside's colour when FillStyle is Solid."),
    colorSpec("borderColor", "BorderColor", "The outline's colour."),
    {
      key: "borderStyle",
      label: "BorderStyle",
      kind: "enum",
      description: "Whether the outline is drawn.",
      options: [
        { value: "transparent", label: "0 - Transparent" },
        { value: "solid", label: "1 - Solid" },
      ],
    },
    numberSpec("borderWidth", "BorderWidth", "The outline's width, in pixels.", {
      min: 1,
      max: 50,
    }),
  ],
  events: [],
  visual: true,
  defaultProps: () => ({
    visible: true,
    tag: "",
    group: "",
    shape: "rectangle",
    fillStyle: "transparent",
    fillColor: null,
    borderColor: null,
    borderStyle: "solid",
    borderWidth: 1,
  }),
  build: (_mode, props) =>
    drawn(props, (v, width, height) => {
      const look: ShapeLook = {
        shape: String(v.shape ?? "rectangle") as ShapeLook["shape"],
        fill: v.fillStyle === "solid" ? color(v.fillColor ?? null, foregroundColor()) : null,
        border:
          v.borderStyle === "transparent" ? null : color(v.borderColor ?? null, foregroundColor()),
        borderWidth: Math.max(1, Number(v.borderWidth) || 1),
      };
      return shapeScene(look, width, height);
    }),
};

export const line: ControlType = {
  type: "line",
  label: "Line",
  icon: "wrench-line",
  namePrefix: "Line",
  defaultSize: { width: 100, height: 10 },
  minSize: { width: 2, height: 2 },
  props: [
    ...graphicProps(),
    {
      key: "direction",
      label: "Direction",
      kind: "enum",
      description: "Which way the line crosses the control's rectangle.",
      options: [
        { value: "horizontal", label: "Horizontal" },
        { value: "vertical", label: "Vertical" },
        { value: "down", label: "Diagonal down (top left to bottom right)" },
        { value: "up", label: "Diagonal up (bottom left to top right)" },
      ],
    },
    colorSpec("borderColor", "BorderColor", "The line's colour."),
    numberSpec("borderWidth", "BorderWidth", "The line's width, in pixels.", { min: 1, max: 50 }),
  ],
  events: [],
  visual: true,
  defaultProps: () => ({
    visible: true,
    tag: "",
    group: "",
    direction: "horizontal",
    borderColor: null,
    borderWidth: 1,
  }),
  build: (_mode, props) =>
    drawn(props, (v, width, height) => {
      const look: LineLook = {
        direction: String(v.direction ?? "horizontal") as LineLook["direction"],
        color: color(v.borderColor ?? null, foregroundColor()),
        width: Math.max(1, Number(v.borderWidth) || 1),
      };
      return lineScene(look, width, height);
    }),
};
