import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Burst",
  kind: "app",
  category: "studio",
  icon: "px-zap",
  fileIcon: "px-shapes",
  description: "Vector + bitmap graphics studio.",
  credits: [CREDITS.polygonClipping, CREDITS.yjs],
  keywords: ["burst", "draw", "vector", "fireworks", "icon", "svg", "design", "graphics"],
  opens: ["burst"],
  creates: [
    {
      label: "Drawing",
      type: "burst",
      defaultName: "New Drawing",
      defaultRecord: { type: "burst", creator: "burst", body: "" },
    },
  ],
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
