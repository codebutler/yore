// PictureBox — a picture, a drawing surface and a container, on the toolkit's
// PictureBox (which double-buffers the drawing; drawing.ts maps the graphics
// methods onto its calls). Controls drawn into it are its children. At run
// time Paint fires once it is first laid out, whenever it is resized, and on
// `refresh()`; what was drawn stays until `cls()`.

import {
  PictureBox as PictureBoxWidget,
  foregroundColor,
  transparentColor,
} from "../../../gui/toolkit.ts";
import { defineClass, method } from "../../bindings/define.ts";
import { t } from "../../bindings/types.ts";
import {
  ADD_METHOD,
  MOUSE_EVENTS,
  VisualControl,
  boolProp,
  enumProp,
  made,
  numProp,
  pathProp,
  wrenchEvent,
} from "../model/control.ts";
import { Event } from "../model/events.ts";
import { appearance } from "./appearance.ts";
import { DRAWING_METHODS, drawCallOf, penOf } from "./drawing.ts";
import { controlInstance } from "./instance.ts";
import { control } from "./types.ts";

export const PictureBox = defineClass("PictureBox", {
  description:
    "A picture, a surface to draw on (line, circle, print…), and a container for other controls.",
  extends: VisualControl,
  constructors: { new: made("picturebox", "PictureBox") },
  props: {
    picture: pathProp(
      "Picture",
      "A picture shown behind the drawing: type a file path, or browse for one.",
    ),
    stretch: boolProp("Stretch", "Whether the picture is stretched to fill the box."),
    borderStyle: enumProp(
      "BorderStyle",
      "Whether the box has a border.",
      [
        ["none", "None"],
        ["fixed", "Border"],
      ],
      "fixed",
    ),
    drawWidth: numProp("DrawWidth", "How wide line, box and circle draw, in pixels.", 1, {
      min: 1,
      max: 100,
    }),
    currentX: numProp("CurrentX", "Where the next print writes, from the left, in pixels.", 0),
    currentY: numProp("CurrentY", "Where the next print writes, from the top, in pixels.", 0),
  },
  methods: {
    ...DRAWING_METHODS,
    refresh: method({}, t.void, "Runs Paint now (after clearing, when AutoRedraw is off)."),
    ...ADD_METHOD,
  },
  events: {
    Click: wrenchEvent(Event, "The user clicked the box."),
    Paint: wrenchEvent(
      Event,
      "Draw here: runs when the box is first shown, resized, or refreshed.",
    ),
    DblClick: wrenchEvent(Event, "The user double-clicked the box."),
    ...MOUSE_EVENTS,
  },
});

export const picturebox = control(PictureBox, {
  type: "picturebox",
  icon: "wrench-picturebox",
  namePrefix: "Picture",
  defaultSize: { width: 160, height: 120 },
  minSize: { width: 10, height: 10 },
  container: true,
  build: (mode, props) => {
    // The toolkit's PictureBox: its picture and drawing are a face, the
    // controls it holds sit on it from its top-left, and it double-buffers
    // the drawing calls a program makes one host call at a time.
    const widget = new PictureBoxWidget().fill();
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    let shown = "";
    const resolve = (path: string) => {
      if (path === shown) return;
      shown = path;
      if (!path) {
        widget.picture(null);
        return;
      }
      void import("../../../system/files.ts")
        .then((vfs) => vfs.readURL(path))
        .then((url) => {
          if (shown === path) widget.picture(url ?? null);
        })
        .catch(() => {
          if (shown === path) widget.picture(null);
        });
    };
    return controlInstance<typeof PictureBox>(
      widget,
      props,
      (values) => {
        resolve(typeof values.picture === "string" ? values.picture : "");
        const pen = penOf(values);
        widget
          .stretch(values.stretch === true)
          .bordered(values.borderStyle !== "none")
          .enabled(values.enabled !== false)
          .penColor(pen.color)
          .penWidth(pen.width)
          .textSize(pen.textSize);
        look(values);
        // Code moved the print position.
        const x = Number(values.currentX),
          y = Number(values.currentY);
        if (Number.isFinite(x) && Number.isFinite(y)) widget.penX(x).penY(y);
      },
      (fire, store) => {
        widget.onClick(() => fire("Click"));
        widget.onDoubleClick(() => fire("DblClick"));
        if (mode === "run") widget.onPaint(() => fire("Paint"));
        /** One graphics call: the drawing, and where the next print goes. */
        const draw = (name: string, args: readonly unknown[]) => {
          const call = drawCallOf(name, args);
          switch (call.kind) {
            case "clear":
              widget.clear();
              break;
            case "line":
              widget.line(call.x1, call.y1, call.x2, call.y2, call.color);
              break;
            case "box":
              widget.box(call.x, call.y, call.width, call.height, call.color);
              break;
            case "fillBox":
              widget.fillBox(call.x, call.y, call.width, call.height, call.color);
              break;
            case "circle":
              widget.circle(call.x, call.y, call.radius, call.color);
              break;
            case "fillCircle":
              widget.fillCircle(call.x, call.y, call.radius, call.color);
              break;
            case "point":
              widget.point(call.x, call.y, call.color);
              break;
            case "text":
              widget.drawText(call.text);
              break;
          }
          store.write({ currentX: widget.getPenX(), currentY: widget.getPenY() });
        };
        return {
          members: {
            methods: {
              cls: () => draw("cls", []),
              line: (a) => draw("line", [a.x1, a.y1, a.x2, a.y2, a.color]),
              box: (a) => draw("box", [a.x, a.y, a.width, a.height]),
              fillBox: (a) => draw("fillBox", [a.x, a.y, a.width, a.height, a.color]),
              circle: (a) => draw("circle", [a.x, a.y, a.radius, a.color]),
              fillCircle: (a) => draw("fillCircle", [a.x, a.y, a.radius, a.color]),
              pset: (a) => draw("pset", [a.x, a.y, a.color]),
              print: (a) => draw("print", [a.text]),
              refresh: () => void widget.refresh(),
            },
          },
        };
      },
    );
  },
});
