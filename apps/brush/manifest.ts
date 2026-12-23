import { CREDITS } from "../../sdk/system/apps/credits.ts";

/** 480 × 320, all white. */
const BLANK =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAeAAAAFAAQAAAABMs5LWAAAAVElEQVR42u3LMQ0AAAwDoPo33YpYsgt+0oPIsizLsizLsizLsizLsizLsizLsizLsizLsizLsizLsizLsizLsizLsizLsizLsizLsizLsizLsvyZB9kVuVcvW5ZEAAAAAElFTkSuQmCC";

export const manifest = {
  label: "Brush",
  kind: "app",
  category: "studio",
  icon: "px-paint-brush",
  fileIcon: "px-image",
  description: "Pixel image editor.",
  credits: [CREDITS.yjs, CREDITS.jsPdf],
  keywords: [
    "paint",
    "brush",
    "draw",
    "image",
    "picture",
    "art",
    "drawing",
    "painting",
    "pixel",
    "photoshop",
    "editor",
  ],
  opens: ["image"],
  help: "apps/brush/help.md",
  creates: [
    {
      label: "Image",
      type: "image",
      defaultName: "New Image",
      // A white picture of the usual size: an empty file is none to a
      // program that reads the file itself.
      defaultRecord: { type: "image", creator: "brush", body: BLANK },
    },
  ],
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
