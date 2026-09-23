// Row and Column — layout containers (working names; VB6 has neither). Their
// children flow along the box instead of sitting at Left/Top, spaced by
// Spacing inside Padding, aligned by Justify (along) and Align (across);
// each child sizes by its Sizing (layout.ts). The box itself is invisible at
// run time unless BorderStyle draws one; the designer outlines it dashed so
// it can be found. The widget here is only the box's own face — the flow of
// children is the host's (DesignSurface's flow mode, run-view's flow layer).

import { Box, foregroundColor, transparentColor } from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import {
  COMMON_PROPS,
  MOUSE_EVENTS,
  numberSpec,
  type ControlType,
  type PropSpec,
} from "./types.ts";

const BOX_KEYS = [
  "name",
  "left",
  "top",
  "width",
  "height",
  "visible",
  "enabled",
  "tag",
  "backColor",
  "dragMode",
  "dragIcon",
  "acceptFiles",
];

const flowSpecs = (along: string): PropSpec[] => [
  ...COMMON_PROPS.filter((p) => BOX_KEYS.includes(p.key)),
  numberSpec("spacing", "Spacing", "The gap between the controls inside, in pixels.", { min: 0 }),
  numberSpec("padding", "Padding", "The space inside the box's edges, in pixels.", { min: 0 }),
  {
    key: "justify",
    label: "Justify",
    kind: "enum",
    description: `Where the controls sit ${along}: packed at the start, centred, at the end, or spread out.`,
    options: [
      { value: "start", label: "Start" },
      { value: "center", label: "Center" },
      { value: "end", label: "End" },
      { value: "between", label: "Space Between" },
    ],
  },
  {
    key: "align",
    label: "Align",
    kind: "enum",
    description: "Where the controls sit across the box; Stretch makes them fill it.",
    options: [
      { value: "start", label: "Start" },
      { value: "center", label: "Center" },
      { value: "end", label: "End" },
      { value: "stretch", label: "Stretch" },
    ],
  },
  {
    key: "borderStyle",
    label: "BorderStyle",
    kind: "enum",
    description: "Whether the box draws a border at run time.",
    options: [
      { value: "none", label: "0 - None" },
      { value: "fixed", label: "1 - Fixed Single" },
    ],
  },
];

function flowType(direction: "row" | "column"): ControlType {
  const row = direction === "row";
  return {
    type: direction,
    label: row ? "Row" : "Column",
    icon: row ? "wrench-row" : "wrench-column",
    namePrefix: row ? "Row" : "Column",
    defaultSize: row ? { width: 240, height: 40 } : { width: 120, height: 160 },
    minSize: { width: 10, height: 10 },
    props: flowSpecs(row ? "from left to right" : "from top to bottom"),
    events: [
      { name: "Click", params: [], description: "The user clicked the box (not a control in it)." },
      ...MOUSE_EVENTS,
    ],
    visual: true,
    container: true,
    flow: direction,
    defaultProps: () => ({
      enabled: true,
      visible: true,
      tag: "",
      backColor: null,
      dragMode: "manual",
      dragIcon: "",
      acceptFiles: false,
      spacing: 6,
      padding: 6,
      justify: "start",
      align: "start",
      borderStyle: "none",
    }),
    build: (mode, props) => {
      const widget = new Box().fill().boxBorder();
      const look = appearance(widget, {
        foreground: foregroundColor(),
        background: transparentColor(),
      });
      return controlInstance(
        widget,
        props,
        (values) => {
          look(values);
          const border = values.borderStyle === "fixed";
          // The designer outlines an unbordered box so it can be found.
          widget.border(
            foregroundColor(border ? 0.5 : mode === "design" ? 0.35 : 0),
            1,
            border ? "solid" : "dashed",
          );
        },
        (fire) => {
          widget.onClick(() => fire("Click"));
        },
      );
    },
  };
}

export const row = flowType("row");
export const column = flowType("column");
