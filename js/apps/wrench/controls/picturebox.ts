// PictureBox — a picture, a drawing surface and a container (VB6's), on the
// toolkit `Image` + `Canvas` (closed scene values; drawing.ts turns VB6's
// graphics methods into them). Controls drawn into it are its children. At
// run time Paint fires once it is first laid out, whenever it is resized,
// and on `refresh()`; what was drawn stays until `cls()`.

import {
  Box,
  Canvas,
  Image,
  foregroundColor,
  transparentColor,
} from "../../../../sdk/gui/toolkit.ts";
import { appearance } from "./appearance.ts";
import { DRAWING_METHODS, EMPTY_DRAWING, drawCall, drawingScene, penOf } from "./drawing.ts";
import { controlInstance, dimmed } from "./instance.ts";
import {
  COMMON_PROPS,
  MOUSE_EVENTS,
  booleanSpec,
  commonDefaults,
  numberSpec,
  type ControlType,
} from "./types.ts";

export const picturebox: ControlType = {
  type: "picturebox",
  label: "PictureBox",
  icon: "wrench-picturebox",
  namePrefix: "Picture",
  defaultSize: { width: 160, height: 120 },
  minSize: { width: 10, height: 10 },
  props: [
    ...COMMON_PROPS,
    {
      key: "picture",
      label: "Picture",
      kind: "path",
      description: "A picture shown behind the drawing: type a file path, or browse for one.",
    },
    booleanSpec("stretch", "Stretch", "Whether the picture is stretched to fill the box."),
    {
      key: "borderStyle",
      label: "BorderStyle",
      kind: "enum",
      description: "Whether the box has a border.",
      options: [
        { value: "none", label: "0 - None" },
        { value: "fixed", label: "1 - Fixed Single" },
      ],
    },
    numberSpec("drawWidth", "DrawWidth", "How wide line, box and circle draw, in pixels.", {
      min: 1,
      max: 100,
    }),
    numberSpec("currentX", "CurrentX", "Where the next print writes, from the left, in pixels."),
    numberSpec("currentY", "CurrentY", "Where the next print writes, from the top, in pixels."),
  ],
  events: [
    { name: "Click", params: [], description: "The user clicked the box." },
    {
      name: "Paint",
      params: [],
      description: "Draw here: runs when the box is first shown, resized, or refreshed.",
    },
    { name: "DblClick", params: [], description: "The user double-clicked the box." },
    ...MOUSE_EVENTS,
  ],
  methods: DRAWING_METHODS,
  visual: true,
  container: true,
  defaultProps: (name) => ({
    ...commonDefaults(name),
    picture: "",
    stretch: false,
    borderStyle: "fixed",
    drawWidth: 1,
    currentX: 0,
    currentY: 0,
  }),
  build: (mode, props) => {
    const picture = new Image().absolute().inset(0).fill();
    const canvas = new Canvas().absolute().inset(0).fill().resolution("device").noPointer();
    const widget = new Box().fill().relative().boxBorder().children([picture, canvas]);
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    let drawing = EMPTY_DRAWING;
    let size = { width: 1, height: 1 };
    let shown = "";
    let paintEvent: (() => void) | null = null;
    const redraw = () => canvas.scene(drawingScene(drawing), size.width, size.height);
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
      void import("../../../vfs/index.ts")
        .then((vfs) => vfs.readURL(path))
        .then((url) => {
          if (shown === path) picture.source(url ?? null);
        })
        .catch(() => {
          if (shown === path) picture.source(null);
        });
    };
    return controlInstance(
      widget,
      props,
      (values) => {
        resolve(typeof values.picture === "string" ? values.picture : "");
        picture.fit(values.stretch === true ? "fill" : "contain");
        widget.border(foregroundColor(values.borderStyle === "none" ? 0 : 0.5), 1);
        widget.opacity(dimmed(values));
        look(values);
        // Code moved the print position.
        const x = Number(values.currentX),
          y = Number(values.currentY);
        if (Number.isFinite(x) && Number.isFinite(y))
          drawing = { ...drawing, currentX: x, currentY: y };
      },
      (fire) => {
        widget.onClick(() => fire("Click"));
        widget.onDoubleClick(() => fire("DblClick"));
        if (mode === "run") paintEvent = () => fire("Paint");
        return {
          call: (name, args, values) => {
            if (name === "refresh") {
              paintEvent?.();
              return {};
            }
            drawing = drawCall(drawing, name, args, penOf(values));
            redraw();
            return { changes: { currentX: drawing.currentX, currentY: drawing.currentY } };
          },
        };
      },
    );
  },
};
