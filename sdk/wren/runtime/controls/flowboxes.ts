// Row and Column — layout containers (working names; VB6 has neither). Their
// children flow along the box instead of sitting at Left/Top, spaced by
// Spacing inside Padding, aligned by Justify (along) and Align (across);
// each child sizes each axis Fixed, Hug or Fill (layout.ts). The box itself is invisible at
// run time unless BorderStyle draws one; the designer outlines it dashed so
// it can be found. The widget here is only the box's own face — the flow of
// children is the host's (DesignSurface's flow mode, run-view's flow layer).

import { Box, foregroundColor, transparentColor } from "../../../gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { flowLayer } from "../flow-host.ts";
import { defineClass } from "../../bindings/define.ts";
import {
  ADD_METHOD,
  BOX_PROPS,
  Control,
  MOUSE_EVENTS,
  enumProp,
  made,
  numProp,
  wrenchEvent,
} from "../model/control.ts";
import { Event } from "../model/events.ts";
import { controlInstance } from "./instance.ts";
import { control } from "./types.ts";

/** A Row's or Column's own rows: how the controls inside flow. */
function flowProps(along: string) {
  return {
    ...BOX_PROPS,
    spacing: numProp("Spacing", "The gap between the controls inside, in pixels.", 6, { min: 0 }),
    padding: numProp("Padding", "The space inside the box's edges, in pixels.", 6, { min: 0 }),
    justify: enumProp(
      "Justify",
      `Where the controls sit ${along}: packed at the start, centred, at the end, or spread out.`,
      [
        ["start", "Start"],
        ["center", "Center"],
        ["end", "End"],
        ["between", "Space Between"],
      ],
    ),
    align: enumProp(
      "Align",
      "Where the controls sit across the box. A control that should fill it across sets its WidthSizing (in a Column) or HeightSizing (in a Row) to Fill.",
      [
        ["start", "Start"],
        ["center", "Center"],
        ["end", "End"],
      ],
    ),
    borderStyle: enumProp("BorderStyle", "Whether the box draws a border at run time.", [
      ["none", "None"],
      ["fixed", "Border"],
    ]),
  };
}

function flowClass(name: "Row" | "Column", along: string, description: string) {
  return defineClass(name, {
    description,
    extends: Control,
    constructors: { new: made(name.toLowerCase(), name) },
    props: flowProps(along),
    methods: ADD_METHOD,
    events: {
      Click: wrenchEvent(Event, "The user clicked the box (not a control in it)."),
      ...MOUSE_EVENTS,
    },
  });
}

export const Row = flowClass(
  "Row",
  "from left to right",
  "A layout box whose controls flow from left to right, spaced and aligned.",
);
export const Column = flowClass(
  "Column",
  "from top to bottom",
  "A layout box whose controls flow from top to bottom, spaced and aligned.",
);

function flowType(desc: typeof Row, direction: "row" | "column") {
  const row = direction === "row";
  return control(desc, {
    type: direction,
    icon: row ? "wrench-row" : "wrench-column",
    namePrefix: row ? "Row" : "Column",
    defaultSize: row ? { width: 240, height: 40 } : { width: 120, height: 160 },
    minSize: { width: 10, height: 10 },
    container: true,
    flow: direction,
    build: (mode, props) => {
      // The box's face, behind the flow box its controls sit in (flow-host.ts,
      // DesignSurface): it never takes their space, so a hugging Row is
      // exactly as big as its controls.
      const face = new Box().absolute().inset(0).boxBorder();
      const content = flowLayer();
      const widget = new Box().fill().relative().flexCol().children([face, content]);
      const look = appearance(face, {
        foreground: foregroundColor(),
        background: transparentColor(),
      });
      const instance = controlInstance<typeof Row>(
        widget,
        props,
        (values) => {
          look(values);
          const border = values.borderStyle === "fixed";
          // The designer outlines an unbordered box so it can be found.
          face.border(
            foregroundColor(border ? 0.5 : mode === "design" ? 0.35 : 0),
            1,
            border ? "solid" : "dashed",
          );
        },
        (fire) => {
          // A press on the box itself, not on a control in it.
          widget.onClick((e) => {
            if (e.id === widget.id || e.id === face.id || e.id === content.id) fire("Click");
          });
        },
      );
      return { ...instance, content };
    },
  });
}

export const row = flowType(Row, "row");
export const column = flowType(Column, "column");
