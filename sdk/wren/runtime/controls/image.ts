// Image — a picture from a VFS path, on the toolkit `Image`. The path is
// resolved to a URL through the VFS on demand (a dynamic import, so this
// module — which form-model's tests load — never touches storage at load).
// An empty Image shows a dashed outline at design time, as VB6's does.

import {
  Box,
  Image as ImageWidget,
  foregroundColor,
  transparentColor,
} from "../../../sdk/gui/toolkit.ts";
import { defineClass } from "../../wren/bindings/define.ts";
import {
  MOUSE_EVENTS,
  VisualControl,
  boolProp,
  made,
  pathProp,
  wrenchEvent,
} from "../model/control.ts";
import { Event } from "../model/events.ts";
import { appearance } from "./appearance.ts";
import { controlInstance } from "./instance.ts";
import { control } from "./types.ts";

export const Image = defineClass("Image", {
  description: "A picture from a file, fitted into the control or stretched to fill it.",
  extends: VisualControl,
  constructors: { new: made("image", "Image") },
  props: {
    picture: pathProp(
      "Picture",
      "The picture to show: type a file path, or browse for one with the button beside it.",
    ),
    stretch: boolProp(
      "Stretch",
      "Whether the picture is stretched to fill the control, or fitted inside it.",
    ),
  },
  events: {
    Click: wrenchEvent(Event, "The user clicked the picture."),
    DblClick: wrenchEvent(Event, "The user double-clicked the picture."),
    ...MOUSE_EVENTS,
  },
});

export const image = control(Image, {
  type: "image",
  icon: "image",
  namePrefix: "Image",
  defaultSize: { width: 100, height: 100 },
  minSize: { width: 10, height: 10 },
  build: (mode, props) => {
    const picture = new ImageWidget().fill();
    const widget = new Box().fill().relative().child(picture);
    const look = appearance(widget, {
      foreground: foregroundColor(),
      background: transparentColor(),
    });
    let shown: string | null = null;
    let generation = 0;
    const resolve = (path: string) => {
      if (path === shown) return;
      shown = path;
      const at = ++generation;
      if (!path) {
        picture.source(null);
        return;
      }
      void import("../../../sdk/system/files.ts")
        .then((vfs) => vfs.readURL(path))
        .then((url) => {
          if (at === generation) picture.source(url ?? null);
        })
        .catch(() => {
          if (at === generation) picture.source(null);
        });
    };
    return controlInstance<typeof Image>(
      widget,
      props,
      (values) => {
        const path = typeof values.picture === "string" ? values.picture : "";
        resolve(path);
        picture.fit(values.stretch === true ? "fill" : "contain");
        // Design time outlines an empty Image so it can be found and grabbed.
        widget
          .boxBorder()
          .border(foregroundColor(mode === "design" && !path ? 0.35 : 0), 1, "dashed");
        if (mode === "run") widget.inert(values.enabled === false);
        look(values);
      },
      (fire) => {
        widget.onClick(() => fire("Click"));
        widget.onDoubleClick(() => fire("DblClick"));
      },
    );
  },
});
