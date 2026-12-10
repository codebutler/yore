import { CREDITS } from "../../sdk/system/apps/credits.ts";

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
      defaultRecord: { type: "image", creator: "brush", body: "" },
    },
  ],
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
