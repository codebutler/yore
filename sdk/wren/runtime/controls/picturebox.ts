// PictureBox — a picture, a drawing surface and a container (VB6's), on the
// toolkit `Image` + `Canvas` (closed scene values; drawing.ts turns VB6's
// graphics methods into them). Controls drawn into it are its children. At
// run time Paint fires once it is first laid out, whenever it is resized,
// and on `refresh()`; what was drawn stays until `cls()`.
//
// Drawing is double-buffered: each graphics call arrives as its own host
// call from the program's worker, so committing the canvas per call showed a
// cleared face building up line by line (a clock flickered every second).
// The scene is committed once the calls pause (a handler returned, or
// slept), and at least every MAX_LATENCY_MS while a long loop draws.

import {
  Box,
  Canvas,
  Image as ImageWidget,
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
import { DRAWING_METHODS, EMPTY_DRAWING, drawCall, drawingScene, penOf } from "./drawing.ts";
import { controlInstance, dimmed } from "./instance.ts";
import { control } from "./types.ts";

const PAUSE_MS = 16;
const MAX_LATENCY_MS = 100;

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
    const picture = new ImageWidget().absolute().inset(0).fill();
    const canvas = new Canvas().absolute().inset(0).fill().resolution("device").noPointer();
    // The bordered picture is a face inside the control: the controls it
    // holds sit on the control's own box, from its top-left, beside the face.
    const face = new Box().absolute().inset(0).boxBorder().children([picture, canvas]);
    const widget = new Box().fill().relative().child(face);
    const look = appearance(face, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    let drawing = EMPTY_DRAWING;
    let size = { width: 1, height: 1 };
    let shown = "";
    let paintEvent: (() => void) | null = null;
    const redraw = () => canvas.scene(drawingScene(drawing), size.width, size.height);
    let pending: ReturnType<typeof setTimeout> | null = null;
    let since = 0;
    const commit = () => {
      if (pending !== null) clearTimeout(pending);
      pending = null;
      since = 0;
      if (face.lifecycle !== "disposed") redraw();
    };
    const schedule = () => {
      const now = Date.now();
      since ||= now;
      if (pending !== null) clearTimeout(pending);
      pending = now - since >= MAX_LATENCY_MS ? null : setTimeout(commit, PAUSE_MS);
      if (pending === null) commit();
    };
    widget.own(() => {
      if (pending !== null) clearTimeout(pending);
    });
    canvas.onResize(({ width, height }) => {
      const next = {
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height)),
      };
      if (next.width === size.width && next.height === size.height) return;
      size = next;
      redraw();
      paintEvent?.();
    });
    const resolve = (path: string) => {
      if (path === shown) return;
      shown = path;
      if (!path) {
        picture.source(null);
        return;
      }
      void import("../../../system/files.ts")
        .then((vfs) => vfs.readURL(path))
        .then((url) => {
          if (shown === path) picture.source(url ?? null);
        })
        .catch(() => {
          if (shown === path) picture.source(null);
        });
    };
    return controlInstance<typeof PictureBox>(
      widget,
      props,
      (values) => {
        const path = typeof values.picture === "string" ? values.picture : "";
        resolve(path);
        // An empty <img> still draws a frame.
        picture.hidden(!path);
        picture.fit(values.stretch === true ? "fill" : "contain");
        face.border(foregroundColor(values.borderStyle === "none" ? 0 : 0.5), 1);
        face.opacity(dimmed(values));
        // Design time stays hittable (the capture layer inerts it). At run
        // time a disabled box takes no Click or DblClick, same as Image.
        if (mode === "run") face.enabled(values.enabled !== false);
        look(values);
        // Code moved the print position.
        const x = Number(values.currentX),
          y = Number(values.currentY);
        if (Number.isFinite(x) && Number.isFinite(y))
          drawing = { ...drawing, currentX: x, currentY: y };
      },
      (fire, store) => {
        face.onClick(() => fire("Click"));
        face.onDoubleClick(() => fire("DblClick"));
        if (mode === "run") paintEvent = () => fire("Paint");
        /** One graphics call: the drawing, and where the next print goes. */
        const draw = (name: string, args: readonly unknown[]) => {
          drawing = drawCall(
            drawing,
            name,
            args,
            penOf({
              foreColor: store.get("foreColor"),
              drawWidth: store.get("drawWidth"),
              fontSize: store.get("fontSize"),
            }),
          );
          store.write({ currentX: drawing.currentX, currentY: drawing.currentY });
          schedule();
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
              refresh: () => paintEvent?.(),
            },
          },
        };
      },
    );
  },
});
