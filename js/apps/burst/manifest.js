export const manifest = {
  label: "Burst",
  kind: "app",
  category: "studio",
  icon: "px-zap",
  fileIcon: "px-shapes",
  description: "Vector + bitmap graphics studio.",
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
  module: () => import("./index.js"),
};
